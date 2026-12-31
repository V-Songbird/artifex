'use strict';

// The half of skills/artifex/styles/render.js that traces on a graphics card,
// skills/artifex/styles/render-gpu.js: what the processor prepares for the card,
// and that a shot without a card is the same as if it had not been asked for.
// The card itself needs a browser: tests/fixtures/scene-card.cjs, which says how.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const { clay, blob, ball, box, stage } = require('../skills/artifex/styles/render.js');
const { finer, grids, pairs, strides } = require('../skills/artifex/styles/render-gpu.js');
const { same } = require('./same.js');

test('without a graphics card a shot that asks for one is the shot the processor traces', () => {
  const s = stage({ seed: 3, sky: 0.3 }), view = { eye: [0, -4, 1.4], target: [0, 0, 0.5], samples: 2 };
  s.add(box([6, 6, 0.1]), { colour: ([x]) => [0.5 + x / 9, 0.4, 0.3] }, { at: [0, 0, -0.05] }); s.add(ball(0.5), { gloss: 0.1 }, { at: [0, 0, 0.5] }); s.lamp({ at: [2, -2, 3], radius: 0.4, power: 9 });
  const plain = s.shoot(24, 18, view), asked = s.shoot(24, 18, { ...view, gpu: 512 });
  assert.equal(asked.card, false);
  const read = (shot) => { const f = shot.develop({}), out = []; for (let y = 0; y < 18; y++) for (let x = 0; x < 24; x++) out.push(...f(x + 0.5, y + 0.5)); return out; };
  same(read(asked), read(plain));
});

// Two triangles 4 wide and 2 tall, 5 in front of an eye that looks along y.
const world = () => {
  const A = new Float32Array([-2, 5, -1, 4, 0, 0, 0, 0, 2, 2, 5, 1, -4, 0, 0, 0, 0, -2]), N = new Float32Array(18), C = new Float32Array(18);
  for (let i = 0; i < 18; i += 3) { N[i + 1] = -1; C.set([(A[i % 9 === 0 ? i : i - (i % 9)] + (i % 9 ? A[i] : 0) + 2) / 4, 0, 0], i); }
  return { A, N, C, of: new Uint16Array(2), V: new Int32Array([0, 1, 2, 3, 2, 1]), count: 2, corners: 4, nearest: () => false, hit: { i: -1 } };
};
const eye = { eye: [0, 0, 0], F: [0, 1, 0], X: [1, 0, 0], Y: [0, 0, 1], w: 400, h: 300, wide: 1, half: 0.75 };
const areas = (w) => { let sum = 0; for (let i = 0; i < w.count; i++) { const [a, b, c, d, e, f] = w.A.subarray(i * 9 + 3, i * 9 + 9); sum += Math.hypot(b * f - c * e, c * d - a * f, a * e - b * d) / 2; } return sum; };

test('a wide triangle is cut until none is wider than asked, and covers what it did', () => {
  const before = world(), cut = finer(eye, world(), [2], 40);
  assert.ok(cut.count > 8, cut.count + ' triangles');
  assert.ok(Math.abs(areas(cut) - areas(before)) < 1e-4, `${areas(cut)}, not ${areas(before)}`);
  // 400 pixels hold 10 units at this depth, so a pixel is 0.025.
  for (let i = 0; i < cut.count; i++) { const [a, b, c, d, e, f] = cut.A.subarray(i * 9 + 3, i * 9 + 9); for (const side of [Math.hypot(a, b, c), Math.hypot(d, e, f), Math.hypot(a - d, b - e, c - f)]) assert.ok(side <= 40 * 0.025 * 1.02, `a side of ${side / 0.025} pixels`); }
  for (let i = 0; i < cut.count * 3; i++) { const o = Math.floor(i / 3) * 9, m = (i % 3) * 3, x = cut.A[o] + (m ? cut.A[o + m] : 0); assert.ok(Math.abs(cut.C[i * 3] - (x + 2) / 4) < 1e-5, 'a new corner takes the colour between the old ones'); }
});

test('more triangles of varied colour than the card has room for are refused, not tried for ever', () => {
  const count = 2250001, many = { of: new Uint8Array(count), count, corners: 0, nearest: () => false, hit: { i: -1 } };
  assert.throws(() => vm.runInNewContext('f()', { f: () => grids(eye, many, [{ clear: 0 }], null, [1]) }, { timeout: 10000 }), /render shoot: the graphics card takes 2250000 triangles whose colour or relief varies, got 2250001/);
});

test('a scene of one leaf leads the card nowhere but to that leaf', () => {
  const out = pairs({ box: Float32Array.of(-3, 2, -3, 3, 4, 3), from: Int32Array.of(0), size: Int32Array.of(1) });
  // Each side is a box, first and last corner, with where its triangles begin and how many there are.
  for (const o of [0, 8]) assert.deepEqual([...out.subarray(o, o + 8)], [-3, 2, -3, 0, 3, 4, 3, 1], `side ${o / 8}`);
});

test('a triangle past the side of the frame, or of one colour, is left whole', () => {
  const aside = world(); for (const o of [0, 9]) aside.A[o] += 40;
  assert.equal(finer(eye, aside, [2], 40).count, 2);
  assert.equal(finer(eye, world(), [0], 40).count, 2);
});

test('the colour read beforehand on a surface is the colour of the place', () => {
  const seen = { ...world(), nearest() { this.hit.i = 0; return true; } }, w = { ...seen, nearest: seen.nearest.bind(seen) };
  const part = { shape: { c: null }, place: { at: [0, 0, 0], r: [1, 0, 0, 0, 1, 0, 0, 0, 1], s: [1, 1, 1] }, bump: null };
  const ramp = (q, [x, y, z]) => [0.5 + x * 0.1, 0.5 + z * 0.2, y * 0.1], g = grids(eye, w, [part], ramp, [2]);
  let read = 0;
  for (let i = 0; i < 2; i++) {
    const a = g.size[i] % 1024, b = Math.floor(g.size[i] / 1024), o = i * 9;
    for (let n = 0; n <= b; n++) for (let m = 0; m + (n * a) / b <= a; m++) {
      const at = (g.from[i] + n * (a + 1) + m) * 4, p = [0, 1, 2].map((j) => w.A[o + j] + (w.A[o + 3 + j] * m) / a + (w.A[o + 6 + j] * n) / b);
      ramp(null, p).forEach((v, j) => assert.ok(Math.abs(g.tone[at + j] - v) < 1e-5, `triangle ${i}, texel ${m} ${n}: ${g.tone[at + j]}, not ${v}`));
      read++;
    }
  }
  assert.ok(g.size[0] % 1024 > 60, 'a triangle in sight has a texel a pixel');
  assert.ok(g.size[1] < g.size[0] && read < g.texels + 1, 'one out of sight has few');
});

test('how rough a place is and its gloss stand beside its colour and its facing', () => {
  const w = world(), shine = [0, 0], part = { shape: { c: null }, place: { at: [0, 0, 0], r: [1, 0, 0, 0, 1, 0, 0, 0, 1], s: [1, 1, 1] }, bump: null };
  w.nearest = () => { w.hit.i = 0; return true; };
  const g = grids(eye, w, [part], (q, [x, , z]) => { shine[0] = 0.5 + x * 0.1; shine[1] = 0.5 + z * 0.2; return [0.5, 0.5, 0.5]; }, [2], shine);
  for (let i = 0; i < 2; i++) {
    const a = g.size[i] % 1024, b = Math.floor(g.size[i] / 1024), o = i * 9;
    for (const [m, n] of [[0, 0], [a, 0], [0, b]]) { const at = (g.from[i] + n * (a + 1) + m) * 4 + 3, x = w.A[o] + (w.A[o + 3] * m) / a + (w.A[o + 6] * n) / b, z = w.A[o + 2] + (w.A[o + 5] * m) / a + (w.A[o + 8] * n) / b; assert.ok(Math.abs(g.tone[at] - 0.5 - x * 0.1) < 1e-5 && Math.abs(g.face[at] - 0.5 - z * 0.2) < 1e-5, `triangle ${i}, texel ${m} ${n}: ${g.tone[at]} and ${g.face[at]}`); }
  }
});

test('the skin found block by block is the skin of the whole field', () => {
  const c = clay({ melt: 0.05 }).ball([0, 0, 0], [0.5, 0.4, 0.6]);
  for (let i = 0; i < 14; i++) c.limb(Array.from({ length: 7 }, (_, j) => [Math.cos(i * 0.45 + j * 0.12) * (0.5 + 0.03 * j), Math.sin(i * 0.45 + j * 0.12) * (0.42 + 0.03 * j), 0.5 - j * 0.12]), (u) => 0.06 * (1 - u) + 0.01, { melt: 0.02, ...(i % 3 === 0 && { turn: [0.1, 0, 0.2] }) });
  c.ball([0.3, -0.4, 0.1], 0.18, { cut: true, melt: 0.03 });
  const span = [[-1, -1, -1], [1, 1, 1]], quick = c.skin({ step: 0.05, span }), whole = blob((x, y, z) => c.field(x, y, z), { step: 0.05, span, loose: 2 });
  same(quick.t, whole.t);
  same(quick.p, whole.p);
});

test('what the card is asked for is refused by name when it makes no sense', () => {
  const s = stage(); s.add(ball(1), { colour: '#888888' }); s.add(box([1, 1, 1]), { colour: '#888888' });
  assert.throws(() => s.shoot(4, 4, { eye: [0, -4, 0], target: [0, 0, 0], gpu: -1 }), /shoot: gpu takes the paths a pixel/);
});

// One triangle lying flat, 100 pixels a unit under an eye 4 above it, from a first corner and two sides.
const flat = (p, one, two) => ({ A: new Float32Array([...p, 0, ...one, 0, ...two, 0]), N: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), C: new Float32Array(9), of: new Uint16Array(1), V: new Int32Array(3).fill(-1), count: 1, corners: 0, nearest: () => false, hit: { i: -1, t: 0 } });
const over = { eye: [0, 0, 4], F: [0, 0, -1], X: [1, 0, 0], Y: [0, 1, 0], w: 400, h: 400, wide: 0.5, half: 0.5 };
const plain = { place: { at: [0, 0, 0], r: [1, 0, 0, 0, 1, 0, 0, 0, 1], s: [1, 1, 1] }, shape: {}, colour: null };

test('relief is as steep on a needle, or where two sides lie nearly in one line, as on a square corner', () => {
  const bump = (x, y) => 0.004 * (Math.sin(x * 97 + y * 41) + Math.sin(y * 113 - x * 29)), part = { ...plain, bump };
  const steep = (one, two) => {
    const g = grids(over, flat([0.2, -0.3], one, two), [part], () => [0.5, 0.5, 0.5], [2]), a = g.size[0] % 1024, b = Math.floor(g.size[0] / 1024), sum = [0, 0]; let n = 0;
    for (let i = 0; i < (a + 1) * (b + 1); i++) { const [x, y, z] = g.face.subarray(i * 4, i * 4 + 3); if (z) { sum[0] += (x / z) ** 2; sum[1] += (y / z) ** 2; n++; } }
    return sum.map((v) => Math.sqrt(v / n));
  };
  const [x, y] = steep([1, 0], [0, 1]);
  assert.ok(x > 0.2 && y > 0.2, `the relief slopes ${x}, ${y}`);
  for (const sides of [[[1.03, 0.21], [-0.007, 0.003]], [[0.6, 0.17], [-0.43, -0.04]], [[-0.43, -0.04], [0.6, 0.17]]]) steep(...sides).forEach((v, i) => assert.ok(Math.abs(v / [x, y][i] - 1) < 0.15, `sides ${JSON.stringify(sides)}: ${v}, not ${[x, y][i]}`));
});

test('a triangle no ray of the first look meets has its texels if the eye can see it, also through glass', () => {
  const part = { ...plain, bump: null }, ramp = (q, [x]) => [0.5 + x / 9, 0.5, 0.5], texels = (nearest, parts, of = 0) => { const w = flat([0.2, -0.3], [1, 0], [0, 1]); w.of[0] = of; w.nearest = nearest(w.hit); return grids(over, w, parts, ramp, parts.map(() => 2)).size[0] % 1024; };
  const fine = (n) => n > 95, coarse = (n) => n <= 10;
  assert.ok(fine(texels(() => () => false, [part])), 'in plain sight');
  assert.ok(coarse(texels(() => (...ray) => ray[7] === true, [part])), 'behind something');
  // A pane 1 below the eye: what lies under it is seen, unless the pane is not clear.
  const pane = (hit) => (x, y, z, dx, dy, dz, far, any) => { const t = (3 - z) / dz; if (!(t > 1e-7 && t < far)) return false; if (!any) { hit.i = 1; hit.t = t; } return true; };
  for (const [clear, want] of [[1.5, fine], [0, coarse]]) {
    const parts = [part, { ...plain, bump: null, clear }], w = flat([0.2, -0.3], [1, 0], [0, 1]), two = { ...w, A: Float32Array.from([...w.A, ...w.A]), N: Float32Array.from([...w.N, ...w.N]), C: new Float32Array(18), of: new Uint16Array([0, 1]), V: new Int32Array(6).fill(-1), count: 2 };
    two.nearest = pane(two.hit); assert.ok(want(grids(over, two, parts, ramp, [2, 2]).size[0] % 1024), `clear ${clear}`);
  }
});

test('whatever the number of paths, each takes a place of its own in every pair of numbers', () => {
  for (const whole of [1, 2, 512, 2003, 6841, 7919, 7919 * 2, 4001 * 5003]) {
    const by = strides(whole);
    assert.equal(by.length, 14);
    for (const n of by) { let a = n, b = whole; while (b) [a, b] = [b, a % b]; assert.equal(a, 1, `${n} and ${whole} share ${a}`); }
  }
  const [n] = strides(7919), met = new Set(); for (let k = 0; k < 7919; k++) met.add((k * n) % 7919);
  assert.equal(met.size, 7919);
});

test('two small triangles that share corners and face opposite ways keep their own colour and facing', () => {
  const w = world(), far = { ...eye, w: 4, h: 3 }; let turn = 0;
  // The second one wound the other way, so the eye meets its back.
  w.A.set([0, 0, -2, -4, 0, 0], 12); w.V.set([3, 1, 2], 3); w.nearest = () => { w.hit.i = turn++ % 2; return true; };
  const part = { shape: { c: null }, place: { at: [0, 0, 0], r: [1, 0, 0, 0, 1, 0, 0, 0, 1], s: [1, 1, 1] }, bump: null };
  const g = grids(far, w, [part], (q, p, n) => [n[1] > 0 ? 1 : 0, 0, 0], [2]);
  const of = (i) => [0, 1, 2].map((m) => { const at = (g.from[i] + m) * 4; return [g.tone[at], g.face[at + 1]]; });
  assert.deepEqual([...g.size], [1025, 1025], 'both are read at their corners alone');
  const [one, two] = [of(0), of(1)];
  for (const side of [one, two]) assert.deepEqual(side, [side[0], side[0], side[0]], JSON.stringify([one, two]));
  assert.equal(one[0][1], -two[0][1]); assert.notEqual(one[0][0], two[0][0]);
});
