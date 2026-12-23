// A surface built as maps (core/maps.js): generators, filters, the maps
// derived from a height, and the image a map becomes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { same } = require('./same.js');
const { fill, noise, cells, warp, levels, steps, blur, guidedFilter, slopeBlur, combine, shade, relief, inflateOutline, shadeNormal, distance, summedArea, coc, variableBlur, toImage, over, inpaintMask } = require('../core/maps.js');
const { rng } = require('../core/rand.js');
const { toLinear, toSRGB } = require('../core/colour.js');

const near = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);
const range = (m) => [Math.min(...m.data), Math.max(...m.data)];
const mean = (m) => m.data.reduce((s, v) => s + v, 0) / m.data.length;

test('fill holds a number or a function of the column and row, and refuses a size it cannot hold', () => {
  assert.deepEqual([...fill(3, 2, 0.5).data], [0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual([...fill(3, 2, (x, y) => x + 10 * y).data], [0, 1, 2, 10, 11, 12]);
  assert.throws(() => fill(0, 4), /fill: w and h must be whole numbers of cells, 1 or more, with at most 16777216 cells in all, got 0 x 4/);
  assert.throws(() => fill(5000, 5000), /fill: w and h must be whole numbers/);
  assert.throws(() => fill(2, 2, 'red'), /fill: value must be a finite number, got red/);
});

test('noise stays in [0, 1), follows its seed and name, and is a window on one field', () => {
  const R = rng(3), a = noise(R, 96, 64, { scale: 16, octaves: 4 });
  const [lo, hi] = range(a);
  assert.ok(lo >= 0 && hi < 1 && hi - lo > 0.35, `range ${lo} to ${hi}`);
  assert.ok(Math.abs(mean(a) - 0.5) < 0.05, `it lies about 0.5, mean ${mean(a)}`);
  same(noise(rng(3), 96, 64, { scale: 16, octaves: 4 }), a, 'one seed and name make one noise');
  assert.notDeepEqual(noise(rng(4), 96, 64, { scale: 16, octaves: 4 }).data, a.data);
  assert.notDeepEqual(noise(R, 96, 64, { scale: 16, octaves: 4, name: 'other' }).data, a.data);
  const big = noise(R, 128, 100, { scale: 16, octaves: 4 });
  let off = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) if (big.data[y * 128 + x] !== a.data[y * 96 + x]) off++;
  assert.equal(off, 0, 'cells of the larger map that differ from the smaller one');
});

test('noise scale sets the size of its features, each way on its own', () => {
  const R = rng(1), change = (m, dx, dy) => {
    let sum = 0, n = 0;
    for (let y = 0; y < m.h - dy; y++) for (let x = 0; x < m.w - dx; x++, n++) sum += Math.abs(m.data[(y + dy) * m.w + x + dx] - m.data[y * m.w + x]);
    return sum / n;
  };
  const coarse = noise(R, 128, 128, { scale: 64 }), fine = noise(R, 128, 128, { scale: 8 }), grain = noise(R, 128, 128, { scale: [4, 64] });
  assert.ok(change(fine, 1, 0) > change(coarse, 1, 0) * 4, 'a smaller scale changes faster');
  assert.ok(change(grain, 1, 0) > change(grain, 0, 1) * 6, 'a grain that runs down changes faster across');
  const rough = (m) => change(m, 1, 0) / change(m, 16, 0);
  assert.ok(rough(noise(R, 128, 128, { scale: 64, octaves: 5 })) > rough(coarse) * 1.5, 'octaves add finer change to the same broad one');
  assert.throws(() => noise(R, 8, 8, { scale: 0 }), /noise: scale must be a positive size in cells, or \[across, down\], got 0/);
  assert.throws(() => noise(R, 8, 8, { octaves: 0 }), /noise: octaves must be a whole number from 1 to 12, got 0/);
  assert.throws(() => noise(R, 8, 8, { gain: 2 }), /noise: gain must be over 0 and at most 1, got 2/);
});

test('warp reads a map through a bend and leaves it alone where the bend is 0.5', () => {
  const ramp = fill(8, 4, (x) => x), still = fill(8, 4, 0.5);
  assert.deepEqual(warp(ramp, still, still, 5), ramp);
  assert.deepEqual([...warp(ramp, fill(8, 4, 1), still, 4).data.slice(0, 8)], [2, 3, 4, 5, 6, 7, 6, 5], 'two cells to the right, mirrored past the edge');
  assert.deepEqual([...warp(ramp, fill(8, 4, 0), still, 4).data.slice(0, 4)], [2, 1, 0, 1], 'and past the near edge');
  near(warp(ramp, fill(8, 4, 0.75), still, 2).data[1], 1.5);
  assert.throws(() => warp(ramp, fill(4, 4), still, 1), /warp: its maps must have one size, got 8 x 4 and 4 x 4/);
  assert.throws(() => warp(ramp, still, still), /warp: reach must be a finite number/);
});

test('levels stretches, turns over and bends; steps cuts flat layers with a riser', () => {
  const ramp = fill(5, 1, (x) => x / 4);
  assert.deepEqual([...levels(ramp, 0.25, 0.75).data], [0, 0, 0.5, 1, 1]);
  assert.deepEqual([...levels(ramp, 1, 0).data], [1, 0.75, 0.5, 0.25, 0]);
  near(levels(ramp, 0, 1, 2).data[2], 0.25);
  assert.throws(() => levels(ramp, 0.5, 0.5), /levels: lo and hi must be two different finite numbers, got 0.5 and 0.5/);
  const slope = fill(100, 1, (x) => x / 100), cut = steps(slope, 4, 0);
  assert.deepEqual([...new Set(cut.data)], [0, 0.25, 0.5, 0.75]);
  const soft = steps(slope, 4, 0.2);
  assert.equal(soft.data[10], 0, 'the tread is flat');
  assert.ok(soft.data[23] > 0 && soft.data[23] < 0.25, `the riser climbs, got ${soft.data[23]}`);
  for (let x = 1; x < 100; x++) assert.ok(soft.data[x] >= soft.data[x - 1], 'steps never fall on a rising map');
  assert.throws(() => steps(slope, 0), /steps: n must be a positive number of steps, got 0/);
  assert.throws(() => steps(slope, 4, 2), /steps: soft must be a share from 0 to 1, got 2/);
});

test('blur keeps the mean, spreads a point about as a Gaussian of its sigma, and holds the edges', () => {
  const point = fill(101, 101, (x, y) => (x === 50 && y === 50 ? 1 : 0)), soft = blur(point, 6);
  near(mean(soft), mean(point), 1e-6);
  let spread = 0;
  for (let x = 0; x < 101; x++) spread += soft.data[50 * 101 + x] * (x - 50) ** 2;
  let row = 0;
  for (let x = 0; x < 101; x++) row += soft.data[50 * 101 + x];
  assert.ok(Math.abs(Math.sqrt(spread / row) - 6) < 0.4, `the spread is ${Math.sqrt(spread / row)} cells`);
  assert.deepEqual(blur(fill(9, 9, 0.3), 4), fill(9, 9, 0.3), 'a flat map stays flat to its edges');
  same(blur(point, 0), point, 'a blur of 0');
  assert.notEqual(blur(point, 0).data, point.data, 'a new map even when nothing moves');
  assert.throws(() => blur(point, -1), /blur: sigma must be a finite number of cells, 0 or more, got -1/);
});

test('steps antialias changes only cells at a boundary and follows the edge\'s coverage', () => {
  const n = 3, N = 64, height = (x, y) => 0.05 + 0.0311 * x + 0.0107 * y, m = fill(N, N, height), index = (v) => Math.floor(v * n);
  for (const soft of [0, 0.5]) {
    // The profile as steps has always computed it.
    const profile = (v) => { const t = v * n, r = soft === 0 ? 0 : Math.max(0, (t - Math.floor(t) - 1 + soft) / soft); return (Math.floor(t) + r * r * (3 - 2 * r)) / n; };
    const plain = steps(m, n, soft), smooth = steps(m, n, soft, { antialias: true });
    for (const opt of [undefined, {}, { antialias: false }]) {
      const got = steps(m, n, soft, opt).data;
      assert.equal(got.filter((v, p) => v !== Math.fround(profile(m.data[p]))).length, 0, `cells off the plain profile, soft ${soft}`);
    }
    let away = 0, risers = 0, changed = 0, outside = 0, edges = 0, errPlain = 0, errSmooth = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const p = y * N + x;
        let lo = Infinity, hi = -Infinity;
        for (let j = Math.max(0, y - 1); j <= Math.min(N - 1, y + 1); j++) {
          for (let i = Math.max(0, x - 1); i <= Math.min(N - 1, x + 1); i++) { lo = Math.min(lo, m.data[j * N + i]); hi = Math.max(hi, m.data[j * N + i]); }
        }
        if (index(lo) === index(hi)) {
          if (profile(m.data[p]) !== index(lo) / n) risers++;
          if (smooth.data[p] !== plain.data[p]) away++;
          continue;
        }
        if (smooth.data[p] !== plain.data[p]) changed++;
        if (smooth.data[p] < profile(lo) - 1e-6 || smooth.data[p] > profile(hi) + 1e-6) outside++;
        if (soft > 0 || x === 0 || y === 0 || x === N - 1 || y === N - 1) continue;
        let coverage = 0;
        for (let j = 0; j < 64; j++) for (let i = 0; i < 64; i++) coverage += profile(height(x - 0.5 + (i + 0.5) / 64, y - 0.5 + (j + 0.5) / 64)) / 4096;
        errPlain += (plain.data[p] - coverage) ** 2;
        errSmooth += (smooth.data[p] - coverage) ** 2;
        edges++;
      }
    }
    assert.equal(away, 0, `cells away from a boundary that changed, soft ${soft}`);
    assert.ok(changed > 100 && outside === 0, `${changed} cells changed at a boundary and ${outside} left its range, soft ${soft}`);
    if (soft > 0) assert.ok(risers > 100, `${risers} riser cells away from a boundary kept their bits`);
    else assert.ok(edges > 100 && Math.sqrt(errSmooth) * 3 < Math.sqrt(errPlain), `the error from the coverage falls from ${Math.sqrt(errPlain / edges)} to ${Math.sqrt(errSmooth / edges)}`);
  }
  assert.throws(() => steps(m, n, 0, { antialias: 1 }), /^TypeError: steps: antialias must be true or false, got number$/);
});

test('guidedFilter keeps an edge of its guide that a blur of the same reach loses, and smooths what lies under eps', () => {
  const R = rng(5), N = 64, guide = fill(N, N, (x) => (x >= 32 ? 1 : 0));
  const noisy = fill(N, N, (x, y) => (x >= 32 ? 1 : 0) + 0.2 * (R('noise', 'cell', (x << 16) | y) - 0.5));
  const before = [noisy.data.slice(), guide.data.slice()];
  const kept = guidedFilter(noisy, guide, 8, 0.001);
  assert.equal(noisy.data.filter((v, p) => v !== before[0][p] || guide.data[p] !== before[1][p]).length, 0, 'the maps given do not change');
  const column = (m, x) => { let sum = 0; for (let y = 16; y < 48; y++) sum += m.data[y * N + x] / 32; return sum; };
  const jump = (m) => column(m, 32) - column(m, 31), full = jump(noisy);
  assert.ok(jump(kept) > 0.9 * full, `the edge keeps ${jump(kept)} of ${full}`);
  assert.ok(jump(blur(noisy, 4.9)) < 0.5 * full, `a blur of the same reach keeps ${jump(blur(noisy, 4.9))}`);
  assert.ok(jump(guidedFilter(noisy, guide, 8, 10)) < 0.5 * full, 'an eps well over the guide\'s variance smooths the edge too');
  // The map as its own guide keeps the edge as well.
  assert.ok(jump(guidedFilter(noisy, noisy, 8, 0.02)) > 0.8 * full);
  const deviation = (m) => {
    let sum = 0, square = 0, n = 0;
    for (let y = 16; y < 48; y++) for (const x of [16, 17, 46, 47]) { const v = m.data[y * N + x] - guide.data[y * N + x]; sum += v; square += v * v; n++; }
    return Math.sqrt(square / n - (sum / n) ** 2);
  };
  assert.ok(deviation(kept) * 2 < deviation(noisy), `noise away from the edge falls from ${deviation(noisy)} to ${deviation(kept)}`);
  assert.equal(guidedFilter(fill(20, 12, 0.3), fill(20, 12, (x, y) => x * y), 3, 0.1).data.filter((v) => Math.abs(v - 0.3) > 1e-6).length, 0, 'a flat map stays flat');
  // A flat guide leaves the box mean taken twice, so a point spreads as a triangle.
  const soft = guidedFilter(fill(21, 1, (x) => (x === 10 ? 1 : 0)), fill(21, 1, 0.5), 2, 0.1);
  for (let x = 0; x < 21; x++) near(soft.data[x], Math.max(0, 5 - Math.abs(x - 10)) / 25, 1e-6);
});

test('guidedFilter costs the same for any radius, takes time in step with the cells, and refuses what it cannot use', async (t) => {
  // The fastest of up to seven alternating runs, so warm-up and load even out;
  // a run over two seconds already shows the cost and stops the repeats. A
  // width that is a power of two would lay a whole column on few cache lines.
  const maps = [300, 600].map((n) => fill(n, n, (x, y) => ((x ^ y) & 31) / 31)), runs = [[0, 4], [1, 4], [1, 200]], best = runs.map(() => Infinity);
  for (let round = 0; round < 7 && (!round || Math.max(...best) < 2e9); round++) {
    runs.forEach(([k, radius], i) => {
      const start = process.hrtime.bigint();
      guidedFilter(maps[k], maps[k], radius, 0.01);
      best[i] = Math.min(best[i], Number(process.hrtime.bigint() - start));
    });
  }
  assert.ok(best[1] / best[0] < 8, `four times the cells took ${(best[1] / best[0]).toFixed(2)} times as long`);
  assert.ok(best[2] / best[1] < 3, `fifty times the radius took ${(best[2] / best[1]).toFixed(2)} times as long`);
  for (const [w, h] of [[1, 40], [60, 7]]) {
    const m = fill(w, h, (x, y) => Math.sin(x * 3 + y)), far = guidedFilter(m, m, 1e9, 0.1).data, wide = guidedFilter(m, m, Math.max(w, h), 0.1).data;
    assert.equal(far.filter((v, p) => v !== wide[p]).length, 0, `a window past a ${w} x ${h} map reaches no further`);
  }
  const m = fill(4, 3, (x, y) => x + y), same = guidedFilter(m, fill(4, 3, 1), 0, 1);
  assert.deepEqual(same, m);
  assert.notEqual(same.data, m.data, 'radius 0 gives a new map');
  const holed = fill(4, 3, (x, y) => (x === 2 && y === 1 ? Infinity : 0));
  const refusals = [
    ['a size mismatch', [m, fill(3, 4), 1, 1], /^RangeError: guidedFilter: its maps must have one size, got 4 x 3 and 3 x 4$/],
    ['no guide', [m, undefined, 1, 1], /^TypeError: guidedFilter: takes a map/],
    ['radius missing', [m, m], /^RangeError: guidedFilter: radius must be a whole number of cells, 0 or more, got undefined$/],
    ['radius -1', [m, m, -1, 1], /^RangeError: guidedFilter: radius must be .*, got -1$/],
    ['radius 1.5', [m, m, 1.5, 1], /^RangeError: guidedFilter: radius must be .*, got 1\.5$/],
    ['eps missing', [m, m, 1], /^RangeError: guidedFilter: eps must be a positive finite number, got undefined$/],
    ['eps 0', [m, m, 1, 0], /^RangeError: guidedFilter: eps must be .*, got 0$/],
    ['eps NaN', [m, m, 1, NaN], /^RangeError: guidedFilter: eps must be .*, got NaN$/],
    ['a map cell', [holed, m, 1, 1], /^RangeError: guidedFilter: map cell \(2, 1\) must be finite, got Infinity$/],
    ['a guide cell', [m, holed, 0, 1], /^RangeError: guidedFilter: guide cell \(2, 1\) must be finite, got Infinity$/],
  ];
  for (const [name, args, message] of refusals) await t.test(name, () => assert.throws(() => guidedFilter(...args), message));
});

test('cells cuts the map into cells with one value each, a distance to the border and a place in the cell', () => {
  const R = rng(5), c = cells(R, 160, 120, { scale: 40 });
  const seen = new Set(c.value.data);
  assert.ok(seen.size >= 9 && seen.size <= 40, `${seen.size} cells on a map of twelve lattice cells`);
  let inside = 0, mixed = 0, border = 0;
  for (let y = 1; y < 119; y++) {
    for (let x = 1; x < 159; x++) {
      const p = y * 160 + x, same = c.value.data[p] === c.value.data[p + 1] && c.value.data[p] === c.value.data[p + 160];
      if (c.edge.data[p] > 1.5) { inside++; if (!same) mixed++; } else if (!same) border++;
    }
  }
  assert.ok(inside > 10000 && mixed === 0, `${mixed} of ${inside} places well inside a cell touch another cell`);
  assert.ok(border > 200, `the borders lie where the distance is small, ${border} places`);
  assert.ok(Math.min(...c.edge.data) >= 0, 'the distance to a border is never under 0');
  // Within one cell, a step across moves x by one over the scale and leaves y alone.
  const p = 60 * 160 + 80;
  if (c.value.data[p] === c.value.data[p + 1]) {
    near(c.x.data[p + 1] - c.x.data[p], 1 / 40);
    near(c.y.data[p + 1] - c.y.data[p], 0);
  }
  assert.ok(Math.max(...c.x.data.map(Math.abs)) < 2 && Math.max(...c.y.data.map(Math.abs)) < 2, 'a place lies near its own point');
  same(cells(rng(5), 160, 120, { scale: 40 }), c, 'one seed and name make one set of cells');
  assert.notDeepEqual(cells(R, 160, 120, { scale: 40, name: 'other' }).value.data, c.value.data);
  const big = cells(R, 200, 150, { scale: 40 });
  let off = 0;
  for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) if (big.value.data[y * 200 + x] !== c.value.data[y * 160 + x]) off++;
  assert.equal(off, 0, 'cells of the larger map that differ from the smaller one');
  const square = cells(R, 80, 80, { scale: 20, jitter: 0 });
  assert.equal(square.value.data[81], square.value.data[18 * 80 + 18], 'without jitter a lattice cell is one cell');
  assert.notEqual(square.value.data[81], square.value.data[80 + 22], 'and the next one is another');
  near(square.edge.data[10 * 80 + 10], 10);
  // Long cells: along a row the cell changes far less often than down a column.
  const long = cells(R, 240, 240, { scale: [120, 12] }).value.data;
  let across = 0, down = 0;
  for (let k = 0; k < 239; k++) { if (long[120 * 240 + k] !== long[120 * 240 + k + 1]) across++; if (long[k * 240 + 120] !== long[(k + 1) * 240 + 120]) down++; }
  assert.ok(down > across * 4, `a scale each way gives long cells: ${across} borders across, ${down} down`);
  assert.throws(() => cells(R, 8, 8, { scale: 0 }), /cells: scale must be a positive size in cells, or \[across, down\], got 0/);
  assert.throws(() => cells(R, 8, 8, { jitter: 2 }), /cells: jitter must be a share from 0 to 1, got 2/);
});

test('slopeBlur drags a map down the slopes of another: one side of a block wears, the other holds', () => {
  const block = fill(60, 20, (x) => (x >= 20 && x < 40 ? 1 : 0)), ramp = fill(60, 20, (x) => x / 60), row = 10 * 60;
  assert.deepEqual(slopeBlur(block, fill(60, 20, 0.5)), block, 'a flat slope moves nothing');
  const eaten = slopeBlur(block, ramp, { reach: 6, mode: 'min' });
  assert.equal(eaten.data[row + 20], 1, 'the side that looks up the slope into the block holds');
  assert.equal(eaten.data[row + 36], 0, 'the side that looks up the slope out of the block is eaten');
  assert.equal(eaten.data[row + 30], 1);
  const spread = slopeBlur(block, ramp, { reach: 6, mode: 'max' });
  assert.equal(spread.data[row + 16], 1, 'max spreads the block down the slope');
  assert.equal(spread.data[row + 42], 0, 'and not up it');
  const smeared = slopeBlur(block, ramp, { reach: 6 });
  assert.ok(smeared.data[row + 17] > 0 && smeared.data[row + 17] < 1 && smeared.data[row + 37] < 1 && smeared.data[row + 37] > 0, 'mean smears both edges');
  assert.ok(Math.abs(mean(smeared) - mean(block)) < 0.01, 'and keeps the mean');
  assert.deepEqual(slopeBlur(block, ramp, { reach: 0 }), block);
  assert.throws(() => slopeBlur(block, fill(10, 10)), /slopeBlur: its maps must have one size/);
  assert.throws(() => slopeBlur(block, ramp, { samples: 0 }), /slopeBlur: samples must be a whole number from 1 to 64, got 0/);
  assert.throws(() => slopeBlur(block, ramp, { mode: 'median' }), /slopeBlur: mode must be 'mean', 'min' or 'max', got "median"/);
});

test('combine applies a function cell by cell to maps of one size', () => {
  const a = fill(2, 2, (x, y) => x + 2 * y), b = fill(2, 2, 10);
  assert.deepEqual([...combine((v) => v * 2, a).data], [0, 2, 4, 6]);
  assert.deepEqual([...combine((u, v) => u + v, a, b).data], [10, 11, 12, 13]);
  assert.deepEqual([...combine((u, v, t) => u + v + t, a, b, b).data], [20, 21, 22, 23]);
  assert.deepEqual([...combine((u, v, t, s) => u + v + t + s, a, b, b, b).data], [30, 31, 32, 33]);
  assert.throws(() => combine((u) => u), /combine: takes a function, then one map or more/);
  assert.throws(() => combine((u, v) => u + v, a, fill(3, 2)), /combine: its maps must have one size/);
  assert.throws(() => combine((u) => u, { w: 2, h: 2, data: [0, 0, 0, 0] }), /combine: takes a map, such as fill\(w, h, 0\)/);
});

test('shade lights the slopes that face the lamp, and relief is over 0 on what stands out', () => {
  near(shade(fill(5, 5, 0.7)).data[12], 1 / Math.sqrt(3), 1e-6);
  const bump = fill(41, 41, (x, y) => 6 * Math.exp(-((x - 20) ** 2 + (y - 20) ** 2) / 60)), lit = shade(bump);
  assert.ok(lit.data[16 * 41 + 16] > 0.75, `the upper left slope faces the lamp, got ${lit.data[16 * 41 + 16]}`);
  assert.ok(lit.data[24 * 41 + 24] < 0.3, `the lower right slope faces away, got ${lit.data[24 * 41 + 24]}`);
  assert.ok(shade(bump, { light: [1, 1, 1] }).data[24 * 41 + 24] > 0.75, 'a lamp at the lower right lights the other slope');
  assert.ok(shade(bump, { scale: 3 }).data[24 * 41 + 24] < lit.data[24 * 41 + 24], 'a deeper relief is darker away from the lamp');
  assert.throws(() => shade(bump, { light: [0, 0, 0] }), /shade: light must be \[x, y, z\] towards the lamp, not all zero/);
  const stood = relief(bump, 8);
  assert.ok(stood.data[20 * 41 + 20] > 1 && stood.data[20 * 41 + 8] < 0, 'the top stands out and its foot lies in a hollow');
  near(mean(relief(fill(9, 9, 0.4), 3)), 0, 1e-6);
});

test('toImage reads a map through colour stops in linear light, and over lays a colour by a mask', () => {
  const img = toImage(fill(3, 1, (x) => x / 2), ['#000000', '#ffffff']);
  assert.deepEqual([img.w, img.h, img.channels], [3, 1, 3]);
  assert.ok(img.data instanceof Uint8Array);
  assert.deepEqual([...img.data], [0, 0, 0, 188, 188, 188, 255, 255, 255], 'half the light is #bcbcbc');
  assert.deepEqual([...toImage(fill(3, 1, (x) => x - 0.5), ['#ff0000', '#00ff00', '#0000ff']).data], [255, 0, 0, 0, 255, 0, 0, 0, 255], 'held to its ends, the middle stop at one half');
  assert.deepEqual([...toImage(fill(2, 1, 0.3), ['#336699']).data], [0x33, 0x66, 0x99, 0x33, 0x66, 0x99]);
  const laid = over(img, '#ff0000', fill(3, 1, (x) => x / 2));
  assert.deepEqual([...laid.data.slice(0, 3)], [0, 0, 0], 'a mask of 0 leaves the pixel');
  assert.deepEqual([...laid.data.slice(6)], [255, 0, 0], 'a mask of 1 replaces it');
  assert.ok(laid.data[3] > 188 && laid.data[4] < 188 && laid.data[4] > 100, `half way between, got ${[...laid.data.slice(3, 6)]}`);
  assert.deepEqual([...img.data.slice(3, 6)], [188, 188, 188], 'the image given is not changed');
  assert.throws(() => toImage(fill(2, 2), []), /toImage: stops must be a list of one colour or more/);
  assert.throws(() => over(img, '#fff', fill(2, 2)), /over: takes an RGB image from toImage and a mask of its size/);
});

test('distance computes exact linear-time 2D Euclidean and signed distances, including empty and full masks', () => {
  const R = rng(9), w = 48, h = 36;
  const mask = fill(w, h, (x, y) => (R('m', 's', y * w + x) < 0.04 ? 1 : 0));
  const got = distance(mask);
  const pts = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask.data[y * w + x] >= 0.5) pts.push([x, y]);
  let wrong = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let want = Infinity;
      for (const [px, py] of pts) want = Math.min(want, Math.hypot(x - px, y - py));
      if (Math.abs(got.data[y * w + x] - want) > 1e-5) wrong++;
    }
  }
  assert.equal(wrong, 0, `${wrong} cells disagreed with exact Euclidean distance`);
  assert.ok(distance(fill(4, 3, 0)).data.every((v) => v === Infinity), 'an empty mask has infinite distance');
  assert.ok(distance(fill(4, 3, 1)).data.every((v) => v === 0), 'a full mask has zero distance');
  assert.ok(distance(fill(4, 3, 1), { signed: true }).data.every((v) => v === -Infinity), 'a full signed mask has -Infinity');
  const half = distance(fill(20, 6, (x) => (x >= 10 ? 0.8 : 0.2)), { threshold: 0.5, signed: true });
  assert.deepEqual([8, 9, 10, 11].map((x) => half.data[3 * 20 + x]), [1.5, 0.5, -0.5, -1.5], 'unit slope across cell edge');
  const lone = distance(fill(5, 5, (x, y) => (x === 2 && y === 2 ? 1 : 0)), { signed: true });
  near(lone.data[3 * 5 + 3], Math.SQRT2 - 0.5, 1e-6); // centre distance minus half a cell on a diagonal, as maps.md states
  assert.throws(() => distance(mask, { threshold: NaN }), /distance: threshold must be a finite number/);
  assert.throws(() => distance(mask, { signed: 1 }), /distance: signed must be true or false/);
});

test('summedArea, coc and variableBlur integrate in Float64 without cancellation and blur smoothly by radius', () => {
  const big = fill(1024, 1024, (x, y) => 1000 + 0.25 * ((x + y) & 1));
  const sat = summedArea(big);
  let bad = 0;
  for (let y = 1000; y < 1016; y++) {
    for (let x = 1000; x < 1016; x++) {
      let exact = 0;
      for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) exact += big.data[yy * 1024 + xx];
      if (Math.abs(sat.mean(x, y, 1) - exact / 9) > 1e-9) bad++;
    }
  }
  assert.equal(bad, 0, `${bad} corner windows suffered cancellation`);
  near(sat.sum(10, 10, 12, 12), 4000.5, 1e-9);
  near(sat.sum(0.5, 0, 1.5, 1), 0.5 * big.data[0] + 0.5 * big.data[1], 1e-9);
  assert.equal(sat.sum(5, 5, 5, 9), 0);
  assert.throws(() => summedArea(fill(2, 2, () => NaN)), /summedArea: cell \(0, 0\) must be finite/);
  assert.throws(() => sat.mean(1, 1, -0.5), /summedArea\.mean/);

  const z = fill(5, 1, (x) => x + 1);
  const c = coc(z, { focus: 2, aperture: 10, max: 6 });
  assert.equal(c.data[1], 0, 'zero on focal plane');
  near(c.data[3], 5, 1e-6);
  assert.equal(c.data[0], 6, 'capped by max');
  assert.throws(() => coc(fill(2, 2, 0)), /coc: depth must be positive/);
  assert.throws(() => coc(z, { focus: 0 }), /coc: focus must be a positive/);

  assert.deepEqual(variableBlur(fill(12, 12, 0.65), 3, { passes: 2 }), fill(12, 12, 0.65), 'flat stays flat to corners');
  const dot = fill(41, 41, (x, y) => (x === 20 && y === 20 ? 1 : 0));
  assert.equal(variableBlur(dot, 0).data[20 * 41 + 20], 1, 'radius 0 keeps impulses sharp');
  const peaks = [0, 0.4, 0.9, 1.6].map((r) => variableBlur(dot, () => r).data[20 * 41 + 20]);
  assert.ok(peaks.every((v, i) => i === 0 || v < peaks[i - 1]), `continuous radius softens smoothly: ${peaks}`);
  const depthBlur = variableBlur(dot, coc(fill(41, 41, (x) => 1 + x / 10), { focus: 3, aperture: 6 }), { passes: 2 });
  assert.equal(depthBlur.data[20 * 41 + 20], 1, 'focal column stays sharp while off-focus columns soften');
  assert.throws(() => variableBlur(dot, -1), /variableBlur: radius must be a finite number/);
  assert.throws(() => variableBlur(dot, 1, { passes: 5 }), /variableBlur: passes must be a whole number from 1 to 4/);
});

test('toImage and over with blue-noise dither dissolve 8-bit ramp banding while keeping black, white and untouched pixels exact', () => {
  const R = rng(11), w = 256, h = 64, stops = ['#141820', '#242b38'];
  const ramp = fill(w, h, (x) => x / (w - 1));
  const plain = toImage(ramp, stops), dithered = toImage(ramp, stops, { R, dither: 1 });
  // Row-averaged profiles: blue-noise dithering tracks the continuous ramp far closer than 8-bit steps.
  const c0 = toLinear(0x20 / 255), c1 = toLinear(0x38 / 255);
  let errPlain = 0, errDither = 0;
  for (let x = 0; x < w; x++) {
    const ideal = 255 * toSRGB(c0 + (c1 - c0) * (x / (w - 1)));
    let sp = 0, sd = 0;
    for (let y = 0; y < h; y++) { sp += plain.data[(y * w + x) * 3 + 2]; sd += dithered.data[(y * w + x) * 3 + 2]; }
    errPlain += (sp / h - ideal) ** 2;
    errDither += (sd / h - ideal) ** 2;
  }
  assert.ok(Math.sqrt(errDither / w) * 4 < Math.sqrt(errPlain / w), 'row-mean ramp error drops over 4x');
  const ends = toImage(fill(2, 4, (x) => x), ['#000000', '#ffffff'], { R, dither: 1 });
  for (let y = 0; y < 4; y++) {
    assert.deepEqual([...ends.data.slice(y * 6, y * 6 + 3)], [0, 0, 0], 'pure black stays 0');
    assert.deepEqual([...ends.data.slice(y * 6 + 3, y * 6 + 6)], [255, 255, 255], 'pure white stays 255');
  }
  const laid = over(plain, '#304050', fill(w, h, (x) => (x === 0 ? 0 : x === w - 1 ? 1 : 0.35)), { R, dither: 1 });
  assert.deepEqual([...laid.data.slice(0, 3)], [...plain.data.slice(0, 3)], 'mask 0 leaves pixels exact');
  assert.deepEqual([...laid.data.slice((w - 1) * 3, w * 3)], [0x30, 0x40, 0x50], 'mask 1 lands exact tint');
  assert.throws(() => toImage(ramp, stops, { dither: 1 }), /toImage: dither requires an addressed source R/);
  assert.throws(() => over(plain, '#ffffff', ramp, { R, dither: 2 }), /over: dither must be a number in \[0, 1\]/);
});

test('toImage and over with dither 0 give the same bytes as leaving opt out', () => {
  const R = rng(11), m = fill(997, 3, (x, y) => x / 996 + y * 0.01), stops = ['#102030', '#e0c0a0', '#ffffff'];
  const firstDiff = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i; return -1; };
  const plain = toImage(m, stops);
  for (const opt of [{ dither: 0 }, { R, dither: 0 }]) {
    assert.equal(firstDiff(toImage(m, stops, opt).data, plain.data), -1, `toImage with ${JSON.stringify(Object.keys(opt))} and dither 0 matches every byte`);
  }
  const mask = fill(997, 3, (x) => x / 996), laid = over(plain, '#ff0000', mask);
  assert.equal(firstDiff(over(plain, '#ff0000', mask, { dither: 0 }).data, laid.data), -1, 'over with dither 0 matches every byte');
});

test('inflateOutline and shadeNormal build smooth 2.5D domes with holes and shade both map normals and marchSdf buffers', () => {
  const outer = [[8, 8], [56, 8], [56, 40], [8, 40]];
  const hole = [[24, 18], [40, 18], [40, 30], [24, 30]];
  const inf = inflateOutline({ outer, holes: [hole] }, { w: 64, h: 48, smooth: 1, profile: 'sphere' });
  assert.equal(inf.height.data[2 * 64 + 2], 0, 'outside outer ring stays zero height');
  assert.equal(inf.nz.data[2 * 64 + 2], 0, 'outside outer ring has zero normal');
  assert.equal(inf.height.data[24 * 64 + 32], 0, 'inside hole ring stays zero height');
  const peakIdx = 13 * 64 + 32;
  assert.ok(inf.height.data[peakIdx] > 0.7, `ring spine inflates smoothly (${inf.height.data[peakIdx]})`);
  const nLen = Math.hypot(inf.nx.data[peakIdx], inf.ny.data[peakIdx], inf.nz.data[peakIdx]);
  near(nLen, 1, 1e-4);

  // Mask input produces directional normals tilted away from the centre.
  const discMask = fill(41, 41, (x, y) => (Math.hypot(x - 20, y - 20) <= 14 ? 1 : 0));
  const dome = inflateOutline(discMask, { radius: 14 });
  assert.ok(dome.nx.data[20 * 41 + 12] < -0.2 && dome.nx.data[20 * 41 + 28] > 0.2, 'normals point outward horizontally');
  const lit = shadeNormal(dome, { light: [-1, -1, 1], specular: 0.25, rim: 0.15 });
  assert.ok(lit.data[14 * 41 + 14] > lit.data[26 * 41 + 26] + 0.25, 'upper-left slope facing light is brighter than lower-right');
  assert.equal(lit.data[0], 0, 'unmasked exterior stays 0');

  // Packed marchSdf-shaped buffer { w, h, normal, hit } shades cleanly too.
  const packed = {
    w: 2, h: 1,
    hit: Uint8Array.of(1, 0),
    normal: Float32Array.of(0, 0, 1, 0, 0, 1),
  };
  const shadedPacked = shadeNormal(packed, { light: [0, 0, 1], ambient: 0.2, wrap: 0 });
  near(shadedPacked.data[0], 1, 1e-5);
  assert.equal(shadedPacked.data[1], 0, 'hit=0 pixel stays unshaded');

  // Scalar map inpaintMask reconstructs a smooth plane across an interior hole.
  const plane = fill(32, 24, (x, y) => 0.1 + 0.015 * x + 0.01 * y);
  const holed = fill(32, 24, (x, y) => (x >= 10 && x < 22 && y >= 7 && y < 17 ? -5 : plane.data[y * 32 + x]));
  const holeMask = fill(32, 24, (x, y) => (x >= 10 && x < 22 && y >= 7 && y < 17 ? 1 : 0));
  const filled = inpaintMask(holed, holeMask, { passes: 32 });
  let maxMapErr = 0, outsideDiff = 0;
  for (let p = 0; p < 32 * 24; p++) {
    if (holeMask.data[p] > 0.5) maxMapErr = Math.max(maxMapErr, Math.abs(filled.data[p] - plane.data[p]));
    else if (filled.data[p] !== holed.data[p]) outsideDiff++;
  }
  assert.equal(outsideDiff, 0);
  assert.ok(maxMapErr < 0.02, `scalar inpaintMask recovers affine ramp within 0.02 (got ${maxMapErr})`);
  assert.throws(() => inflateOutline([[0, 0], [1, 1]]), /inflateOutline: rings must be closed polygons of at least 3/);
  assert.throws(() => shadeNormal(dome, { light: [0, 0, 0] }), /shadeNormal: light must be a non-zero/);
});
