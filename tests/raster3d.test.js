'use strict';

// core/raster3d.js: filled, textured solids drawn as pixels. Each test reads a
// count, a position or a mean from the frame, never the whole buffer, so a
// failure prints a line, not a megabyte.

const test = require('node:test');
const assert = require('node:assert/strict');
const { box, prism, camera } = require('../core/solid.js');
const { createTexture, solidToMesh, sphereMesh, createRenderer } = require('../core/raster3d.js');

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

test('a solid\'s faces toward the eye are drawn, and lit from the eye\'s side', () => {
  const cam = camera({ eye: [0, -6, 0.5], target: [0, 0, 0.5], frame: FRAME });
  const img = createRenderer(W, H, { shadowSize: 0 }).render([solidToMesh(box([1, 1, 1], [-0.5, -0.5, 0]))], cam, { light: { dir: [0, -1, 0], skyIntensity: 0, groundIntensity: 0 } });
  assert.equal(alphaAt(img, W / 2, H / 2), 255, 'the middle of the box is not drawn');
  assert.ok(redAt(img, W / 2, H / 2) > 240, `the face toward a sun behind the eye reads ${redAt(img, W / 2, H / 2)}, not white`);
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
});

test('refusals name the function and what was given', async (t) => {
  const cam = camera({ eye: [5, -5, 3], target: [0, 0, 0], frame: [0, 0, 8, 6] });
  await t.test('renderer size', () => assert.throws(() => createRenderer(20000, 10), /^RangeError: createRenderer: w and h must be whole numbers of pixels from 1 to 16384, got 20000 x 10$/));
  await t.test('shadow size', () => assert.throws(() => createRenderer(8, 8, { shadowSize: 1.5 }), /^RangeError: createRenderer: shadowSize/));
  await t.test('texture image', () => assert.throws(() => createTexture({ w: 2, h: 2, channels: 2, data: new Uint8Array(8) }), /^TypeError: createTexture: takes an image/));
  await t.test('texture filter', () => assert.throws(() => createTexture({ w: 1, h: 1, channels: 1, data: new Uint8Array(1) }, { filter: 'cubic' }), /^RangeError: createTexture: filter must be .*, got "cubic"$/));
  await t.test('material colour', () => assert.throws(() => solidToMesh(box([1, 1, 1]), { color: 'red' }), /^TypeError: solidToMesh: material.color must be a colour such as '#ffffff', got "red"$/));
  await t.test('material texture', () => assert.throws(() => solidToMesh(box([1, 1, 1]), { texture: {} }), /^TypeError: solidToMesh: material.texture must come from createTexture$/));
  await t.test('sphere radius', () => assert.throws(() => sphereMesh([0, 0, 0], 0), /^RangeError: sphereMesh: radius must be over 0, got 0$/));
  await t.test('meshes', () => assert.throws(() => createRenderer(8, 6).render([box([1, 1, 1])], cam), /^TypeError: render: meshes must be a list of meshes from solidToMesh or sphereMesh$/));
  await t.test('camera', () => assert.throws(() => createRenderer(8, 6).render([], { eye: [0, 0, 0] }), /^TypeError: render: takes a camera made by camera\(\) of core\/solid\.js$/));
  await t.test('fog', () => assert.throws(() => createRenderer(8, 6).render([], cam, { fog: { color: '#ffffff', start: 5, end: 2 } }), /^RangeError: render: fog must be/));
});
