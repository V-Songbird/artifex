'use strict';

// Hobby curves, nib strokes and skeletal strokes, each checked against the
// helper a piece would use without it. The predictions were written before the
// code; a refuted one means that helper does not ship.
//
// - hobby: through four points on a circle it lies within 0.03 percent of the
//   radius, where the uniform spline misses by over 1 percent; through uneven
//   points its curvature jumps less at each point than the centripetal spline's.
// - broadNib: a straight stroke covers length * width * |sin(heading - angle)|,
//   where outline covers length * width at any heading; round a loop, its rings
//   filled together cover exactly the swept nib, where the one-polygon envelope
//   leaves holes.
// - pointedNib: a stroke along `pull` is full width, one against it thin.
// - skeletal: a rectangle on a straight line is outline's butt stroke; on an
//   arc its area is the arc length times the width.
// - handStroke: two strokes over one line correlate 0.7 in their drift, within
//   0.05, and strokes 480 units apart under 0.1, as wobble's do anywhere;
//   hatches 1.5 units apart at a drift of 1.2 never cross where wobble's do.

const test = require('node:test');
const assert = require('node:assert');

const { bezier, spline, hobby } = require('../core/geom.js');
const { outline, litOutline, broadNib, pointedNib, skeletal, grow, preparePath } = require('../core/path.js');
const { rng } = require('../core/rand.js');
const { wobble, handStroke } = require('../skills/artifex/styles/kit.js');

const area = (p) => Math.abs(p.reduce((a, q, i) => {
  const r = p[(i + 1) % p.length];
  return a + q[0] * r[1] - r[0] * q[1];
}, 0) / 2);

// Winding number of p round every ring together.
function winding(p, rings) {
  let w = 0;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i]; const b = r[(i + 1) % r.length];
      const side = (b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1]);
      if (a[1] <= p[1] && b[1] > p[1] && side > 0) w++;
      else if (a[1] > p[1] && b[1] <= p[1] && side < 0) w--;
    }
  }
  return w;
}

test('hobby through four circle points stays on the circle; the uniform spline does not', () => {
  const r = 100;
  const pts = [[r, 0], [0, r], [-r, 0], [0, -r]];
  const miss = (line) => Math.max(...line.map((p) => Math.abs(Math.hypot(p[0], p[1]) - r))) / r;
  const h = miss(bezier(hobby(pts, { close: true }), 0.5, true));
  const s = miss(spline(pts, 0.5, { close: true }));
  assert.ok(h < 0.0003, `hobby misses the circle by ${h}`);
  assert.ok(s > 0.01, `the control spline misses by only ${s}`);
  // Each control lies 0.5523 r from its point, as the best cubic circle's does.
  const path = hobby(pts, { close: true });
  const reach = Math.hypot(path[1][0][0] - r, path[1][0][1]) / r;
  assert.ok(Math.abs(reach - 0.5523) < 0.001, `control reach ${reach}`);
});

test('hobby bends more evenly through uneven points than the centripetal spline', () => {
  const pts = [[0, 0], [10, 30], [60, 40], [70, 10], [120, 0], [130, 50]];
  const curvature = (a, b, c) => {
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return 2 * cross / (Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]) * Math.hypot(c[0] - a[0], c[1] - a[1]));
  };
  const jump = (line) => {
    let sum = 0;
    for (const p of pts.slice(1, -1)) {
      const k = line.findIndex((q) => q[0] === p[0] && q[1] === p[1]);
      assert.ok(k > 2 && k < line.length - 3, `point ${p} is not in the line`);
      const before = curvature(line[k - 2], line[k - 1], line[k]);
      const after = curvature(line[k], line[k + 1], line[k + 2]);
      sum += Math.abs(before - after) / Math.max(Math.abs(before), Math.abs(after));
    }
    return sum / (pts.length - 2);
  };
  const h = jump(bezier(hobby(pts), 0.25));
  const s = jump(spline(pts, 0.25, { alpha: 0.5 }));
  assert.ok(h < 0.5 * s, `hobby jump ${h}, centripetal spline ${s}`);
});

test('hobby keeps every point exactly, and handles two points, repeats and a closing repeat', () => {
  const pts = [[0, 0], [10, 5], [10, 5], [20, -3], [35, 8]];
  const path = hobby(pts);
  assert.deepStrictEqual(path[0], [0, 0]);
  assert.deepStrictEqual(path.slice(1).map((s) => s[2]), [[10, 5], [20, -3], [35, 8]]);
  const line = hobby([[0, 0], [9, 0]]);
  assert.ok(line[1][0][1] === 0 && line[1][1][1] === 0, 'two points give a straight segment');
  assert.deepStrictEqual(hobby([[0, 0], [9, 0]], { close: true }), line, 'closing two points still gives the one straight span');
  assert.deepStrictEqual(hobby([[1, 2]]), [[1, 2]]);
  assert.deepStrictEqual(hobby([]), []);
  const ring = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  assert.deepStrictEqual(hobby([...ring, [1, 0]], { close: true }), hobby(ring, { close: true }));
  assert.throws(() => hobby([[0, 0], [1, NaN]]), /hobby: expected a finite \[x, y\] point/);
});

test('a straight broad-nib stroke covers length * width * |sin(heading - angle)|; outline ignores the angle', () => {
  const L = 50; const w = 8;
  for (const heading of [0, Math.PI / 6, Math.PI / 2, 2]) {
    const pts = [[0, 0], [L * Math.cos(heading), L * Math.sin(heading)]];
    for (const angle of [0, Math.PI / 4, Math.PI / 3]) {
      const want = L * w * Math.abs(Math.sin(heading - angle));
      const got = broadNib(pts, w, angle).reduce((s, r) => s + area(r), 0);
      assert.ok(Math.abs(got - want) < 1e-9 * L * w, `heading ${heading} angle ${angle}: ${got} vs ${want}`);
    }
    assert.ok(Math.abs(area(outline(pts, () => w, { cap: 'butt' })) - L * w) < 1e-9 * L * w);
  }
  assert.deepStrictEqual(broadNib([[0, 0], [10, 0]], 4, 0), [], 'a stroke along the nib is a hairline, no area');
});

test('broad-nib rings round a loop cover exactly the swept nib; the single envelope leaves holes', () => {
  const w = 20; const angle = Math.PI / 4;
  const loop = bezier(hobby([[0, 0], [60, -20], [80, 40], [20, 60]], { close: true }), 2, true);
  loop.push(loop[0]);
  const h = [Math.cos(angle) * w / 2, Math.sin(angle) * w / 2];
  // Truth: the point lies on some position of the nib, a segment from -h to +h.
  const swept = (p) => loop.some((a, i) => {
    const b = loop[i + 1];
    if (!b) return false;
    // In the parallelogram a - h, b - h, b + h, a + h.
    const e = [b[0] - a[0], b[1] - a[1]]; const d = [p[0] - a[0] + h[0], p[1] - a[1] + h[1]];
    const det = e[0] * 2 * h[1] - e[1] * 2 * h[0];
    if (det === 0) return false;
    const s = (d[0] * 2 * h[1] - d[1] * 2 * h[0]) / det; const t = (e[0] * d[1] - e[1] * d[0]) / det;
    return s >= 0 && s <= 1 && t >= 0 && t <= 1;
  });
  const rings = broadNib(loop, w, angle);
  const naive = [[...loop.map((p) => [p[0] + h[0], p[1] + h[1]]), ...loop.map((p) => [p[0] - h[0], p[1] - h[1]]).reverse()]];
  let wrong = 0; let naiveWrong = 0; let inside = 0;
  for (let x = -20; x <= 100; x += 1.37) {
    for (let y = -40; y <= 80; y += 1.37) {
      const truth = swept([x, y]);
      inside += truth;
      if ((winding([x, y], rings) !== 0) !== truth) wrong++;
      if ((winding([x, y], naive) !== 0) !== truth) naiveWrong++;
    }
  }
  assert.ok(inside > 1000, 'the grid must sample the stroke');
  // The rings are exact on this grid; the single envelope cancels where the
  // heading passes the nib angle (13 of about 1900 points when written).
  assert.strictEqual(wrong, 0, `${wrong} of ${inside} grid points wrong`);
  assert.ok(naiveWrong > 0, 'the single envelope should leave holes, or this control proves nothing');
  // Every ring turns the same way, so rings drawn as one path never cancel.
  const signs = new Set(rings.map((r) => Math.sign(r.reduce((a, q, i) => {
    const s = r[(i + 1) % r.length];
    return a + q[0] * s[1] - s[0] * q[1];
  }, 0))));
  assert.strictEqual(signs.size, 1);
});

test('a pointed nib swells along its pull and thins against it', () => {
  const L = 40; const w = 6;
  const down = area(pointedNib([[0, 0], [0, L]], w, { thin: 1, cap: 'butt' }));
  const up = area(pointedNib([[0, L], [0, 0]], w, { thin: 1, cap: 'butt' }));
  const across = area(pointedNib([[0, 0], [L, 0]], w, { thin: 1, cap: 'butt' }));
  assert.ok(Math.abs(down - L * w) < 1e-9, `down ${down}`);
  assert.ok(Math.abs(up - L * 1) < 1e-9, `up ${up}`);
  assert.ok(Math.abs(across - L * 1) < 1e-9, `across ${across}`);
  assert.throws(() => pointedNib([[0, 0], [1, 1]], 2, { thin: 3 }), /pointedNib: thin must be from 0 to the width/);
});

test('a skeletal rectangle on a straight line is the butt outline; on an arc its area is length * width', () => {
  const rect = [[0, -1], [1, -1], [1, 1], [0, 1]];
  const w = 6;
  const straight = [[0, 0], [30, 0], [50, 0]];
  const a = area(skeletal(rect, straight, w));
  assert.ok(Math.abs(a - area(outline(straight, () => w, { cap: 'butt' }))) < 1e-9, `straight ${a}`);
  const R = 40;
  const arc = Array.from({ length: 181 }, (_, i) => [R * Math.cos(i * Math.PI / 180), R * Math.sin(i * Math.PI / 180)]);
  const len = arc.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - arc[i][0], p[1] - arc[i][1]), 0);
  const bent = area(skeletal(rect, arc, w, { spacing: 1 }));
  assert.ok(Math.abs(bent - len * w) / (len * w) < 0.001, `arc ${bent} vs ${len * w}`);
  // The shape's own points map to their place: u along the length, v across.
  const tip = skeletal([[0.5, 0], [1, 0], [1, 1]], straight, w)[0];
  assert.ok(Math.abs(tip[0] - 25) < 1e-12 && tip[1] === 0, `tip ${tip}`);
  assert.throws(() => skeletal(rect, [[0, 0]], w), /skeletal: needs two distinct points in the line/);
});

// How far any point of `points` lies from the straight line from a to b.
const strays = (points, a, b) => Math.max(...points.map((p) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1])));

// Whether two polylines cross anywhere.
function cross(p, q) {
  const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return p.slice(1).some((b, i) => q.slice(1).some((d, j) => side(p[i], b, q[j]) * side(p[i], b, d) < 0 && side(q[j], d, p[i]) * side(q[j], d, b) < 0));
}

test('a hand stroke keeps both ends exactly, so joined strokes stay joined where wobble splits them', () => {
  const corners = [[20, 30], [180.1, 44.7], [150.3, 160.9], [33.3, 120.2], [20, 30]];
  for (let seed = 0; seed < 20; seed++) {
    const R = rng(seed);
    const sides = corners.slice(1).map((b, i) => handStroke([corners[i], b], R, 'side ' + i, { drift: 4, arc: 0.1 }).points);
    sides.forEach((points, i) => {
      assert.deepStrictEqual([points[0], points[points.length - 1]], [corners[i], corners[i + 1]], `seed ${seed}, side ${i}`);
      assert.ok(strays(points, corners[i], corners[i + 1]) > 0.5, `seed ${seed}, side ${i} must move between its ends`);
      const next = wobble([corners[i], corners[i + 1]], R, 'side ' + i, 4, 4);
      assert.notDeepStrictEqual(next[0], corners[i], 'wobble moves the end, or this control proves nothing');
    });
  }
  // A line shorter than its step, a closed one, a collapsed one and an empty one.
  assert.deepStrictEqual(handStroke([[0, 0], [0.5, 0]], rng(1), 'dot').points.length, 9);
  const ring = handStroke([[0, 0], [60, 0], [60, 60], [0, 0]], rng(1), 'ring').points;
  assert.deepStrictEqual([ring[0], ring[ring.length - 1]], [[0, 0], [0, 0]]);
  assert.deepStrictEqual(handStroke([[3, 4], [3, 4]], rng(1), 'spot').points, [[3, 4]]);
  assert.deepStrictEqual(handStroke([], rng(1), 'none').points, []);
});

test('neighbouring hand strokes do not cross where wobble makes them cross', () => {
  // 20 parallel hatches 1.5 units apart, with level ends and then with ends up to 10 units apart.
  for (const stagger of [0, 10]) {
    let hand = 0; let control = 0;
    for (let seed = 0; seed < 10; seed++) {
      const R = rng(seed);
      const hatch = (stroke) => Array.from({ length: 20 }, (_, j) => {
        const a = stagger * R('end', 'a', j); const b = stagger * R('end', 'b', j); const o = j * 1.5 * Math.SQRT2;
        return stroke([[20 + a, 220 - a + o], [160 - b, 80 + b + o]], 'hatch ' + j);
      });
      const crossings = (lines) => lines.slice(1).filter((line, j) => cross(lines[j], line)).length;
      hand += crossings(hatch((line, name) => handStroke(line, R, name, { drift: 1.2 }).points));
      control += crossings(hatch((line, name) => wobble(line, R, name, 1.2, 4)));
    }
    assert.strictEqual(hand, 0, `${hand} of 190 neighbours cross, ends ${stagger} apart`);
    assert.ok(control > 20, `wobble crosses only ${control} of 190, so this fixture proves nothing`);
  }
});

test('strokes drawn over one line share 0.7 of their drift, less far apart, and none of it depends on the order drawn', () => {
  // The correlation of two level strokes' drift `gap` apart, over many seeds; the bow is off, since it is the same for both.
  const shareOf = (gap, stroke) => {
    let ab = 0; let aa = 0; let bb = 0;
    for (let seed = 0; seed < 300; seed++) {
      const R = rng(seed);
      const a = stroke([[10, 20], [410, 20]], R, 'a'); const b = stroke([[10, 20 + gap], [410, 20 + gap]], R, 'b');
      for (let i = 15; i < 86; i += 5) { const p = a[i][1] - 20; const q = b[i][1] - 20 - gap; ab += p * q; aa += p * p; bb += q * q; }
    }
    return ab / Math.sqrt(aa * bb);
  };
  const hand = (opts) => (line, R, name) => handStroke(line, R, name, { arc: 0, ...opts }).points;
  const near = [[0, {}, 0.7], [5, {}, 0.7], [0, { shared: 0.3 }, 0.3], [480, {}, 0]];
  for (const [gap, opts, want] of near) {
    const got = shareOf(gap, hand(opts));
    assert.ok(Math.abs(got - want) < (want ? 0.05 : 0.1), `${JSON.stringify(opts)}, ${gap} apart: shares ${got}, not ${want}`);
  }
  assert.ok(Math.abs(shareOf(0, hand({ shared: 1 })) - 1) < 1e-9, 'shared 1 gives one drift');
  const control = shareOf(0, (line, R, name) => wobble(line, R, name, 1.2, 4));
  assert.ok(Math.abs(control) < 0.1, `wobble shares ${control}`);
  // Addressed, never remembered: a stroke is the same drawn first, again, or after another.
  const line = [[10, 20], [200, 90]];
  const first = handStroke(line, rng(5), 'a');
  const R = rng(5);
  handStroke([[0, 0], [300, 10]], R, 'other');
  const later = handStroke(line, R, 'a');
  assert.deepStrictEqual(later.points, first.points);
  assert.deepStrictEqual([0, 0.3, 1].map(later.press), [0, 0.3, 1].map(first.press));
  assert.notDeepStrictEqual(handStroke(line, rng(6), 'a').points, first.points, 'another seed draws another stroke');
});

test('a hand stroke bows away from the wrist, less the more it runs towards it, and moves less on a small form', () => {
  // Step 5 gives each line here an even count of spans, so a middle point.
  const still = { drift: 0, arc: 0.1, wrist: Math.PI / 2, step: 5 };
  const middle = (line, opts) => { const { points } = handStroke(line, rng(1), 'a', { ...still, ...opts }); return points[(points.length - 1) / 2]; };
  const at = (got, want) => assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) < 1e-9, `${got} is not ${want}`);
  // The wrist is below: a level line of 200 units bows up by a tenth of it, whichever way it is drawn.
  at(middle([[0, 0], [200, 0]]), [100, -20]);
  at(middle([[200, 0], [0, 0]]), [100, -20]);
  at(middle([[0, 0], [200, 0]], { wrist: -Math.PI / 2 }), [100, 20]);
  at(middle([[0, 0], [0, 200]]), [0, 100]);
  at(middle([[0, 0], [0, 200]], { wrist: 0 }), [-20, 100]);
  // Half of `steady` across moves half as much; `size` names the larger form a stroke belongs to.
  at(middle([[0, 0], [60, 0]]), [30, -3]);
  at(middle([[0, 0], [60, 0]], { steady: 0 }), [30, -6]);
  at(middle([[0, 0], [60, 0]], { size: 120 }), [30, -6]);
  at(middle([[0, 0], [200, 0]], { size: 30 }), [100, -5]);
  const line = [[0, 0], [60, 0]];
  const drifted = (steady) => handStroke(line, rng(3), 'a', { arc: 0, drift: 4, steady }).points;
  const small = drifted(120); const full = drifted(0);
  full.forEach(([x, y], i) => { if (y !== 0) assert.ok(Math.abs(small[i][1] / y - 0.5) < 1e-9, `point ${i} at ${x} drifts ${small[i][1]} of ${y}`); });
  assert.ok(strays(full, ...line) > 0.1, 'the full drift must move the line');
});

test('a hand stroke\'s pressure rocks up and back once along a pull and stays light along a push', () => {
  const opts = { rock: 0.4, wrist: Math.PI / 2 };
  const us = Array.from({ length: 101 }, (_, i) => i / 100);
  for (let seed = 0; seed < 10; seed++) {
    const press = (line) => us.map(handStroke(line, rng(seed), 'a', opts).press);
    const pull = press([[0, 0], [0, 200]]);
    const peak = pull.indexOf(Math.max(...pull));
    assert.ok(pull[peak] > 0.99 && pull[peak] <= 1 && peak >= 38 && peak <= 54, `seed ${seed}: peak ${pull[peak]} at ${peak}`);
    assert.ok(pull.every((p, i) => i === 0 || (i <= peak ? p >= pull[i - 1] : p <= pull[i - 1])), `seed ${seed}: one rise and one fall`);
    assert.ok([pull[0], pull[100]].every((p) => Math.abs(p - 0.6) < 1e-9), `seed ${seed}: ends ${pull[0]}, ${pull[100]}`);
    const push = press([[0, 200], [0, 0]]);
    assert.ok(push.every((p) => Math.abs(p - 0.6) < 1e-9), `seed ${seed}: a push reaches ${Math.max(...push)}`);
    const slant = Math.max(...press([[0, 0], [200, 200]]));
    assert.ok(Math.abs(slant - (0.6 + 0.4 * Math.SQRT1_2)) < 0.01, `seed ${seed}: a slanted pull reaches ${slant}`);
  }
  const { points, press } = handStroke([[0, 0], [0, 200]], rng(1), 'a', opts);
  assert.ok(area(outline(points, (u) => 8 * press(u), { cap: 'butt' })) > 0.6 * 200 * 8, 'press gives outline its width');
  assert.deepStrictEqual([press(-1), press(2)], [press(0), press(1)], 'a share past an end is clamped');
});

test('handStroke refuses each bad argument and option by name', async (t) => {
  const line = [[0, 0], [10, 0]];
  const refused = (title, args, message) => t.test(title, () => assert.throws(() => handStroke(...args), { message }));
  await refused('R', [line, 7, 'a'], 'kit handStroke: R takes an addressed source from rng(seed), got 7');
  await refused('name', [line, rng(1), undefined], 'kit handStroke: name takes a string, got undefined');
  await refused('pts', [[[0, 0], [1, NaN]], rng(1), 'a'], 'kit handStroke: pts takes an array of finite [x, y] points');
  await refused('options', [line, rng(1), 'a', null], 'kit handStroke: options takes an object, got null');
  await refused('an unknown option', [line, rng(1), 'a', { amp: 1 }], 'kit handStroke: no option amp; it takes drift, shared, cell, arc, wrist, rock, steady, size, step');
  const bad = [
    ['a number of 0 or more', { drift: -1, steady: NaN }],
    ['a number from 0 to 1', { shared: 1.2, arc: -0.1, rock: '0.5' }],
    ['a number above 0', { cell: 0, size: 0, step: Infinity }],
    ['a finite angle in radians', { wrist: Infinity }],
  ];
  for (const [takes, values] of bad) {
    for (const [key, value] of Object.entries(values)) {
      await refused(key, [line, rng(1), 'a', { [key]: value }], `kit handStroke: ${key} takes ${takes}, got ${value}`);
    }
  }
  await t.test('an undefined option takes its default', () => {
    assert.deepStrictEqual(handStroke(line, rng(1), 'a', { drift: undefined }).points, handStroke(line, rng(1), 'a').points);
  });
});

test('preparePath().grow(length) matches core grow() bit-for-bit across vertices, midpoints, duplicates, sub-ULP steps, close: true and clamps', () => {
  const curve128 = Array.from({ length: 128 }, (_, i) => [
    i * 3.7 + Math.sin(i * 0.29) * 14.5,
    Math.cos(i * 0.17) * 42.25 + i * 0.6,
  ]);
  const cases = [
    { name: 'ell', pts: [[0, 0], [10, 0], [10, 10]], close: false, lens: [-5, 0, 1e-14, 5, 10, 15, 20, 25, Infinity] },
    { name: 'closed square', pts: [[0, 0], [4, 0], [4, 4], [0, 4]], close: true, lens: [-1, 0, 4, 8, 12, 14, 16, 20, Infinity] },
    { name: 'two-point close', pts: [[2, 3], [12, 3]], close: true, lens: [0, 5, 10, 15] },
    { name: 'duplicates', pts: [[0, 0], [0, 0], [10, 0], [10, 0], [10, 10], [10, 10]], close: false, lens: [0, 5, 10, 15, 20] },
    { name: 'all duplicates', pts: [[2, 2], [2, 2]], close: false, lens: [-1, 0, 1, Infinity] },
    { name: 'single point', pts: [[7, -3]], close: false, lens: [-1, 0, 3, Infinity] },
    { name: 'sub-ULP start', pts: [[500, 500], [600, 500]], close: false, lens: [0, 1e-14, 1e-12, 50, 100] },
    { name: 'sub-ULP vertex', pts: [[1000, 1000], [1001, 1000], [1001, 1100]], close: false, lens: [1, 1 + 1e-14, 1 + 1e-10, 50] },
    { name: '128-point open', pts: curve128, close: false, lens: null },
    { name: '128-point closed', pts: curve128, close: true, lens: null },
  ];

  for (const c of cases) {
    const prep = preparePath(c.pts, { close: c.close });
    const lens = c.lens || [
      -10, 0, prep.lengths[1] * 0.5, prep.lengths[1],
      prep.lengths[63], (prep.lengths[63] + prep.lengths[64]) * 0.5,
      prep.lengths[prep.count - 2], prep.total, prep.total + 10, Infinity,
    ];
    for (const d of lens) {
      const want = grow(c.pts, d, c.close);
      const got = prep.grow(d);
      assert.strictEqual(got.total, want.total, `${c.name} d=${d}: total ${got.total} !== ${want.total}`);
      assert.strictEqual(got.length, want.length, `${c.name} d=${d}: length ${got.length} !== ${want.length}`);
      assert.strictEqual(got.heading, want.heading, `${c.name} d=${d}: heading ${got.heading} !== ${want.heading}`);
      assert.strictEqual(got.tip[0], want.tip[0], `${c.name} d=${d}: tip.x ${got.tip[0]} !== ${want.tip[0]}`);
      assert.strictEqual(got.tip[1], want.tip[1], `${c.name} d=${d}: tip.y ${got.tip[1]} !== ${want.tip[1]}`);
      assert.strictEqual(got.points.length, want.points.length, `${c.name} d=${d}: point count ${got.points.length} !== ${want.points.length}`);
      for (let i = 0; i < want.points.length; i++) {
        if (got.points[i][0] !== want.points[i][0] || got.points[i][1] !== want.points[i][1]) {
          assert.fail(`${c.name} d=${d}: point ${i} differs: [${got.points[i]}] !== [${want.points[i]}]`);
        }
      }
    }
  }

  // Bounds, frozen metadata, and input/output isolation.
  const src = [[10, -5], [40, 20], [40, 20], [-2, 12]];
  const prep = preparePath(src, { close: true });
  assert.strictEqual(Object.isFrozen(prep), true);
  assert.strictEqual(Object.isFrozen(prep.bounds), true);
  assert.deepStrictEqual(prep.bounds, [-2, -5, 40, 20]);
  assert.strictEqual(prep.closed, true);
  assert.strictEqual(prep.count, 4);
  assert.strictEqual(prep.lengths.length, 4);
  const snap = prep.grow(25);
  src[0][0] = 9999;
  snap.points[0][0] = -9999;
  snap.tip[0] = -8888;
  prep.lengths[1] = 123456;
  const again = prep.grow(25);
  assert.strictEqual(again.points[0][0], 10, 'input and output mutations do not affect prepared handle');
  assert.strictEqual(again.tip[0], grow([[10, -5], [40, 20], [40, 20], [-2, 12]], 25, true).tip[0]);
});

test('preparePath().sampleAt(length) locates segments in O(log V) with exact headings, fractions and refusals', () => {
  const poly256 = Array.from({ length: 256 }, (_, i) => [i * 2.5, Math.sin(i * 0.13) * 30]);
  const prep = preparePath(poly256);
  // Check exact vertices and midpoints against grow() without dumping large arrays.
  for (let i = 0; i < prep.count - 1; i++) {
    const midLen = (prep.lengths[i] + prep.lengths[i + 1]) * 0.5;
    const sMid = prep.sampleAt(midLen);
    const gMid = grow(poly256, midLen);
    if (sMid.index !== i || Math.abs(sMid.t - 0.5) > 1e-12 || sMid.point[0] !== gMid.tip[0] || sMid.point[1] !== gMid.tip[1] || sMid.heading !== gMid.heading) {
      assert.fail(`midpoint segment ${i} mismatch: index=${sMid.index} t=${sMid.t} pt=[${sMid.point}] vs [${gMid.tip}]`);
    }
    const endLen = prep.lengths[i + 1];
    const sEnd = prep.sampleAt(endLen);
    if (sEnd.index !== i || sEnd.t !== 1 || sEnd.length !== endLen) {
      assert.fail(`vertex ${i + 1} mismatch: index=${sEnd.index} t=${sEnd.t}`);
    }
  }
  const atZero = prep.sampleAt(-5);
  assert.deepStrictEqual([atZero.index, atZero.t, atZero.length, atZero.point[0], atZero.point[1]], [0, 0, 0, poly256[0][0], poly256[0][1]]);
  const atEnd = prep.sampleAt(Infinity);
  assert.strictEqual(atEnd.length, prep.total);
  assert.strictEqual(atEnd.index, prep.count - 2);
  assert.strictEqual(atEnd.t, 1);

  const single = preparePath([[3, 4]]);
  assert.deepStrictEqual(single.sampleAt(10), { point: [3, 4], heading: 0, index: 0, t: 0, length: 0, total: 0 });

  assert.throws(() => preparePath([]), /^RangeError: preparePath: needs at least one point$/);
  assert.throws(() => preparePath(null), /^RangeError: preparePath: needs at least one point$/);
  assert.throws(() => preparePath('abc'), /^TypeError: preparePath: expected finite \[x, y\] points$/);
  assert.throws(() => preparePath([[0, 0], [1, NaN]]), /^TypeError: preparePath: expected finite \[x, y\] points$/);
  assert.throws(() => preparePath([[0, 0]], null), /^TypeError: preparePath: options must be an object, got null$/);
  assert.throws(() => preparePath([[0, 0]], { closed: true }), /^Error: preparePath: unknown option closed; it takes close$/);
  assert.throws(() => preparePath([[0, 0]], { close: 1 }), /^TypeError: preparePath: close must be a boolean, got 1$/);
  assert.throws(() => preparePath([[0, 0], [1.5e308, 1.5e308]]), /^RangeError: preparePath: length overflow$/);
  assert.throws(() => preparePath([[0, 0], [1e308, 0], [0, 0]]), /^RangeError: preparePath: length overflow$/);
  assert.throws(() => prep.sampleAt(NaN), /^TypeError: preparePath: length must be a number, got NaN$/);
  assert.throws(() => prep.grow('5'), /^TypeError: preparePath: length must be a number, got 5$/);
});

test('litOutline splits contours across lost light-washed spans with smooth tapers and rotates closed loops away from index 0', () => {
  // Open wave with two shaded crests and a lost middle trough <= minWidth.
  const wave = Array.from({ length: 81 }, (_, i) => [i * 3, 40 + 12 * Math.sin((i / 80) * Math.PI * 2)]);
  const split = litOutline(wave, (u) => 5 * Math.abs(Math.cos(u * Math.PI)), { minWidth: 0.6, taper: 0.2 });
  assert.strictEqual(split.length, 2, 'one lost trough splits open contour into 2 tapered sub-strokes');
  assert.ok(split.every((r) => r.length >= 6 && area(r) > 80), 'each visible sub-stroke is a positive-area closed polygon');
  assert.deepStrictEqual(litOutline(wave, 0.2, { minWidth: 0.5 }), [], 'fully lost contour emits zero rings');

  // Closed circle where index 0 sits right in the middle of the shaded side (+x)
  // while the -x side faces the light and drops below minWidth: rotation into the
  // lost span must keep the visible arc as ONE unbroken sub-stroke, never split at index 0.
  const circle = Array.from({ length: 64 }, (_, i) => {
    const a = (i / 64) * Math.PI * 2;
    return [100 + 50 * Math.cos(a), 100 + 50 * Math.sin(a)];
  });
  const lightDir = [-1, 0]; // light on the -x side; for CCW circle in y-down, outward normal is [sin, -cos] or frame.normal
  const closedLit = litOutline(circle, (_u, frame) => {
    // Outward vector from circle centre: drop stroke where facing -x (cos(a) < -0.3).
    const ox = (frame.point[0] - 100) / 50;
    const facingLight = ox * lightDir[0];
    return facingLight > 0.3 ? 0.1 : 4 * (1 - Math.max(0, facingLight));
  }, { closed: true, minWidth: 0.4, taper: 0.15 });
  assert.strictEqual(closedLit.length, 1, 'closed contour crossing index 0 stays 1 unbroken sub-stroke');
  assert.ok(area(closedLit[0]) > 400);
  // Point [150, 100] (index 0) is covered, while [50, 100] (lost lit rim) is open.
  assert.notStrictEqual(winding([150, 100], closedLit), 0, 'index 0 on shaded side is covered seamlessly');
  assert.strictEqual(winding([50, 100], closedLit), 0, 'lit rim below minWidth is genuinely lost');

  // Closed loop with all widths > minWidth delegates to a single closed ring without artificial break.
  const whole = litOutline(circle, 4, { closed: true, minWidth: 0.5 });
  assert.strictEqual(whole.length, 1);
  assert.ok(Math.abs(area(whole[0]) - area(outline(circle, () => 4, { closed: true }))) < 1e-6);

  assert.throws(() => litOutline([[0, 0]], 3), /litOutline: needs two distinct points/);
  assert.throws(() => litOutline([[0, 0], [10, 0]], 3, { closed: true }), /litOutline: a closed outline needs three distinct points/);
  assert.throws(() => litOutline([[0, 0], [10, 0]], 3, { minWidth: -1 }), /RangeError: litOutline: minWidth/);
  assert.throws(() => litOutline([[0, 0], [10, 0]], 3, { taper: 0.8 }), /RangeError: litOutline: taper/);
  assert.throws(() => litOutline([[0, 0], [10, 0]], 3, { bogus: 1 }), /unknown option bogus/);
});
