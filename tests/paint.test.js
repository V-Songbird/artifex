'use strict';

// The sheet of paint in skills/artifex/styles/paint.js: every check reads the
// pixels it leaves, against what geometry or light says they must be.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');

const { sheet, ramp, fringe, tuft, moved, noiseAt, blurPlane } = require('../skills/artifex/styles/paint.js');
const { toLinear } = require('../core/colour.js');
const { rng } = require('../core/rand.js');
const { same } = require('./same.js');

const square = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const round = (cx, cy, r, n = 180) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)]);
const hash = (s) => crypto.createHash('sha256').update(s.image().data).digest('hex');
const near = (got, want, within, what) => assert.ok(Math.abs(got - want) <= within, `${what}: ${got}, not ${want} within ${within}`);
/** How dark the picture is in all, as whole black pixels on white. */
const ink = (s) => { let sum = 0; for (let i = 0; i < s.px.length; i += 3) sum += 1 - s.px[i]; return sum; };
const mean = (s, x0, y0, x1, y1, q = 0) => { let sum = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += s.px[(y * s.w + x) * 3 + q]; return sum / ((x1 - x0) * (y1 - y0)); };

test('one seed gives one picture, and another seed another', () => {
  const draw = (seed) => {
    const s = sheet(120, 90, { seed, ground: '#e8e2d4' });
    const r = s.lay(round(60, 45, 30), '#335577', { edge: 8, tooth: 4, mottle: { size: 20, light: 0.05 } });
    s.dabs(r, '#aa6633', { gap: 9, size: [6, 12], cover: 0.6 });
    s.specks('all', ['#ffffff', '#000000'], { per: 20 });
    s.hairs(fringe(round(60, 45, 30), s.R, 'fur'), '#112233');
    s.wash(square(10, 10, 50, 40), '#66aa88', { bleed: 4 });
    s.grade({ grain: { amount: 0.05 } });
    return hash(s);
  };
  assert.equal(draw(7), draw(7));
  assert.notEqual(draw(7), draw(8));
});

test('a named mark can go, or come, without moving a pixel of the others', () => {
  const kinds = {
    'dry stroke': (s, box, name) => s.stroke([[box[0][0], 40], [box[1][0], 40]], 24, '#335577', { tooth: 3, dry: 0.6, name }),
    wash: (s, box, name) => s.wash(box, '#66aa88', { bleed: 3, name }),
    hatch: (s, box, name) => s.hatch(box, '#112233', { inside: box, name }),
    dots: (s, box, name) => s.dots(box, '#112233', { jitter: 1, name }),
    dabs: (s, box, name) => s.dabs(box, '#aa6633', { gap: 24, inside: box, name }),
    stamp: (s, box, name) => s.stamp(box, '#aa6633', { solid: false, gap: 0.6, inside: box, name }),
    specks: (s, box, name) => s.specks(box, '#112233', { per: 400, inside: box, name }),
  };
  // Three marks in cells of 100 pixels, the middle one left out or not: how many pixels differ in each cell.
  const moved = (mark, named, last = () => {}) => {
    const draw = (gone) => { const s = sheet(300, 80, { seed: 3 }); for (const i of [0, 1, 2]) if (i !== gone) mark(s, square(100 * i + 15, 15, 100 * i + 85, 65), named ? 'mark ' + i : undefined); last(s); return s.px; };
    const all = draw(-1), less = draw(1), cells = [0, 0, 0];
    for (let i = 0; i < all.length; i += 3) if (all[i] !== less[i] || all[i + 1] !== less[i + 1] || all[i + 2] !== less[i + 2]) cells[Math.floor((i / 3 % 300) / 100)]++;
    return cells;
  };
  for (const [kind, mark] of Object.entries(kinds)) {
    const [before, own, after] = moved(mark, true);
    assert.ok(own > 100, `${kind}: the mark itself went, ${own} pixels`);
    assert.deepEqual([before, after], [0, 0], `${kind}: the others stayed`);
    assert.ok(moved(mark, false)[2] > 100, `${kind}: without a name the later one moves`);
    const one = sheet(100, 80, { seed: 3 }), two = sheet(100, 80, { seed: 3 }), box = square(15, 15, 85, 65);
    mark(one, box, 'one'); mark(two, box, 'two');
    assert.ok(one.px.some((v, i) => v !== two.px[i]), `${kind}: another name is another grain`);
  }
  // The same for a hand that strays over the whole picture, after marks without a name.
  const line = (s, box) => s.stroke([[box[0][0], 40], [box[1][0], 40]], 8, '#335577'), hand = (name) => (s) => s.wander({ size: 20, amount: 6, name });
  const [before, own, after] = moved(line, false, hand('hand'));
  assert.ok(own > 100); assert.deepEqual([before, after], [0, 0], 'a named wander');
  assert.ok(moved(line, false, hand())[2] > 100, 'a wander without a name moves the rest');
});

test('a clean shape covers its exact area, and a ring wound the other way cuts a hole', () => {
  const s = sheet(200, 160, { ground: '#ffffff' });
  s.lay(round(100, 80, 50, 720), '#000000');
  near(ink(s), Math.PI * 2500, 8, 'a disc of radius 50');
  const t = sheet(200, 160, { ground: '#ffffff' });
  t.lay([square(20, 20, 180, 140), square(60, 50, 140, 110).reverse()], '#000000');
  near(ink(t), 160 * 120 - 80 * 60, 0.5, 'a frame');
  assert.deepEqual(t.pick(100, 80), [1, 1, 1], 'the hole stays bare');
});

test('paint of coverage c lands on c of the surface, on every even tooth', () => {
  for (const kind of ['cloud', 'grain', 'cell']) {
    for (const cover of [0.2, 0.5, 0.8]) {
      const s = sheet(240, 240, { seed: 3, ground: '#ffffff' });
      s.lay('all', '#000000', { cover, tooth: { kind, size: 5 }, hard: 1 });
      near(ink(s) / (240 * 240), cover, 0.035, `${kind} at ${cover}`);
    }
  }
  // Half a pixel and less, where pixels could all fall on corners of the noise.
  for (const kind of ['cloud', 'ridge']) for (const size of [0.5, 0.25, 0.1]) for (const angle of [0, Math.PI / 2]) for (const cover of [0.3, 0.5, 0.7]) {
    const s = sheet(240, 240, { seed: 3, ground: '#ffffff' });
    s.lay('all', '#000000', { cover, tooth: { kind, size, angle }, hard: 1 });
    near(ink(s) / (240 * 240), cover, 0.08, `${kind} of ${size} at ${cover}`);
  }
});

test('without a tooth an edge thins evenly across its outline, and with one it breaks into all or nothing', () => {
  const soft = sheet(200, 60, { ground: '#ffffff' }), hard = sheet(200, 60, { seed: 5, ground: '#ffffff' }), shape = square(100, -60, 260, 120);
  soft.lay(shape, '#000000', { edge: 40 });
  near(1 - soft.pick(100, 30)[0], 0.5, 0.03, 'half the paint on the outline');
  near(1 - soft.pick(90, 30)[0], 0.25, 0.03, 'a quarter ten pixels out');
  near(1 - soft.pick(110, 30)[0], 0.75, 0.03, 'three quarters ten pixels in');
  hard.lay(shape, '#000000', { edge: 40, tooth: 3, hard: 1 });
  let between = 0, count = 0;
  for (let y = 0; y < 60; y++) for (let x = 82; x < 118; x++, count++) { const v = hard.pick(x, y)[0]; if (v > 0.1 && v < 0.9) between++; }
  assert.ok(between / count < 0.12, `${between} of ${count} pixels lie between paint and ground`);
  near(1 - mean(hard, 98, 0, 102, 60), 0.5, 0.12, 'half the outline still painted');
});

test('an edge may be clean on one side of a shape and wide on the other', () => {
  const s = sheet(200, 120, { ground: '#ffffff' });
  s.lay(square(50, 20, 150, 100), '#000000', { edge: (x) => (x < 100 ? 0 : 30) });
  const dark = (x) => 1 - s.px[(60 * 200 + x) * 3];
  assert.deepEqual([dark(48), dark(51)], [0, 1], 'clean on the left');
  near(dark(149), 0.5, 0.03, 'half gone at the outline on the right'); near(dark(157), 0.25, 0.04, 'a quarter left past it'); assert.ok(dark(166) === 0 && dark(133) === 1, `${dark(166)} ${dark(133)}`);
  assert.throws(() => s.lay('all', '#000000', { edge: '4' }), /lay: edge takes a number of pixels or a function/);
});

test('a region tells how much it covers between pixels too', () => {
  const s = sheet(100, 100), r = s.region(square(20, 20, 60, 60));
  assert.deepEqual([r.at(30.5, 30.5), r.at(59.9, 20.1), r.at(60.5, 30), r.at(19.9, 30), r.at(-0.5, 30)], [1, 1, 0, 0, 0]);
});

test('inside and outside keep a mark in its place', () => {
  const s = sheet(120, 120, { seed: 2, ground: '#ffffff' }), left = square(0, 0, 60, 120), disc = round(60, 60, 25);
  s.dabs('all', '#000000', { gap: 8, size: [10, 20], inside: left, outside: disc });
  s.specks('all', '#000000', { per: 60, inside: left, outside: disc });
  s.hatch('all', '#000000', { inside: left, outside: disc });
  assert.equal(1 - mean(s, 61, 0, 120, 120), 0, 'nothing past the region');
  assert.equal(1 - mean(s, 45, 50, 59, 70), 0, 'nothing in the part kept out');
  assert.ok(1 - mean(s, 0, 0, 30, 120) > 0.4, 'and paint where it belongs');
});

test('a speck on the border of a region is cut there', () => {
  const s = sheet(120, 120, { seed: 2, ground: '#ffffff' }), at = (x, y) => s.px[(y * 120 + x) * 3], bright = (x0, x1) => { let least = 1; for (let y = 30; y < 90; y++) for (let x = x0; x < x1; x++) least = Math.min(least, at(x, y)); return least; };
  s.specks('all', '#000000', { per: 200, size: [8, 12], inside: square(20, 20, 100, 100), outside: square(50, 20, 80, 100) });
  assert.ok(bright(20, 50) < 0.1 && bright(80, 100) < 0.1, 'specks on both sides');
  assert.equal(bright(50, 80), 1, 'none in the part kept out'); assert.equal(bright(0, 20), 1, 'none before the region'); assert.equal(bright(100, 120), 1, 'none past it');
});

test('hatching and specks refuse a count that would never end', () => {
  const s = sheet(60, 60, { ground: '#ffffff' }), was = Float32Array.from(s.px);
  // A loop without an end stops after a while instead of holding the run.
  const answer = (f) => vm.runInNewContext('f()', { f }, { timeout: 5000 });
  for (const opt of [{ gap: 0 }, { gap: -4 }, { gap: NaN }, { gap: Infinity }, { gap: 1e-12 }, { length: 0 }, { length: [-20, 10] }]) assert.throws(() => answer(() => s.hatch('all', '#000000', opt)), /paint hatch: gap and length/, JSON.stringify(opt));
  for (const per of [Infinity, 1e300, NaN, -1]) assert.throws(() => answer(() => s.specks('all', '#000000', { per })), /paint specks: per takes/, String(per));
  same(s.px, was); s.specks('all', '#000000', { per: 0 }); same(s.px, was);
});

test('a tip of your own keeps its corners however it is turned', () => {
  // The same few square presses, straight and on their corner: half as wide again but for what they lie apart.
  const wide = (angle) => { const s = sheet(160, 160, { seed: 4, ground: '#ffffff' }); s.stamp(square(78, 78, 82, 82), '#000000', { tip: () => 1, size: 60, gap: 0.05, edge: 1, uneven: 0, dry: 0, solid: false, angle, turn: 0, hard: 1 }); const at = Array.from({ length: 25600 }, (_, i) => i).filter((i) => s.px[i * 3] < 0.5).map((i) => i % 160); return at.reduce((a, b) => Math.max(a, b), 0) - at.reduce((a, b) => Math.min(a, b), 160); };
  const straight = wide(0), turned = wide(Math.PI / 4);
  assert.ok(straight >= 58 && straight < 68, `straight it is ${straight} wide`); assert.ok(turned > straight + 20, `and ${turned} on its corner`);
});

test('an option no mark knows is refused by its name', () => {
  const s = sheet(20, 20), box = square(4, 4, 16, 16);
  const calls = {
    lay: () => s.lay(box, '#000000', { edges: 4 }),
    stroke: () => s.stroke([[1, 1], [9, 9]], 3, '#000000', { edges: 4 }),
    hairs: () => s.hairs([[[1, 1], [9, 9]]], '#000000', { edges: 4 }),
    dabs: () => s.dabs(box, '#000000', { edges: 4 }),
    specks: () => s.specks(box, '#000000', { edges: 4 }),
    wash: () => s.wash(box, '#000000', { edges: 4 }),
    hatch: () => s.hatch(box, '#000000', { edges: 4 }),
    dots: () => s.dots(box, '#000000', { edges: 4 }),
    stamp: () => s.stamp(box, '#000000', { edges: 4 }),
  };
  for (const [name, call] of Object.entries(calls)) assert.throws(call, new RegExp(`^Error: paint ${name}: no option edges; it takes `), name);
  assert.throws(() => s.lay(box, 'not a colour'), /paint lay: a colour is '#rrggbb'/);
  assert.throws(() => s.lay(box, '#000000', { tooth: { kind: 'sand' } }), /tooth kind takes cloud, grain, ridge, cell, weave, got "sand"/);
  assert.throws(() => s.lay(box, '#000000', { mode: 'burn' }), /mode takes normal, multiply/);
  assert.throws(() => s.lay([[1, 1], [2, 2]], '#000000'), /paint region: takes an outline/);
  assert.throws(() => sheet(10.5, 10), /whole numbers of pixels/);
});

test('a tooth takes 1 to 16 whole octaves and always answers, however fine it is', () => {
  const s = sheet(8, 8, { seed: 1 });
  // A tooth that never answers stops after a while instead of holding the run.
  const answer = (spec) => vm.runInNewContext('f()', { f: () => s.tooth(spec)(0.5, 0.5) }, { timeout: 5000 });
  for (const kind of ['cloud', 'ridge']) {
    for (const octaves of [0, -1, 1.5, 17, Infinity, NaN]) assert.throws(() => answer({ kind, octaves }), /tooth octaves take a whole number from 1 to 16, got/, `${kind} ${octaves}`);
    for (const octaves of [1, 16]) { const v = answer({ kind, octaves }); assert.ok(v >= 0 && v <= 1, `${kind} ${octaves}: ${v}`); }
  }
  for (const gain of [-1, NaN, Infinity]) assert.throws(() => answer({ octaves: 2, gain }), /tooth gain takes a number from 0 to 16, got/, `gain ${gain}`);
  for (const gain of [0, 16]) { const v = answer({ octaves: 16, gain }); assert.ok(v >= 0 && v <= 1, `gain ${gain}: ${v}`); }
  for (const size of [1e-20, 1e-4, 5e-5]) { const v = answer({ size }); assert.ok(v >= 0 && v <= 1, `cloud ${size}: ${v}`); }
  for (const size of [1e-20, 1]) { const v = answer({ kind: 'cell', size }); assert.ok(v >= 0 && v <= 1, `cell ${size}: ${v}`); }
});

test('a mark that takes a range takes one number for both ends, and never draws nothing without a word', () => {
  const box = square(10, 10, 90, 90), blank = sheet(100, 100, { ground: '#ffffff' });
  const marks = {
    specks: (s, size) => s.specks(box, '#000000', { size, name: 'one' }),
    dabs: (s, size) => s.dabs(box, '#000000', { size, name: 'one' }),
    stamp: (s, size) => s.stamp(box, '#000000', { size, name: 'one' }),
    hatch: (s, length) => s.hatch(box, '#000000', { length }),
    hairs: (s, taper) => s.hairs([[[10, 10], [90, 90]]], '#000000', { width: 6, taper }),
    fringe: (s, length) => s.hairs(fringe(box, s.R, 'one', { length, width: length }), '#000000'),
    tuft: (s, length) => s.hairs(tuft([50, 90], s.R, 'one', { length, width: length }), '#000000'),
  };
  for (const [name, mark] of Object.entries(marks)) {
    const one = sheet(100, 100, { seed: 1, ground: '#ffffff' }), two = sheet(100, 100, { seed: 1, ground: '#ffffff' }), n = name === 'hairs' ? 1 : 8;
    mark(one, n); mark(two, [n, n]);
    assert.ok(one.px.some((v, i) => v !== blank.px[i]), `${name} draws`); same(one.px, two.px, name);
    for (const wrong of ['8px', [8], [8, null]]) assert.throws(() => mark(blank, wrong), new RegExp(`^Error: paint ${name}: (size|length|taper) takes a number or two, got `), name);
  }
});

test('a wash stains: a second one darkens, and its rim dries darker than its middle', () => {
  const box = square(20, 20, 140, 100), flat = { pool: { amount: 0 }, grain: 0 };
  const one = sheet(160, 120, { ground: '#ffffff' }), two = sheet(160, 120, { ground: '#ffffff' });
  one.wash(box, '#88aacc', flat); two.wash(box, '#88aacc', flat); two.wash(box, '#88aacc', flat);
  const a = one.pick(80, 60), b = two.pick(80, 60);
  for (let q = 0; q < 3; q++) near(toLinear(b[q]), toLinear(a[q]) ** 2, 0.004, 'two washes let through the product of their light');
  assert.ok(one.pick(23, 60)[0] < a[0] - 0.03, 'the rim is darker');
});

test('light adds as light does, whatever the order', () => {
  const lit = (order) => { const s = sheet(80, 80, { ground: '#202020' }); for (const [at, c] of order) s.glow(at, 40, c, 0.3, { core: 0.4 }); return s; };
  const a = [[30, 40], '#ff8800'], b = [[50, 40], '#0088ff'], both = lit([a, b]), back = lit([b, a]), one = lit([a]), two = lit([b]);
  for (let q = 0; q < 3; q++) {
    near(both.pick(40, 40)[q], back.pick(40, 40)[q], 1e-4, 'order');
    near(toLinear(both.pick(40, 40)[q]), toLinear(one.pick(40, 40)[q]) + toLinear(two.pick(40, 40)[q]) - toLinear(0x20 / 255), 2e-3, 'the sum of both');
  }
});

test('a blur keeps the light of the picture and takes away its detail', () => {
  const s = sheet(120, 120, { ground: '#000000' });
  s.lay(square(50, 50, 70, 70), '#ffffff');
  const light = () => { let sum = 0; for (let i = 0; i < s.px.length; i += 3) sum += toLinear(s.px[i]); return sum; };
  const before = light();
  s.blur(8);
  near(light() / before, 1, 0.02, 'light kept');
  // A 20 pixel square under a Gaussian of 8: erf(10 / (8 * sqrt 2)) each way.
  near(toLinear(s.pick(60, 60)[0]), 0.7887 ** 2, 0.02, 'its middle'); near(toLinear(s.pick(39, 60)[0]), 0.0946 * 0.7887, 0.015, 'ten pixels out');
  near(blurPlane(Float32Array.from({ length: 100 }, () => 0.4), 10, 10, 3)[55], 0.4, 1e-6, 'an even plane stays even');
});

test('a blur is as wide as it says, however small', () => {
  for (const sigma of [0.4, 0.55, 0.7, 1, 1.6, 3]) {
    const s = sheet(61, 21, { ground: '#000000' });
    for (let y = 0; y < 21; y++) for (let q = 0; q < 3; q++) s.px[(y * 61 + 30) * 3 + q] = 1;
    s.blur(sigma);
    let sum = 0, wide = 0;
    for (let x = 0; x < 61; x++) { const v = toLinear(s.px[(10 * 61 + x) * 3]); sum += v; wide += v * (x - 30) ** 2; }
    near(sum, 1, 0.01, 'light kept'); near(Math.sqrt(wide / sum), sigma, 0.06 * sigma, `spread of a blur of ${sigma}`);
  }
});

test('wander, repaint and grade leave a plain picture plain, to its very edge', () => {
  for (const [name, act] of Object.entries({
    wander: (s) => s.wander({ size: 20, amount: 6 }),
    repaint: (s) => s.repaint([{ size: [20, 30], gap: 10 }, { size: [6, 9], gap: 5 }]),
    grade: (s) => s.grade({ edges: 4, bloom: { over: 0.9 } }),
  })) {
    const s = sheet(100, 80, { ground: '#7a5c3e' }), want = s.pick(50, 40);
    act(s);
    let far = 0;
    for (let i = 0; i < s.px.length; i++) far = Math.max(far, Math.abs(s.px[i] - want[i % 3]));
    assert.ok(far < 0.004, `${name} moves a plain colour by ${far}`);
  }
});

test('wander bends an outline without tearing it, and no further than asked', () => {
  const s = sheet(200, 200, { seed: 4, ground: '#ffffff' });
  s.lay(square(100, -10, 210, 210), '#000000');
  s.wander({ size: 40, amount: 5 });
  const at = Array.from({ length: 200 }, (_, y) => { let x = 0; while (x < 200 && s.pick(x, y)[0] > 0.5) x++; return x; });
  const least = Math.min(...at), most = Math.max(...at);
  assert.ok(least >= 94 && most <= 106, `the edge runs from ${least} to ${most}`);
  assert.ok(most - least >= 3, `the edge hardly moves, from ${least} to ${most}`);
  assert.ok(at.every((x, y) => !y || Math.abs(x - at[y - 1]) <= 2), 'and nowhere jumps');
});

test('steps leaves that many flat tones of a ramp, and cells gives even squares of the colours asked', () => {
  const s = sheet(240, 20, { ground: { from: [0, 0], to: [240, 0], stops: [[0, '#000000'], [1, '#ffffff']] } });
  s.steps(4);
  const runs = [];
  for (let x = 0; x < 240; x++) { const v = Math.round(s.pick(x, 10)[0] * 255); if (!runs.length || Math.abs(runs[runs.length - 1].v - v) > 1) runs.push({ v, n: 1 }); else runs[runs.length - 1].n++; }
  const flats = runs.filter((r) => r.n >= 20);
  assert.ok(flats.length === 4 || flats.length === 5, `${flats.length} flat tones`);
  assert.ok(flats.reduce((sum, r) => sum + r.n, 0) >= 200, 'which fill the ramp');
  const t = sheet(64, 48, { ground: { from: [0, 0], to: [64, 0], stops: [[0, '#101010'], [1, '#f0f0f0']] } });
  t.cells(16, ['#000000', '#ffffff']);
  for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) assert.equal(t.px[(y * 64 + x) * 3], x < 32 ? 0 : 1, `cell at ${x}, ${y}`);
});

test('dots grow with the tone they stand for', () => {
  const tone = (cover) => { const s = sheet(160, 160, { ground: '#ffffff' }); s.dots('all', '#000000', { gap: 8, cover, most: 1, soft: 1 }); return ink(s) / (160 * 160); };
  near(tone(0.2), 0.2, 0.03, 'a fifth'); near(tone(0.5), 0.5, 0.03, 'a half');
});

test('hatching darkens with its cover and runs along its angle', () => {
  const tone = (cover) => { const s = sheet(160, 160, { ground: '#ffffff' }); s.hatch('all', '#000000', { angle: 0, gap: 8, wobble: 0, cover }); return s; };
  const light = tone(0.3), dark = tone(1);
  assert.ok(ink(dark) > ink(light) * 1.8, `${ink(dark)} against ${ink(light)}`);
  let along = 0, across = 0;
  for (let y = 10; y < 150; y++) for (let x = 10; x < 150; x++) { along += Math.abs(dark.pick(x + 1, y)[0] - dark.pick(x, y)[0]); across += Math.abs(dark.pick(x, y + 1)[0] - dark.pick(x, y)[0]); }
  assert.ok(across > along * 4, `the lines run at angle 0: ${across} across, ${along} along`);
});

test('a stroke has its width, narrows where it tapers and runs dry', () => {
  const s = sheet(240, 60, { ground: '#ffffff' });
  s.stroke([[20, 30], [220, 30]], 20, '#000000', { taper: [0, 0.4] });
  const wide = (x) => { let n = 0; for (let y = 0; y < 60; y++) n += 1 - s.pick(x, y)[0]; return n; };
  near(wide(80), 20, 1, 'its width'); assert.ok(wide(212) < 11, 'its tip narrows');
  const t = sheet(240, 60, { ground: '#ffffff' });
  t.stroke([[20, 30], [220, 30]], 24, '#000000', { tooth: { size: 2, stretch: 12 }, dry: 0.9 });
  assert.ok(1 - mean(t, 190, 20, 215, 40) < 0.5 * (1 - mean(t, 30, 20, 60, 40)), 'less paint at its end');
});

test('a stroke may start dry, and thin out along its way', () => {
  const part = (opt, from, to) => { const s = sheet(260, 60, { ground: '#ffffff' }); s.stroke([[30, 30], [230, 30]], 24, '#000000', { edge: 1, ...opt }); return 1 - mean(s, from, 24, to, 36); };
  const dry = { tooth: { kind: 'grain', size: 2 }, hard: 1 };
  assert.ok(part({ ...dry, dry: [1, 0] }, 32, 60) < 0.2 && part({ ...dry, dry: [1, 0] }, 200, 228) > 0.85, 'dry at its start, full at its end');
  assert.ok(part({ ...dry, dry: 1 }, 32, 60) > 0.85 && part({ ...dry, dry: 1 }, 200, 228) < 0.2, 'one number runs dry to its end');
  near(part({ alpha: (u) => u }, 78, 82), 0.25, 0.02, 'a quarter of the way'); near(part({ alpha: (u) => u }, 178, 182), 0.75, 0.02, 'three quarters');
});

test('stamping closes inside, crumbles across the outline and lays each press in one colour', () => {
  const box = square(60, 60, 240, 240), count = (s, x0, x1) => { let n = 0, all = 0; for (let y = 90; y < 210; y++) for (let x = x0; x < x1; x++, all++) if (s.pick(x, y)[0] < 0.5) n++; return n / all; };
  for (const tip of ['sponge', 'chalk', 'bristle', 'leaf', 'spray', (x, y) => 0.8 - Math.hypot(x, y)]) {
    const s = sheet(300, 300, { seed: 5 }); s.stamp(box, '#000000', { tip, size: [12, 20], edge: 24 });
    const [out, over, on, near, mid] = [count(s, 20, 38), count(s, 48, 60), count(s, 56, 64), count(s, 60, 72), count(s, 100, 200)], what = `${typeof tip === 'string' ? tip : 'own'}: ${[out, over, on, near, mid].map((v) => v.toFixed(2)).join(' ')}`;
    assert.ok(mid === 1 && out === 0, what); assert.ok(over > 0.01 && over < on && on < near && near < 1, what);
  }
  // Without jitter there are two colours and no third but their thin seams; with it, a few hundred, one for each press.
  const flat = sheet(300, 300, { seed: 5 }), odd = sheet(300, 300, { seed: 5 }), kinds = (s) => { const m = new Set(); for (let y = 100; y < 200; y++) for (let x = 100; x < 200; x++) m.add(s.pick(x, y).map((v) => Math.round(v * 1000)).join()); return m.size; };
  flat.stamp(box, '#446688'); odd.stamp(box, '#446688', { jitter: { light: 0.1 }, hard: 1 });
  assert.equal(kinds(flat), 1); assert.ok(kinds(odd) > 100);
  const half = sheet(300, 300, { seed: 5 }); half.stamp(box, '#000000', { cover: (x) => (x > 150 ? 1 : 0) });
  assert.ok(count(half, 80, 130) === 0 && count(half, 175, 225) > 0.9, 'cover keeps presses where it asks for them');
  assert.throws(() => flat.stamp(box, '#000000', { tip: 'cat' }), /paint stamp: tip takes sponge, chalk, bristle, leaf, spray or a function/);
});

test('a band lies as far in from the outline as asked, and on the side asked', () => {
  const s = sheet(300, 300), box = square(60, 60, 240, 240), inner = s.band(box, { from: 10, to: 30, soft: 2 }), out = s.band(box, { from: -12, to: 0, soft: 2 }), left = s.band(box, { from: 0, to: 20, soft: 2, dir: [-1, 0] });
  assert.deepEqual([62, 66, 80, 95, 150].map((x) => Math.round(inner(x, 150))), [0, 0, 1, 0, 0]);
  assert.deepEqual([44, 54, 64, 80].map((x) => Math.round(out(x, 150))), [0, 1, 0, 0]);
  assert.deepEqual([[70, 150], [230, 150], [150, 70], [150, 230]].map(([x, y]) => Math.round(left(x, y))), [1, 0, 0, 0]);
  assert.throws(() => s.band(box, { from: 9, to: 3 }), /paint band: to lies further in than from/);
});

test('a swollen form is lit on the side of its light, and its rim faces the way asked', () => {
  const s = sheet(200, 200), disc = round(100, 100, 60), v = s.volume(disc, { light: [-1, 0, 0.4] }), r = s.rim(disc, [1, 0], 12);
  assert.ok(v(60, 100) > v(140, 100) + 0.4, `${v(60, 100)} against ${v(140, 100)}`);
  assert.equal(v(10, 10), 0, 'nothing outside it');
  assert.ok(r(157, 100) > 0.7 && r(43, 100) < 0.05 && r(100, 100) < 0.05, `${r(157, 100)}, ${r(43, 100)}, ${r(100, 100)}`);
});

test('relief lights the side of a swelling that faces the light, whatever the unit of its height', () => {
  const dome = (k) => (x, y) => k * Math.max(0, 400 - (x - 40) ** 2 - (y - 40) ** 2);
  const lit = (k, light) => { const s = sheet(80, 80, { ground: '#808080' }); s.relief(dome(k), { light, power: 0.2 }); return s; };
  const a = lit(1, [-1, 0]), [left] = a.pick(28, 40), [right] = a.pick(52, 40), [flat] = a.pick(5, 5);
  assert.ok(left > flat + 0.04 && right < flat - 0.04, `${left} ${flat} ${right}`);
  assert.equal(flat, sheet(1, 1, { ground: '#808080' }).pick(0, 0)[0], 'level ground keeps its light');
  same(lit(1000, [-1, 0]).px, a.px);
  assert.ok(lit(1, [1, 0]).pick(28, 40)[0] < flat - 0.04, 'and the other side when the light changes place');
});

test('relief finds the ridges of paint, and leaves an even ground as it was', () => {
  const s = sheet(60, 60, { ground: '#707070' });
  s.relief('paint'); same(s.px, sheet(60, 60, { ground: '#707070' }).px);
  s.lay([[28, 0], [32, 0], [32, 60], [28, 60]], '#787878');
  const [before] = s.pick(28, 30), [after] = s.pick(31, 30);
  s.relief('paint', { light: [-1, 0], power: 0.3 });
  assert.ok(s.pick(28, 30)[0] > before + 0.02 && s.pick(31, 30)[0] < after - 0.02, `${s.pick(28, 30)[0]} from ${before}, ${s.pick(31, 30)[0]} from ${after}`);
  assert.throws(() => s.relief('canvas'), /relief: height is a function/);
});

test('depth tells how far inside a place lies and which way its edge looks', () => {
  const s = sheet(200, 200, { seed: 1, ground: '#ffffff' }), D = s.depth(square(40, 60, 160, 140), { pad: 30 });
  near(D.at(100.5, 100.5), 40, 1, 'the middle'); near(D.at(50.5, 100.5), 10, 1, 'near the left side'); near(D.at(30.5, 100.5), -10, 1, 'outside it'); assert.equal(D.at(2, 2), -30);
  near(D.faces(45, 100, [-1, 0]), 1, 0.02, 'the left side looks left'); near(D.faces(45, 100, [3, 0]), -1, 0.02, 'and not right'); near(D.faces(45, 100, [0, 1]), 0, 0.05, 'nor down'); near(D.faces(100, 64, [0, -2]), 1, 0.02, 'the top looks up');
});

test('crisp hardens an edge in tone alone and leaves plain areas as they were', () => {
  const s = sheet(120, 40, { seed: 1, ground: (x) => { const t = Math.min(1, Math.max(0, (x - 54) / 12)); return [0.6 - 0.4 * t, 0.45 - 0.3 * t, 0.3 - 0.2 * t]; } }), was = Float32Array.from(s.px), step = (p) => { let most = 0; for (let x = 40; x < 80; x++) most = Math.max(most, p[(20 * 120 + x) * 3] - p[(20 * 120 + x + 1) * 3]); return most; };
  s.grade({ crisp: 1 });
  for (const x of [5, 30, 90, 115]) near(s.px[(20 * 120 + x) * 3], was[(20 * 120 + x) * 3], 1e-3, `plain at ${x}`);
  assert.ok(step(s.px) > step(was) * 1.1, `${step(s.px)} against ${step(was)} a pixel`);
  for (let x = 45; x < 75; x++) { const o = (20 * 120 + x) * 3; near(s.px[o] / s.px[o + 2], 2, 0.01, `colour at ${x}`); }
  assert.throws(() => s.grade({ crisp: -1 }), /paint grade: crisp takes 0 to 1, got -1/);
});

test('regions join, cut and meet', () => {
  const s = sheet(100, 100, { ground: '#ffffff' }), a = square(10, 10, 60, 60), b = square(40, 40, 90, 90);
  const area = (r) => r.a.reduce((sum, v) => sum + v, 0);
  near(area(s.union(a, b)), 2500 + 2500 - 400, 0.5, 'union');
  near(area(s.cut(a, b)), 2500 - 400, 0.5, 'cut');
  near(area(s.meet(a, b)), 400, 0.5, 'meet');
  // Every shape given counts, whichever way its outline runs.
  const c = square(0, 80, 10, 90).reverse();
  near(area(s.union(a, b, c)), 4600 + 100, 0.5, 'union of three'); near(area(s.cut(a, b, square(10, 10, 20, 20))), 2100 - 100, 0.5, 'cut by two');
  near(area(s.meet(a, b, square(40, 40, 50, 50))), 100, 0.5, 'meet of three'); near(area(s.union(a)), 2500, 0.5, 'one alone');
});

test('ramps mix evenly to the eye, and end in the colours given', () => {
  const r = ramp([[0, '#000000'], [1, '#ffffff']]);
  assert.deepEqual(r(0).map((v) => Math.round(v * 255)), [0, 0, 0]);
  assert.deepEqual(r(1).map((v) => Math.round(v * 255)), [255, 255, 255]);
  near(r(0.5)[0], 0.389, 0.01, 'the middle grey of OKLab');
});

test('a drawing set elsewhere keeps its shape, turned, resized or mirrored round the place named', () => {
  const flag = [[10, 10], [30, 10], [10, 20]], close = (got, want) => { assert.deepEqual(got.map((p) => p.length), want.map((p) => p.length)); got.forEach((p, i) => p.forEach((v, j) => near(v, want[i][j], 1e-9, `corner ${i}`))); };
  close(moved(flag, { at: [5, 0] }), [[15, 10], [35, 10], [15, 20]]);
  close(moved(flag, { about: [10, 10], at: [100, 50], turn: Math.PI / 2, scale: 2 }), [[100, 50], [100, 90], [80, 50]]);
  close(moved(flag, { about: [10, 10], scale: [-1, 1] }), [[10, 10], [-10, 10], [10, 20]]);
  assert.deepEqual(moved([[[1, 2]], [[3, 4], [5, 6]]], { at: [1, 1] }), [[[2, 3]], [[4, 5], [6, 7]]]);
  assert.throws(() => moved('flag'), /paint moved: takes a place/);
});

test('lines for hairs grow out of the outline, the way asked', () => {
  const R = rng(3), ring = round(100, 100, 40), out = fringe(ring, R, 'fur', { lean: 0, curl: 0, length: [10, 20] });
  assert.ok(out.length > 30);
  for (const { pts } of out) assert.ok(Math.hypot(pts[6][0] - 100, pts[6][1] - 100) > 48, 'every tip lies outside');
  const up = fringe(ring, R, 'fur', { facing: [0, -1], spread: 0, lean: 0 });
  assert.ok(up.length < out.length * 0.7 && up.every(({ pts }) => pts[0][1] < 115), 'only the side that faces up');
  const blades = tuft([50, 90], R, 'grass', { n: 5, length: [30, 40] });
  assert.equal(blades.length, 5);
  assert.ok(blades.every(({ pts }) => pts[7][1] < 80), 'blades rise');
});

test('noise in space is even, repeats for its seed and changes slowly', () => {
  const n = noiseAt(5, { size: 2 }), m = noiseAt(5, { size: 2 }), o = noiseAt(6, { size: 2 });
  let sum = 0, far = 0, other = 0;
  for (let i = 0; i < 4000; i++) { const p = [i * 0.37, (i * 0.73) % 41, (i * 0.19) % 17], v = n(...p); assert.equal(v, m(...p)); sum += v; far = Math.max(far, Math.abs(n(p[0] + 0.01, p[1], p[2]) - v)); other += Math.abs(o(...p) - v); }
  near(sum / 4000, 0, 0.05, 'its mean'); assert.ok(far < 0.06, `a jump of ${far}`); assert.ok(other / 4000 > 0.1, 'another seed is another noise');
});

test('print puts the picture on a surface byte for byte', () => {
  const s = sheet(12, 7, { seed: 2, ground: '#336699' });
  s.specks('all', '#ffcc00', { per: 400 });
  let put = null;
  const g = { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData: (d, x, y) => { put = { d, x, y }; } };
  s.print(g, 3, 4);
  const want = s.image().data;
  assert.deepEqual([put.x, put.y, put.d.width, put.d.height], [3, 4, 12, 7]);
  assert.ok(want.every((v, i) => put.d.data[Math.floor(i / 3) * 4 + (i % 3)] === v), 'the same colours');
  assert.ok(put.d.data.every((v, i) => i % 4 !== 3 || v === 255), 'and no pixel see-through');
});

test('a tooth of any size it takes is spread evenly, and a size without a scale is refused', () => {
  const paint = (tooth) => { const s = sheet(120, 120, { seed: 3, ground: '#ffffff' }); s.lay('all', '#000000', { cover: 0.3, hard: 1, tooth }); return ink(s) / (120 * 120); };
  for (const kind of ['cloud', 'ridge']) for (const size of [9e-7, 1e-6, 1.1e-6, 1e-4, 1e-3]) near(paint({ kind, size }), 0.3, 0.06, `${kind} of ${size}`);
  // Far larger than the sheet, a tooth is one level all over: it takes all the paint or none.
  for (const size of [2e6, 1e7, 1e300]) assert.ok([0, 1].includes(paint({ size })), `a tooth of ${size}`);
  for (const tooth of [{ size: Infinity }, { size: 1e-310 }, { size: 4, stretch: Infinity }, { size: 1e200, stretch: 1e200 }, { size: 4, angle: NaN }]) assert.throws(() => paint(tooth), /paint lay: tooth/, JSON.stringify(tooth));
});

test('a pixel the outline half covers takes half the paint, with a tooth or without', () => {
  const row = (opt) => { const s = sheet(400, 40, { seed: 1, ground: '#000000' }); s.lay([[0, 10], [400, 10], [400, 20.5], [0, 20.5]], '#ffffff', opt); const { data } = s.image(); let n = 0; for (let x = 0; x < 400; x++) n += data[(20 * 400 + x) * 3] / 255; return n / 400; };
  const bare = row({});
  // An outline is read on five lines a pixel, so half of one is two or three fifths.
  near(bare, 0.5, 0.11, 'half a pixel without a tooth');
  for (const hard of [0, 0.8, 1]) near(row({ tooth: 3, hard }), bare, hard ? 0.06 : 0.1, `hard ${hard}`);
});

test('a stroke pressed hard is as wide as it was asked to be', () => {
  const wide = (press) => { const s = sheet(200, 120, { seed: 1, ground: '#000000' }); s.stroke([[20, 60], [180, 60]], 20, '#ffffff', { press }); const { data } = s.image(); let n = 0; for (let y = 0; y < 120; y++) n += data[(y * 200 + 100) * 3] / 255; return n; };
  near(wide(() => 1.6), 32, 0.5, 'pressed 1.6 times'); near(wide(() => 3), 60, 0.5, 'pressed 3 times');
  near(wide((u) => (Math.abs(u - 0.5) < 0.1 ? 4 : 1)), 80, 0.5, 'pressed 4 times in the middle alone');
});
