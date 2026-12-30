'use strict';

// core/strokes3d.js: brush marks standing in space over a frame of
// core/raster3d.js. Each test reads a count, a share or a few pixels, never the
// whole buffer, so a failure prints a line, not a megabyte.

const test = require('node:test');
const assert = require('node:assert/strict');
const { box, camera } = require('../core/solid.js');
const { solidToMesh, sphereMesh, createRenderer } = require('../core/raster3d.js');
const { rgb, toLinear, toSRGB } = require('../core/colour.js');
const { rng } = require('../core/rand.js');
const { layStrokes } = require('../core/strokes3d.js');
const { same } = require('./same.js');

const W = 160, H = 120, FRAME = [0, 0, W, H];
// Looking along +y, so x runs right, z up and y away from the eye.
const front = (opt = {}) => camera({ eye: [0, -8, 0], target: [0, 0, 0], lens: 50, frame: FRAME, ...opt });
const flat = { light: { intensity: 0, skyIntensity: 1, groundIntensity: 1 }, shadows: false };
// A wall whose near face is the plane y = 0.
const wall = (opt = {}) => solidToMesh(box([20, 1, 20], [-10, 0, -10]), { color: '#808080', ...opt });
const at = (img, x, y) => [...img.data.subarray((y * img.w + x) * 4, (y * img.w + x) * 4 + 4)];
const copy = (img) => Uint8Array.from(img.data);

/** The pixels where two frames differ, as [x, y]. */
function changed(a, b, w = W) {
  const list = [];
  for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) list.push([(i / 4) % w, Math.floor(i / 4 / w)]);
  return list;
}
const largest = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

/** A frame of `meshes` before and after `marks`, and the pixels they changed. */
function lay(meshes, marks, { cam = front(), size = {}, render = {}, r = createRenderer(W, H, size) } = {}) {
  const before = copy(r.render(meshes, cam, { ...flat, ...render }));
  const img = layStrokes(r, cam, marks);
  return { before, img, diff: changed(before, img.data), r, cam };
}

/** The same frame with nothing left to hide the marks. */
function unhidden({ r, cam }, meshes, marks, render = {}) {
  r.render(meshes, cam, { ...flat, ...render });
  r.depth.fill(Infinity);
  return copy(layStrokes(r, cam, marks));
}

/** Marks on a ball, in tufts and loose, that overlap at different depths. */
function heap(n) {
  const R = rng(11), list = [];
  for (let i = 0; i < n; i++) {
    const v = (k) => R('mark', k, i) * 2 - 1;
    list.push({ at: [v('x') * 1.6, v('y') * 1.6, v('z') * 1.2], along: [v('a') * 0.5, v('b') * 0.5, v('c') * 0.5], across: [v('d') * 0.15, v('e') * 0.15, v('f') * 0.15],
      colour: [R('mark', 'r', i), R('mark', 'g', i), R('mark', 'l', i)], alpha: 0.4 + 0.6 * R('mark', 'o', i), firm: i % 4 });
  }
  return list;
}

test('a solid hides a mark behind it, shows one in front, and cuts one that goes through it at its surface', () => {
  const dab = (y) => ({ at: [0, y, 0], along: [0.6, 0, 0], across: [0, 0, 0.3], colour: '#ffffff', firm: 2 });
  assert.equal(lay([wall()], [dab(0.6)]).diff.length, 0, 'a mark behind the wall shows');
  // It is 0.075 thick, a quarter of its `across`: deeper than that by over a twentieth, nothing of it is left.
  assert.equal(lay([wall()], [dab(0.079)]).diff.length, 0, 'a mark deeper than its thickness shows through the wall');
  assert.ok(lay([wall()], [dab(-0.6)]).diff.length > 150, 'a mark in front of the wall does not show whole');
  // Its left end comes towards the eye and its right end goes into the wall.
  const through = { at: [0, 0, 0], along: [1, 1.4, 0], across: [0, 0, 0.12], colour: '#ffffff', firm: 2 };
  const got = lay([wall()], [through]), cut = got.diff, whole = changed(got.before, unhidden(got, [wall()], [through]));
  const side = (list, s) => list.filter(([x]) => (x + 0.5 - W / 2) * s > 3).length;
  assert.equal(side(cut, -1), side(whole, -1), 'part of the end in front of the wall is hidden');
  assert.ok(side(whole, 1) > 40, `only ${side(whole, 1)} pixels of the far end show without the wall`);
  assert.equal(side(cut, 1), 0, 'the end inside the wall shows');
});

test('a mark that leans far towards the eye comes out of a wall where its plane does', () => {
  const near = solidToMesh(box([20, 1, 20], [-10, -2, -10]), { color: '#808080' }), leaning = { at: [0, 0, 0], along: [1.5, -3, 0], across: [0, 0, 0.12], colour: '#ffffff', firm: 2 };
  // Its plane meets the wall's face, y = -2, at x = 1.
  const { diff, cam } = lay([near], [leaning]), want = cam.project([1, -2, 0])[0], first = Math.min(...diff.map(([x]) => x));
  assert.ok(Math.abs(first - want) < 2, `the mark comes out at column ${first}, its plane at ${want.toFixed(1)}`);
});

test('a mark lying on a surface shows whole, on a wall seen face on and on a floor seen at a slant or from close by', () => {
  const floor = solidToMesh(box([20, 20, 1], [-10, -10, -1]), { color: '#808080' });
  const cases = [
    ['a wall face on', wall(), front(), { at: [0.3, 0, 0.2], along: [0.7, 0, 0.3], across: [-0.1, 0, 0.23] }],
    ['a floor at a slant', floor, front({ eye: [3, -7, 1.6] }), { at: [0.3, 0.2, 0], along: [0.8, 0.9, 0], across: [-0.3, 0.27, 0] }],
    ['a floor close to the eye', floor, front({ eye: [0, -3, 1], lens: 28 }), { at: [0.2, 0, 0], along: [0.2, 1.2, 0], across: [-0.4, 0.07, 0] }],
  ];
  for (const [name, mesh, cam, place] of cases) {
    const marks = [{ ...place, colour: '#ffe0a0', firm: 1 }], laid = lay([mesh], marks, { cam }), { before, diff } = laid;
    const got = copy(laid.img), whole = unhidden(laid, [mesh], marks);
    assert.ok(diff.length > 60, `${name}: only ${diff.length} pixels changed`);
    assert.ok(largest(got, whole) <= 1, `${name}: the surface hides part of the mark, by ${largest(got, whole)} levels`);
    assert.ok(largest(before, got) > 60, `${name}: the mark hardly shows`);
  }
});

test('a mark seen almost edge on is not taken to reach into a wall that stands clear of it', () => {
  const marks = [{ at: [0.3, -1, 0], along: [0, 0.5, 0.02], across: [0.4, 0, 0], colour: '#ffffff', firm: 2 }], laid = lay([wall()], marks), got = copy(laid.img);
  const off = largest(got, unhidden(laid, [wall()], marks));
  assert.ok(laid.diff.length > 40, `only ${laid.diff.length} pixels changed`);
  assert.ok(off <= 1, `the wall hides part of the mark, by ${off} levels`);
});

test('marks lie far to near whatever their order in the list', () => {
  const marks = heap(400), meshes = [sphereMesh([0, 0, 0], 0.8, { color: '#4060a0' })];
  const a = copy(lay(meshes, marks).img), b = copy(lay(meshes, [...marks].reverse()).img);
  const R = rng(3), mixed = marks.map((m, i) => [R('order', 'k', i), m]).sort((p, q) => p[0] - q[0]).map((p) => p[1]);
  same(b, a, 'the list reversed');
  same(copy(lay(meshes, mixed).img), a, 'the list shuffled');
  const near = { at: [0, -1, 0], along: [0.5, 0, 0], across: [0, 0, 0.5], colour: '#ff0000', alpha: 1, firm: 3 }, far = { ...near, at: [0, 1, 0], colour: '#0000ff' };
  assert.deepEqual(at(lay([], [near, far]).img, W / 2, H / 2).slice(0, 3), [255, 0, 0], 'the nearer mark is not on top');
  assert.deepEqual(at(lay([], [near, { ...near, colour: '#0000ff' }]).img, W / 2, H / 2).slice(0, 3), [0, 0, 255], 'at the same depth, the later mark is not on top');
});

test('a transparent frame keeps its alpha as the covered share, and the colour of a mark is not darkened by it', () => {
  const dab = (y, alpha) => ({ at: [0, y, 0], along: [2, 0, 0], across: [0, 0, 2], colour: '#c86432', alpha, firm: 3 });
  const one = at(lay([], [dab(0, 0.5)]).img, W / 2, H / 2), two = at(lay([], [dab(0, 0.5), dab(-1, 0.5)]).img, W / 2, H / 2);
  assert.deepEqual(one, [200, 100, 50, 128]);
  assert.deepEqual(two, [200, 100, 50, 191]);
  // Over a solid the frame stays opaque, and the paint mixes as light.
  const over = at(lay([wall()], [dab(-1, 0.5)]).img, W / 2, H / 2), wallLight = toLinear(at(lay([wall()], []).img, W / 2, H / 2)[0] / 255);
  assert.equal(over[3], 255);
  assert.ok(Math.abs(over[0] - 255 * toSRGB((toLinear(200 / 255) + wallLight) / 2)) <= 1, `half paint over the wall gives ${over[0]}`);
});

test('pixels no mark reaches keep their bytes', () => {
  const { diff, img, before } = lay([sphereMesh([0, 0, 0], 1.5, { color: '#305030' })], [{ at: [0, -2, 0], along: [0.2, 0, 0], across: [0, 0, 0.1], colour: '#ffffff' }], { size: { samples: 4 }, render: { light: {} } });
  assert.ok(diff.length > 10 && diff.every(([x, y]) => Math.abs(x - W / 2) < 25 && Math.abs(y - H / 2) < 15), 'a pixel far from the mark changed');
  same(copy(layStrokes({ w: W, h: H, rgba: Uint8Array.from(before), depth: new Float32Array(W * H).fill(Infinity) }, front(), [])), before, 'no marks');
  assert.equal(img.w, W);
});

test('a mark lands where camera().project puts it: an offset frame, twice the size, and a shutter that shifts the frame', () => {
  const p = [0.7, 0.4, -0.5], frame = [30, 20, W, H], cam = camera({ eye: [4, -5, 3], target: [0.4, 0.2, 0], lens: 50, frame });
  const mark = { at: p, along: [0.12, 0, 0], across: [0, 0.08, 0.08], colour: '#ffffff', alpha: 1, firm: 2 };
  const middle = (k) => {
    const r = createRenderer(W * k, H * k);
    r.render([], cam, { frame });
    const img = layStrokes(r, cam, [mark], { frame });
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const a = img.data[(y * img.w + x) * 4 + 3]; n += a; sx += a * (x + 0.5); sy += a * (y + 0.5); }
    return [sx / n, sy / n];
  };
  const want = cam.project(p), off = (got, k, dx = 0, dy = 0) => Math.hypot(got[0] - (want[0] - 30) * k - dx, got[1] - (want[1] - 20) * k - dy);
  assert.ok(off(middle(1), 1) < 0.05, `drawn ${off(middle(1), 1).toFixed(3)} pixels away`);
  assert.ok(off(middle(2), 2) < 0.05, `at twice the size, drawn ${off(middle(2), 2).toFixed(3)} pixels away`);
  globalThis.__artifexShutterShift = [0.4, -0.3];
  try {
    assert.ok(off(middle(1), 1, 0.4, -0.3) < 0.05, 'the marks do not follow the shift of a jittered shutter');
  } finally {
    delete globalThis.__artifexShutterShift;
  }
});

test('a mark thinner than a pixel fades instead of growing, and does not vanish between two rows of pixels', () => {
  const row = 1 / (front().project([0, 0, 0])[1] - front().project([0, 0, 1])[1]);
  const sum = (across, firm, z = 0) => lay([], [{ at: [0, 0, z * row], along: [1.5, 0, 0], across: [0, 0, across], colour: '#ffffff', alpha: 1, firm }]).img.data.reduce((n, v, i) => n + (i % 4 === 3 ? v : 0), 0);
  for (const firm of [0, 1]) {
    const share = sum(0.004, firm) / sum(0.008, firm);
    assert.ok(share > 0.4 && share < 0.6, `firm ${firm}: half the width holds ${share.toFixed(2)} of the paint`);
  }
  for (const firm of [0, 1, 2, 3]) {
    const paint = Array.from({ length: 8 }, (_, i) => sum(row / 4, firm, i / 8)), kept = Math.min(...paint) / Math.max(...paint);
    assert.ok(kept > 0.6, `firm ${firm}: a mark half a pixel wide keeps ${kept.toFixed(2)} of its paint as it moves across a pixel`);
  }
});

test('a soft mark fades out with no rim, white over black too', () => {
  const { img } = lay([wall({ color: '#000000' })], [{ at: [0, -1, 0], along: [0.7, 0, 0], across: [0, 0, 0.7], colour: '#ffffff' }]);
  const row = Array.from({ length: W }, (_, x) => at(img, x, H / 2)[0]), last = row.findLastIndex((v) => v > 0);
  assert.ok(last > W / 2 + 10 && last < W - 2, `the mark ends at column ${last}`);
  assert.ok(row[last] <= 2, `its last pixel is ${row[last]} levels above the black beside it`);
});

test('marks jump no more than the solids do as the camera turns', () => {
  const w = 240, h = 136, frame = [0, 0, w, h], r = createRenderer(w, h, { shadowSize: 512, samples: 4 }), marks = heap(1500);
  const meshes = [solidToMesh(box([20, 20, 0.2], [-10, -10, -1.6]), { color: '#8a9a5b' }, { castShadow: false }), solidToMesh(box([0.9, 0.9, 1.6], [-0.4, -0.4, -1.4]), { color: '#c8503c' }), sphereMesh([1.4, -0.9, -0.7], 0.6, { color: '#e8e2d4' })];
  const shot = (turn, list) => {
    const cam = camera({ eye: [7 * Math.cos(turn), 7 * Math.sin(turn), 2.4], target: [0, 0, -0.2], lens: 42, frame });
    r.render(meshes, cam, { background: '#cfdbe2' });
    return copy(layStrokes(r, cam, list));
  };
  // A step so small that nothing moves a fiftieth of a pixel: what changes much in it has jumped.
  const jumps = (listAt) => {
    let n = 0;
    for (const turn of [-1.1, -0.4, 0.3]) {
      const a = shot(turn, listAt(0)), b = shot(turn + 2e-4, listAt(1));
      for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 24) n++;
    }
    return n;
  };
  const alone = jumps(() => []), laid = jumps(() => marks);
  assert.ok(laid <= alone + 2, `${laid} pixels jump with marks, ${alone} without`);
  // One mark in fifty standing somewhere else must show, or the count above proves nothing.
  const moved = jumps((s) => marks.map((m, i) => ((i + s) % 50 ? m : { ...m, at: m.at.map((v, j) => v + 0.1 * Math.sin(i * j + s + 1)) })));
  assert.ok(moved > 10 * (laid + 1), `marks that do jump change only ${moved} pixels, against ${laid}`);
});

test('defaults: alpha 0.95, firm 0, the whole buffer; a colour as text or as light; marks at the eye or behind it left out', () => {
  const m = { at: [0, 0, 0], along: [0.6, 0, 0], across: [0, 0, 0.4], colour: '#c86432' };
  const base = copy(lay([], [m]).img);
  same(copy(lay([], [{ ...m, alpha: 0.95, firm: 0 }]).img), base, 'the defaults written out');
  same(copy(lay([], [{ ...m, colour: rgb('#c86432').slice(0, 3).map(toLinear) }]).img), base, 'the colour as light');
  same(copy(lay([], [{ ...m, colour: [1.2, -0.1, 0.5] }]).img), copy(lay([], [{ ...m, colour: [1, 0, 0.5] }]).img), 'light past 0 and 1 is cut there');
  assert.equal(lay([], [{ ...m, at: [0, -8, 0] }, { ...m, at: [0, -20, 0] }, { ...m, across: [0, 0, 0] }, { ...m, alpha: 0 }]).diff.length, 0);
});

test('a mark is drawn from 0.05 world units in front of the eye on', () => {
  const cam = camera({ eye: [0, 0, 0], target: [0, 1, 0], lens: 50, frame: FRAME });
  const covered = (y) => lay([], [{ at: [0, y, 0], along: [0.01, 0, 0], across: [0, 0, 0.01], colour: '#ffffff' }], { cam }).diff.length;
  assert.equal(covered(0.0499), 0);
  assert.ok(covered(0.05) > 100 && covered(0.0501) > 100, 'a mark at the limit or past it is left out');
});

test('layStrokes refuses by name what it cannot lay', async (t) => {
  const cam = front(), r = createRenderer(8, 6), m = { at: [0, 0, 0], along: [1, 0, 0], across: [0, 0, 1], colour: '#ffffff' };
  const cases = [
    ['no renderer', () => layStrokes(null, cam, []), 'layStrokes: renderer must come from createRenderer of core/raster3d.js'],
    ['an image for a renderer', () => layStrokes({ w: 8, h: 6, data: r.rgba }, cam, []), 'layStrokes: renderer must come from createRenderer of core/raster3d.js'],
    ['no camera', () => layStrokes(r, {}, []), 'layStrokes: takes a camera made by camera() of core/solid.js'],
    ['an orthographic camera', () => layStrokes(r, front({ lens: Infinity, scale: 20 }), []), 'layStrokes: takes a camera with perspective, got an orthographic one; give camera() a finite lens'],
    ['marks that are no list', () => layStrokes(r, cam, m), /^layStrokes: marks must be a list of \{ at, along, across, colour \}, got \{"at"/],
    ['a frame with no size', () => layStrokes(r, cam, [], { frame: [0, 0, 0, 6] }), 'layStrokes: frame must be [x, y, w, h] with a positive size, got [0,0,0,6]'],
    ['a frame with a hole', () => layStrokes(r, cam, [], { frame: [, 0, 8, 6] }), 'layStrokes: frame must be [x, y, w, h] with a positive size, got [null,0,8,6]'],
    ['a camera whose matrix has a hole', () => layStrokes(r, { eye: cam.eye, matrix: [[, 0, 0, 0], ...cam.matrix.slice(1)] }, []), 'layStrokes: takes a camera made by camera() of core/solid.js'],
    ['a camera whose axes are one', () => layStrokes(r, { eye: cam.eye, matrix: [cam.matrix[2], cam.matrix[1], cam.matrix[2]] }, []), 'layStrokes: takes a camera made by camera() of core/solid.js'],
    ['a circle for a place', () => { const ring = {}; ring.self = ring; layStrokes(r, cam, [{ ...m, at: ring }]); }, 'layStrokes: mark 0: at must be a finite [x, y, z], got [object Object]'],
    ['a long list for a place, shown cut short', () => layStrokes(r, cam, [{ ...m, at: new Array(9999).fill(1) }]), `layStrokes: mark 0: at must be a finite [x, y, z], got [${'1,'.repeat(59)}1...`],
    ['a bigint for alpha', () => layStrokes(r, cam, [{ ...m, alpha: 1n }]), 'layStrokes: mark 0: alpha must be from 0 to 1, got 1'],
    ['a mark that is null', () => layStrokes(r, cam, [m, null]), 'layStrokes: mark 1 must be { at, along, across, colour }, got null'],
    ['a place that is not a number', () => layStrokes(r, cam, [{ ...m, at: [0, NaN, 0] }]), 'layStrokes: mark 0: at must be a finite [x, y, z], got [0,null,0]'],
    ['no along', () => layStrokes(r, cam, [{ ...m, along: undefined }]), 'layStrokes: mark 0: along must be a finite [x, y, z], got undefined'],
    ['a flat across', () => layStrokes(r, cam, [{ ...m, across: [1, 0] }]), 'layStrokes: mark 0: across must be a finite [x, y, z], got [1,0]'],
    ['a colour that is none', () => layStrokes(r, cam, [{ ...m, colour: 'blurple' }]), 'layStrokes: mark 0: colour must be a colour such as \'#ffffff\', or [r, g, b] as light from 0 to 1, got "blurple"'],
    ['light that is not a number', () => layStrokes(r, cam, [{ ...m, colour: [1, NaN, 0] }]), 'layStrokes: mark 0: colour must be a colour such as \'#ffffff\', or [r, g, b] as light from 0 to 1, got [1,null,0]'],
    ['alpha over 1', () => layStrokes(r, cam, [{ ...m, alpha: 1.01 }]), 'layStrokes: mark 0: alpha must be from 0 to 1, got 1.01'],
    ['alpha under 0', () => layStrokes(r, cam, [{ ...m, alpha: -0.01 }]), 'layStrokes: mark 0: alpha must be from 0 to 1, got -0.01'],
    ['firm between two steps', () => layStrokes(r, cam, [{ ...m, firm: 1.5 }]), 'layStrokes: mark 0: firm must be 0, 1, 2 or 3, got 1.5'],
    ['firm over 3', () => layStrokes(r, cam, [{ ...m, firm: 4 }]), 'layStrokes: mark 0: firm must be 0, 1, 2 or 3, got 4'],
  ];
  for (const [name, run, message] of cases) await t.test(name, () => assert.throws(run, { message }));
});
