'use strict';

// The scenes of skills/art/styles/render.js: shapes against their exact
// volume, and light against the laws it must follow (inverse square, cosine,
// an even sky, light between walls), read from the numbers of a shot.

const test = require('node:test');
const assert = require('node:assert/strict');

const { box, hewn, ball, lathe, slab, tube, terrain, cushion, blob, clay, join, scatter, stage } = require('../skills/art/styles/render.js');
const { sheet } = require('../skills/art/styles/paint.js');
const { toLinear } = require('../core/colour.js');
const { same } = require('./same.js');

const near = (got, want, within, what) => assert.ok(Math.abs(got - want) <= within, `${what}: ${got}, not ${want} within ${within}`);
const share = (got, want, part, what) => near(got, want, Math.abs(want) * part, what);

/** A shape's volume, above 0 when its faces look out, and how many edges lack a partner. */
function solidity({ p, t }) {
  let volume = 0;
  const edges = new Map(), id = (i) => [0, 1, 2].map((q) => Math.round(p[i * 3 + q] * 2e4)).join(' ');
  const same3 = (a, b) => a === b;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((v) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]);
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    const v = [id(t[i]), id(t[i + 1]), id(t[i + 2])];
    if (same3(v[0], v[1]) || same3(v[1], v[2]) || same3(v[0], v[2])) continue;
    for (let k = 0; k < 3; k++) { const key = v[k] + '>' + v[(k + 1) % 3]; edges.set(key, (edges.get(key) || 0) + 1); }
  }
  let open = 0;
  for (const [key, n] of edges) { const [a, b] = key.split('>'); if ((edges.get(b + '>' + a) || 0) !== n) open++; }
  return { volume, open };
}

/** The mean light of `shot` round its middle, or round [x, y]. */
function glance(shot, x = shot.w / 2, y = shot.h / 2, r = 3) {
  let sum = 0, n = 0;
  for (let j = Math.floor(y - r); j < y + r; j++) for (let i = Math.floor(x - r); i < x + r; i++, n++) sum += shot.light[(j * shot.w + i) * 3];
  return sum / n;
}
const floor = (s, matter = {}) => s.add(slab([[-20, -20], [20, -20], [20, 20], [-20, 20]], 0.1), { colour: '#ffffff', gloss: 0, ...matter }, { at: [0, 0, -0.05] });
const down = { eye: [0, 0, 8], target: [0, 0, 0], up: [0, 1, 0], lens: 4, calm: false };

test('every solid is closed, faces out and holds its volume', () => {
  const L = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [0, 2]];
  const cases = {
    box: [box([2, 1, 0.5]), 1, 0.001],
    'rounded box': [box([2, 1, 0.5], { round: 0.1 }), 1, 0.05],
    'a block with nothing struck off': [hewn([2, 1, 0.5], { cuts: 0 }), 1, 1e-6],
    'a block cut in half': [hewn([2, 1, 0.5], { cuts: [[0, 0, 3, 0]] }), 0.5, 1e-6],
    'a block without a corner': [hewn([2, 2, 2], { cuts: [[1, 1, 1, 2]] }), 8 - 1 / 6, 1e-6],
    // Twelve edges, 14 long in all, each losing 0.1 x 0.1 / 2; three meet and overlap by 0.75 x 0.1 cubed at each corner.
    'a block with eased edges': [hewn([2, 1, 0.5], { cuts: 0, round: 0.1 }), 1 - 14 * 0.005 + 8 * 0.75 * 0.001, 1e-5],
    'a rock': [hewn([2, 2, 2], { cuts: 24, deep: 0 }), 4 / 3 * Math.PI, 0.35],
    ball: [ball(1, { sides: 96 }), 4 / 3 * Math.PI, 0.01],
    'long ball': [ball([1, 2, 0.5], { sides: 96 }), 4 / 3 * Math.PI, 0.01],
    lathe: [lathe([[0, 0], [1, 0], [1, 2], [0, 2]], { sides: 96 }), 2 * Math.PI, 0.01],
    slab: [slab(L, 0.5), 2, 0.001],
    'slab wound the other way': [slab([...L].reverse(), 0.5), 2, 0.001],
    'slab with a hole': [slab([[0, 0], [4, 0], [4, 4], [0, 4]], 1, { holes: [[[1, 1], [3, 1], [3, 3], [1, 3]]] }), 12, 0.001],
    tube: [tube([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], 0.2, { sides: 48 }), Math.PI * 0.04 * 3, 0.12],
    clay: [clay().ball([0, 0, 0], 1).skin({ step: 0.06 }), 4 / 3 * Math.PI, 0.02],
    'clay block': [clay().block([0, 0, 0], [2, 1, 1]).skin({ step: 0.04 }), 2, 0.05],
    blob: [blob((x, y, z) => Math.hypot(x, y, z) - 1, { span: [[-1.2, -1.2, -1.2], [1.2, 1.2, 1.2]], step: 0.06 }), 4 / 3 * Math.PI, 0.02],
  };
  for (const [name, [shape, volume, within]] of Object.entries(cases)) {
    const got = solidity(shape);
    assert.equal(got.open, 0, `${name} has ${got.open} open edges`);
    share(got.volume, volume, within, name);
  }
  const pillow = solidity(cushion([[0, 0], [2, 0], [2, 2], [0, 2]], 0.6));
  assert.equal(pillow.open, 0); assert.ok(pillow.volume > 0.8 && pillow.volume < 2.4, `a cushion of ${pillow.volume}`);
});

test('a lathe with every corner sharp has a facing at each, and no box or tube has a triangle without a size', () => {
  for (const crease of [0, 0.6]) for (const outline of [[[0, 0], [0.5, 0], [0.6, 0.3], [0.35, 0.9], [0.4, 1]], [[0, 0], [0.5, 0.1], [0.7, 0.45], [0, 1.1]]]) {
    const { p, n } = lathe(outline, { crease });
    assert.ok(p.length > 0 && n.length === p.length, `a facing for each corner at crease ${crease}`);
    let without = 0;
    for (let i = 0; i < n.length; i += 3) if (!(Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) <= 1e-3)) without++;
    assert.equal(without, 0, `corners without a facing at crease ${crease}`);
  }
  const boxes = [[[2, 2, 2], 1], [[2, 2, 2], 3], [[2, 2, 1], 0.5], [[2, 2, 2], 0.999]].map(([size, round]) => [`a box of ${size} rounded by ${round}`, box(size, { round })]);
  for (const [what, { p, t }] of [...boxes, ['a tube', tube([[0, 0, 0], [0, 0, 1], [0, 0.2, 2]], 0.2)]]) {
    let flat = 0;
    for (let k = 0; k < t.length; k += 3) { const [a, b, c] = [0, 1, 2].map((j) => p.subarray(t[k + j] * 3, t[k + j] * 3 + 3)), u = [0, 1, 2].map((i) => b[i] - a[i]), v = [0, 1, 2].map((i) => c[i] - a[i]); if (!(Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) > 1e-9)) flat++; }
    assert.equal(flat, 0, `triangles without a size in ${what}`);
    assert.ok(t.length > 0 && solidity({ p, t }).open === 0, `${what} is closed`);
  }
});

test('a blob whose field answers with no number is refused, wherever it is asked', () => {
  const span = [[-1, -1, -1], [1, 1, 1]], ball = (x, y, z) => Math.hypot(x, y, z) - 0.7, on = (v) => Math.abs(v * 40 - Math.round(v * 40)) < 1e-6;
  assert.ok(blob(ball, { span, step: 0.05 }).t.length > 0);
  for (const none of [undefined, null, NaN, '1']) assert.throws(() => blob((x, y, z) => (x > 0 ? none : ball(x, y, z)), { span, step: 0.05 }), /the field gives no number at/, String(none));
  // A number at every corner of the cells and none between them, where only the facing asks.
  assert.throws(() => blob((x, y, z) => (on(x) && on(y) && on(z) ? ball(x, y, z) : NaN), { span, step: 0.05 }), /the field gives no number at/);
});

test('a blob takes three numbers of colour a corner, and refuses a tint that gives none', () => {
  const skin = (tint) => blob((x, y, z) => Math.hypot(x, y, z) - 0.7, { span: [[-1, -1, -1], [1, 1, 1]], step: 0.5, tint });
  for (const given of [[1, 0.5, 0.25], [1, 0.5, 0.25, 0.75], Float64Array.of(1, 0.5, 0.25)]) {
    const { p, c } = skin(() => given);
    same(c, Float32Array.from({ length: p.length }, (_, i) => [1, 0.5, 0.25][i % 3]), `${given.length} numbers`);
  }
  for (const none of [undefined, [1, 0.5], '#ff0000', [NaN, 0, 0]]) assert.throws(() => skin(() => none), /^Error: render blob: tint takes \(x, y, z\) => \[r, g, b\], got /, String(none));
});

test('a slab keeps every hole open, however many and in whatever order', () => {
  const block = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]], big = block(0, 0, 10);
  const grid = [1, 3, 5, 7].flatMap((x) => [1, 3, 5, 7].map((y) => block(x, y, 1)));
  // The triangles of the upper face, none turned over, add up to what the holes leave.
  const top = ({ p, t }) => { const faces = []; for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((q) => p[t[i + k] * 3 + q])); if ([a, b, c].every((v) => Math.abs(v[2] - 0.5) < 1e-6)) faces.push([a, b, c]); } return faces; };
  const twice = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (const [name, holes] of [['a grid', grid], ['a grid from the right', [...grid].reverse()], ['a row', [1, 3, 5, 7].map((x) => block(x, 4, 1))]]) {
    const faces = top(slab(big, 1, { holes }));
    assert.ok(faces.every((f) => twice(...f) > -1e-6), `${name}: a face is turned over`);
    share(faces.reduce((sum, f) => sum + twice(...f) / 2, 0), 100 - holes.length, 1e-5, name);
    // The slab is centred or not as slab leaves it: its own corner says where a hole went.
    const x0 = Math.min(...faces.flat().map((v) => v[0])), y0 = Math.min(...faces.flat().map((v) => v[1]));
    // Off the middle and the diagonals, where the cuts of a filled hole would meet.
    for (const [[x, y]] of holes) for (const [u, v] of [[0.41, 0.53], [0.2, 0.7], [0.83, 0.3], [0.6, 0.1]]) { const m = [x0 + x + u, y0 + y + v]; assert.ok(!faces.some(([a, b, c]) => twice(a, b, m) > 0 && twice(b, c, m) > 0 && twice(c, a, m) > 0), `${name}: the hole at ${x}, ${y} is covered`); }
  }
  assert.throws(() => slab(big, 1, { holes: [block(12, 1, 1)] }), /render slab: the outline crosses itself, or a hole crosses it or lies outside/);
  assert.throws(() => slab([[0, 0], [4, 4], [4, 0], [0, 4]], 1), /render slab: the outline crosses itself/);
  // The same outline small and tiny: a C of area 7.
  for (const s of [1, 1e-3, 1e-7]) {
    const { p, t } = slab([[0, 0], [3, 0], [3, 1], [1, 1], [1, 2], [3, 2], [3, 3], [0, 3]].map(([x, y]) => [x * s, y * s]), s), got = solidity({ p: Array.from(p, (v) => v / s), t });
    share(got.volume, 7, 1e-5, `a C ${3 * s} wide`); assert.equal(got.open, 0, `open edges of a C ${3 * s} wide`);
  }
  // A rounding wider than a narrow tip folds its rim, and the slab still closes.
  const pin = solidity(slab([[0, 0], [4, 0], [4.05, 1], [4.1, 0], [8, 0], [8, 2], [0, 2]], 1, { round: 0.3 }));
  near(pin.open, 0, 0, 'open edges of a folded rim');
});

test('a tube keeps its width where it bends square to its way', () => {
  const { p } = tube([[0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 3, 0], [1, 4, 0]], 0.2, { sides: 12, open: true });
  const middles = Array.from({ length: p.length / 36 }, (_, j) => [0, 1, 2].map((q) => { let s = 0; for (let k = 0; k < 12; k++) s += p[(j * 12 + k) * 3 + q]; return Math.round((s / 12) * 1e4) / 1e4 + 0; }));
  assert.deepEqual(middles, [[0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 3, 0], [1, 4, 0]], 'a ring at every place of the line');
  for (let j = 0; j < p.length / 36; j++) near(Math.hypot(...[0, 1, 2].map((q) => p[j * 36 + q] - p[(j * 12 + 6) * 3 + q])), 0.4, 1e-5, `ring ${j}`);
});

test('a scene of more than 65,536 parts gives each its own colour', () => {
  const s = stage({ sky: 1 }), one = { p: Float32Array.of(-1, 0, -1, 1, 0, -1, 0, 0, 1), n: Float32Array.of(0, -1, 0, 0, -1, 0, 0, -1, 0), t: Uint32Array.of(0, 1, 2) };
  for (let i = 0; i < 65536; i++) s.add(one, { colour: '#0000ff', gloss: 0 }, { at: [0, 1000, 0], scale: 0.001 });
  s.add(one, { colour: '#ff0000', gloss: 0 });
  const { light } = s.shoot(8, 8, { eye: [0, -2, 0], target: [0, 0, 0], samples: 1, bounces: 1 }), o = (4 * 8 + 4) * 3;
  assert.ok(light[o] > 0.3 && light[o + 2] < 0.05, `the last part is drawn as ${[...light.slice(o, o + 3)]}`);
});

test('a hewn lump has flat faces, never a hollow, and comes back from its seed', () => {
  const rock = hewn([2, 1.4, 1], { cuts: 18, seed: 4 }), { p, n, t } = rock;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((v) => v * 3), f = [n[a], n[a + 1], n[a + 2]], d = f[0] * p[a] + f[1] * p[a + 1] + f[2] * p[a + 2];
    for (const v of [b, c]) for (let q = 0; q < 3; q++) near(n[v + q], f[q], 1e-6, 'one facing over a face');
    for (let v = 0; v < p.length; v += 3) assert.ok(f[0] * p[v] + f[1] * p[v + 1] + f[2] * p[v + 2] <= d + 1e-5, 'nothing stands out past a face');
  }
  same(hewn([2, 1.4, 1], { cuts: 18, seed: 4 }).p, p, 'the same seed'); assert.notEqual(solidity(hewn([2, 1.4, 1], { cuts: 18, seed: 5 })).volume, solidity(rock).volume);
  assert.throws(() => hewn([1, 1, 1], { cuts: [[0, 0, 1, -2]] }), /render hewn: the cuts leave nothing/);
  assert.throws(() => hewn([1, 1, 1], { cuts: 2.5 }), /render hewn: cuts takes a whole number or a list of \[nx, ny, nz, d\], got 2.5/);
  for (const deep of [NaN, Infinity, -Infinity]) assert.throws(() => hewn([1, 1, 1], { deep }), /render hewn: deep takes a number, got /, String(deep));
  for (const round of [NaN, -0.1]) assert.throws(() => hewn([1, 1, 1], { round }), /render hewn: round takes a number from 0, got /, String(round));
});

test('clay cuts, melts and keeps the colour of its parts', () => {
  const whole = solidity(clay().ball([0, 0, 0], 1).skin({ step: 0.06 })).volume, bitten = solidity(clay().ball([0, 0, 0], 1).ball([1, 0, 0], 0.5, { cut: true }).skin({ step: 0.06 })).volume;
  assert.ok(bitten < whole - 0.15, `${bitten} against ${whole}`);
  const apart = solidity(clay().ball([-0.8, 0, 0], 0.7).ball([0.8, 0, 0], 0.7).skin({ step: 0.06 })).volume, melted = solidity(clay({ melt: 0.6 }).ball([-0.8, 0, 0], 0.7).ball([0.8, 0, 0], 0.7).skin({ step: 0.06 })).volume;
  assert.ok(melted > apart + 0.05, `melting fills the neck: ${melted} against ${apart}`);
  const two = clay().ball([-1, 0, 0], 0.5, { colour: '#ff0000' }).ball([1, 0, 0], 0.5, { colour: '#0000ff' }).skin({ step: 0.08 });
  for (let i = 0; i < two.p.length / 3; i++) { const left = two.p[i * 3] < 0; assert.ok(left ? two.c[i * 3] > two.c[i * 3 + 2] : two.c[i * 3 + 2] > two.c[i * 3], 'each half its own colour'); }
});

test('join and scatter hold every piece where it was put', () => {
  const one = box([1, 1, 1]), row = scatter(one, [{ at: [0, 0, 0] }, { at: [3, 0, 0], scale: 2 }, { at: [9, 0, 0], turn: [0, 0, 0.6] }]);
  share(solidity(row).volume, 1 + 8 + 1, 1e-4, 'three boxes');
  const pair = join([[ball(1, { sides: 64 }), { at: [0, 0, 0] }], [one, { at: [4, 0, 0] }]]), from = pair.p.length - one.p.length;
  share(solidity(pair).volume, 4 / 3 * Math.PI + 1, 0.01, 'a ball and a box');
  for (let i = 0; i < one.p.length; i++) near(pair.p[from + i], one.p[i] + (i % 3 ? 0 : 4), 1e-5, `number ${i} of the joined box`);
  // Every corner of the three boxes, worked out by hand from the box they repeat.
  const c = Math.cos(0.6), s = Math.sin(0.6), put = [([x, y, z]) => [x, y, z], ([x, y, z]) => [2 * x + 3, 2 * y, 2 * z], ([x, y, z]) => [c * x - s * y + 9, s * x + c * y, z]];
  assert.equal(row.p.length, 3 * one.p.length);
  put.forEach((f, k) => { for (let i = 0; i < one.p.length; i += 3) f([...one.p.slice(i, i + 3)]).forEach((v, q) => near(row.p[k * one.p.length + i + q], v, 1e-5, `box ${k}, corner ${i / 3}`)); });
  for (let i = 0; i < one.n.length; i += 3) [c * one.n[i] - s * one.n[i + 1], s * one.n[i] + c * one.n[i + 1], one.n[i + 2]].forEach((v, q) => near(row.n[2 * one.n.length + i + q], v, 1e-5, `facing ${i / 3} of the turned box`));
  const hills = terrain((x, y) => x + 2 * y, [0, 0, 4, 2], [8, 4]);
  for (let i = 0; i < hills.p.length; i += 3) near(hills.p[i + 2], hills.p[i] + 2 * hills.p[i + 1], 1e-5, 'height');
});

test('what is added to a group moves, turns and grows with it', () => {
  // A ball at the end of an arm, posed by its groups and posed by hand, give one picture.
  const look = { eye: [0, -8, 1], target: [0, 0, 1], lens: 40, samples: 1, calm: false }, posed = stage({ sky: 1 }), plain = stage({ sky: 1 });
  const arm = posed.group({ at: [0.5, 0, 1], turn: [0, -Math.PI / 2, 0], scale: 2 }), hand = arm.group({ at: [0.6, 0, 0], turn: [0, 0, 0.7] });
  hand.add(ball(0.2), { name: 'fist' }, { at: [0, 0, 0.1] });
  const place = hand.at([0, 0, 0.1]); [0.3, 0, 2.2].forEach((v, i) => near(place[i], v, 1e-9, 'its place'));
  plain.add(ball(0.4), { name: 'fist' }, { at: place });
  const [a, b] = [posed, plain].map((scene) => { const shot = scene.shoot(80, 80, look), m = shot.mask('fist'); let n = 0, sx = 0, sy = 0; for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) { const v = m(x, y); n += v; sx += v * x; sy += v * y; } return [n, sx / n, sy / n]; });
  assert.ok(a[0] > 40); a.forEach((v, i) => near(v, b[i], 1e-6, 'the same ball'));
  assert.throws(() => posed.group({ scale: [1, 2, 1] }), /render group: scale takes one number/);
});

test('under an even sky a matt ball shows its own colour, everywhere', () => {
  const s = stage({ seed: 2, sky: 1 });
  s.add(ball(1), { colour: [0.8, 0.8, 0.8], gloss: 0 });
  const shot = s.shoot(60, 60, { eye: [0, -6, 0], target: [0, 0, 0], lens: 24, samples: 32, calm: false }), want = toLinear(0.8);
  share(glance(shot), want, 0.02, 'its middle'); share(glance(shot, 15, 30), want, 0.03, 'its side'); share(glance(shot, 30, 45), want, 0.03, 'its foot');
});

test('light between walls adds up bounce by bounce', () => {
  // Inside a shell that glows 0.2 and gives back half, each bounce adds half the last.
  const s = stage({ seed: 2, sky: 0 }), half = 0.7354;
  s.add(ball(3, { sides: 64 }), { colour: [half, half, half], gloss: 0, glow: { colour: '#ffffff', power: 0.2 } });
  const look = (bounces) => glance(s.shoot(24, 24, { eye: [0, 0, 0], target: [0, 1, 0], lens: 40, samples: 16, bounces, calm: false }));
  near(toLinear(half), 0.5, 0.002, 'the colour gives back half');
  const one = look(1), three = look(3);
  share(three - one, 0.2 * (0.25 + 0.125), 0.08, 'the second and third bounce');
});

test('a lamp lights by the inverse square, the cosine and its power', () => {
  const lit = (at, x = 0) => { const s = stage({ seed: 3 }); floor(s); s.lamp({ at, radius: 0.05, colour: '#ffffff', power: 0.5 }); return glance(s.shoot(24, 24, { ...down, eye: [x, 0, 8], target: [x, 0, 0], samples: 16 })); };
  share(lit([0, 0, 1]), 0.5, 0.03, 'one unit away');
  share(lit([0, 0, 2]), 0.125, 0.03, 'two units away');
  share(lit([1.5, 0, 2]), 0.5 * 2 / (1.5 ** 2 + 4) ** 1.5, 0.03, 'aslant');
});

test('a sun lights every place alike, by the cosine', () => {
  const lit = (from, x) => { const s = stage({ seed: 3 }); floor(s); s.sun({ from, colour: '#ffffff', power: 0.8, size: 1 }); return glance(s.shoot(24, 24, { ...down, eye: [x, 0, 8], target: [x, 0, 0], samples: 16 })); };
  share(lit([0, 0, 1], 0), 0.8, 0.02, 'overhead'); share(lit([0, 0, 1], 9), 0.8, 0.02, 'and nine units off');
  share(lit([0, Math.sqrt(3), 1], 0), 0.4, 0.02, 'at sixty degrees');
});

test('a thing between a lamp and the floor stops its light, or passes the share it lets through', () => {
  const lit = (through) => { const s = stage({ seed: 3 }); floor(s); s.lamp({ at: [0, 0, 4], radius: 0.05, power: 8 }); if (through !== null) s.add(slab([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0.02), { colour: '#ffffff', gloss: 0, through }, { at: [0, 0, 2] }); return glance(s.shoot(24, 24, { ...down, eye: [0, 0, 1.9], target: [0, 0, 0], lens: 8, samples: 16, bounces: 0 })); };
  const bare = lit(null);
  share(bare, 0.5, 0.03, 'with nothing between');
  near(lit(0), 0, 0.004, 'behind a solid thing');
  const half = lit(0.5) / bare;
  assert.ok(half > 0.2 && half < 0.6, `half through lets by ${half}`);
});

test('a clear ball loses no light, turns what is behind it round, and lets a lamp through', () => {
  const view = { eye: [0, -5, 0], target: [0, 0, 0], lens: 34, calm: false }, glass = { clear: 1.5 };
  const at = (shot, x, q) => { let sum = 0; for (let j = 27; j < 33; j++) for (let i = x - 3; i < x + 3; i++) sum += shot.light[(j * shot.w + i) * 3 + q]; return sum / 36; };
  const even = stage({ sky: 1 }); even.add(ball(1, { sides: 64 }), glass);
  const lit = even.shoot(60, 60, { ...view, samples: 48 });
  for (const x of [30, 46]) near(at(lit, x, 1), 1, 0.03, 'an even sky seen through the ball at ' + x);
  const wall = stage({ sky: 1 }); wall.add(box([20, 0.1, 20]), { colour: ([x]) => (x < 0 ? '#ff0000' : '#0000ff') }, { at: [0, 6, 0] }); wall.add(ball(1, { sides: 64 }), glass);
  const turned = wall.shoot(60, 60, { ...view, samples: 16 });
  assert.ok(at(turned, 4, 0) > 0.9 && at(turned, 4, 2) < 0.1, 'beside the ball the left of the wall is red');
  assert.ok(at(turned, 22, 2) > 0.8 && at(turned, 22, 0) < 0.2, 'through its left side one sees the right of the wall');
  const under = (matter) => { const s = stage({ sky: 0 }); floor(s); if (matter) s.add(box([3, 3, 0.1]), matter, { at: [0, 0, 2] }); s.lamp({ at: [0, 0, 4], radius: 0.1, power: 10 }); return glance(s.shoot(20, 20, { eye: [0, -6, 1], target: [0, 0, 0], lens: 20, samples: 8, bounces: 0, calm: false })); };
  share(under(glass), under(null) * 0.95 ** 2, 0.01, 'the floor under a pane');
  assert.equal(under({}), 0);
  assert.throws(() => stage().add(ball(1), { clear: 0.5 }), /clear takes 1.5 for glass/);
});

test('lights shot apart add up to the picture, and mix weighs each of them', () => {
  const room = (leave = '') => {
    const s = stage({ seed: 5, sky: leave === 'sky' ? 0 : { top: '#8899bb', horizon: '#ddccbb', power: 0.4 } });
    floor(s, { colour: '#c8b8a0' }); s.add(ball(0.5), { colour: '#aa6644' }, { at: [0, 0, 0.5] }); s.add(ball(0.2), { colour: '#222222', glow: { colour: '#66aaff', power: 1.5 }, name: 'bead' }, { at: [0.9, -0.3, 0.2] });
    if (leave !== 'key') s.lamp({ at: [-1.5, -1.5, 2], radius: 0.3, colour: '#ffd9a0', power: 5, name: 'key' });
    if (leave !== 'bulb') s.lamp({ at: [-0.8, 0.6, 0.5], radius: 0.18, colour: '#ff9966', power: 0.6, seen: true, name: 'bulb' });
    if (leave !== 'sun') s.sun({ from: [1, 0.4, 1], colour: '#cfe0ff', power: 0.3 });
    return s;
  };
  const view = { eye: [0, -4, 1.6], target: [0, 0, 0.4], lens: 44, samples: 48 }, whole = room().shoot(64, 48, view), shot = room().shoot(64, 48, { ...view, apart: true });
  assert.deepEqual(shot.lights, ['key', 'bulb', 'sun 1', 'sky', 'glow']); assert.equal(whole.lights, null);
  // Eight by eight pixels at a time, so that the noise of few paths does not count.
  const cells = (get) => { const out = []; for (let j = 0; j < 48; j += 8) for (let i = 0; i < 64; i += 8) { let v = 0; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const c = get(i + x + 0.5, j + y + 0.5); v += toLinear(c[0]) + toLinear(c[1]) + toLinear(c[2]); } out.push(v / 192); } return out; };
  const flat = { exposure: 0.2, shoulder: 0 }, alike = (a, b, what) => { const want = cells(b); cells(a).forEach((v, i) => near(v, want[i], 0.006, `${what}, square ${i}`)); };
  alike(shot.develop(flat), whole.develop(flat), 'the sum of the lights');
  for (const [name, leave] of [['key', 'key'], ['sun 1', 'sun'], ['sky', 'sky']]) alike(shot.develop({ ...flat, mix: { [name]: 0 } }), room(leave).shoot(64, 48, view).develop(flat), `without ${name}`);
  const key = shot.develop({ ...flat, mix: { bulb: 0, 'sun 1': 0, sky: 0, glow: 0 } }), blue = shot.develop({ ...flat, mix: { key: [0, 0, 2], bulb: 0, 'sun 1': 0, sky: 0, glow: 0 } }), at = [20.5, 40.5];
  assert.deepEqual(blue(...at).slice(0, 2), [0, 0]); near(toLinear(blue(...at)[2]), 2 * toLinear(key(...at)[2]), 1e-6, 'twice the blue of one lamp');
  // A lamp that shows still stands before what is behind it, lit or not.
  const [x, y] = shot.project([-0.8, 0.6, 0.5]); assert.ok(Math.max(...key(x, y)) < 0.02, `${key(x, y)} shines through the bulb`);
  assert.throws(() => shot.develop({ mix: { kye: 2 } }), /render develop: no light is named "kye"; this shot has key, bulb, sun 1, sky, glow/);
  assert.throws(() => shot.develop({ mix: { key: -1 } }), /render develop: mix takes a number or \[r, g, b\] from 0 for key, got -1/);
  assert.throws(() => whole.develop({ mix: { key: 2 } }), /render develop: mix weighs lights shot apart; shoot with apart: true/);
});

test('a figure over a painted set has no seam, and a set of another size is refused', () => {
  const s = stage({ seed: 1 }), W = 60, H = 60;
  s.add(ball(1), { colour: '#ffffff', glow: '#ffffff', gloss: 0 });
  const shot = s.shoot(W, H, { eye: [0, -6, 0], target: [0, 0, 0], samples: 16, calm: false }), set = sheet(W, H, { ground: '#ffffff' });
  // White light over a white set: wherever its edge crosses a pixel, that pixel is as white as both.
  const over = sheet(W, H, { ground: shot.develop({ exposure: 4, shoulder: 0, back: set }) }), least = Math.min(...over.px);
  assert.ok(least > 0.97, `the darkest pixel is ${least}`);
  // A set with another colour at every pixel comes through in its place, round the figure.
  const many = sheet(W, H, { ground: '#ffffff' }); for (let i = 0; i < W * H; i++) many.px.set([(i % W) / W, Math.floor(i / W) / H, 0.5], i * 3);
  const seen = shot.develop({ shoulder: 0, back: many });
  for (const [x, y] of [[0, 0], [59, 0], [7, 2], [3, 40], [0, 59], [59, 59]]) seen(x + 0.5, y + 0.5).forEach((v, q) => near(v, many.px[(y * W + x) * 3 + q], 1e-3, `pixel ${x}, ${y}, part ${q}`));
  assert.throws(() => shot.develop({ back: sheet(10, 10) }), /render develop: back is a sheet of 10 x 10 and the shot 60 x 60/);
});

test('film keeps middle grey, deepens the dark and lets strong light pale to white', () => {
  // A wall lit evenly by the sky alone shows the light it is given.
  const wall = (sky, film, exposure = 1) => { const s = stage({ seed: 1, sky }); floor(s, { colour: '#ffffff' }); return s.shoot(8, 8, down).develop({ film, exposure, shoulder: 0 })(4.5, 4.5).map(toLinear); };
  const grey = wall(0.18, 1), dark = wall(0.02, 1), warm = wall('#ff8020', 1, 6), plain = wall('#ff8020', 0, 6), dull = wall('#806850', 1, 0.5), own = wall('#806850', 0, 0.5);
  for (const v of grey) near(v, 0.18, 0.004, 'middle grey');
  for (const v of dark) assert.ok(v < 0.014 && v > 0.006, `a dark of 0.02 comes out ${v}`);
  near(plain[2] / plain[0], toLinear(0x20 / 255) * 6, 0.02, 'without film the weak colour stays weak'); assert.ok(warm[2] > 0.45 && warm[2] < warm[1] && warm[1] < warm[0] + 1e-9, `strong orange light on film: ${warm}`);
  near(dull[0] / dull[2], own[0] / own[2], 0.35, 'a dull colour keeps its hue');
  const half = wall('#ff8020', 0.5, 6); near(half[2], (warm[2] + plain[2]) / 2, 0.01, 'half of the film');
  const s = stage(); s.add(ball(1)); assert.throws(() => s.shoot(8, 8, down).develop({ film: 2 }), /render develop: film takes 0 to 1, got 2/);
});

test('lit tells how bright the light is whatever the colour, and joints darken only where things meet', () => {
  const s = stage({ seed: 1, sky: 0.02 });
  s.add(box([4, 4, 0.1]), { colour: ([x]) => (x < 0 ? '#e8e0d0' : '#5a3020'), gloss: 0 }, { at: [0, 0, -0.05] }); s.add(box([4, 0.1, 2]), { colour: '#cccccc', gloss: 0 }, { at: [0, 1, 1] }); s.sun({ from: [0, -1, 1], power: 0.6 });
  const shot = s.shoot(240, 160, { eye: [0, -4, 2.4], target: [0, 0.4, 0.4], lens: 34, samples: 8 }), L = shot.lit(), J = shot.joints({ reach: 0.3, power: 0.9 }), at = (f, p) => f(...shot.project(p));
  near(at(L, [-0.6, -0.4, 0]), at(L, [0.6, -0.4, 0]), 0.03, 'pale and dark floor under one sun');
  assert.ok(at(shot.develop(), [-0.6, -0.4, 0])[0] > at(shot.develop(), [0.6, -0.4, 0])[0] + 0.2, 'their colours differ');
  near(at(J, [0.2, -0.6, 0]), 1, 0.02, 'open floor'); near(at(J, [0.2, 0.95, 1.2]), 1, 0.02, 'open wall');
  assert.ok(at(J, [0.2, 0.9, 0]) < 0.6, `the joint of floor and wall is ${at(J, [0.2, 0.9, 0])}`); assert.ok(at(J, [0.2, 0.9, 0]) < at(J, [0.2, 0.75, 0]) - 0.1, 'it fades with distance');
  assert.throws(() => shot.joints({ reach: 0 }), /render joints: takes \{ reach above 0, power 0 to 1 \}/);
});

test('project says where a place falls, and mask and depth agree with it', () => {
  const s = stage({ sky: 1 });
  s.add(ball(0.2), { name: 'mark' }, { at: [0.7, 1, 0.4] });
  s.add(ball(0.2), { name: 'other' }, { at: [-0.7, 1, -0.4] });
  const shot = s.shoot(120, 90, { eye: [0.3, -5, 0.6], target: [0, 0, 0], lens: 30, samples: 4 }), [px, py, far] = shot.project([0.7, 1, 0.4]), mask = shot.mask('mark'), all = shot.mask();
  let n = 0, sx = 0, sy = 0, both = 0;
  for (let y = 0; y < 90; y++) for (let x = 0; x < 120; x++) { const v = mask(x + 0.5, y + 0.5); n += v; sx += v * (x + 0.5); sy += v * (y + 0.5); both += all(x + 0.5, y + 0.5); }
  assert.ok(n > 20, `only ${n} pixels of it`);
  near(sx / n, px, 0.6, 'x'); near(sy / n, py, 0.6, 'y'); near(both / n, 2, 0.15, 'two of them in all');
  near(shot.depth[Math.floor(py) * 120 + Math.floor(px)], far - 0.2, 0.06, 'depth');
  assert.throws(() => shot.mask('nothing'), /render mask: no part is named "nothing"/);
});

test('contour draws where things end, not over the sky or a smooth form', () => {
  const s = stage({ sky: 1 });
  s.add(ball(1, { sides: 96 }), { gloss: 0 });
  const shot = s.shoot(120, 120, { eye: [0, -6, 0], target: [0, 0, 0], lens: 30, samples: 8 }), line = shot.contour({ width: 2 });
  assert.ok(line(3, 3) < 0.05 && line(60, 3) < 0.05, `the sky is drawn: ${line(3, 3)}`);
  assert.ok(line(60, 60) < 0.05, `its middle is drawn: ${line(60, 60)}`);
  let most = 0;
  for (let x = 0; x < 60; x++) most = Math.max(most, line(x, 60));
  assert.ok(most > 0.6, `its outline is not: ${most}`);
});

test('a thing out of focus is blurred, and one in focus is not', () => {
  const edge = (focus) => { const s = stage({ sky: 1 }); s.add(box([2, 0.1, 4]), { colour: '#000000', gloss: 0 }, { at: [1, 0, 0] }); const shot = s.shoot(120, 40, { eye: [0, -5, 0], target: [0, 0, 0], lens: 20, samples: 32, aperture: 0.25, focus, calm: false }); let n = 0; for (let x = 0; x < 120; x++) { const v = shot.cover[20 * 120 + x]; if (v > 0.1 && v < 0.9) n++; } return n; };
  const sharp = edge([0, 0, 0]), soft = edge([0, 12, 0]);
  // A lens of radius 0.25 focused 17 units away blurs a thing at 5 by a disc of
  // 0.25 * 12 / 17 units, 4 pixels here; a tenth to nine tenths of it is 1.37 radii.
  assert.ok(sharp <= 1, `${sharp} pixels of edge in focus`); near(soft, 5.5, 1.5, 'pixels of edge out of it');
});

test('one seed gives one picture, by numbers', () => {
  const shoot = (seed) => { const s = stage({ seed, sky: 0.3 }); floor(s); s.add(ball(0.6), { rough: 0.2 }, { at: [0, 0, 0.6] }); s.lamp({ at: [2, -2, 3], radius: 0.4, power: 6 }); return s.shoot(40, 30, { eye: [0, -5, 2], target: [0, 0, 0.5], samples: 4 }).light; };
  const a = shoot(5);
  same(shoot(5), a, 'the light of the same seed');
  assert.ok(shoot(6).some((v, i) => v !== a[i]), 'another seed is another picture');
});

test('what a scene does not know is refused by name', () => {
  assert.throws(() => box([1, 0, 1]), /render box: size takes \[x, y, z\] above 0/);
  assert.throws(() => lathe([[-1, 0], [1, 1]]), /render lathe: takes an outline/);
  assert.throws(() => slab([[0, 0], [1, 1]], 1), /render slab: takes an outline/);
  for (const sides of [2, 7.5, Infinity, NaN]) for (const [name, make] of [['ball', () => ball(1, { sides })], ['lathe', () => lathe([[1, 0], [1, 1]], { sides })], ['tube', () => tube([[0, 0, 0], [1, 0, 0]], 0.1, { sides })]]) assert.throws(make, new RegExp(`render ${name}: sides takes a whole number from 3, got ${sides}`));
  for (const steps of [0, 1.5, Infinity]) for (const [name, make] of [['box', () => box([1, 1, 1], { round: 0.1, steps })], ['slab', () => slab([[0, 0], [1, 0], [0, 1]], 1, { round: 0.1, steps })]]) assert.throws(make, new RegExp(`render ${name}: steps takes a whole number above 0, got ${steps}`));
  assert.throws(() => stage().sun({ from: [0, 0, 0] }), /render sun: from takes a direction, not/);
  assert.throws(() => clay().skin(), /render clay: has no part yet/);
  assert.throws(() => clay().ball([0, 0, 0], 1, { color: 'red' }), /render clay ball: no option color/);
  const s = stage();
  assert.throws(() => s.shoot(10, 10, { eye: [0, -1, 0], target: [0, 0, 0] }), /render shoot: the scene has no shape yet/);
  assert.throws(() => s.add(ball(1), { color: '#ff0000' }), /render add: no option color; it takes colour/);
  assert.throws(() => s.add(ball(1), { rough: 2 }), /render add: rough takes 0 to 1, got 2/);
  assert.throws(() => s.lamp({ radius: 1 }), /render lamp: takes \{ at/);
  assert.throws(() => s.lamp({ at: [0, 0, 1], strength: 2 }), /render lamp: no option strength; it takes at/);
  assert.throws(() => s.sun({ at: [0, 0, 1] }), /render sun: no option at; it takes from/);
  s.add(ball(1));
  assert.throws(() => s.shoot(10, 10, { eye: [0, -1, 0] }), /render shoot: takes \{ eye/);
  assert.throws(() => s.shoot(10, 10, { eye: [0, -1, 0], target: [0, 0, 0], sample: 3 }), /render shoot: no option sample/);
  const shot = s.shoot(4, 4, { eye: [0, -4, 0], target: [0, 0, 0], samples: 1 });
  assert.throws(() => shot.develop({ filmic: 1 }), /render develop: no option filmic; it takes exposure/);
  for (const f of ['lit', 'joints', 'contour']) assert.throws(() => shot[f]({ size: 1 }), new RegExp(`render ${f}: no option size`));
});

test('light through a thin pane takes the colour the pane has there, also from a function', () => {
  // A white floor under a pane; the light is read below its middle, or `aside`
  // of it, one unit away from the middle of the scene.
  const under = (colour, aside = 0) => {
    const s = stage({ seed: 3, sky: 0 });
    s.add(box([4, 4, 0.1]), { colour: '#ffffff' }, { at: [0, 0, -0.05] });
    s.add(box([1.6, 1.6, 0.01]), { colour, through: 0.9 }, { at: [1 + aside, 0, 1.2] });
    s.lamp({ at: [1, 0, 3], radius: 0.1, power: 20 });
    const { light } = s.shoot(16, 12, { eye: [1, -3, 0.6], target: [1, 0, 0], lens: 50, samples: 16 }), o = (6 * 16 + 8) * 3;
    return [...light.slice(o, o + 3)];
  };
  const plain = under([0.8, 0.1, 0.1]), made = under(() => [0.8, 0.1, 0.1]);
  // The light crosses the pane right of its middle, then left of it.
  const half = ([x]) => (x < 0 ? [0.1, 0.1, 0.8] : [0.8, 0.1, 0.1]), right = under(half, -0.4), left = under(half, 0.4);
  assert.ok(plain[0] > plain[1] * 3, `red light, got ${plain}`);
  made.forEach((v, q) => assert.ok(Math.abs(v - plain[q]) < 1e-6, `${made}, not ${plain}`));
  assert.ok(right[0] > right[2] * 3, `red light, got ${right}`);
  assert.ok(left[2] > left[0] * 3, `blue light, got ${left}`);
});

test('terrain and tube refuse what would give places that are no number, or never end', () => {
  const flat = () => 0, line = [[0, 0, 0], [0, 0, 1], [0, 0, 2]];
  for (const cells of [[Infinity, 2], [2.5, 2], [0, 2], [2, -1], [2, NaN], [3000, 3000]]) assert.throws(() => terrain(flat, [0, 0, 1, 1], cells), /terrain.*cells/, String(cells));
  for (const span of [[0, 0, 0, 1], [0, 1, 1, 1], [0, 0, Infinity, 1]]) assert.throws(() => terrain(flat, span, [2, 2]), /terrain.*span/, String(span));
  assert.equal(terrain(flat, [0, 0, 1, 1], [1, 1]).t.length, 6);
  for (const radius of [[1, 1], undefined, () => NaN, [1, Infinity, 1]]) assert.throws(() => tube(line, radius), /tube.*radius/, String(radius));
  assert.ok(tube(line, [1, 0, 1]).p.every(Number.isFinite), 'a bar may narrow to nothing');
});

test('a lamp in a group grows with it', () => {
  // The lamp shows, so its disc in the picture tells its size.
  const wide = (add) => { const s = stage({ seed: 1, sky: 0 }); s.add(box([0.1, 0.1, 0.1]), {}, { at: [0, -9, 0] }); add(s); const { light } = s.shoot(120, 90, { eye: [0, -6, 0], target: [0, 0, 0], samples: 4, calm: false }); let n = 0; for (let x = 0; x < 120; x++) if (light[(45 * 120 + x) * 3] > 0.01) n++; return n; };
  const own = { at: [0, 0, 0], radius: 0.2, power: 1, seen: true };
  const alone = wide((s) => s.lamp({ ...own, radius: 0.6 }));
  assert.ok(alone > 10, `${alone} pixels`);
  assert.equal(wide((s) => s.group({ scale: 3 }).lamp(own)), alone);
  assert.equal(wide((s) => s.group({ scale: 1.5 }).group({ scale: 2 }).lamp(own)), alone, 'a group in a group');
  const { radius, ...bare } = own;
  assert.equal(wide((s) => s.group({ scale: 6 }).lamp(bare)), alone, 'also with the radius a lamp has when none is asked');
});

test('a rounding under 0, or a place with a gap in it, is refused instead of bending the shape', () => {
  const square = [[0, 0], [2, 0], [2, 2], [0, 2]];
  for (const round of [-1, NaN]) {
    assert.throws(() => box([2, 2, 2], { round }), /render box: round takes a number from 0/, `box ${round}`);
    assert.throws(() => slab(square, 1, { round }), /render slab: round takes a number from 0/, `slab ${round}`);
  }
  assert.equal(Math.max(...box([2, 2, 2], { round: 9 }).p), 1, 'one too wide is as wide as fits');
  const gap = [1, , 1];
  assert.throws(() => ball(gap), /render ball/); assert.throws(() => box(gap), /render box: size/);
  assert.throws(() => stage().add(ball(1), {}, { at: gap }), /render add: a place is/);
});

test('a terrain asks nothing of its height beyond its span that it cannot do without', () => {
  const { p, n } = terrain((x, y) => Math.sqrt(x) + Math.sqrt(1 - y), [0, 0, 1, 1], [4, 4]);
  assert.ok(p.every(Number.isFinite) && n.every(Number.isFinite));
  // On an edge the slope is that of the cell inside: from 0 to 0.5 over a quarter.
  near(-n[0] / n[2], 2, 1e-5, 'slope at the first corner');
  assert.throws(() => terrain((x) => Math.sqrt(x - 0.5), [0, 0, 1, 1], [4, 4]), /render terrain: height gives no number at 0, 0/);
});

test('a line or an outline that leaves a shape no body is refused', () => {
  const block = [[0, 0], [4, 0], [4, 4], [0, 4]];
  assert.throws(() => tube([[0, 0, 0], [1, 0, 0]], 0.2, { closed: true }), /render tube: a closed line takes three places or more/);
  for (const line of [[[0, 0, 0], [1, 0, 0], [0, 0, 0]], [[0, 0, 0], [0, 0, 0]], [[0, 0, 0], [0, 0, 0], [1, 0, 0]]]) assert.throws(() => tube(line, 0.2), /render tube: the line has no direction at place \d/, JSON.stringify(line));
  assert.equal(solidity(tube([[0, 0, 0], [1, 0, 0], [0, 1, 0]], 0.05, { closed: true })).open, 0);
  for (const flat of [[[0, 0], [1, 0], [2, 0]], [[0, 0], [0.1, 0.3], [0.2, 0.6]], [[0, 0], [0, 0], [0, 0]]]) {
    assert.throws(() => slab(flat, 1), /render slab: the outline encloses nothing/, JSON.stringify(flat));
    assert.throws(() => slab(block, 1, { holes: [flat.map(([x, y]) => [x + 1, y + 1])] }), /render slab: a hole encloses nothing/, JSON.stringify(flat));
  }
  assert.ok(slab([[0, 0], [1, 0], [1, 0.001], [0, 0.001]], 1).t.length, 'a thin strip is a shape');
});

test('a shape keeps its facings at any size, and a cushion thinner than its step keeps its skin', () => {
  const line = [[0, 0], [1, 0], [1, 1], [0, 1]], one = lathe(line).n;
  for (const k of [1e-3, 1e-5, 1e-7]) { const n = lathe(line.map((q) => q.map((v) => v * k))).n; assert.equal(n.length, one.length); assert.ok(n.every((v, i) => Math.abs(v - one[i]) < 1e-3), `at ${k} of its size`); }
  for (const thick of [0.01, 0.05, 0.1, 0.12]) { const c = cushion([[0, 0], [2, 0], [2, 2], [0, 2]], thick, { step: 0.1 }), z = c.p.filter((_, i) => i % 3 === 2); near(Math.max(...z), thick / 2, thick * 0.1, `the top of a cushion ${thick} thick`); near(Math.min(...z), -thick / 2, thick * 0.1, 'and its foot'); }
  assert.throws(() => slab([[0, 0], [1, 0], [0, 1]], Infinity), /render slab:/); assert.throws(() => cushion([[0, 0], [1, 0], [0, 1]], Infinity), /render cushion: takes a thickness above 0/);
});

test('a cushion of too many cells is refused before any is measured', () => {
  for (const step of [1e-6, -1, NaN]) assert.throws(() => cushion([[0, 0], [2, 0], [2, 2], [0, 2]], 0.6, { step }), /render cushion: step/, String(step));
});

test('a sky given as a function is among the lights, wherever it shines', () => {
  const s = stage({ sky: (d) => [Math.abs(d[0] * d[1]), 0, 0] }); s.add(ball(1));
  const shot = s.shoot(16, 16, { eye: [0, -4, 0], target: [0, 0, 0], samples: 2, apart: true });
  assert.deepEqual(shot.lights, ['sky']);
});

test('a rounding wider than a slab has room for is as wide as fits', () => {
  // What is left flat on top, under 0 where the face is turned over.
  const flat = ({ p, t }) => { let sum = 0; for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((q) => p[t[i + k] * 3 + q])); if ([a, b, c].every((v) => v[2] === 1)) sum += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2; } return sum; };
  const bar = [[0, 0], [1, 0], [1, 4], [0, 4]];
  for (const [round, left] of [[0.4, 0.2 * 3.2], [0.5, 0], [0.75, 0], [1, 0]]) near(flat(slab(bar, 2, { round })), left, 1e-5, `round ${round}`);
  assert.deepEqual([...slab(bar, 2, { round: 0.5 }).p], [...slab(bar, 2, { round: 1 }).p], 'and what fits is found exactly in a bar');
  // A slanted thin bar has its room too, though few places lie inside it.
  const thin = [[0, 0], [3, 3], [2.99, 3.01], [-0.01, 0.01]], got = Math.min(...slab(thin, 2, { round: 0.004 }).p.filter((_, i) => i % 3 === 2));
  assert.equal(got, -1); assert.equal(solidity(slab(thin, 2, { round: 0.5 })).open, 0);
});

test('a skin stays within its span, and a span or a step that measures nothing is refused', () => {
  const ballAt = (x, y, z) => Math.hypot(x, y, z) - 1, span = [[-1, -1, -1], [1, 1, 1]];
  assert.throws(() => blob((x) => x - 1.1, { span: [[0, 0, 0], [1, 1, 1]], step: 0.6 }), /render blob: the field has no skin inside span/);
  const skin = blob(ballAt, { span, step: 0.3 });
  assert.ok(skin.p.every((v) => Math.abs(v) <= 1 + 1e-6), `${Math.max(...skin.p)}`); assert.equal(solidity(skin).open, 0);
  for (const step of [-1, NaN, Infinity]) assert.throws(() => blob(ballAt, { span, step }), /render blob: step takes a number above 0/, String(step));
  assert.throws(() => blob(ballAt, { span: [span[1], span[0]] }), /render blob: span takes its lower corner first/);
  for (const thick of [0, -1, NaN]) assert.throws(() => cushion([[0, 0], [2, 0], [2, 2], [0, 2]], thick), /render cushion: takes a thickness above 0/, String(thick));
});

test('the ends of a round bar close, however thin it is', () => {
  for (const radius of [0.2, 1e-6]) {
    const { p, t } = tube([[0, 0, 0], [1, 0, 0]], radius), met = new Map(), key = (i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]].map((v) => v + 0).join();
    for (let i = 0; i < t.length; i += 3) { const w = [0, 1, 2].map((k) => key(t[i + k])); if (new Set(w).size < 3) continue; for (let k = 0; k < 3; k++) { const e = [w[k], w[(k + 1) % 3]].sort().join('|'); met.set(e, (met.get(e) || 0) + 1); } }
    assert.equal([...met.values()].filter((n) => n !== 2).length, 0, `radius ${radius}`);
    const ends = [...met.keys()].flatMap((e) => e.split('|').map((v) => Number(v.split(',')[0])));
    assert.ok(ends.some((x) => x <= 0) && ends.some((x) => x >= 1), `radius ${radius} has faces at both ends`);
  }
});

test('a terrain faces up whichever way its span runs', () => {
  for (const span of [[0, 0, 1, 1], [1, 0, 0, 1], [0, 1, 1, 0], [1, 1, 0, 0]]) {
    const { p, n, t } = terrain((x) => 0.1 * x, span, [2, 2]);
    for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => [p[t[i + k] * 3], p[t[i + k] * 3 + 1]]); assert.ok((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0, `${span}: a face looks down`); }
    assert.ok(n[2] > 0); near(n[0] / n[2], -0.1, 1e-6, `${span}: slope`);
  }
  // A height known only within its span, whose far end a sum of steps misses by the last digit.
  for (let i = 1; i < 200; i++) { const x0 = i / 10, x1 = x0 + 0.3; assert.ok(terrain((x) => Math.sqrt(x - x0) + Math.sqrt(x1 - x), [x0, 0, x1, 1], [1, 1]).n.every(Number.isFinite), `from ${x0}`); }
});

test('no rounding turns part of a slab over, whatever its outline', () => {
  // Seven stars that once came out with a piece of their upper face looking down, and more by chance.
  let seed = 7, seen = 0; const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 200; k++) {
    const n = 3 + Math.floor(next() * 9), from = next() * 6, star = Array.from({ length: n }, (_, i) => { const a = from + ((i + next() * 0.6) / n) * 2 * Math.PI, r = 0.25 + next(); return [r * Math.cos(a), r * Math.sin(a)]; }), round = 0.02 + next() * 0.4;
    const { p, t } = slab(star, 1, { round }); let turned = 0;
    for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [0, 1, 2].map((q) => [0, 1, 2].map((j) => p[t[i + q] * 3 + j])); if ([a, b, c].every((v) => v[2] === 0.5)) { seen++; turned += Math.max(0, (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])) / 2; } }
    assert.ok(turned < 1e-6, `star ${k}, round ${round}: ${turned} looks down`);
  }
  assert.ok(seen > 500, `${seen} faces`);
});

test('a bar that narrows is lit as the cone it is', () => {
  const { p, n } = tube([[0, 0, 0], [1, 0, 0], [2, 0, 0]], [0.6, 0.4, 0.2], { open: true });
  for (let i = 0; i < p.length; i += 3) { const r = Math.hypot(p[i + 1], p[i + 2]), l = Math.hypot(1, 0.2); [0.2 / l, p[i + 1] / r / l, p[i + 2] / r / l].forEach((v, q) => near(n[i + q], v, 1e-5, `corner ${i / 3}`)); }
  const even = tube([[0, 0, 0], [1, 0, 0]], 0.3, { open: true }); for (let i = 0; i < even.n.length; i += 3) near(even.n[i], 0, 1e-9, 'an even bar');
});

test('a part of clay without a colour is grey, whatever was put before it', () => {
  const side = (list) => { const c = clay(); for (const [x, colour] of list) c.ball([x, 0, 0], 0.4, colour ? { colour } : {}); const s = c.skin({ step: 0.1 }), out = { left: new Set(), right: new Set() }; for (let i = 0; i < s.p.length; i += 3) out[s.p[i] < 0 ? 'left' : 'right'].add(s.c.slice(i, i + 3).join()); return { left: [...out.left], right: [...out.right] }; };
  const one = side([[-1, '#ff0000'], [1, null]]), other = side([[1, null], [-1, '#ff0000']]);
  assert.deepEqual(one, other); assert.deepEqual(one, { left: ['1,0,0'], right: ['0.5,0.5,0.5'] });
});

test('a skin asks its field nothing beyond the span', () => {
  const known = (x, y, z) => ([x, y, z].every((v) => v >= 0 && v <= 1) ? x + y + z - 1.4 : NaN);
  for (const step of [0.5, 0.3, 0.07]) { const { p, n } = blob(known, { span: [[0, 0, 0], [1, 1, 1]], step }); assert.ok(p.length, `step ${step}`); for (let i = 0; i < n.length; i++) near(n[i], 1 / Math.sqrt(3), 1e-4, `step ${step}, facing ${i}`); }
});

test('a sliver is rounded without looking at more than a few places', () => {
  for (const turn of [0, 0.5]) {
    const c = Math.cos(turn), s = Math.sin(turn), wide = 1e-5, began = process.cpuUsage().user, { p } = slab([[0, 0], [1, 0], [1, wide], [0, wide]].map(([x, y]) => [c * x - s * y, s * x + c * y]), 1, { round: 0.1 });
    assert.ok(p.length && p.every(Number.isFinite)); assert.ok(process.cpuUsage().user - began < 1.5e6, `turned by ${turn}`);
  }
});

test('a skin of clay is whole however far its parts swell together', () => {
  const c = clay({ melt: 1 }); for (let i = 0; i < 3; i++) c.ball([0, 0, 0], 1);
  // Three balls in one place: 1 swells by a quarter, then by what the third still reaches.
  const skin = c.skin(), { open } = solidity(skin); assert.equal(open, 0);
  let far = 0; for (let i = 0; i < skin.p.length; i += 3) far = Math.max(far, Math.hypot(...skin.p.slice(i, i + 3)));
  near(far, 1.390625, 0.01);
});

test('a field keeps its skin however small its numbers', () => {
  const of = (scale) => blob((x, y, z) => (z - 0.5) * scale, { span: [[0, 0, 0], [1, 1, 1]], step: 0.23 });
  assert.deepEqual([...of(1e-50).t], [...of(1).t]);
});

test('a terrain takes a height that refuses every place beyond its span', () => {
  const { n } = terrain((x, y) => { if (x < 0 || x > 1 || y < 0 || y > 1) throw new Error('outside'); return x; }, [0, 0, 1, 1], [1, 1]);
  for (let i = 0; i < n.length; i += 3) { near(n[i], -Math.SQRT1_2, 1e-6); near(n[i + 2], Math.SQRT1_2, 1e-6); }
  assert.throws(() => terrain(() => { throw new Error('no height'); }, [0, 0, 1, 1], [1, 1]), /no height/);
});

test('a closed bar joins its last ring to its first without a twist', () => {
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => a.map((v) => v / Math.hypot(...a)), less = (a, b) => a.map((v, q) => v - b[q]);
  const square = [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]], loop = Array.from({ length: 80 }, (_, i) => { const a = (i / 80) * 2 * Math.PI; return [Math.cos(a) * (3 + Math.cos(3 * a)), Math.sin(a) * (3 + Math.cos(3 * a)), 1.2 * Math.sin(3 * a + 0.4) + Math.sin(2 * a)]; });
  for (const [name, line, most] of [['square', square, 1e-4], ['upright square', square.map(([x, y]) => [x, 0, y]), 1e-4], ['bent loop', loop, 0.1]]) {
    const n = line.length, { p } = tube(line, 0.2, { sides: 12, closed: true }), way = (i) => unit(less(line[(i + 1) % n], line[(i + n - 1) % n])), out = (i) => unit(less([...p.slice(i * 36, i * 36 + 3)], line[i]));
    for (let i = 0; i < n; i++) {
      // The first corner of a ring, turned as the bar turns, is where the next ring has its own.
      const j = (i + 1) % n, from = way(i), to = way(j), e = out(i), k = dot(e, to) / (1 + dot(from, to)), carried = e.map((v, q) => v - k * (from[q] + to[q]));
      const twist = Math.acos(Math.min(1, Math.max(-1, dot(carried, out(j))))); assert.ok(twist < Math.max(most, 1e-3), `${name}: ring ${i} to ${j} turns by ${twist}`);
    }
  }
});

test('clay of too many cells is refused before its walls are looked at', () => {
  assert.throws(() => clay().ball([0, 0, 0], 1).skin({ step: 1e-10 }), /render blob: span and step make .* cells; use a longer step/);
  assert.throws(() => clay().ball([0, 0, 0], 1).skin({ step: -1 }), /render blob: /);
});

test('a field that gives no number inside the span is refused with the place', () => {
  const span = [[-1.5, -1.5, -1.5], [1.5, 1.5, 1.5]];
  for (const from of [0, 0.9]) assert.throws(() => blob((x, y, z) => (x > from ? NaN : Math.hypot(x, y, z) - 1), { span, step: 0.1 }), /render blob: the field gives no number at -?[\d.]+, -?[\d.]+, -?[\d.]+/);
  // Far away a field may say that nothing is near.
  assert.ok(blob((x, y, z) => { const d = Math.hypot(x, y, z) - 1; return d > 0.4 ? Infinity : d; }, { span, step: 0.1 }).p.every(Number.isFinite));
});

test('varnish shines smoothly over relief, and neither adds light nor loses it', () => {
  // Under a sky of 1 a white thing is 1 with whatever lies over it.
  const white = (matter) => { const s = stage({ sky: 1 }); s.add(ball(1, { sides: 64 }), { colour: '#ffffff', gloss: 0, ...matter }); return glance(s.shoot(40, 40, { eye: [0, -8, 0], target: [0, 0, 0], lens: 10, samples: 64, bounces: 4, calm: false }), 20, 20, 12); };
  near(white({ coat: 1 }), 1, 0.01, 'white under varnish'); near(white({ coat: { amount: 0.5, rough: 0.3 } }), 1, 0.01, 'white under half of it');
  // On a black floor only the varnish shines: the same over deep relief as over none.
  const floor = (matter) => { const s = stage({ sky: 0 }); s.add(box([4, 4, 0.1]), { colour: '#000000', gloss: 0, ...matter }); s.lamp({ at: [0, 2, 2], radius: 0.4, power: 20 }); return s.shoot(40, 30, { eye: [0, -2, 2], target: [0, 0, 0], samples: 16, calm: false }).light; };
  const bump = (x, y) => 0.02 * Math.sin(x * 40) * Math.sin(y * 40), shiny = floor({ coat: 0.8, bump });
  assert.ok(Math.max(...shiny) > 0.5, 'the lamp shows in the varnish'); assert.ok(Math.max(...floor({ bump })) < 1e-6, 'and nowhere without it');
  same(shiny, floor({ coat: 0.8 }));
  for (const coat of [-0.1, 2, { amount: 0.5, rough: 3 }, { thick: 1 }]) assert.throws(() => stage().add(ball(1), { coat }), /render add/, JSON.stringify(coat));
});

test('how rough a part is and its gloss may change from place to place', () => {
  const view = { eye: [0, -3, 3], target: [0, 0, 0], samples: 8, calm: false }, floor = (matter) => { const s = stage({ sky: '#8090a0' }); s.add(box([4, 4, 0.1]), { colour: '#806040', ...matter }); s.lamp({ at: [0, 2, 2], radius: 0.4, power: 9 }); return s.shoot(40, 30, view); };
  same(floor({ rough: () => 0.3, gloss: () => 0.2 }).light, floor({ rough: 0.3, gloss: 0.2 }).light);
  // Black on both sides, and a sky to reflect on one of them only.
  const s = stage({ sky: 1 }); s.add(box([4, 4, 0.1]), { colour: '#000000', gloss: ([x]) => (x > 0 ? 0.5 : 0) });
  const half = s.shoot(40, 30, view);
  assert.ok(glance(half, 28, 15) > 0.4 && glance(half, 12, 15) < 1e-6, `${glance(half, 28, 15)} and ${glance(half, 12, 15)}`);
  for (const [matter, says] of [[{ rough: () => 2 }, /rough takes 0 to 1, and its function gave 2/], [{ gloss: () => undefined }, /gloss takes 0 to 1, and its function gave undefined/]]) assert.throws(() => floor(matter), says);
});

test('a ball of glass gathers light where its lens would, and a pane loses only what its skins turn back', () => {
  const under = (shape, high, matter, opt = {}) => { const s = stage({ sky: 0 }); s.add(box([12, 12, 0.2]), { colour: '#ffffff', gloss: 0 }, { at: [0, 0, -0.1] }); if (shape) s.add(shape, { clear: 1.5, ...matter }, { at: [0, 0, high] }); s.sun({ from: [0, 0, 1], size: 0.2 }); return s.shoot(80, 80, { eye: [0, -30, 4], target: [0, 0, 0], lens: 1.6, samples: 2, bounces: 1, calm: false, beams: 2e5, ...opt }); };
  // The floor in a band across the middle, where the axis of the glass meets it.
  const row = (shot, q = 1) => Array.from({ length: 80 }, (_, x) => { let c = 0; for (let y = 38; y < 42; y++) c += shot.light[(y * 80 + x) * 3 + q] / 4; return c; });
  near(row(under(null))[40], 1, 0.01, 'the open floor');
  // Rays near the axis meet 0.75 of its width from its middle, those farther out sooner.
  const lens = ball(0.5, { sides: 96 }), [near1, far] = [0.7, 2.5].map((high) => row(under(lens, high)));
  assert.ok(Math.max(...near1) > 8, `where the light meets it is ${Math.max(...near1)}`); assert.ok(Math.max(...far) < 0.6, `and past that ${Math.max(...far)}`);
  // 0.3 aside of the axis, still under the ball: most of its light has gone to the middle.
  const aside = 40 + Math.round(0.3 / (2 * Math.tan(0.8 * Math.PI / 180) * Math.hypot(30, 4) / 80));
  // Only the outermost rays land there: by Snell's law those from 0.465 to 0.466 of the axis, with some 3 parts in 4 let through.
  near(near1[aside], 0.16, 0.04, 'beside the bright place');
  assert.ok(row(under(lens, 0.7, {}, { beams: 0 }))[aside] > 0.7, 'light that goes straight stays there');
  // Two skins turn back 4 parts in 100 each, and a little of that comes back.
  const pane = row(under(box([3, 3, 0.1]), 2)); near(pane.reduce((a, b) => a + b) / 80, 0.923, 0.03, 'the floor under a pane');
  const red = under(lens, 0.7, { colour: [0.9, 0.2, 0.2] }); assert.ok(Math.max(...row(red, 0)) > 5 * Math.max(...row(red, 1)), 'red glass gathers red light');
  same(under(lens, 0.7).light, under(lens, 0.7).light);
  const bare = (beams) => { const s = stage({ sky: 0.2 }); s.add(ball(1), { colour: '#808080' }); s.sun({ from: [1, -1, 1] }); return s.shoot(20, 20, { eye: [0, -5, 0], target: [0, 0, 0], samples: 4, beams }).light; };
  same(bare(1e4), bare(0));
  // Few rays among many lights are still all sent, each for its share of the light.
  const few = (suns) => { const s = stage({ sky: 0 }); s.add(box([12, 12, 0.2]), { colour: '#ffffff', gloss: 0 }, { at: [0, 0, -0.1] }); s.add(box([0.3, 0.3, 0.01]), { clear: 1.5 }, { at: [0, 0, 0.1] }); for (let i = 0; i < suns; i++) s.sun({ from: [0, 0, 1], size: 0.2 }); const shot = (beams) => s.shoot(80, 80, { eye: [0, -30, 4], target: [0, 0, 0], lens: 1.6, samples: 2, bounces: 1, calm: false, beams }).light.reduce((a, b) => Math.max(a, b)); return shot(1); };
  const one = few(1); assert.ok(one > 10, `one ray lights one pixel: ${one}`); near(few(3), 3 * one, 0.1 * one, 'one ray among three suns');
  // The light falls on the matter the eye sees, also where its shine is a function of the facing.
  const lit = (matter) => { const s = stage({ sky: 0 }); s.add(box([12, 12, 0.2]), { colour: '#c08040', bump: (x, y) => 0.01 * Math.sin(x * 60) * Math.sin(y * 60), ...matter }, { at: [0, 0, -0.1] }); s.add(lens, { clear: 1.5 }, { at: [0, 0, 0.7] }); s.sun({ from: [0, 0, 1], size: 0.2 }); return s.shoot(40, 40, { eye: [0, -30, 4], target: [0, 0, 0], lens: 1.6, samples: 2, bounces: 1, calm: false, beams: 2e4 }).light; };
  same(lit({ rough: () => 0.1, gloss: (at, face) => (face[2] > 0.99999 ? 0.5 : 0) }), lit({ rough: 0.1, gloss: 0.5 }));
  for (const beams of [-1, 1e9, 0.5, '2']) assert.throws(() => under(lens, 1, {}, { beams }), /shoot: beams takes a whole number of rays/, String(beams));
});
