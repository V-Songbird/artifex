'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { same } = require('./same.js');
const { sampleGrid, gradient, curl, warp, threshold, isolines, streamline, streamlines, evenStreamlines, hatchField, gabor } = require('../core/field.js');
const { rng, gradient2, fbm } = require('../core/rand.js');
const { lengthOf, closestPointOnSegment } = require('../core/geom.js');

const near = (a, b, epsilon = 1e-9) => assert.ok(Math.abs(a - b) < epsilon, `${a} differs from ${b}`);

test('sampleGrid covers every vertex in row order in the requested domain', () => {
  const visits = [];
  const grid = sampleGrid((x, y) => { visits.push([x, y]); return 2 * x - y; }, 2, 1, [-2, 3, 4, 5]);
  assert.ok(grid instanceof Float64Array);
  assert.deepEqual(visits, [[-2, 3], [1, 3], [4, 3], [-2, 5], [1, 5], [4, 5]]);
  assert.deepEqual([...grid], [-7, -1, 5, -9, -3, 3]);
  const endpoint = sampleGrid((x, y) => [x, y], 1, 1, [-1e16, -1e16, 1, 2]);
  assert.deepEqual(endpoint.at(-1), [1, 2], 'the stated upper bound is sampled even when addition loses it');
});

test('sampleGrid snapshots vector values without aliasing reused field storage', () => {
  const pair = [0, 0];
  const grid = sampleGrid((x, y) => { pair[0] = x; pair[1] = y; return pair; }, 1, 1);
  assert.deepEqual(grid, [[0, 0], [1, 0], [0, 1], [1, 1]]);
  pair[0] = 99;
  grid[0][1] = 88;
  assert.deepEqual(grid.slice(1), [[1, 0], [0, 1], [1, 1]]);
});

test('field vectors require both finite components even in sparse arrays', () => {
  for (const vector of [new Array(2), [, 1], [1, ,]]) {
    assert.throws(() => sampleGrid(() => vector, 1, 1), /finite \[x, y\] vector/);
    assert.throws(() => streamline(() => vector, [0, 0]), /finite \[x, y\] vector/);
    assert.throws(() => streamline(() => 0, vector, { steps: 0 }), /finite \[x, y\] vector/);
    assert.throws(() => warp(() => 0, () => vector)(0, 0), /finite \[x, y\] vector/);
  }
});

test('gradient recovers analytic derivatives with independent axes and coordinate units', () => {
  const derivative = gradient((x, y) => x * x + 3 * y * y + x * y, 0.025);
  for (const [x, y] of [[0, 0], [1, 2], [-3, 0.5], [7, -4]]) {
    const [dx, dy] = derivative(x, y);
    near(dx, 2 * x + y);
    near(dy, 6 * y + x);
  }
  assert.deepEqual(gradient(() => 7)(2, 3), [0, 0]);
});

test('curl is tangent to potential contours and has zero divergence', () => {
  const velocity = curl((x, y) => x * x + 3 * y * y + x * y, 0.01);
  for (const [x, y] of [[1, 2], [-3, 0.5], [7, -4]]) {
    const [vx, vy] = velocity(x, y);
    near(vx, 6 * y + x);
    near(vy, -(2 * x + y));
    near(vx * (2 * x + y) + vy * (6 * y + x), 0);
    const h = 0.1;
    const divergence = (velocity(x + h, y)[0] - velocity(x - h, y)[0]
      + velocity(x, y + h)[1] - velocity(x, y - h)[1]) / (2 * h);
    near(divergence, 0);
  }
});

test('gradient and curl compose with addressed gradient noise at lattice points', () => {
  const R = rng(41);
  const field = (x, y) => gradient2(R, x, y, 'potential');
  const grad = gradient(field);
  const flow = curl(field);
  for (const [x, y] of [[0, 0], [1, 2], [-3, 4]]) {
    const [dx, dy] = grad(x, y);
    near(Math.hypot(dx, dy), 0.5, 1e-6);
    assert.deepEqual(flow(x, y), [dy, -dx]);
  }
});

test('warp displaces the domain once and preserves scalar or vector results', () => {
  const calls = [];
  const displacement = (x, y) => { calls.push([x, y]); return [x + 1, y - 2]; };
  const warped = warp((x, y) => 3 * x - y, displacement, -2);
  assert.equal(warped(2, 5), -11);
  assert.deepEqual(calls, [[2, 5]]);
  assert.deepEqual(warp((x, y) => [y, x], () => [2, -3])(4, 8), [5, 6]);
  assert.equal(warp((x, y) => x + y, () => [8, 9], 0)(4, 8), 12);
});

test('threshold places equality on the high side without changing field coordinates', () => {
  const cut = threshold((x, y) => x - 2 * y, 3);
  assert.equal(cut(4.9, 1), 0);
  assert.equal(cut(5, 1), 1);
  assert.equal(cut(5.1, 1), 1);
  assert.equal(threshold((x) => x)(0.5), 1);
});

test('isolines interpolate a linear field and chain cell edges into one path per level', () => {
  const grid = sampleGrid((x) => x, 4, 3);
  const copy = grid.slice();
  const { segments, paths } = isolines(grid, 4, 3, [0.125, 0.625]);
  assert.equal(segments.length, 6);
  assert.equal(paths.length, 2);
  for (const [index, pts] of paths.entries()) {
    assert.equal(pts.length, 4);
    assert.ok(pts.every(([x]) => x === [0.5, 2.5][index]));
    assert.deepEqual(pts.map((p) => p[1]).sort((a, b) => a - b), [0, 1, 2, 3]);
    near(lengthOf(pts), 3);
  }
  assert.deepEqual(grid, copy);
});

test('isolines close an interior peak and leave flat fields empty', () => {
  const { segments, paths } = isolines([0, 0, 0, 0, 1, 0, 0, 0, 0], 2, 2, 0.5);
  assert.equal(segments.length, 4);
  assert.equal(paths.length, 1);
  assert.equal(paths[0].length, 5);
  assert.deepEqual(paths[0][0], paths[0].at(-1));
  assert.deepEqual(new Set(paths[0].map((p) => p.join(','))), new Set(['0.5,1', '1,0.5', '1.5,1', '1,1.5']));
  assert.deepEqual(isolines([1, 1, 1, 1], 1, 1, [0, 1, 2]), { segments: [], paths: [] });
  assert.deepEqual(isolines([0, 1, 0, 1], 1, 1, []), { segments: [], paths: [] });
});

test('isolines resolve both saddle orientations using the centre value', () => {
  const edges = (grid) => isolines(grid, 1, 1, 0).segments.map((segment) => segment.map(([x, y]) => {
    if (y === 0) return 'T';
    if (x === 1) return 'R';
    if (y === 1) return 'B';
    return 'L';
  }).join(''));
  assert.deepEqual(edges([-1, 3, 3, -1]), ['LT', 'BR']);
  assert.deepEqual(edges([-3, 1, 1, -3]), ['TR', 'LB']);
  assert.deepEqual(edges([3, -1, -1, 3]), ['TR', 'LB']);
  assert.deepEqual(edges([1, -3, -3, 1]), ['LT', 'BR']);
  assert.deepEqual(edges([-1, 1, 1, -1]), ['TR', 'LB'], 'a centre exactly on the level follows the low branch');
});

test('isolines retain finite endpoints when a level lands exactly on grid vertices', () => {
  const { paths } = isolines(sampleGrid((x, y) => x + y, 2, 2), 2, 2, 1);
  assert.ok(paths.length > 0);
  for (const point of paths.flat()) {
    assert.ok(point.every(Number.isFinite));
    near(point[0] + point[1], 2);
  }
});

test('streamlines follow a constant vector with fixed physical step and independent seeds', () => {
  const seeds = [[0, 0], [2, -1]];
  const paths = streamlines(() => [30, 40], seeds, { steps: 4, step: 2 });
  for (const [index, pts] of paths.entries()) {
    assert.equal(pts.length, 4);
    for (const [k, [x, y]] of pts.entries()) {
      near(x, seeds[index][0] + k * 1.2);
      near(y, seeds[index][1] + k * 1.6);
    }
    near(lengthOf(pts), 6);
  }
  paths[0][0][0] = 99;
  assert.deepEqual(seeds, [[0, 0], [2, -1]]);
  assert.deepEqual(paths[1][0], [2, -1]);
  assert.deepEqual(streamlines(() => [1, 0], []), []);
});

const flowSeeds = () => {
  const seeds = [];
  for (let j = 0; j <= 12; j++) for (let i = 0; i <= 12; i++) seeds.push([i * 0.5, j * 0.5]);
  return seeds;
};
const flowRand = rng(7);
const flow = curl((x, y) => gradient2(flowRand, x, y));
const flowOptions = { steps: 80, step: 0.05, bounds: [0, 0, 6, 6], separation: 0.3 };

test('streamlines with a separation keep every point at least that far from every earlier trace', () => {
  const paths = streamlines(flow, flowSeeds(), flowOptions);
  const kept = paths.filter((pts) => pts.length > 0);
  assert.ok(kept.length > 10 && kept.length < paths.length, `${kept.length} of ${paths.length} seeds start`);
  assert.ok(kept.some((pts) => pts.length < flowOptions.steps), 'some trace ends against an earlier one');
  const limit = flowOptions.separation ** 2 * (1 - 1e-12);
  for (let a = 0; a < kept.length; a++) {
    for (let b = a + 1; b < kept.length; b++) {
      for (const [x, y] of kept[a]) {
        for (const [u, v] of kept[b]) assert.ok((x - u) ** 2 + (y - v) ** 2 >= limit, `traces ${a} and ${b} meet near ${x}, ${y}`);
      }
    }
  }
  const [first, second] = streamlines(() => [1, 0], [[5, 0], [0, 0.5]], { steps: 10, separation: 1 });
  assert.equal(first.length, 10);
  assert.deepEqual(second, [[0, 0.5], [1, 0.5], [2, 0.5], [3, 0.5], [4, 0.5]], 'the later trace ends before the point that comes too close');
});

test('streamlines with a separation are deterministic and keep one entry per seed in seed order', () => {
  const seeds = flowSeeds();
  const once = streamlines(flow, seeds, flowOptions);
  assert.equal(once.length, seeds.length);
  assert.deepEqual(streamlines(flow, seeds, flowOptions), once);
  assert.deepEqual(once[0][0], seeds[0], 'the first seed always starts');
  for (const [index, pts] of once.entries()) if (pts.length) assert.deepEqual(pts[0], seeds[index]);
  assert.ok(once.some((pts) => pts.length === 0), 'a refused seed stays as an empty entry');
  const reversed = streamlines(flow, [...seeds].reverse(), flowOptions).reverse();
  assert.notDeepEqual(reversed, once, 'seed order decides which trace keeps a contested space');
});

test('streamlines with a separation stop at the seed cap and report refused seeds as empty entries', () => {
  let calls = 0;
  const field = () => { calls++; return [0, 1]; };
  const seeds = [[0, 0], [0, 0.1], [0.05, 3], [2, 0]];
  const paths = streamlines(field, seeds, { steps: 5, separation: 0.5 });
  assert.deepEqual(paths.map((pts) => pts.length), [5, 0, 0, 5], 'seeds on an earlier trace never start');
  assert.ok(calls <= seeds.length * (5 + 1), `${calls} field reads for ${seeds.length} seeds of 5 steps`);
  for (const pts of streamlines(flow, flowSeeds(), flowOptions)) assert.ok(pts.length <= flowOptions.steps);
  assert.throws(() => streamlines(field, seeds, { separation: 0 }), /separation must be positive and finite/);
  assert.throws(() => streamlines(field, seeds, { separation: Infinity }), /separation must be positive and finite/);
});

test('streamlines drop traces shorter than minLength and leave their space free', () => {
  const bounds = [0, -1, 4, 1];
  const seeds = [[3.5, 0], [0, 0.2], [1, 0.9]];
  const paths = streamlines(() => [1, 0], seeds, { steps: 10, bounds, minLength: 2 });
  assert.deepEqual(paths.map((pts) => pts.length), [0, 5, 4]);
  const spaced = streamlines(() => [1, 0], [[3.5, 0], [0, 0.2]], { steps: 10, bounds, minLength: 2, separation: 1 });
  assert.deepEqual(spaced.map((pts) => pts.length), [0, 5], 'a dropped trace does not block a later seed');
  assert.deepEqual(streamlines(() => [1, 0], [[0, 0]], { steps: 3, minLength: 2 }), [[[0, 0], [1, 0], [2, 0]]], 'a trace exactly minLength long is kept');
  assert.throws(() => streamlines(() => [1, 0], seeds, { minLength: -1 }), /minLength must be nonnegative and finite/);
});

test('evenStreamlines fills its bounds with lines walked both ways from their seeds, neighbours first', () => {
  const lines = evenStreamlines(() => [1, 0], [0, 0, 10, 4], { separation: 1 });
  assert.equal(lines.length, 4);
  for (const pts of lines) {
    const xs = pts.map((p) => p[0]);
    assert.ok(pts.every((p) => Math.abs(p[1] - pts[0][1]) < 1e-9), 'a line along a constant field is straight');
    assert.ok(Math.min(...xs) < 0.21 && Math.max(...xs) > 9.79, `a line runs to both ends, got ${Math.min(...xs)} to ${Math.max(...xs)}`);
    for (let k = 1; k < xs.length; k++) assert.ok(xs[k] > xs[k - 1], 'the two halves join into one run');
  }
  assert.deepEqual(lines.map((pts) => pts[0][1]), [1.5, 2.5, 0.5, 3.5], 'the middle first, then each side of a line laid');
  assert.deepEqual(evenStreamlines(() => Math.PI, [0, 0, 10, 4], { separation: 1 }).length, 4, 'an angle walks both ways too');
  assert.deepEqual(evenStreamlines(() => [1, 0], [0, 0, 10, 4], { separation: 1, seeds: [] }), []);
  assert.deepEqual(evenStreamlines(() => [0, 0], [0, 0, 10, 4], { separation: 1 }), [], 'a still field lays nothing');
  const one = evenStreamlines(() => [1, 0], [0, 0, 10, 4], { separation: 1, seeds: [[20, 20], [5, 3.9]] });
  assert.deepEqual(one.map((pts) => Math.round(pts[0][1] * 10) / 10), [3.9, 2.9, 1.9, 0.9], 'a seed outside is passed over and one inside spreads to the rest');
});

test('evenStreamlines keeps lines gap apart, covers the bounds and is deterministic', () => {
  const bounds = [0, 0, 6, 6], separation = 0.3;
  const lines = evenStreamlines(flow, bounds, { separation });
  same(evenStreamlines(flow, bounds, { separation }), lines, 'one flow makes one set of lines');
  const limit = (separation / 2) ** 2 * (1 - 1e-12);
  let close = 0;
  for (let a = 0; a < lines.length; a++) {
    for (let b = a + 1; b < lines.length; b++) {
      for (const [x, y] of lines[a]) for (const [u, v] of lines[b]) if ((x - u) ** 2 + (y - v) ** 2 < limit) close++;
    }
  }
  assert.equal(close, 0, 'pairs of points on two lines nearer than gap');
  const points = lines.flat();
  let bare = 0;
  for (let j = 0; j < 20; j++) {
    for (let i = 0; i < 20; i++) {
      const x = (i + 0.5) * 0.3, y = (j + 0.5) * 0.3;
      if (!points.some(([u, v]) => (x - u) ** 2 + (y - v) ** 2 <= separation ** 2)) bare++;
    }
  }
  assert.equal(bare, 0, 'lattice points with no line within separation');
  const oneWay = streamlines(flow, flowSeeds(), { ...flowOptions, steps: 1000 }).filter((pts) => pts.length > 1);
  const mean = (list) => list.reduce((sum, pts) => sum + lengthOf(pts), 0) / list.length;
  assert.ok(mean(lines) > mean(oneWay) * 1.3,`lines run longer than one-way traces: ${mean(lines)} against ${mean(oneWay)}`);
  const long = evenStreamlines(flow, bounds, { separation, minLength: 1 });
  assert.ok(long.length < lines.length && long.every((pts) => lengthOf(pts) >= 1), 'minLength drops the short ones');
});

test('evenStreamlines ends a ring where it meets itself and walks an orientation with axial', () => {
  const rings = evenStreamlines((x, y) => [-y, x], [-2, -2, 2, 2], { separation: 0.4, step: 0.02 });
  assert.ok(rings.length >= 3, `${rings.length} rings`);
  for (const pts of rings) {
    const radius = Math.max(...pts.map(([x, y]) => Math.hypot(x, y)));
    assert.ok(lengthOf(pts) < 2 * Math.PI * radius * 1.02, `a ring of radius ${radius} is ${lengthOf(pts)} long, more than once round`);
  }
  // A line named by a vector at one point and its opposite at the next.
  const grain = (x) => (Math.floor(x * 3) % 2 === 0 ? [1, 0.25] : [-1, -0.25]);
  const along = evenStreamlines(grain, [0, 0, 8, 4], { separation: 0.5, axial: true });
  const plain = evenStreamlines(grain, [0, 0, 8, 4], { separation: 0.5 });
  const widest = (list) => Math.max(...list.map((pts) => Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]))));
  assert.ok(widest(along) > 7.5, `an axial line crosses the bounds, got ${widest(along)}`);
  assert.ok(widest(plain) < 1, `a plain walk turns back at each flip, got ${widest(plain)}`);
});

test('evenStreamlines refuses a spacing it cannot keep', () => {
  const field = () => [1, 0], bounds = [0, 0, 4, 4];
  assert.throws(() => evenStreamlines(field, bounds), /evenStreamlines: separation must be positive and finite/);
  assert.throws(() => evenStreamlines(field, bounds, { separation: 1, gap: 2 }), /evenStreamlines: gap must be positive and at most separation/);
  assert.throws(() => evenStreamlines(field, bounds, { separation: 1, step: 0.8 }), /evenStreamlines: step must be positive and at most gap/);
  assert.throws(() => evenStreamlines(field, bounds, { separation: 1, minLength: -1 }), /evenStreamlines: minLength must be nonnegative and finite/);
  assert.throws(() => evenStreamlines(field, bounds, { separation: 1, seeds: 4 }), /evenStreamlines: seeds must be a list of \[x, y\] points/);
  assert.throws(() => evenStreamlines(field, bounds, { separation: 1, seeds: [[0, NaN]] }), /expected a finite \[x, y\] vector/);
  assert.throws(() => evenStreamlines(field, bounds, { separation: 1e-4 }), /evenStreamlines: bounds hold 40000 x 40000 cells of separation, over the 4194304 one call may lay/);
  assert.throws(() => evenStreamlines(field, [0, 0, 0, 1], { separation: 1 }), /bounds must be finite/);
});

test('evenStreamlines keeps off the lines it is told to avoid and fills between them', () => {
  const east = () => [1, 0], bounds = [0, 0, 10, 8];
  const laid = evenStreamlines(east, bounds, { separation: 2 });
  const between = evenStreamlines(east, bounds, { separation: 1, avoid: laid });
  assert.ok(between.length > 0, 'it lays lines of its own');
  const ys = [...laid, ...between].map((pts) => pts[0][1]).sort((p, q) => p - q);
  ys.slice(1).forEach((y, i) => near(y - ys[i], 1));
  assert.throws(() => evenStreamlines(east, bounds, { separation: 1, avoid: 4 }), /evenStreamlines: avoid must be a list of polylines/);
  assert.throws(() => evenStreamlines(east, bounds, { separation: 1, avoid: [[[0, NaN]]] }), /expected a finite \[x, y\] vector/);
});

const sheet = [[0, 0], [200, 0], [200, 200], [0, 200]];
const inkOf = (lines) => lines.reduce((sum, pts) => sum + lengthOf(pts), 0);
// The gaps between level lines, read where they cross one upright.
const gapsAcross = (lines) => {
  const ys = lines.filter((pts) => pts.some((p) => p[0] < 100) && pts.some((p) => p[0] > 100)).map((pts) => pts[0][1]).sort((p, q) => p - q);
  return [...new Set(ys.slice(1).map((y, i) => Math.round((y - ys[i]) * 1000) / 1000))];
};

test('HATCHFIELD DOUBLES THE SPACING as the light rises past each step, then leaves the paper bare', () => {
  const at = (light) => hatchField(sheet, () => light, 0, { spacing: 4 });
  // The darkness each set of lines needs, as a light.
  const steps = [[1 / 4, 4, 8], [5 / 8, 8, 16], [13 / 16, 16, 32]];
  for (const [light, darker, lighter] of steps) {
    assert.deepEqual(gapsAcross(at(light - 1e-6)), [darker], `just under light ${light}`);
    assert.deepEqual(gapsAcross(at(light + 1e-6)), [lighter], `just over light ${light}`);
  }
  assert.ok(at(15 / 16 - 1e-6).length > 0);
  assert.deepEqual(at(15 / 16 + 1e-6), []);
  assert.deepEqual(gapsAcross(at(-3)), [4], 'light below 0 is full dark');
  assert.deepEqual(at(3), []);
  assert.ok(at(0).every((pts) => pts.length === 2), 'a straight line is its two ends');
  // Length times spacing is the area one set of lines covers.
  for (const [light, share] of [[0, 1], [0.5, 1 / 2], [0.75, 1 / 4], [0.875, 1 / 8]]) {
    const covered = inkOf(at(light)) * 4 / 40000;
    assert.ok(Math.abs(covered - share) < share * 0.15, `light ${light}: ink covers ${covered.toFixed(3)}`);
  }
});

test('hatchField curves with its angle field and lays more ink where the tone is darker', () => {
  const around = (x, y) => Math.atan2(y - 100, x - 100) + Math.PI / 2;
  const ink = [0, 0.5, 0.75, 0.875].map((light) => inkOf(hatchField(sheet, () => light, around)));
  ink.slice(1).forEach((v, i) => assert.ok(v < ink[i] * 0.65, `${ink.map(Math.round)}`));
  let off = 0, steps = 0;
  for (const pts of hatchField(sheet, () => 0, around)) {
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      if (Math.hypot(mx - 100, my - 100) < 20) continue;
      steps++;
      if (Math.abs(Math.cos(Math.atan2(by - ay, bx - ax) - around(mx, my))) < 0.98) off++;
    }
  }
  assert.ok(steps > 100 && off === 0, `${off} of ${steps} segments run off the field`);
});

test('hatchField reads a vector, an angle and its reverse as the same way, and [0, 0] as no line', () => {
  const dark = () => 0;
  const ink = inkOf(hatchField(sheet, dark, 0.7));
  for (const way of [0.7 + Math.PI, () => 0.7, () => [Math.cos(0.7), Math.sin(0.7)], (x) => (Math.floor(x / 7) % 2 ? [Math.cos(0.7), Math.sin(0.7)] : [-Math.cos(0.7), -Math.sin(0.7)])]) {
    assert.ok(Math.abs(inkOf(hatchField(sheet, dark, way)) - ink) < ink * 0.03);
  }
  assert.deepEqual(hatchField(sheet, dark, () => [0, 0]), []);
});

test('hatchField stays inside its region, holes and all, and drops the short runs', () => {
  const hole = [[60, 60], [140, 60], [140, 140], [60, 140]];
  const lines = hatchField([sheet, hole], () => 0, 0.4);
  const within = (x, y, grow) => x >= -grow && x <= 200 + grow && y >= -grow && y <= 200 + grow;
  const inHole = (x, y, shrink) => x > 60 + shrink && x < 140 - shrink && y > 60 + shrink && y < 140 - shrink;
  let outside = 0;
  for (const pts of lines) {
    for (let i = 1; i < pts.length; i++) {
      for (let t = 0; t <= 20; t++) {
        const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t / 20, y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t / 20;
        if (!within(x, y, 0.01) || inHole(x, y, 0.2)) outside++;
      }
    }
  }
  assert.equal(outside, 0, 'points outside the region');
  const covered = inkOf(lines) * 4 / (40000 - 6400);
  assert.ok(covered > 0.9 && covered < 1.1, `ink covers ${covered.toFixed(3)} of the region`);
  const long = hatchField(sheet, () => 0, 0.4, { minLength: 60 });
  assert.ok(long.length && long.length < hatchField(sheet, () => 0, 0.4).length && long.every((pts) => lengthOf(pts) >= 60));
});

test('under a changing tone each hatch line stays where it was and only its ends move', () => {
  const around = (x, y) => Math.atan2(y - 250, x - 40) + Math.PI / 2;
  const full = hatchField(sheet, () => 0, around);
  const onALine = (p) => full.some((pts) => pts.some((b, i) => i > 0 && closestPointOnSegment(p, pts[i - 1], b).distance < 0.25));
  for (const tone of [(x) => x / 200, (x, y) => Math.hypot(x - 90, y - 120) / 150]) {
    const lit = hatchField(sheet, tone, around);
    assert.ok(lit.length > 10 && inkOf(lit) < inkOf(full) * 0.8);
    const moved = lit.flat().filter((p) => !onALine(p)).length;
    assert.equal(moved, 0, 'points off every line of the full-dark drawing');
  }
});

test('hatchField reads a tone map on its rectangle as the light between its cells', () => {
  const map = { w: 2, h: 1, data: Float64Array.of(0, 1) };
  const mapped = hatchField(sheet, map, 0, { rect: [0, 0, 200, 200] });
  const given = hatchField(sheet, (x) => Math.min(1, Math.max(0, (x - 50) / 100)), 0);
  assert.equal(mapped.length, given.length);
  near(inkOf(mapped), inkOf(given), 0.01);
  assert.ok(Math.max(...mapped.flat().map((p) => p[0])) < 144.2, 'bare where the map is light');
  assert.ok(Math.abs(inkOf(hatchField(sheet, map, 0, { rect: [100, 0, 200, 200] })) - inkOf(mapped)) > 1000, 'the rectangle places the map');
});

test('hatchField refuses what it cannot draw', () => {
  const dark = () => 0, map = { w: 2, h: 1, data: Float64Array.of(0, 1) };
  for (const region of [undefined, [[0, 0], [1, 1]], [[0, 0], [1, NaN], [2, 2]], []]) {
    assert.throws(() => hatchField(region, dark, 0), /hatchField: region must be a ring of three or more finite \[x, y\] points/);
  }
  assert.throws(() => hatchField(sheet, map, 0), /hatchField: a tone map needs opt\.rect/);
  assert.throws(() => hatchField(sheet, map, 0, { rect: [0, 0, 0, 5] }), /hatchField: a tone map needs opt\.rect/);
  for (const tone of [0.5, { w: 2, h: 2, data: new Float64Array(3) }]) assert.throws(() => hatchField(sheet, tone, 0), /hatchField: toneField must be a function \(x, y\) or a map/);
  assert.throws(() => hatchField(sheet, () => NaN, 0), /hatchField: toneField must give a finite number, got NaN at/);
  assert.throws(() => hatchField(sheet, dark, 'north'), /hatchField: angleField must be an angle in radians or a function \(x, y\), got north/);
  assert.throws(() => hatchField(sheet, dark, 0, { spacing: 0 }), /hatchField: spacing must be a finite number above 0, got 0/);
  assert.throws(() => hatchField(sheet, dark, 0, { minLength: -1 }), /hatchField: minLength must be a finite number, 0 or more, got -1/);
  const unread = () => assert.fail('an oversized box is refused before the tone or the field is read');
  assert.throws(() => hatchField([[0, 0], [2500, 0], [2500, 2500], [0, 2500]], unread, unread, { spacing: 1 }),
    /hatchField: the region's box holds 2502 x 2502 cells of spacing, over the 4194304 one call may lay; give a larger spacing/);
});

test('streamline steering takes the short turn across both sides of pi', () => {
  for (const sign of [-1, 1]) {
    const target = sign * (-Math.PI + 0.2);
    const heading = sign * (Math.PI - 0.2);
    const pts = streamline(() => target, [0, 0], { steps: 3, step: 2, turn: 0.5, heading });
    near(pts[1][0], -2);
    near(pts[1][1], 0);
    near(pts[2][0] - pts[1][0], -2 * Math.cos(0.1));
    near(pts[2][1] - pts[1][1], -sign * 2 * Math.sin(0.1));
  }
  assert.deepEqual(streamline(() => Math.PI / 2, [0, 0], { steps: 3, heading: 0, turn: 0 }), [[0, 0], [1, 0], [2, 0]]);
});

test('streamline records bounded starts and stops before an outside point or zero vector', () => {
  const bounds = [0, 0, 2, 2];
  assert.deepEqual(streamline(() => 0, [0, 1], { steps: 10, step: 1, bounds }), [[0, 1], [1, 1], [2, 1]]);
  assert.deepEqual(streamline(() => 0, [-1, 1], { bounds }), []);
  assert.deepEqual(streamline(() => 0, [0, 0], { steps: 0 }), []);
  assert.deepEqual(streamline(() => 0, [0, 0], { steps: 1 }), [[0, 0]]);
  assert.deepEqual(streamline(() => [0, 0], [2, 3]), [[2, 3]]);
  assert.deepEqual(streamline((x) => x >= 2 ? [0, 0] : [1, 0], [0, 0]), [[0, 0], [1, 0], [2, 0]]);
});

test('streamline converges to a circular flow as the step is refined', () => {
  const radialError = (step) => {
    const pts = streamline((x, y) => [-y, x], [1, 0], { step, steps: Math.round(1 / step) + 1 });
    const [x, y] = pts.at(-1);
    return Math.hypot(x - Math.cos(1), y - Math.sin(1));
  };
  assert.ok(radialError(0.01) < radialError(0.04) / 3, 'fixed-step direction integration converges on the unit circle');
});

test('field primitives refuse invalid dimensions, samples and unbounded walks', () => {
  for (const cols of [0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => sampleGrid(() => 0, cols, 1), /grid/);
  }
  for (const bounds of [[0, 0, 0, 1], [1, 0, 0, 1], [0, 0, Infinity, 1], [-1e308, 0, 1e308, 1]]) {
    assert.throws(() => sampleGrid(() => 0, 1, 1, bounds), /bounds/);
    assert.throws(() => streamline(() => 0, [0, 0], { bounds }), /bounds/);
  }
  assert.throws(() => sampleGrid((x) => x === 0 ? 0 : [1, 2], 1, 1), /scalar/);
  assert.throws(() => sampleGrid(() => [1, Infinity], 1, 1), /vector/);
  assert.throws(() => isolines([0, 1], 1, 1, 0.5), /sample count/);
  assert.throws(() => isolines([0, NaN, 0, 1], 1, 1, 0.5), /scalar/);
  assert.throws(() => isolines([0, 1, 0, 1], 1, 1, Infinity), /scalar/);
  for (const epsilon of [0, -1, Infinity, NaN, 1e308, '0.1']) assert.throws(() => gradient(() => 0, epsilon), /epsilon/);
  assert.throws(() => gradient((x) => x)(1e20, 0), /representable/);
  assert.throws(() => gradient(() => NaN)(0, 0), /scalar/);
  assert.throws(() => warp(() => 0, () => [1, NaN])(0, 0), /vector/);
  assert.throws(() => threshold(() => Infinity)(0, 0), /scalar/);
  for (const steps of [-1, 0.5, Infinity, NaN, 2 ** 53]) assert.throws(() => streamline(() => 0, [0, 0], { steps }), /steps/);
  for (const step of [0, -1, Infinity, NaN]) assert.throws(() => streamline(() => 0, [0, 0], { step }), /step/);
  for (const turn of [-0.1, 1.1, NaN]) assert.throws(() => streamline(() => 0, [0, 0], { turn }), /turn/);
  assert.throws(() => streamline(() => [1, NaN], [0, 0]), /vector/);
  assert.throws(() => streamline(() => Infinity, [0, 0]), /scalar/);
});

test('gabor is deterministic, cache-order independent, axial-invariant and independent across names', () => {
  const opt = { frequency: 2.5, bandwidth: 1, orientation: 0.37, anisotropy: 0.85, octaves: 2, name: 'weave' };
  const f1 = gabor(rng(91), opt);
  const coords = [];
  for (let j = 0; j < 24; j++) for (let i = 0; i < 24; i++) coords.push([i * 0.17 - 1.3, j * 0.19 - 0.9]);
  const forward = coords.map(([x, y]) => f1(x, y));

  // Evict every toroidal cache slot with distant cells, then query in reverse order.
  for (let m = 0; m < 1200; m++) f1(m * 13.7 + 500, m * 9.3 - 400);
  const backward = [...coords].reverse().map(([x, y]) => f1(x, y)).reverse();
  const fresh = coords.map(([x, y]) => gabor(rng(91), opt)(x, y));
  let cacheDiff = 0, freshDiff = 0;
  for (let k = 0; k < coords.length; k++) {
    if (backward[k] !== forward[k]) cacheDiff++;
    if (fresh[k] !== forward[k]) freshDiff++;
  }
  assert.equal(cacheDiff, 0, 'cache eviction or reverse traversal never alters a bit');
  assert.equal(freshDiff, 0, 'fresh field instance matches cached evaluation bit for bit');

  // Large safe-integer cell indices use full high/low word hashing deterministically.
  near(f1(1e9 + 0.25, -1e9 + 0.5), gabor(rng(91), opt)(1e9 + 0.25, -1e9 + 0.5), 1e-15);

  // Even cosine carrier makes orientation pi-periodic, so sign flips in axial fields leave no seam.
  const angleA = gabor(rng(12), { frequency: 2, orientation: 0.6 });
  const angleB = gabor(rng(12), { frequency: 2, orientation: 0.6 + Math.PI });
  const vecA = gabor(rng(12), { frequency: 2, orientation: [3, 4] });
  const vecFlip = gabor(rng(12), { frequency: 2, orientation: (x) => (x < 0 ? [-3, -4] : [3, 4]) });
  const zeroVecField = gabor(rng(12), { frequency: 2, orientation: [0, 0], anisotropy: 1 });
  const isoField = gabor(rng(12), { frequency: 2, orientation: 0, anisotropy: 0 });
  for (const [x, y] of [[-0.7, 0.3], [0, 0], [0.4, -1.1], [2.3, 1.7]]) {
    near(angleA(x, y), angleB(x, y), 1e-14);
    assert.equal(vecA(x, y), vecFlip(x, y));
    assert.equal(zeroVecField(x, y), isoField(x, y));
  }

  // Independent names and seeds remain uncorrelated. A 48 x 48 grid over about 25 x 28 units spans
  // hundreds of cells: on the earlier 24 x 24 grid of a few dozen cells, 87 of 200 seeds broke 0.12 by chance.
  const gA = gabor(rng(5), { frequency: 2, name: 'warp' });
  const gB = gabor(rng(5), { frequency: 2, name: 'weft' });
  const gC = gabor(rng(6), { frequency: 2, name: 'warp' });
  const wide = [];
  for (let j = 0; j < 48; j++) for (let i = 0; i < 48; i++) wide.push([i * 0.53 - 12, j * 0.59 - 14]);
  let ab = 0, ac = 0, aa = 0, bb = 0, cc = 0;
  for (const [x, y] of wide) {
    const a = gA(x, y), b = gB(x, y), c = gC(x, y);
    ab += a * b; ac += a * c; aa += a * a; bb += b * b; cc += c * c;
  }
  assert.ok(Math.abs(ab / Math.sqrt(aa * bb)) < 0.12, 'distinct names at one seed are uncorrelated');
  assert.ok(Math.abs(ac / Math.sqrt(aa * cc)) < 0.12, 'distinct seeds at one name are uncorrelated');
});

test('gabor steers directional and multi-scale surface energy against isotropic fbm control', () => {
  const R = rng(42);
  const measure = (field, orientAt, n = 96, span = 6) => {
    const grad = gradient(field, 1e-4);
    let ePerp = 0, ePara = 0, sum = 0, sum2 = 0, g2 = 0;
    const count = (n + 1) * (n + 1);
    for (let j = 0; j <= n; j++) {
      const y = (j / n) * span;
      for (let i = 0; i <= n; i++) {
        const x = (i / n) * span;
        const v = field(x, y);
        sum += v; sum2 += v * v;
        const [gx, gy] = grad(x, y);
        g2 += gx * gx + gy * gy;
        const th = orientAt(x, y);
        const tx = Math.cos(th), ty = Math.sin(th);
        const gp = -gx * ty + gy * tx, gt = gx * tx + gy * ty;
        ePerp += gp * gp; ePara += gt * gt;
      }
    }
    const mean = sum / count;
    return { ratio: ePerp / ePara, mean, std: Math.sqrt(sum2 / count - mean * mean), gradRms: Math.sqrt(g2 / count) };
  };

  const fbmCtrl = (x, y) => fbm(R, x * 2, y * 2, 3, 'ctrl');
  for (const angle of [0, Math.PI / 6, Math.PI / 2]) {
    const ctrl = measure(fbmCtrl, () => angle);
    assert.ok(ctrl.ratio > 0.75 && ctrl.ratio < 1.35, `isotropic fbm stays unoriented (${ctrl.ratio})`);
    const dir3 = measure(gabor(R, { frequency: 2, bandwidth: 1, orientation: angle, anisotropy: 1, octaves: 3 }), () => angle);
    assert.ok(dir3.ratio > 12, `directional multi-scale gabor concentrates transverse energy (${dir3.ratio})`);
    assert.ok(Math.abs(dir3.mean) < 0.04 && dir3.std > 0.25 && dir3.std < 0.42, `zero mean and ~1/3 std (${dir3.mean}, ${dir3.std})`);
  }

  const curved = (x, y) => 0.7 * Math.sin(0.6 * x) + 0.4 * Math.cos(0.5 * y);
  const curvedRes = measure(gabor(R, { frequency: 2, bandwidth: 1, orientation: curved, anisotropy: 1, octaves: 3 }), curved);
  assert.ok(curvedRes.ratio > 12, `curved orientation field steers streaks locally (${curvedRes.ratio})`);

  const r0 = measure(gabor(R, { frequency: 2, orientation: 0.5, anisotropy: 0 }), () => 0.5);
  const rHalf = measure(gabor(R, { frequency: 2, orientation: 0.5, anisotropy: 0.5 }), () => 0.5);
  const r1 = measure(gabor(R, { frequency: 2, orientation: 0.5, anisotropy: 1 }), () => 0.5);
  assert.ok(r0.ratio > 0.75 && r0.ratio < 1.35, `anisotropy 0 is isotropic (${r0.ratio})`);
  assert.ok(r0.ratio < rHalf.ratio && rHalf.ratio < r1.ratio, 'anisotropy increases directional concentration monotonically');

  // Spatially varying anisotropy field transitions from isotropic to aligned (equal x/y scale preserves isotropy).
  const splitAniso = gabor(R, { frequency: 2, orientation: 0, anisotropy: (x) => (x < 3 ? 0 : 1) });
  // Averaged over four strips down the field: one 2.4-unit square holds too few cells to read isotropy reliably.
  const leftIso = { ratio: 0 }, rightDir = { ratio: 0 };
  for (let k = 0; k < 4; k++) {
    leftIso.ratio += measure((x, y) => splitAniso(x * 0.4, y * 0.4 + 3 * k), () => 0, 64, 6).ratio / 4;
    rightDir.ratio += measure((x, y) => splitAniso(3.5 + x * 0.4, y * 0.4 + 3 * k), () => 0, 64, 6).ratio / 4;
  }
  assert.ok(leftIso.ratio < 1.5 && rightDir.ratio > 12, `spatial anisotropy steers local alignment (${leftIso.ratio} vs ${rightDir.ratio})`);

  // Multi-scale octaves raise fine-detail gradient RMS about 1.5x. One seed's ratio runs from 1.31 to 1.65
  // (twelve seeds measured, mean 1.50), so the claim is read over six seeds, not off one lucky draw.
  const ratios = [42, 1, 2, 3, 5, 8].map((seed) => {
    const S = rng(seed);
    const oct1 = measure(gabor(S, { frequency: 2, orientation: 0, octaves: 1 }), () => 0);
    const oct3 = measure(gabor(S, { frequency: 2, orientation: 0, octaves: 3 }), () => 0);
    return oct3.gradRms / oct1.gradRms;
  });
  const meanRatio = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  assert.ok(Math.min(...ratios) > 1.2, `3-octave gabor adds fine detail at every seed (${ratios.join(', ')})`);
  assert.ok(meanRatio > 1.4 && meanRatio < 1.65, `3-octave gabor raises gradient RMS about 1.5x on average (${meanRatio})`);
});

test('gabor controls spatial frequency and bandwidth and crosses cell boundaries smoothly', () => {
  const R = rng(17);
  const gLow = gabor(R, { frequency: 1.5, bandwidth: 1, orientation: 0 });
  const gHigh = gabor(R, { frequency: 3.0, bandwidth: 1, orientation: 0 });
  const dLow = gradient(gLow, 1e-4), dHigh = gradient(gHigh, 1e-4);
  let rmsLow = 0, rmsHigh = 0;
  for (let j = 0; j < 48; j++) {
    for (let i = 0; i < 48; i++) {
      const x = i * 0.12, y = j * 0.12;
      const [lx, ly] = dLow(x, y), [hx, hy] = dHigh(x, y);
      rmsLow += lx * lx + ly * ly;
      rmsHigh += hx * hx + hy * hy;
    }
  }
  const freqRatio = Math.sqrt(rmsHigh / rmsLow);
  assert.ok(freqRatio > 1.75 && freqRatio < 2.25, `doubling frequency doubles gradient scale (${freqRatio})`);

  // Narrower octave bandwidth yields stronger 1-wavelength periodicity along the wavevector normal (+y for orientation 0).
  const autocorrOneWave = (bw) => {
    const f = gabor(R, { frequency: 2, bandwidth: bw, orientation: 0, anisotropy: 1 });
    let num = 0, denA = 0, denB = 0;
    for (let j = 0; j < 60; j++) {
      for (let i = 0; i < 60; i++) {
        const x = i * 0.1, y = j * 0.1;
        const a = f(x, y), b = f(x, y + 0.5); // 1 wavelength = 1 / 2 = 0.5
        num += a * b; denA += a * a; denB += b * b;
      }
    }
    return num / Math.sqrt(denA * denB);
  };
  const corrNarrow = autocorrOneWave(0.4);
  const corrWide = autocorrOneWave(2.2);
  assert.ok(corrNarrow > corrWide + 0.35, `narrow bandwidth sustains multi-cycle coherence (${corrNarrow} vs ${corrWide})`);

  // C1 continuity across Poisson cell boundaries and composition with curl / isolines.
  const gCont = gabor(R, { frequency: 2, bandwidth: 1, orientation: (x, y) => [1, 0.3 * Math.sin(y)] });
  const gradCont = gradient(gCont, 1e-5);
  let maxStep = 0, maxSlopeJump = 0;
  let prevV = gCont(0, 0.37), prevG = gradCont(0, 0.37);
  for (let k = 1; k <= 600; k++) {
    const x = k * 0.005, y = 0.37 + k * 0.003;
    const v = gCont(x, y), g = gradCont(x, y);
    maxStep = Math.max(maxStep, Math.abs(v - prevV));
    maxSlopeJump = Math.max(maxSlopeJump, Math.hypot(g[0] - prevG[0], g[1] - prevG[1]));
    prevV = v; prevG = g;
  }
  assert.ok(maxStep < 0.12, `smooth value step across cell edges (${maxStep})`);
  assert.ok(maxSlopeJump < 1.2, `no gradient spike across cell or kernel support edges (${maxSlopeJump})`);

  const samples = sampleGrid(gCont, 24, 24, [0, 0, 2, 2]);
  const { paths } = isolines(samples, 24, 24, 0);
  assert.ok(paths.length > 0 && curl(gCont)(0.5, 0.5).every(Number.isFinite));
});

test('gabor gives every cell round the origin its own impulses, and mirrored cells do not correlate', () => {
  // Cell side r as gabor computes it at bandwidth 1, so (i + 0.5) * r lands in cell i.
  const aOverF = Math.sqrt(Math.PI / Math.LN2) * (2 - 1) / (2 + 1), r = 1 / (1 * aOverF);
  const R = rng(1), counts = new Set();
  const spy = (entity, property, index) => { if (property === 'n') counts.add(index); return R(entity, property, index); };
  const g = gabor(spy, { frequency: 1 });
  const N = 20;
  for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) g((i + 0.5) * r, (j + 0.5) * r);
  // The 3 x 3 reads reach one cell past the swept block on every side.
  assert.equal(counts.size, (2 * N + 3) ** 2, 'one distinct cell address per cell, (i, j) and (-i, -j) included');

  // Same in-cell offset in odd cells (i, j) and (-i, -j): a separable hash correlated these at about 0.61.
  const f = gabor(rng(1), { frequency: 1 });
  let ab = 0, aa = 0, bb = 0;
  for (let i = -41; i <= 41; i += 2) {
    for (let j = -41; j <= 41; j += 2) {
      for (let s = 0; s < 4; s++) {
        const ox = (s * 0.37 + 0.1) % 1, oy = (s * 0.61 + 0.2) % 1;
        const a = f((i + ox) * r, (j + oy) * r), b = f((-i + ox) * r, (-j + oy) * r);
        ab += a * b; aa += a * a; bb += b * b;
      }
    }
  }
  const corr = ab / Math.sqrt(aa * bb);
  assert.ok(Math.abs(corr) < 0.1, `cells mirrored through the origin are uncorrelated (${corr})`);
});

test('gabor refuses invalid sources, options and non-finite or overflowing coordinates', () => {
  const R = rng(3);
  assert.throws(() => gabor(null), /addressed random source/);
  for (const badOpt of [null, [], 'opt', 4]) assert.throws(() => gabor(R, badOpt), /options must be an object/);
  for (const frequency of [0, -1, NaN, Infinity]) assert.throws(() => gabor(R, { frequency }), /frequency/);
  for (const bandwidth of [0, -0.5, 8.1, NaN, Infinity]) assert.throws(() => gabor(R, { bandwidth }), /bandwidth/);
  for (const impulses of [0, 0.5, 129, NaN, Infinity]) assert.throws(() => gabor(R, { impulses }), /impulses/);
  for (const octaves of [0, 1.5, 13, NaN]) assert.throws(() => gabor(R, { octaves }), /octaves/);
  for (const lacunarity of [1, 0.5, NaN, Infinity]) assert.throws(() => gabor(R, { lacunarity }), /lacunarity/);
  for (const gain of [0, -0.2, 1.1, NaN]) assert.throws(() => gabor(R, { gain }), /gain/);
  assert.throws(() => gabor(R, { name: 7 }), /name must be a string/);
  for (const orientation of ['up', {}, [1], [1, NaN]]) assert.throws(() => gabor(R, { orientation }), /orientation|vector|scalar/);
  for (const anisotropy of [-0.1, 1.1, NaN, '1']) assert.throws(() => gabor(R, { anisotropy }), /anisotropy/);
  assert.throws(() => gabor(R, { frequency: 1e307, octaves: 3, lacunarity: 4 }), /overflowed|radius/);

  const f = gabor(R);
  assert.throws(() => f(NaN, 0), /scalar/);
  assert.throws(() => f(0, Infinity), /scalar/);
  assert.throws(() => f(1e20, 0), /safe cell index/);
  assert.throws(() => gabor(R, { orientation: () => NaN })(0, 0), /scalar/);
  assert.throws(() => gabor(R, { orientation: () => [1, Infinity] })(0, 0), /vector/);
  assert.throws(() => gabor(R, { anisotropy: () => 1.5 })(0, 0), /anisotropy/);
});
