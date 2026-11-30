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

const test = require('node:test');
const assert = require('node:assert');

const { bezier, spline, hobby } = require('../core/geom.js');
const { outline, broadNib, pointedNib, skeletal } = require('../core/path.js');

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
