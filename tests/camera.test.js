'use strict';

// The camera rig: planes at a depth, chained moves, pan rates and what to paint.
//
// Each of these is wrong without looking broken: parallax that does not follow
// depth, a move that restarts, a pan that speeds up with the lens, and a rolled
// frame with one bare corner half way through a move. Expected numbers are
// written out from the geometry, not from the module's own formulas.

const test = require('node:test');
const assert = require('node:assert');

const { rig } = require('../core/camera.js');
const { framePoint } = require('../core/layer.js');

const FRAME = [0, 0, 1600, 900];
const near = (a, b, why, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${why}: ${a} is not ${b}`);
const nearAll = (a, b, why, eps) => {
  assert.equal(a.length, b.length, why);
  b.forEach((v, i) => near(a[i], v, `${why}, entry ${i}`, eps));
};
// How far a point of a plane moves on the frame between two moments.
const shift = (r, from, to, depth, p = [700, 400]) => {
  const a = framePoint(r.planeAt(from, depth), p);
  const b = framePoint(r.planeAt(to, depth), p);
  return [b[0] - a[0], b[1] - a[1]];
};
// The one-sided speeds of one channel just before and just after a moment.
const speeds = (r, at, channel, e = 1e-6) => {
  const v = (t) => r.viewAt(t)[channel];
  return [(v(at) - v(at - e)) / e, (v(at + e) - v(at)) / e];
};

test('a plane scales and shifts by its distance from the eye', () => {
  const r = rig({ focal: 800, frame: FRAME, moves: [[1, [100, 0, 0, 0]]] });
  nearAll(r.planeAt(0), [1, 0, 0, 1, 0, 0], 'the plane at depth 0 is drawn as designed');
  // 400, 800 and 1600 from the eye: half, once and twice the focal length.
  for (const [depth, scale, dx] of [[-400, 2, -200], [0, 1, -100], [800, 0.5, -50]]) {
    near(r.planeAt(0, depth)[0], scale, `scale at depth ${depth}`);
    nearAll(shift(r, 0, 1, depth), [dx, 0], `shift at depth ${depth}`);
  }
  // Moving 400 nearer leaves depth 800 at 1200 from the eye.
  const push = rig({ focal: 800, frame: FRAME, moves: [[2, [0, 0, 400, 0]]] });
  near(push.planeAt(2, 800)[0], 2 / 3, 'a move towards the planes grows them');

  // The frame's own centre holds still at any depth, wherever the frame sits.
  const off = rig({ focal: 500, frame: [40, -60, 300, 200] });
  for (const depth of [-200, 0, 700]) nearAll(framePoint(off.planeAt(0, depth), [190, 40]), [190, 40], `centre at depth ${depth}`);

  // Past a near plane: drawn before the eye reaches it, nothing from then on.
  // The plane is 100 from the eye at rest and flow is half way at half time.
  const past = rig({ focal: 500, frame: FRAME, moves: [[2, [0, 0, 200, 0]]] });
  near(past.planeAt(0, -400)[0], 5, 'a near plane before the eye reaches it');
  assert.ok(past.planeAt(0.99, -400)[0] > 100, 'it grows without limit as the eye nears it');
  assert.deepEqual([1, 1.5, 2].map((t) => past.planeAt(t, -400)), [null, null, null], 'at the plane and past it');
  assert.deepEqual([1, 1.5, 2].map((t) => past.frameBoundsAt(t, -400, [0, 0, 9, 9])), [null, null, null]);
  assert.ok(past.frameBoundsAt(0.99, -400) && past.planeAt(2, 0), 'other moments and planes are still drawn');
});

test('chained moves add up and keep speed through a joint', () => {
  const start = [10, -20, 5, 0.1];
  const moves = [
    [1, [30, 6, 40, 0.2]],
    [2, [90, 2, 20, 0.1]],
    [0.5, [0, 0, 0, 0]],
    [1.5, [-50, 12, 0, -0.4]],
    [1, [20, 4, 10, -0.2]],
  ];
  const r = rig({ focal: 700, frame: FRAME, start, moves });
  assert.equal(r.duration, 6);
  const landings = [
    [0, [10, -20, 5, 0.1]],
    [1, [40, -14, 45, 0.3]],
    [3, [130, -12, 65, 0.4]],
    [3.5, [130, -12, 65, 0.4]],
    [5, [80, 0, 65, 0]],
    [6, [100, 4, 75, -0.2]],
  ];
  for (const [at, view] of landings) nearAll(r.viewAt(at), view, `the view at ${at}`);
  nearAll(r.viewAt(-4), start, 'held before the chain');
  nearAll(r.viewAt(99), [100, 4, 75, -0.2], 'held after it');
  nearAll(r.viewAt(3.25), [130, -12, 65, 0.4], 'a move of nothing holds still');

  // At 1 every channel carries on the same way: one speed, and not zero.
  for (let c = 0; c < 4; c++) {
    const [before, after] = speeds(r, 1, c);
    assert.ok(Math.abs(before) > 0.05, `channel ${c} stops at the joint: ${before}`);
    near(after / before, 1, `channel ${c} changes speed at the joint`, 1e-3);
  }
  // At 5, x turns back and roll carries on.
  near(Math.max(...speeds(r, 5, 0).map(Math.abs)), 0, 'x rests where it turns back', 1e-3);
  assert.ok(Math.abs(speeds(r, 5, 3)[0]) > 0.05, 'roll does not');
  // Beside the hold, and at both ends, everything rests.
  for (const at of [0, 3, 3.5, 6]) {
    for (let c = 0; c < 4; c++) near(Math.max(...speeds(r, at, c).map(Math.abs)), 0, `channel ${c} rests at ${at}`, 1e-3);
  }

  // A chain of no moves stands at its start.
  const still = rig({ focal: 700, frame: FRAME, start });
  assert.equal(still.duration, 0);
  for (const t of [-1, 0, 3]) nearAll(still.viewAt(t), start, 'no moves');

  // The inputs are copied, the results frozen, and the order asked in is nothing.
  const asked = [4.2, 0.3, 2].map((t) => [r.viewAt(t), r.planeAt(t, 90), r.frameBoundsAt(t, 90)]);
  moves[0][1][0] = 999;
  moves[1][0] = 50;
  moves.push([1, [1, 1, 1, 1]]);
  start[0] = -999;
  const again = [2, 0.3, 4.2].map((t) => [r.viewAt(t), r.planeAt(t, 90), r.frameBoundsAt(t, 90)]).reverse();
  assert.deepEqual(again, asked);
  const bounds = asked[0][2];
  const frozen = [r, asked[0][0], asked[0][1], bounds, bounds.corners, bounds.corners[0], bounds.bounds];
  assert.equal(frozen.filter((v) => !Object.isFrozen(v)).length, 0);
});

test('pan rates match on screen across focal lengths', () => {
  const FOCALS = [400, 900, 2400];
  const moves = [[1, [0.25, 0.1, 0, 0]], [2, [0.5, 0.05, 0, 0]]];
  const rigs = FOCALS.map((focal) => rig({ focal, frame: FRAME, moves, panDepth: 600 }));
  // Quarter of 1600 wide, then half; y counts in widths too. The picture moves
  // against the camera.
  for (const [i, r] of rigs.entries()) {
    nearAll(shift(r, 0, 1, 600), [-400, -160], `first move at focal ${FOCALS[i]}`);
    nearAll(shift(r, 1, 3, 600), [-800, -80], `second move at focal ${FOCALS[i]}`);
  }
  const screen = (r, t) => framePoint(r.planeAt(t, 600), [700, 400]);
  // Each point sits elsewhere at each focal length, so compare how far it moved.
  let apart = 0;
  for (let k = 1; k < 60; k++) {
    const t = k / 20;
    const at = rigs.map((r) => shift(r, 0, t, 600));
    const speed = rigs.map((r) => (screen(r, t + 1e-4)[0] - screen(r, t - 1e-4)[0]) / 2e-4);
    if (speed[0] > -1) apart++;
    for (const i of [1, 2]) {
      if (Math.hypot(at[i][0] - at[0][0], at[i][1] - at[0][1]) > 1e-8 || Math.abs(speed[i] - speed[0]) > 1e-4) apart++;
    }
  }
  assert.equal(apart, 0, 'the place and speed on screen at every moment');

  // Control: the same travel in design units depends on the focal length there.
  const plain = FOCALS.map((focal) => shift(rig({ focal, frame: FRAME, moves: [[1, [400, 0, 0, 0]]] }), 0, 1, 600)[0]);
  nearAll(plain, [-160, -240, -320], 'design units at depth 600');

  for (const focal of FOCALS) {
    // A move that only tracks shows its whole share after a push in, and from a
    // start that is already in.
    const after = rig({ focal, frame: FRAME, moves: [[1, [0, 0, 300, 0]], [1, [0.5, 0, 0, 0]]], panDepth: 600 });
    nearAll(shift(after, 1, 2, 600), [-800, 0], `after a push in at focal ${focal}`);
    const inside = rig({ focal, frame: FRAME, start: [70, 30, -200, 0], moves: [[1, [0.5, 0, 0, 0]]], panDepth: 600 });
    nearAll(shift(inside, 0, 1, 600), [-800, 0], `from a start at z -200 at focal ${focal}`);
    nearAll(inside.viewAt(0), [70, 30, -200, 0], 'the start is never scaled');
  }
  // Both at once: from 1000 to 800 from the plane, so 900 half way. A quarter of
  // 1600 is 400, seen from 900 with a focal length of 400: 900 of travel.
  const both = rig({ focal: 400, frame: FRAME, moves: [[1, [0.25, 0, 200, 0]]], panDepth: 600 });
  nearAll(both.viewAt(1), [900, 0, 200, 0], 'a move in x and z uses the distance half way');
});

test('frame bounds cover every rolled corner', () => {
  const SIZE = [0, 0, 400, 200];
  const rolled = (roll, depth = 0, frame = SIZE) => {
    const r = rig({ focal: 500, frame, start: [0, 0, 0, roll] });
    return { r, ...r.frameBoundsAt(0, depth) };
  };
  nearAll(rolled(Math.PI / 2).bounds, [100, -100, 200, 400], 'a quarter turn stands the frame on end');
  // cos 30 is 0.8660254 and sin 30 is 0.5: 400 * 0.866 + 200 * 0.5 wide.
  nearAll(rolled(Math.PI / 6).bounds, [200 - 446.41016 / 2, 100 - 373.20508 / 2, 446.41016, 373.20508], 'a twelfth of a turn', 1e-4);
  // At twice the focal length everything is half as large, so twice as much shows.
  nearAll(rolled(Math.PI / 2, 500).bounds, [0, -300, 400, 800], 'a plane twice as far');
  nearAll(rolled(0, 0, [30, -50, 400, 200]).bounds, [30, -50, 400, 200], 'the frame itself, at rest');
  // A camera rolled clockwise turns the picture the other way.
  nearAll(framePoint(rolled(Math.PI / 2).r.planeAt(0), [250, 100]), [200, 50], 'a point to the right rises');

  // Each corner lands back on its own corner of the frame, on any plane.
  const FRAMED = [30, -50, 400, 200];
  const moved = rig({ focal: 500, frame: FRAMED, start: [35, -80, 120, 0.7] });
  const seen = moved.frameBoundsAt(0, 260);
  [[30, -50], [430, -50], [430, 150], [30, 150]].forEach((corner, i) => {
    nearAll(framePoint(moved.planeAt(0, 260), seen.corners[i]), corner, `corner ${i}`);
  });

  // A box as large as the bounds covers; less on any one side does not.
  const covers = (box) => moved.frameBoundsAt(0, 260, box).covered;
  const [x, y, w, h] = seen.bounds;
  assert.equal(seen.covered, null, 'no box, no answer');
  assert.equal(covers([...seen.bounds]), true);
  const short = [[x + 1, y, w - 1, h], [x, y + 1, w, h - 1], [x, y, w - 1, h], [x, y, w, h - 1]];
  assert.deepEqual(short.map(covers), [false, false, false, false], 'left, top, right and bottom');
  // The footprint the same view has unrolled leaves the rolled corners bare.
  const level = rig({ focal: 500, frame: FRAMED, start: [35, -80, 120, 0] });
  assert.equal(covers([...level.frameBoundsAt(0, 260).bounds]), false);

  // A box read back from its bounds can round a hair inside them, and still
  // covers. The views that need that are counted, so this cannot pass empty.
  let rounded = 0;
  const refused = [];
  for (let i = 0; i < 200; i++) {
    const view = rig({ focal: 500, frame: FRAMED, start: [i * 0.37, -i * 0.11, 120, i * 0.013] });
    const { corners, bounds } = view.frameBoundsAt(0, 260);
    if (corners.some((p) => p[0] > bounds[0] + bounds[2] || p[1] > bounds[1] + bounds[3])) rounded++;
    if (!view.frameBoundsAt(0, 260, bounds).covered) refused.push(i);
  }
  assert.ok(rounded > 0, 'no view needs the tolerance');
  assert.equal(refused.length, 0, `refused their own bounds, the first at ${refused[0]}`);
  // However large or far away a box or a view is, it hides no bare strip.
  const wide = rig({ focal: 800, frame: [0, 0, 640, 360] });
  const huge = [[-1e9, 0, 2e9, 360], [0, -1e9, 640, 2e9], [-1e9, 1, 2e9, 358], [1, -1e9, 638, 2e9], [-1e9, 0, 1e9 + 639, 360], [0, -1e9, 640, 1e9 + 359]];
  assert.deepEqual(huge.map((box) => wide.frameBoundsAt(0, 0, box).covered), [true, true, false, false, false, false], 'huge on one axis');
  const far = rig({ focal: 800, frame: [0, 0, 640, 360], start: [1e9, 0, 0, 0] });
  assert.deepEqual([0, 1].map((gap) => far.frameBoundsAt(0, 0, [1e9, gap, 640, 360 - gap]).covered), [true, false], 'a view far along x');

  // A roll out and back: both ends are covered and the middle is not.
  const sway = rig({ focal: 500, frame: SIZE, moves: [[12, [0, 0, 0, 0.3]], [12, [0, 0, 0, -0.3]]] });
  const bare = [];
  for (let f = 0; f <= 24; f++) if (!sway.frameBoundsAt(f, 0, SIZE).covered) bare.push(f);
  assert.deepEqual([bare[0], bare.length, bare[bare.length - 1]], [1, 23, 23]);
});

test('the camera rig refuses bad input by name', () => {
  const good = { focal: 500, frame: FRAME };
  const bad = (opts, message) => assert.throws(() => rig({ ...good, ...opts }), message);
  for (const opts of [undefined, null, 'wide', [500]]) assert.throws(() => rig(opts), /^TypeError: rig: needs \{ focal, frame, moves, start, panDepth \}, got/);
  for (const focal of [undefined, 0, -5, Infinity, Number.NaN, '500']) bad({ focal }, new RegExp(`rig: focal must be a finite number above 0, got ${focal}`));
  for (const frame of [undefined, [0, 0, 100], [0, 0, 0, 100], [0, 0, 100, -1], [0, Number.NaN, 1, 1], [0, , 1, 1]]) {
    bad({ frame }, /rig: frame must be \[x, y, w, h\], finite with a positive size, got/);
  }
  for (const start of [null, [0, 0, 0], [0, 0, 0, Infinity], [0, , 0, 0]]) bad({ start }, /rig: start must be four finite numbers, \[x, y, z, roll\], got/);
  for (const panDepth of [Number.NaN, Infinity, '0']) bad({ panDepth }, new RegExp(`rig: panDepth must be null or a finite depth, got ${panDepth}`));
  for (const moves of [null, 'pan', {}]) bad({ moves }, /rig: moves must be a list of \[time, \[x, y, z, roll\]\], got/);
  const move = [1, [1, 2, 3, 0]];
  for (const item of [undefined, 4, [1], [...move, (u) => u]]) bad({ moves: [move, item] }, /rig: move 1 must be \[time, \[x, y, z, roll\]\], got/);
  bad({ moves: [move, , move] }, /rig: move 1 must be .*, got undefined/);
  for (const time of [0, -1, Infinity, Number.NaN, '1']) bad({ moves: [move, [time, move[1]]] }, new RegExp(`rig: move 1 must last a positive, finite time, got ${time}`));
  for (const by of [undefined, 5, [1, 2, 3], [1, 2, 3, 0, 0], [1, Number.NaN, 3, 0], [1, , 3, 0]]) {
    bad({ moves: [[1, by]] }, /rig: move 0 must change by four finite numbers, \[x, y, z, roll\], got/);
  }
  bad({ moves: [[1, [1e308, 0, 0, 0]], [1, [1e308, 0, 0, 0]]] }, /rig: move 1 adds up past the largest number/);
  // The plane that paces a pan must stay in front of the eye at both ends.
  bad({ panDepth: -500, moves: [move] }, /rig: move 0 puts the eye -3 before the panDepth plane; keep that plane in front of the eye/);
  bad({ panDepth: 0, moves: [move, [1, [0, 0, 497, 0]]] }, /rig: move 1 puts the eye 0 before the panDepth plane/);
  bad({ panDepth: 0, start: [0, 0, 600, 0], moves: [[1, [0, 0, -300, 0]]] }, /rig: move 0 puts the eye -100 before the panDepth plane/);

  const r = rig(good);
  for (const name of ['viewAt', 'planeAt', 'frameBoundsAt']) {
    for (const t of [undefined, Number.NaN, Infinity]) assert.throws(() => r[name](t), new RegExp(`${name}: the time must be a finite number, got ${t}`));
  }
  for (const name of ['planeAt', 'frameBoundsAt']) {
    for (const depth of [null, Number.NaN, Infinity]) assert.throws(() => r[name](0, depth), new RegExp(`${name}: the depth must be a finite number, got ${depth}`));
  }
  for (const box of [5, [0, 0, 10], [0, 0, 0, 10], [0, 0, 10, Infinity]]) {
    assert.throws(() => r.frameBoundsAt(0, 0, box), /frameBoundsAt: box must be null or \[x, y, w, h\], finite with a positive size, got/);
  }
  // Refused even where the plane itself has been passed.
  assert.throws(() => r.frameBoundsAt(0, -900, 'all'), /frameBoundsAt: box must be null or .* got all/);
});
