'use strict';

// core/raster3d.js: filled, textured solids drawn as pixels. Each test reads a
// count, a position or a mean from the frame, never the whole buffer, so a
// failure prints a line, not a megabyte.

const test = require('node:test');
const assert = require('node:assert/strict');
const { box, prism, cylinder, loft, tube, place, camera } = require('../core/solid.js');
const { toLinear, toSRGB } = require('../core/colour.js');
const { fill, toImage, over } = require('../core/maps.js');
const { createTexture, solidToMesh, sphereMesh, createRenderer } = require('../core/raster3d.js');
const { same } = require('./same.js');

const W = 160, H = 120, FRAME = [0, 0, W, H];
const alphaAt = (img, x, y) => img.data[(y * img.w + x) * 4 + 3];
const redAt = (img, x, y) => img.data[(y * img.w + x) * 4];

/** The centre of the covered pixels, and how many there are. */
function coverage(img) {
  let n = 0, sx = 0, sy = 0;
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if (alphaAt(img, x, y)) { n++; sx += x + 0.5; sy += y + 0.5; }
  return { n, x: sx / n, y: sy / n };
}

/** Mean and standard deviation of the red channel over a rectangle. */
function stats(img, x0, y0, x1, y1) {
  const v = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) v.push(redAt(img, x, y));
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return { mean, sd: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) };
}

test('a frame starts transparent, and a background colour fills it opaque', () => {
  const r = createRenderer(8, 6);
  const clear = r.render([], camera({ eye: [5, -5, 3], target: [0, 0, 0], frame: [0, 0, 8, 6] }));
  assert.equal(clear.data.reduce((n, v) => n + (v !== 0), 0), 0, 'some byte of an empty frame is not 0');
  const filled = r.render([], camera({ eye: [5, -5, 3], target: [0, 0, 0], frame: [0, 0, 8, 6] }), { background: '#ff0000' });
  assert.deepEqual([...filled.data.subarray(0, 4)], [255, 0, 0, 255]);
});

test('a solid lands where camera().project puts it: perspective, orthographic, an offset frame and half size', () => {
  const p = [0.4, -0.3, 0.5], cube = solidToMesh(box([0.2, 0.2, 0.2], [p[0] - 0.1, p[1] - 0.1, p[2] - 0.1]));
  const cases = [
    ['perspective', { eye: [4, -5, 3], target: [1, 0.5, 0.2], lens: 50, frame: [30, 20, W, H] }, 1],
    ['orthographic', { eye: [4, -5, 3], target: [1, 0.5, 0.2], lens: Infinity, scale: 40, frame: [30, 20, W, H] }, 1],
    ['half size', { eye: [4, -5, 3], target: [1, 0.5, 0.2], lens: 50, frame: [30, 20, W, H] }, 0.5],
  ];
  for (const [name, opt, k] of cases) {
    const cam = camera(opt), want = cam.project(p);
    const got = coverage(createRenderer(W * k, H * k).render([cube], cam, { frame: opt.frame }));
    assert.ok(got.n > 4, `${name}: only ${got.n} pixels covered`);
    const dx = got.x - (want[0] - opt.frame[0]) * k, dy = got.y - (want[1] - opt.frame[1]) * k;
    assert.ok(Math.hypot(dx, dy) < 1.5 * k + 0.5, `${name}: drawn at ${got.x.toFixed(2)}, ${got.y.toFixed(2)}, projected ${dx.toFixed(2)}, ${dy.toFixed(2)} away`);
  }
});

test('a placed cylinder and a loft land where camera().project puts them', () => {
  const c = [0.4, -0.3, 0.5], cam = camera({ eye: [4, -5, 3], target: [1, 0.5, 0.2], lens: 50, frame: FRAME }), want = cam.project(c);
  const square = (r, z) => [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => [c[0] + x, c[1] + y, z]);
  const solids = {
    place: place(cylinder(0.1, 0.2, { sides: 16 }), { move: [c[0], c[1], c[2] - 0.1], turn: 0.7 }),
    loft: loft([square(0.1, 0.4), square(0.06, 0.6)]),
  };
  for (const [name, solid] of Object.entries(solids)) {
    const got = coverage(createRenderer(W, H).render([solidToMesh(solid)], cam));
    assert.ok(got.n > 4, `${name}: only ${got.n} pixels covered`);
    assert.ok(Math.hypot(got.x - want[0], got.y - want[1]) < 2, `${name}: drawn at ${got.x.toFixed(2)}, ${got.y.toFixed(2)}, projected at ${want[0].toFixed(2)}, ${want[1].toFixed(2)}`);
  }
});

test('a structured clone of a mesh and of a texture draws as the original does', () => {
  // A texture made by the map helpers: white, laid over with red where the mask is 1.
  const tex = createTexture(over(toImage(fill(2, 2, 1), ['#000000', '#ffffff']), '#ff0000', fill(2, 2, 1)));
  const cam = camera({ eye: [3, -4, 3], target: [0, 0, 0.5], frame: FRAME });
  const mesh = solidToMesh(box([1, 1, 1], [-0.5, -0.5, 0]), { texture: tex });
  const copy = structuredClone({ mesh, tex });
  const r = createRenderer(W, H, { shadowSize: 0 }), a = Uint8Array.from(r.render([mesh], cam).data);
  const b = r.render([copy.mesh], cam).data, c = Uint8Array.from(r.render([solidToMesh(box([1, 1, 1], [-0.5, -0.5, 0]), { texture: copy.tex })], cam).data);
  let differ = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] || a[i] !== c[i]) differ++;
  assert.ok(coverage({ w: W, h: H, data: a }).n > 100, 'the box is not drawn');
  const [tx, ty] = cam.project([0, 0, 1]).map(Math.floor), o = (ty * W + tx) * 4;
  assert.ok(a[o] > 200 && a[o + 1] < 20 && a[o + 2] < 20, `the top face reads ${[...a.subarray(o, o + 3)]}, not the texture's red`);
  assert.equal(differ, 0, `${differ} bytes differ from the original's frame`);
});

test('two triangles sharing an edge through pixel centres fill every centre once', () => {
  // A square slab one pixel per unit, its top cut on a diagonal that runs through pixel centres.
  const cam = camera({ eye: [0, -1e-6, 50], target: [0, 0, 0], lens: Infinity, scale: 1, frame: [0, 0, 40, 40] });
  for (const [a, b] of [[-4.2, 4.8], [-4.7, 4.3]]) {
    const slab = solidToMesh(prism([[a, a], [b, a], [b, b], [a, b]], 1));
    const n = coverage(createRenderer(40, 40, { shadowSize: 0 }).render([slab], cam)).n;
    assert.equal(n, 81, `a 9 by 9 square from ${a} covers ${n} pixels`);
  }
});

test('a solid\'s faces toward the eye are drawn, and lit from the eye\'s side', () => {
  const cam = camera({ eye: [0, -6, 0.5], target: [0, 0, 0.5], frame: FRAME });
  const img = createRenderer(W, H, { shadowSize: 0 }).render([solidToMesh(box([1, 1, 1], [-0.5, -0.5, 0]))], cam, { light: { dir: [0, -1, 0], skyIntensity: 0, groundIntensity: 0 } });
  assert.equal(alphaAt(img, W / 2, H / 2), 255, 'the middle of the box is not drawn');
  assert.ok(redAt(img, W / 2, H / 2) > 240, `the face toward a sun behind the eye reads ${redAt(img, W / 2, H / 2)}, not white`);
});

test('the sky lights faces turned up, and sky and ground share a face turned sideways', () => {
  const cam = camera({ eye: [3, -4, 3], target: [0, 0, 0.5], frame: FRAME });
  const img = createRenderer(W, H, { shadowSize: 0 }).render([solidToMesh(box([1, 1, 1], [-0.5, -0.5, 0]))], cam, { light: { intensity: 0, sky: '#ff0000', skyIntensity: 1, ground: '#0000ff', groundIntensity: 1 } });
  const rgbAt = (p) => { const [x, y] = cam.project(p).map(Math.floor), o = (y * W + x) * 4; return [...img.data.subarray(o, o + 3)]; };
  assert.deepEqual(rgbAt([0, 0, 1]), [255, 0, 0], 'the top face is not lit by the sky alone');
  assert.deepEqual(rgbAt([0, -0.5, 0.5]), [188, 0, 188], 'the front face is not lit half by the sky, half by the ground');
});

test('an orthographic camera sees a highlight from one direction across a flat face', () => {
  const cam = camera({ eye: [0, -1e-6, 50], target: [0, 0, 0], lens: Infinity, scale: 1, frame: [0, 0, 40, 40] });
  const slab = solidToMesh(prism([[-15, -15], [15, -15], [15, 15], [-15, 15]], 1), { color: '#000000', specular: 0.5 });
  const img = createRenderer(40, 40, { shadowSize: 0 }).render([slab], cam, { light: { dir: [0, 0, 1], skyIntensity: 0, groundIntensity: 0 } });
  assert.ok(redAt(img, 20, 20) > 150, `the highlight under the eye reads ${redAt(img, 20, 20)}`);
  assert.equal(redAt(img, 6, 6), redAt(img, 20, 20), 'the highlight at a corner differs from the one under the eye');
});

test('a curved side marked soft is lit smooth, not facet by facet', () => {
  const cam = camera({ eye: [0, -6, 1], target: [0, 0, 1], frame: FRAME });
  const img = createRenderer(W, H, { shadowSize: 0 }).render([solidToMesh(cylinder(1, 2, { sides: 12 }))], cam, { light: { dir: [-1, -1, 0], skyIntensity: 0, groundIntensity: 0 } });
  const y = Math.round(cam.project([0, 0, 1])[1]), levels = new Set();
  for (let x = 0; x < W; x++) if (alphaAt(img, x, y)) levels.add(redAt(img, x, y));
  assert.ok(levels.size > 30, `a row across 12 facets holds only ${levels.size} levels`);
});

test('a nearer solid hides a farther one, whichever is drawn first', () => {
  const cam = camera({ eye: [0, -6, 0.5], target: [0, 0, 0.5], frame: FRAME });
  const near = solidToMesh(box([1, 0.2, 1], [-0.5, -1, 0]), { color: '#ff0000' });
  const far = solidToMesh(box([2, 0.2, 2], [-1, 1, -0.5]), { color: '#0000ff' });
  const r = createRenderer(W, H, { shadowSize: 0 });
  for (const order of [[near, far], [far, near]]) {
    const img = r.render(order, cam, { light: { dir: [0, -1, 0] } });
    const px = img.data.subarray((H / 2 * W + W / 2) * 4, (H / 2 * W + W / 2) * 4 + 3);
    assert.ok(px[0] > 200 && px[2] < 30, `${order[0] === near ? 'near first' : 'far first'}: the middle pixel is ${[...px]}, not the near red`);
  }
});

test('a ground passing under the eye is cut at the near plane, and fills the picture below the horizon', () => {
  // The eye stands over the middle of a wide ground, so its triangles reach behind the eye.
  const cam = camera({ eye: [0, 0, 0.3], target: [0, 5, 0.3], frame: FRAME });
  const ground = solidToMesh(box([40, 40, 0.1], [-20, -20, -0.1]), {}, { castShadow: false });
  const img = createRenderer(W, H).render([ground], cam);
  let bottom = 0, top = 0;
  for (let x = 0; x < W; x++) { bottom += alphaAt(img, x, H - 1) ? 1 : 0; top += alphaAt(img, x, 0) ? 1 : 0; }
  assert.equal(bottom, W, `${W - bottom} pixels of the bottom row are left empty`);
  assert.equal(top, 0, `${top} pixels of the top row are drawn above the horizon`);
  const behind = createRenderer(W, H).render([solidToMesh(box([4, 4, 0.1], [-2, -8, -0.1]))], cam);
  assert.equal(coverage(behind).n, 0, 'a ground wholly behind the eye is drawn');
});

test('a texture is read in perspective: a seam lands where the camera projects it', () => {
  // A ground 10 deep whose texture turns from black near the eye to white beyond y = 5.
  // v runs from 1 to 2, so no corner has a v of 0 that would hide a missing division.
  const seam = createTexture({ w: 1, h: 2, channels: 1, data: Uint8Array.from([0, 255]) }, { filter: 'nearest' });
  const ground = solidToMesh(box([10, 10, 0.1], [-5, 0, -0.1]), { texture: seam }, { uvMode: 'planar', uvScale: 0.1, uvOrigin: [0, -10, 0] });
  const cam = camera({ eye: [0, -2, 2], target: [0, 6, 0], lens: 30, frame: FRAME });
  const img = createRenderer(W, H, { shadowSize: 0 }).render([ground], cam, { light: { dir: [0, 0, 1] } });
  const want = cam.project([0, 5, 0])[1], near = cam.project([0, 0, 0])[1], far = cam.project([0, 10, 0])[1];
  assert.ok(Math.abs((near + far) / 2 - want) > 5, 'the scene does not tell a perspective seam from an affine one');
  // The seam is level on the screen, so every column, in either triangle of the face, finds it on one row.
  for (const x of [W / 8, W / 2, W * 7 / 8]) {
    let row = -1;
    for (let y = 1; y < H; y++) if (alphaAt(img, x, y - 1) && redAt(img, x, y - 1) > 120 && redAt(img, x, y) < 60) { row = y; break; }
    assert.ok(Math.abs(row - want) <= 1.5, `in column ${x} the seam is at row ${row}, the camera projects it to ${want.toFixed(2)}`);
  }
});

test('a far, fine texture reads as its mean in linear light and holds still, where nearest flickers', () => {
  // A one-texel black and white checker seen from far above: some 8 texels a pixel.
  const n = 256, data = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) data[y * n + x] = (x + y) & 1 ? 255 : 0;
  const cam = camera({ eye: [0.01, -0.01, 10], target: [0, 0, 0], lens: Infinity, scale: 4, frame: FRAME });
  const draw = (mat) => createRenderer(W, H, { shadowSize: 0 }).render([solidToMesh(box([40, 40, 0.1], [-20, -20, -0.1]), mat, { uvMode: 'planar', uvScale: 2 })], cam, { light: { dir: [0, 0, 1], intensity: 1, skyIntensity: 0, groundIntensity: 0 } });
  const img = { w: n, h: n, channels: 1, data };
  const tri = stats(draw({ texture: createTexture(img) }), 40, 30, 120, 90);
  const nearest = stats(draw({ texture: createTexture(img, { filter: 'nearest' }) }), 40, 30, 120, 90);
  const flat = stats(draw({ color: '#bcbcbc' }), 40, 30, 120, 90);
  assert.ok(Math.abs(tri.mean - flat.mean) < 4, `trilinear averages to ${tri.mean.toFixed(1)}, linear-light half grey is ${flat.mean.toFixed(1)}`);
  assert.ok(tri.sd < 4, `trilinear varies by ${tri.sd.toFixed(1)} levels across a field that should be even`);
  assert.ok(nearest.sd > 40, `nearest varies by only ${nearest.sd.toFixed(1)} levels, so the scene does not show aliasing`);
});

test('the mip level follows the texels a pixel crosses: half a level at 1.5 texels a pixel', () => {
  // One-texel stripes: level 0 alternates, level 1 is their even grey. At 1.5
  // texels a pixel the level is log2(1.5), so the stripes still show, faded.
  const tex = createTexture({ w: 2, h: 1, channels: 1, data: Uint8Array.from([0, 255]) });
  const cam = camera({ eye: [0, -1e-6, 10], target: [0, 0, 0], lens: Infinity, scale: 4, frame: FRAME });
  const perUnit = Math.abs(cam.project([1, 0, 0])[0] - cam.project([0, 0, 0])[0]);
  const img = createRenderer(W, H, { shadowSize: 0 }).render([solidToMesh(box([60, 60, 0.1], [-30, -30, -0.1]), { texture: tex }, { uvMode: 'planar', uvScale: 0.75 * perUnit })], cam, { light: { dir: [0, 0, 1], skyIntensity: 0, groundIntensity: 0 } });
  const row = stats(img, 40, 60, 120, 61);
  assert.ok(row.sd > 10 && row.sd < 40, `the stripes vary by ${row.sd.toFixed(1)} levels, not the faded contrast of level ${Math.log2(1.5).toFixed(2)}`);
});

test('the mip level in perspective does not change when the texture is moved by whole repeats', () => {
  // Moving v by 64 repeats changes nothing on screen, unless the level reads v itself.
  const n = 8, data = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) data[y * n + x] = (y >> 1) & 1 ? 255 : 0;
  const tex = createTexture({ w: n, h: n, channels: 1, data });
  const cam = camera({ eye: [0, -2, 1.5], target: [0, 6, 0], lens: 35, frame: FRAME });
  const r = createRenderer(W, H, { shadowSize: 0 });
  const draw = (oy) => Uint8Array.from(r.render([solidToMesh(box([20, 20, 0.1], [-10, 0, -0.1]), { texture: tex }, { uvMode: 'planar', uvScale: 0.5, uvOrigin: [0, oy, 0] })], cam, { light: { dir: [0, 0, 1] } }).data);
  const a = draw(0), b = draw(-128);
  let differ = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 3) differ++;
  assert.ok(coverage({ w: W, h: H, data: a }).n > 5000, 'the ground is not drawn');
  assert.equal(differ, 0, `${differ} pixels change when the texture moves by whole repeats`);
});

test('an odd-size texture keeps every row and column weighted in its mipmaps', () => {
  for (const [tw, th] of [[3, 1], [5, 1], [1, 3], [1, 5], [3, 3], [5, 3], [7, 5]]) {
    const data = new Uint8Array(tw * th * 3);
    // Light the last column, last row and middle texel so both a dropped tail and flat 1/3 weights show up.
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const o = (y * tw + x) * 3;
        data[o] = x === tw - 1 ? 255 : 0;
        data[o + 1] = y === th - 1 ? 255 : 0;
        data[o + 2] = x === (tw >> 1) && y === (th >> 1) ? 255 : ((x * 37 + y * 53) & 255);
      }
    }
    const want = [0, 0, 0];
    for (let i = 0; i < tw * th; i++) for (let k = 0; k < 3; k++) want[k] += toLinear(data[i * 3 + k] / 255) / (tw * th);
    const tex = createTexture({ w: tw, h: th, channels: 3, data });
    const top = tex.levels[tex.maxLevel];
    assert.deepEqual([top.w, top.h], [1, 1], `${tw}x${th} top mip level is ${top.w}x${top.h}, not 1x1`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(top.data[k] - want[k]) < 1e-5, `${tw}x${th} channel ${k}: top mip is ${top.data[k].toFixed(6)}, expected linear mean ${want[k].toFixed(6)}`);
    }
  }
  // A 3x1 texture white only on its last column still reads as linear 1/3 (~156 sRGB) when seen small.
  const tex = createTexture({ w: 3, h: 1, channels: 1, data: Uint8Array.from([0, 0, 255]) });
  const cam = camera({ eye: [0, -1e-6, 10], target: [0, 0, 0], lens: Infinity, scale: 4, frame: FRAME });
  const img = createRenderer(W, H, { shadowSize: 0 }).render(
    [solidToMesh(box([40, 40, 0.1], [-20, -20, -0.1]), { texture: tex }, { uvMode: 'planar', uvScale: 4 })],
    cam, { light: { dir: [0, 0, 1], intensity: 1, skyIntensity: 0, groundIntensity: 0 } },
  );
  const s = stats(img, 40, 30, 120, 90);
  assert.ok(Math.abs(s.mean - 156) < 4, `far 3x1 texture reads ${s.mean.toFixed(1)}, expected linear 1/3 (~156)`);
});

test('a \'cylindrical\' texture runs round a cylinder without a facet spanning the turn', () => {
  const sides = 24, m = solidToMesh(cylinder(1, 2, { sides }), {}, { uvMode: 'cylindrical', uvScale: 2 });
  let widest = 0, capV = Infinity;
  for (let t = 0; t < m.count; t++) {
    const u = [0, 2, 4].map((k) => m.uvs[t * 6 + k]), z = [2, 5, 8].map((k) => m.positions[t * 9 + k]);
    if (z[0] === z[1] && z[1] === z[2]) { capV = Math.min(capV, ...[1, 3, 5].map((k) => m.uvs[t * 6 + k])); continue; }
    widest = Math.max(widest, Math.max(...u) - Math.min(...u));
  }
  assert.ok(widest < 2 / sides + 1e-4, `a side triangle spans ${widest.toFixed(3)} in u, ${(2 / sides).toFixed(3)} at most`);
  assert.ok(capV < 0, `the caps read v ${capV}, not y, as if they faced sideways`);
});

test('a solid between the sun and the ground darkens it, and only there', () => {
  const cam = camera({ eye: [0, -9, 8], target: [0, 0, 0], lens: 35, frame: FRAME });
  const meshes = [solidToMesh(box([10, 10, 0.2], [-5, -5, -0.2]), {}, { castShadow: false }), solidToMesh(box([1, 1, 2], [-0.5, -0.5, 0]))];
  const r = createRenderer(W, H), light = { dir: [1, 0.3, 0.8] };
  const lit = Uint8Array.from(r.render(meshes, cam, { light, shadows: false }).data);
  const shaded = r.render(meshes, cam, { light }).data;
  let darker = 0, lighter = 0;
  for (let i = 0; i < lit.length; i += 4) { if (shaded[i] < lit[i] - 10) darker++; if (shaded[i] > lit[i]) lighter++; }
  assert.ok(darker > 100, `only ${darker} pixels are darkened by the shadow`);
  assert.equal(lighter, 0, `${lighter} pixels are lighter with shadows on`);
  // The shadow falls away from the sun, on the -x side of the box.
  const corner = cam.project([-1.8, -0.6, 0]).map(Math.round), far = cam.project([3, -3, 0]).map(Math.round);
  assert.ok(shaded[(corner[1] * W + corner[0]) * 4] < lit[(corner[1] * W + corner[0]) * 4] - 10, 'the ground behind the box is not in shadow');
  assert.equal(shaded[(far[1] * W + far[0]) * 4], lit[(far[1] * W + far[0]) * 4], 'the open ground changes with shadows on');
});

test('a shadow\'s edge is soft: the shadow map is read between texels', () => {
  // Sky and ground off, so the open ground has one level, the shadow 0, and only a filtered edge lies between.
  const cam = camera({ eye: [0, -9, 8], target: [0, 0, 0], lens: 35, frame: FRAME });
  const meshes = [solidToMesh(box([10, 10, 0.2], [-5, -5, -0.2]), {}, { castShadow: false }), solidToMesh(box([1, 1, 2], [-0.5, -0.5, 0]))];
  const r = createRenderer(W, H, { shadowSize: 64 }), light = { dir: [1, 0.3, 0.8], skyIntensity: 0, groundIntensity: 0 };
  const lit = Uint8Array.from(r.render(meshes, cam, { light, shadows: false }).data), shaded = r.render(meshes, cam, { light }).data;
  const open = lit[(110 * W + 80) * 4];
  let edge = 0, dark = 0;
  for (let i = 0; i < lit.length; i += 4) {
    if (!lit[i + 3] || lit[i] !== open) continue;
    if (shaded[i] <= 3) dark++; else if (shaded[i] < open - 3) edge++;
  }
  assert.ok(dark > 100, `only ${dark} ground pixels lie in full shadow`);
  assert.ok(edge > 15, `only ${edge} ground pixels lie between shadow and light`);
});

test('castShadow: false keeps a wide ground out of the shadow map fit and casts no shadow', () => {
  const cam = camera({ eye: [0, -9, 8], target: [0, 0, 0], lens: 35, frame: FRAME });
  const ground = solidToMesh(box([400, 400, 0.2], [-200, -200, -0.2]), {}, { castShadow: false });
  const post = solidToMesh(box([1, 1, 2], [-0.5, -0.5, 0]));
  const r = createRenderer(W, H), light = { dir: [1, 0.3, 0.8] };
  const lit = Uint8Array.from(r.render([ground, post], cam, { light, shadows: false }).data);
  const shaded = r.render([ground, post], cam, { light }).data;
  let darker = 0;
  for (let i = 0; i < lit.length; i += 4) if (shaded[i] < lit[i] - 10) darker++;
  assert.ok(darker > 100, `only ${darker} pixels are darkened on a 400-unit ground with castShadow: false`);
  // With casters spanning the scene so the shadow map covers the origin, a non-casting post casts no shadow behind it.
  const corners = [solidToMesh(box([0.4, 0.4, 0.4], [-3.5, -3.5, 0])), solidToMesh(box([0.4, 0.4, 0.4], [3.5, 3.5, 0]))];
  const noCast = r.render([ground, solidToMesh(box([1, 1, 2], [-0.5, -0.5, 0]), {}, { castShadow: false }), ...corners], cam, { light }).data;
  const corner = cam.project([-1.8, -0.6, 0]).map(Math.round);
  assert.equal(noCast[(corner[1] * W + corner[0]) * 4], lit[(corner[1] * W + corner[0]) * 4], 'a solid with castShadow: false still darkens the ground');
});

test('a concave face covers itself and not its notch, wherever its ring starts', () => {
  // An L-shaped slab seen from straight above; a fan from corner 2 would fill the notch.
  const L = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]], S = 100;
  const cam = camera({ eye: [2, 1.99, 20], target: [2, 2, 0], lens: Infinity, scale: 20, frame: [0, 0, S, S] });
  for (const start of [0, 2, 3]) {
    const img = createRenderer(S, S, { shadowSize: 0 }).render([solidToMesh(prism([...L.slice(start), ...L.slice(0, start)], 1))], cam);
    let notch = 0, holes = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const wx = 2 + (x + 0.5 - 50) / 20, wy = 2 - (y + 0.5 - 50) / 20, a = alphaAt(img, x, y);
      if (wx > 1.1 && wy > 1.1 && wx < 3.9 && wy < 3.9 && a) notch++;
      if (wx > 0.1 && wy > 0.1 && ((wx < 3.9 && wy < 0.9) || (wx < 0.9 && wy < 3.9)) && !a) holes++;
    }
    assert.deepEqual({ start, notch, holes }, { start, notch: 0, holes: 0 });
  }
});

test('a sphere is drawn without cracks between its triangles', () => {
  const cam = camera({ eye: [0, -6, 1], target: [0, 0, 0], frame: FRAME });
  const img = createRenderer(W, H).render([sphereMesh([0, 0, 0], 1, {}, { stacks: 24, slices: 40 })], cam);
  const c = cam.project([0, 0, 0]), rim = Math.abs(cam.project([1, 0, 0])[0] - c[0]) - 3;
  let holes = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.hypot(x + 0.5 - c[0], y + 0.5 - c[1]) < rim && !alphaAt(img, x, y)) holes++;
  assert.equal(holes, 0, `${holes} pixels inside the sphere are empty`);
});

// ---- several samples a pixel ----

const BACK = '#20262e', LIGHT = Float64Array.from({ length: 256 }, (_, v) => toLinear(v / 255));

/** `draw(k)` at 8 times the size, each 8 by 8 block added up as light: sRGB levels, and the share of each block that is covered. */
function manySamples(draw) {
  const K = 8, big = draw(K), rgb = new Float64Array(W * H * 3), share = new Float64Array(W * H);
  for (let y = 0; y < H * K; y++) for (let x = 0; x < W * K; x++) {
    const i = (y * W * K + x) * 4, o = Math.floor(y / K) * W + Math.floor(x / K);
    for (let c = 0; c < 3; c++) rgb[o * 3 + c] += LIGHT[big.data[i + c]] / (K * K);
    share[o] += big.data[i + 3] / 255 / (K * K);
  }
  return { rgb: rgb.map((v) => toSRGB(v) * 255), share };
}

/** How many pixels are more than 16 levels off `rgb` in some channel. */
function wrong(img, rgb) {
  let n = 0;
  for (let i = 0; i < W * H; i++) if ([0, 1, 2].some((c) => Math.abs(img.data[i * 4 + c] - rgb[i * 3 + c]) > 16)) n++;
  return n;
}

/** A square slab from [x0, y0] to [x1, y1] seen from straight above, one pixel a unit, on a 40 by 40 frame. */
function slab(x0, y0, x1, y1, ropt, mat, light = { intensity: 0, skyIntensity: 1, groundIntensity: 0 }) {
  const cam = camera({ eye: [0, -1e-6, 50], target: [0, 0, 0], lens: Infinity, scale: 1, frame: [0, 0, 40, 40] });
  return createRenderer(40, 40, { shadowSize: 0, samples: 4 }).render([solidToMesh(prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], 1), mat, { uvMode: 'planar', uvScale: 1 / 14.8 })], cam, { light, ...ropt });
}

test('four or eight samples a pixel leave at most 55% of the wrong edge pixels: a slanted edge, a thin tube, two solids that cross', () => {
  const cam = camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame: FRAME });
  const bar = solidToMesh(tube([[-1.5, -1.2, -0.8], [1.4, 1, 1.3]], 0.45), { color: '#6fa8dc' });
  const scenes = {
    'a slanted edge': [solidToMesh(place(box([1.6, 1.6, 1.6], [-0.8, -0.8, -0.8]), { turn: 0.3 }), { color: '#d08040' })],
    'a thin tube': [solidToMesh(tube([[-1.4, -0.4, -0.9], [1.3, 0.3, 1]], 0.03), { color: '#d08040' })],
    'two solids that cross': [solidToMesh(box([2, 2, 0.7], [-1, -1, -0.35]), { color: '#d08040' }), bar],
  };
  for (const [name, meshes] of Object.entries(scenes)) {
    const draw = (k, samples) => createRenderer(W * k, H * k, { shadowSize: 0, samples }).render(meshes, cam, { frame: FRAME, background: BACK });
    const { rgb } = manySamples((k) => draw(k, 1)), one = wrong(draw(1, 1), rgb), four = wrong(draw(1, 4), rgb), eight = wrong(draw(1, 8), rgb);
    assert.ok(one > 60, `${name}: only ${one} pixels are wrong with one sample, so the scene proves nothing`);
    assert.ok(four <= one * 0.55, `${name}: ${four} pixels are wrong with four samples, over 55% of the ${one} with one`);
    assert.ok(eight <= one * 0.55, `${name}: ${eight} pixels are wrong with eight samples, over 55% of the ${one} with one`);
  }
});

test('the line where two solids cross is smooth, since each sample keeps its own depth', () => {
  const cam = camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame: FRAME });
  const meshes = [solidToMesh(box([6, 6, 0.7], [-3, -3, -0.35]), { color: '#d08040' }), solidToMesh(tube([[-3, -1.2, -0.5], [3, 1, 0.9]], 0.45), { color: '#6fa8dc' })];
  const draw = (samples) => createRenderer(W, H, { shadowSize: 0, samples }).render(meshes, cam, { background: BACK });
  const mixed = (img) => {
    // The box is orange and the tube blue: a pixel shared by both is neither.
    let n = 0;
    for (let i = 0; i < img.data.length; i += 4) { const warm = img.data[i] - img.data[i + 2]; if (Math.abs(warm) < 12 && img.data[i] > 90) n++; }
    return n;
  };
  assert.equal(mixed(draw(1)), 0, 'one sample a pixel already mixes the two solids');
  const n = mixed(draw(4));
  assert.ok(n > 15, `only ${n} pixels hold some of each solid along their crossing`);
});

test('no seam shows between two faces of one solid, with four or eight samples', () => {
  const cam = camera({ eye: [0, -6, 1], target: [0, 0, 0], frame: FRAME });
  for (const samples of [4, 8]) {
    const img = createRenderer(W, H, { samples }).render([sphereMesh([0, 0, 0], 1, {}, { stacks: 24, slices: 40 })], cam);
    const c = cam.project([0, 0, 0]), rim = Math.abs(cam.project([1, 0, 0])[0] - c[0]) - 3;
    let holes = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.hypot(x + 0.5 - c[0], y + 0.5 - c[1]) < rim && alphaAt(img, x, y) !== 255) holes++;
    assert.equal(holes, 0, `${samples} samples: ${holes} pixels inside the sphere are not whole`);
    // One flat top cut into triangles, on a background it must not let through, its corners on and off the grid.
    const above = camera({ eye: [0, -1e-6, 50], target: [0, 0, 0], lens: Infinity, scale: 1, frame: [0, 0, 40, 40] });
    for (const start of [0, 0.21, Math.PI / 4]) {
      const ring = Array.from({ length: 7 }, (_, i) => [15 * Math.cos(start + i * Math.PI * 2 / 7), 15 * Math.sin(start + i * Math.PI * 2 / 7)]);
      const top = createRenderer(40, 40, { shadowSize: 0, samples }).render([solidToMesh(prism(ring, 1), { color: '#204060' })], above, { background: '#ffffff' });
      const want = [...top.data.subarray((20 * 40 + 20) * 4, (20 * 40 + 20) * 4 + 4)];
      let off = 0;
      for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) if (Math.hypot(x - 19.5, y - 19.5) < 12 && want.some((v, k) => top.data[(y * 40 + x) * 4 + k] !== v)) off++;
      assert.equal(off, 0, `${samples} samples, turned ${start.toFixed(2)}: ${off} pixels inside a flat face are not its colour`);
    }
  }
});

test('samples are added up as light, each cut at white first: half a white pixel on black is 188', () => {
  for (const skyIntensity of [1, 6]) {
    const img = slab(-9.5, -9, 9, 9, { background: '#000000' }, {}, { intensity: 0, skyIntensity, groundIntensity: 0 });
    assert.deepEqual([...img.data.subarray((20 * 40 + 10) * 4, (20 * 40 + 10) * 4 + 4)], [188, 188, 188, 255], `sky ${skyIntensity}: the half-covered pixel`);
    assert.equal(redAt(img, 11, 20), 255, `sky ${skyIntensity}: the pixel beside it`);
  }
});

test('without a background, alpha is the covered share of the pixel, and its colour is the solid\'s own', () => {
  const img = slab(-9.5, -9, 9, 9);
  assert.deepEqual([9, 10, 11].map((x) => alphaAt(img, x, 20)), [0, 128, 255]);
  assert.equal(redAt(img, 10, 20), 255, 'a half-covered pixel is darkened by the nothing beside it');
  const cam = camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame: FRAME }), meshes = [solidToMesh(place(box([1.6, 1.6, 1.6], [-0.8, -0.8, -0.8]), { turn: 0.3 }))];
  const draw = (k, samples) => createRenderer(W * k, H * k, { shadowSize: 0, samples }).render(meshes, cam, { frame: FRAME });
  const { share } = manySamples((k) => draw(k, 1)), four = draw(1, 4);
  let partly = 0, far = 0, sum = 0, want = 0;
  for (let i = 0; i < W * H; i++) {
    const a = four.data[i * 4 + 3] / 255;
    sum += a; want += share[i];
    if (a > 0 && a < 1) partly++;
    far = Math.max(far, Math.abs(a - share[i]));
  }
  assert.ok(partly > 60, `only ${partly} pixels are partly covered`);
  assert.ok(far <= 0.3, `a pixel's alpha is ${far.toFixed(2)} off its covered share`);
  assert.ok(Math.abs(sum - want) < want * 0.005, `alpha adds up to ${sum.toFixed(1)} pixels, the solid covers ${want.toFixed(1)}`);
});

test('a pixel a solid partly covers is shaded where the solid is, not at a centre outside it', () => {
  // Black over the slab and white just past each of its edges, so a colour read outside it shows. Two edges end a tenth of a pixel short of a centre.
  const texture = createTexture({ w: 2, h: 2, channels: 1, data: Uint8Array.from([0, 255, 255, 255]) }, { filter: 'nearest' });
  const img = slab(0, 0, 7.4, 7.4, {}, { texture });
  let partly = 0, outside = 0;
  for (let i = 0; i < 1600; i++) { if (img.data[i * 4 + 3] % 255) partly++; if (img.data[i * 4 + 3] && img.data[i * 4]) outside++; }
  assert.ok(partly > 10, `only ${partly} pixels are partly covered`);
  assert.equal(outside, 0, `${outside} pixels take their colour from beyond the slab`);
});

test('the depth of a sampled pixel is the nearest of its samples', () => {
  // Ground seen from 45 degrees above, one pixel a unit: depth falls by one for each pixel down the screen.
  // Its corners project to whole pixels, so snapping them moves nothing.
  const far45 = 40 * Math.SQRT2;
  const cam = camera({ eye: [0, -100, 100], target: [0, 0, 0], lens: Infinity, scale: 1, frame: [0, 0, 40, 40] });
  for (const [samples, lowest] of [[4, 6], [8, 7]]) {
    const r = createRenderer(40, 40, { shadowSize: 0, samples });
    r.render([solidToMesh(box([80, 2 * far45, 1], [-40, -far45, -1]))], cam);
    let far = 0;
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) far = Math.max(far, Math.abs(r.depth[y * 40 + x] - (Math.sqrt(20000) - (y + 0.5 + lowest / 16 - 20))));
    assert.ok(far < 1e-4, `${samples} samples: a depth is ${far.toFixed(4)} off the nearest sample's`);
    r.render([], cam);
    assert.equal(r.depth[0], Infinity, 'an empty pixel has a depth');
  }
});

test('of two surfaces a millionth apart the nearer one shows, whichever is drawn first, with four or eight samples', () => {
  const cam = camera({ eye: [0, -1e-6, 100], target: [0, 0, 0], lens: 50, frame: [0, 0, 40, 40] });
  const top = (z, color) => solidToMesh(box([200, 200, 1], [-100, -100, z - 1]), { color });
  const pair = [top(0, '#ff0000'), top(-1e-6, '#0000ff')];
  for (const samples of [4, 8]) for (const [order, meshes] of [['nearer first', pair], ['farther first', [pair[1], pair[0]]]]) {
    const img = createRenderer(40, 40, { shadowSize: 0, samples }).render(meshes, cam);
    let blue = 0;
    for (let i = 0; i < 1600; i++) if (img.data[i * 4 + 2]) blue++;
    assert.equal(blue, 0, `${samples} samples, ${order}: ${blue} pixels show the surface behind`);
  }
});

test('a surface on the near plane is left out and one past it drawn, with four or eight samples', () => {
  // Depths of 49 seen flat and 9 in perspective round to just past the plane. At 9 one sample a pixel keeps to what 0.6.1 drew.
  const flat = { lens: Infinity, scale: 1 };
  for (const [view, near] of [[flat, 100], [flat, 49], [{ lens: 50 }, 100], [{ lens: 50 }, 9]]) for (const samples of near === 9 ? [4, 8] : [1, 4, 8]) {
    const cam = camera({ eye: [0, -near, 0], target: [0, 0, 0], frame: [0, 0, 40, 40], ...view }), r = createRenderer(40, 40, { shadowSize: 0, samples });
    const drawn = [-0.1, 0, 0.1].map((past) => coverage(r.render([solidToMesh(box([900, 1, 900], [-450, past, -450]))], cam, { near })).n);
    assert.deepEqual(drawn, [0, 0, 1600], `${view.scale ? 'orthographic' : 'perspective'}, ${samples} samples: pixels at depth 0.1 before the near plane at ${near}, on it and 0.1 past it`);
  }
});

test('a sampled renderer keeps nothing of the frame before', () => {
  const cam = camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame: FRAME }), a = [solidToMesh(box([2, 2, 0.7], [-1, -1, -0.35])), sphereMesh([0.4, 0, 0.4], 0.7)], b = [sphereMesh([-0.6, 0, 0], 0.8)];
  const r = createRenderer(W, H, { samples: 4 });
  const first = Uint8Array.from(r.render(a, cam).data);
  r.render(b, cam, { background: BACK });
  same(r.render(a, cam).data, first);
  assert.equal(r.render([], cam).data.reduce((n, v) => n + (v !== 0), 0), 0, 'some byte of an empty frame is not 0');
});

// ---- far lamps: soft shadows and dark contacts ----

const SUN = [-0.55, -0.35, 0.62], ABOVE = camera({ eye: [0, -1e-6, 50], target: [0, 0, 0], lens: Infinity, scale: 24, frame: FRAME });
const floorAnd = (...solids) => [solidToMesh(box([20, 20, 0.2], [-10, -10, -0.2]), { color: '#d8d2c4' }, { castShadow: false }), ...solids];

/** Mean distance in levels between two frames. */
function apart(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
  return sum / (a.length / 4);
}

test('64 lamps light the floor round a block as exact rays do: soft edges, and dark where they touch', () => {
  const light = { dir: SUN, intensity: 1, skyIntensity: 0.5, groundIntensity: 0, size: 0.2 }, lo = [-0.5, -0.5, 0], hi = [0.5, 0.5, 1];
  const meshes = floorAnd(solidToMesh(box([1, 1, 1], lo)));
  const soft = createRenderer(W, H, { samples: 4, lamps: 64 }).render(meshes, ABOVE, { light }).data;
  const hard = createRenderer(W, H, { samples: 4 }).render(meshes, ABOVE, { light }).data;
  const hits = (p, d) => {
    let near = 1e-9, far = Infinity;
    for (let k = 0; k < 3; k++) { const a = (lo[k] - p[k]) / d[k], b = (hi[k] - p[k]) / d[k]; near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b)); }
    return near < far;
  };
  const l = Math.hypot(...SUN), dir = SUN.map((v) => v / l), s = Math.hypot(dir[0], dir[1]), side = [dir[1] / s, -dir[0] / s, 0], rise = [-dir[0] * dir[2] / s, -dir[1] * dir[2] / s, s];
  // Rings of equal area, each ray in a cell of its own: laid out unlike the renderer's spiral.
  const disc = Array.from({ length: 900 }, (_, i) => { const r = Math.sqrt((Math.floor(i / 30) + 0.5) / 30), a = (i % 30 + 0.5) * Math.PI / 15; return [r * Math.cos(a) + 1e-7, r * Math.sin(a) + 1e-7]; });
  const colour = toLinear(0xd8 / 255), off = { soft: 0, hard: 0 };
  let n = 0, worst = 0, touching = 0, part = 0;
  for (let y = 2; y < H; y += 5) for (let x = 2; x < W; x += 5) {
    const p = [(x + 0.5 - W / 2) / 24, (H / 2 - y - 0.5) / 24, 0], gap = Math.max(Math.abs(p[0]), Math.abs(p[1])) - 0.5;
    if (gap < 0.05) continue;
    let sun = 0, open = 0, all = 0;
    for (const [a, b] of disc) {
      if (!hits(p, dir.map((v, k) => v + (side[k] * a + rise[k] * b) * 0.2))) sun++;
      const up = Math.sqrt(1 - a * a - b * b);
      all += up;
      if (!hits(p, [a, b, up])) open += up;
    }
    const want = toSRGB(Math.min(1, colour * (dir[2] * sun / disc.length + 0.5 * open / all))) * 255, i = (y * W + x) * 4, d = Math.abs(soft[i] - want);
    n++; off.soft += d; off.hard += Math.abs(hard[i] - want); worst = Math.max(worst, d);
    if (sun > 90 && sun < 810) part++;
    if (sun === 0 && gap < 0.3) { touching++; assert.ok(soft[i] < hard[i] - 8, `floor ${gap.toFixed(2)} from the block is ${soft[i]}, no darker than the ${hard[i]} of a sky nothing hides`); }
  }
  assert.ok(n > 500 && part > 15 && touching > 3, `only ${n} places, ${part} of them half in the sun and ${touching} in the corner`);
  assert.ok(off.soft / n < 1, `the floor is ${(off.soft / n).toFixed(2)} levels off the exact light`);
  assert.ok(worst < 12, `one place is ${worst.toFixed(1)} levels off the exact light`);
  assert.ok(off.hard > off.soft * 5, `without lamps it is ${(off.hard / n).toFixed(2)} levels off, so the scene proves little`);
});

test('64 lamps come within half a level of 512, whatever way the solids face', () => {
  const frame = [0, 0, 240, 135], cam = camera({ eye: [4.6, -7.2, 3.4], target: [0, 0, 0.8], lens: 40, frame });
  const meshes = floorAnd(solidToMesh(box([1.4, 1.4, 1.4], [-2.2, -0.9, 0]), { color: '#c8503c' }), solidToMesh(cylinder(0.5, 2.4, { at: [1.3, -1.2, 0], sides: 40 }), { color: '#3f7fb8' }), sphereMesh([0.2, 1.5, 0.85], 0.85, { color: '#e2c04a', specular: 0.5, shininess: 60 }));
  const draw = (lamps) => createRenderer(240, 135, { samples: 4, lamps }).render(meshes, cam, { background: '#9fb4c8', light: { dir: SUN, intensity: 1.1, skyIntensity: 0.4 } }).data;
  const many = draw(512), some = apart(draw(64), many), none = apart(draw(0), many);
  assert.ok(some < 0.5, `64 lamps are ${some.toFixed(2)} levels off 512`);
  assert.ok(none > 1.5, `no lamps are only ${none.toFixed(2)} levels off 512, so the scene proves nothing`);
});

test('the lamps look from four places in a pixel, so a shadow too sharp for them to soften has no staircase', () => {
  // A sun with no size and no sky: only where in the pixel the light is asked for can put a pixel between lit and dark.
  const block = solidToMesh(place(box([1, 1, 1], [-0.5, -0.5, 0]), { turn: 0.4 }));
  for (const view of [ABOVE, camera({ eye: [1, -9, 14], target: [0, 0, 0], lens: 90, frame: FRAME })]) {
    const img = createRenderer(W, H, { lamps: 16, shadowSize: 2048 }).render(floorAnd(block), view, { light: { dir: SUN, skyIntensity: 0, groundIntensity: 0, size: 0 } });
    const levels = new Map();
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i] !== img.data[i + 2]) levels.set(img.data[i], (levels.get(img.data[i]) || 0) + 1);
    const lit = Math.max(...levels.keys()), between = [...levels].reduce((n, [v, k]) => n + (v > 0 && v < lit ? k : 0), 0);
    assert.ok(between > 40, `only ${between} floor pixels lie between lit and dark along the shadow's edge`);
    assert.ok(levels.size <= 6, `${levels.size} levels where quarters of a pixel give five`);
  }
});

test('with lamps and no shadows a frame is lit as without lamps: samples, alpha, background, fog and depth', () => {
  const cam = camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame: FRAME });
  const meshes = [solidToMesh(box([2, 2, 0.7], [-1, -1, -0.35]), { color: '#d08040', specular: 0.6 }), solidToMesh(tube([[-1.5, -1.2, -0.8], [1.4, 1, 1.3]], 0.45), { color: '#6fa8dc' }), sphereMesh([1.2, 0, 0.4], 0.5)];
  for (const samples of [1, 4, 8]) for (const ropt of [{}, { background: BACK }, { fog: { color: '#8090a0', start: 4, end: 9 } }]) {
    const a = createRenderer(W, H, { samples, lamps: 16 }), b = createRenderer(W, H, { samples });
    const got = a.render(meshes, cam, { ...ropt, shadows: false }).data, want = b.render(meshes, cam, { ...ropt, shadows: false }).data;
    let far = 0;
    for (let i = 0; i < got.length; i++) far = Math.max(far, Math.abs(got[i] - want[i]));
    assert.ok(far <= 1, `${samples} samples, ${JSON.stringify(ropt)}: a byte is ${far} off`);
    same(a.depth, b.depth);
  }
});

test('with lamps too, castShadow: false and receiveShadow: false keep a solid out of the shadows', () => {
  const light = { dir: SUN }, block = (opt) => solidToMesh(box([1, 1, 1], [-0.5, -0.5, 0]), {}, opt), r = createRenderer(W, H, { samples: 4, lamps: 16 });
  const at = ABOVE.project([0.65, 0.4, 0]).map(Math.floor), i = (at[1] * W + at[0]) * 4, corner = solidToMesh(box([0.2, 0.2, 0.2], [-2.5, -2, 0]));
  const shade = (meshes, ropt) => r.render(meshes, ABOVE, { light, ...ropt }).data[i], open = shade(floorAnd(block()), { shadows: false });
  assert.ok(shade(floorAnd(block())) < open - 30, 'the floor beside a block is not in its shadow');
  assert.ok(shade(floorAnd(block({ castShadow: false }), corner)) >= open - 1, 'a block with castShadow: false darkens the floor');
  assert.equal(shade([solidToMesh(box([20, 20, 0.2], [-10, -10, -0.2]), { color: '#d8d2c4' }, { castShadow: false, receiveShadow: false }), block()]), open, 'a floor with receiveShadow: false is darkened');
});

test('far from the origin, lamps lose no more of a shadow than one shadow map does', () => {
  const draw = (D, lamps) => createRenderer(W, H, { samples: 4, lamps }).render(
    [solidToMesh(box([8, 8, 0.2], [D - 4, D - 4, -0.2]), {}, { castShadow: false }), solidToMesh(box([1, 1, 1], [D - 0.5, D - 0.5, 0]))],
    camera({ eye: [D + 4, D - 5, 3], target: [D, D, 0], lens: 50, frame: FRAME }), { light: { dir: SUN } },
  ).data;
  // Meshes keep their points as 32-bit floats: these corners are exact ones there.
  const one = apart(draw(131072, 0), draw(0, 0)), many = apart(draw(131072, 16), draw(0, 16));
  assert.ok(many < Math.max(0.05, one * 2), `16 lamps are ${many.toFixed(3)} levels off the scene at the origin, one map ${one.toFixed(3)}`);
});

test('a frame lit by lamps repeats, and keeps nothing of the frame before', () => {
  const cam = camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame: FRAME }), a = floorAnd(solidToMesh(box([2, 2, 0.7], [-1, -1, 0])), sphereMesh([0.4, 0, 1], 0.7)), b = [sphereMesh([-0.6, 0, 0], 0.8)];
  const r = createRenderer(W, H, { samples: 4, lamps: 16 });
  const first = Uint8Array.from(r.render(a, cam).data);
  r.render(b, cam, { background: BACK });
  same(r.render(a, cam).data, first);
  same(createRenderer(W, H, { samples: 4, lamps: 16 }).render(a, cam).data, first);
  assert.equal(r.render([], cam).data.reduce((n, v) => n + (v !== 0), 0), 0, 'some byte of an empty frame is not 0');
});

test('present puts each new frame on the surface, not the first one again', () => {
  const puts = [];
  const copy = { getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: (img) => puts.push(img.data[0]) }) };
  const g = { canvas: { ownerDocument: { createElement: () => copy } }, save() {}, restore() {}, drawImage() {} };
  const r = createRenderer(4, 4), cam = camera({ eye: [5, -5, 3], target: [0, 0, 0], frame: [0, 0, 4, 4] });
  r.render([], cam, { background: '#ff0000' });
  r.present(g);
  r.render([], cam, { background: '#00ff00' });
  r.present(g);
  assert.deepEqual(puts, [255, 0]);
  assert.throws(() => r.present({ kind: 'vector' }), /^Error: present: a vector surface has no pixels/);
  assert.doesNotThrow(() => r.present({}));
  // The surface recordMarks records paint order on is vector but takes drawImage.
  const drawn = [];
  r.present({ kind: 'vector', drawImage: (img, ...at) => drawn.push([img.width, img.height, ...at]) }, 1, 2, 8, 8);
  assert.deepEqual(drawn, [[4, 4, 1, 2, 8, 8]]);
});

test('present smooths a frame only when it lands on more or fewer device pixels than it has', () => {
  const copy = { getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }) };
  const surface = (k) => ({ canvas: { ownerDocument: { createElement: () => copy } }, save() {}, restore() {}, drawImage() {}, getTransform: () => ({ a: k, b: 0, c: 0, d: k }) });
  const r = createRenderer(8, 8);
  r.render([], camera({ eye: [5, -5, 3], target: [0, 0, 0], frame: [0, 0, 8, 8] }));
  const smoothed = [[1, 8], [2, 4], [2, 8]].map(([k, size]) => { const g = surface(k); r.present(g, 0, 0, size, size); return g.imageSmoothingEnabled; });
  assert.deepEqual(smoothed, [false, false, true], 'smoothing for 1x at full size, 2x at half size, 2x at full size');
});

test('refusals name the function and what was given', async (t) => {
  const cam = camera({ eye: [5, -5, 3], target: [0, 0, 0], frame: [0, 0, 8, 6] });
  await t.test('renderer size', () => assert.throws(() => createRenderer(20000, 10), /^RangeError: createRenderer: w and h must be whole numbers of pixels from 1 to 16384, got 20000 x 10$/));
  await t.test('shadow size', () => assert.throws(() => createRenderer(8, 8, { shadowSize: 1.5 }), /^RangeError: createRenderer: shadowSize/));
  for (const [samples, shown] of [[0, '0'], [3, '3'], [16, '16'], ['4', '"4"'], [NaN, 'NaN'], [4n, '4']]) await t.test(`samples ${typeof samples} ${shown}`, () => assert.throws(() => createRenderer(8, 8, { samples }), new RegExp(`^RangeError: createRenderer: samples must be 1, 4 or 8, got ${shown}$`)));
  for (const [lamps, shown] of [[-1, '-1'], [1.5, '1.5'], [1025, '1025'], ['64', '"64"'], [NaN, 'NaN']]) await t.test(`lamps ${typeof lamps} ${shown}`, () => assert.throws(() => createRenderer(8, 8, { lamps }), new RegExp(`^RangeError: createRenderer: lamps must be a whole number from 0 to 1024, got ${shown}$`)));
  for (const size of [-0.1, 1.1, NaN]) await t.test(`light size ${size}`, () => assert.throws(() => createRenderer(8, 6, { lamps: 1 }).render([], cam, { light: { size } }), /^RangeError: render: light\.size must be /));
  await t.test('light size without lamps is not read', () => assert.doesNotThrow(() => createRenderer(8, 6).render([], cam, { light: { get size() { throw new Error('light.size was read'); } } })));
  await t.test('texture image', () => assert.throws(() => createTexture({ w: 2, h: 2, channels: 2, data: new Uint8Array(8) }), /^TypeError: createTexture: takes an image/));
  await t.test('texture data', () => assert.throws(() => createTexture({ w: 1, h: 1, channels: 1, data: new Float32Array(1) }), /^TypeError: createTexture: takes an image .* data: a Uint8Array or Uint8ClampedArray/));
  await t.test('texture filter', () => assert.throws(() => createTexture({ w: 1, h: 1, channels: 1, data: new Uint8Array(1) }, { filter: 'cubic' }), /^RangeError: createTexture: filter must be .*, got "cubic"$/));
  await t.test('material colour', () => assert.throws(() => solidToMesh(box([1, 1, 1]), { color: 'red' }), /^TypeError: solidToMesh: material.color must be a colour such as '#ffffff', got "red"$/));
  await t.test('material texture', () => assert.throws(() => solidToMesh(box([1, 1, 1]), { texture: {} }), /^TypeError: solidToMesh: material.texture must come from createTexture$/));
  await t.test('sphere radius', () => assert.throws(() => sphereMesh([0, 0, 0], 0), /^RangeError: sphereMesh: radius must be over 0, got 0$/));
  await t.test('meshes', () => assert.throws(() => createRenderer(8, 6).render([box([1, 1, 1])], cam), /^TypeError: render: meshes must be a list of meshes from solidToMesh or sphereMesh$/));
  await t.test('camera', () => assert.throws(() => createRenderer(8, 6).render([], { eye: [0, 0, 0] }), /^TypeError: render: takes a camera made by camera\(\) of core\/solid\.js$/));
  await t.test('camera NaN eye', () => assert.throws(() => createRenderer(8, 6).render([], { eye: [NaN, -5, 3], matrix: cam.matrix }), /^TypeError: render: takes a camera made by camera\(\) of core\/solid\.js$/));
  await t.test('camera singular matrix', () => assert.throws(() => createRenderer(8, 6).render([], { eye: [5, -5, 3], matrix: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] }), /^TypeError: render: takes a camera made by camera\(\) of core\/solid\.js$/));
  await t.test('fog', () => assert.throws(() => createRenderer(8, 6).render([], cam, { fog: { color: '#ffffff', start: 5, end: 2 } }), /^RangeError: render: fog must be/));
  await t.test('fog: false', () => {
    const mesh = solidToMesh(box([2, 2, 2], [-1, -1, -1]), { color: '#ff4020' });
    const fbNoFog = createRenderer(16, 16).render([mesh], camera({ eye: [4, -4, 3], target: [0, 0, 0], frame: [0, 0, 16, 16] }), { fog: false });
    assert.ok(fbNoFog.data.some((v, i) => i % 4 === 3 && v === 255), 'fog: false renders opaque geometry');
  });
});
