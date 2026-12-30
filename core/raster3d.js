// Solids drawn filled: the boxes, cylinders and lofts of core/solid.js turned
// into triangles and drawn as pixels, each one lit by a sun and a sky, coloured
// by a texture read through mipmaps in linear light, hidden by whatever lies
// nearer, and shaded where another solid stands between it and the sun.
//
// The result is an RGBA image the piece puts on its surface with `present`, so
// a piece that uses it declares raster output: an SVG has no pixels for it.
// Every number is computed on the CPU in a fixed order, so a frame is the same
// in Node and in every browser.
//
// Nothing here knows what kind of art a piece makes: there is no default scene,
// a frame starts transparent, and every light and colour is white until the
// piece says otherwise.
'use strict';

const { rgb, toLinear, toSRGB } = require('./colour.js');
const { sibling } = require('./layer.js');
const { earcut } = require('./earcut.js');

const LINEAR = Float32Array.from({ length: 256 }, (_, v) => toLinear(v / 255));
const SRGB_STEPS = 4096;
const SRGB = Uint8Array.from({ length: SRGB_STEPS + 1 }, (_, v) => Math.round(toSRGB(v / SRGB_STEPS) * 255));
const toByte = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : SRGB[(v * SRGB_STEPS + 0.5) | 0]);

// Spans are packed as xL | xR << 16, so no side may reach 2^15.
const MAX_SIDE = 16384;
const FILTERS = ['trilinear', 'bilinear', 'nearest'];
const UV_MODES = ['box', 'planar', 'cylindrical'];
// Screen corners snap to 1/16 pixel, so edge values at pixel centres are whole
// numbers, exact while they stay under 2^53 (corners within some four million
// pixels of the frame), and two triangles sharing an edge read it with opposite signs.
const SUB = 16;
// Where the samples of a pixel lie from its centre, in those sixteenths: each in
// a row and a column of its own. None lies on the pixel's border (8 away), which
// the box of pixels a triangle visits would leave out.
const SAMPLES = {
  4: [[-2, -6], [6, -2], [-6, 2], [2, 6]],
  8: [[1, -3], [-1, 3], [5, 1], [-3, -5], [-5, 5], [-7, -1], [3, 7], [7, -7]],
};

const linearColour = (who, what, c) => {
  try { return rgb(c).slice(0, 3).map(toLinear); } catch {
    throw new TypeError(`${who}: ${what} must be a colour such as '#ffffff', got ${JSON.stringify(c)}`);
  }
};
const finite = (who, what, v, lo = -Infinity) => {
  if (!(typeof v === 'number' && Number.isFinite(v) && v >= lo)) throw new RangeError(`${who}: ${what} must be a finite number${lo > -Infinity ? ` of ${lo} or more` : ''}, got ${v}`);
  return v;
};
const point3 = (who, what, p) => {
  if (!(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) throw new TypeError(`${who}: ${what} must be a finite [x, y, z] point, got ${JSON.stringify(p)}`);
  return p;
};
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1]; };

/**
 * A texture from an image `{ w, h, channels, data }` with 1, 3 or 4 channels of
 * sRGB bytes, such as `toImage` or `over` of core/maps.js give: the image in
 * linear light with each smaller level the box average of the one above it.
 * `wrap` is 'repeat' (default) or 'clamp'; `filter` is 'trilinear' (default:
 * the level is chosen per pixel from how fast the texture runs across the
 * screen), 'bilinear' or 'nearest' (both read the full-size level only);
 * `mipBias` adds to the chosen level, above 0 softer. Alpha is not read.
 */
function createTexture(img, opt = {}) {
  const who = 'createTexture';
  const { w, h, channels, data } = img || {};
  if (!(Number.isInteger(w) && w > 0 && Number.isInteger(h) && h > 0 && w * h <= 2 ** 24 && [1, 3, 4].includes(channels)
    && (data instanceof Uint8Array || data instanceof Uint8ClampedArray) && data.length === w * h * channels)) {
    throw new TypeError(`${who}: takes an image { w, h, channels: 1, 3 or 4, data: a Uint8Array or Uint8ClampedArray } of at most 2^24 pixels, such as toImage gives`);
  }
  const { wrap = 'repeat', filter = 'trilinear', mipBias = 0 } = opt;
  if (wrap !== 'repeat' && wrap !== 'clamp') throw new RangeError(`${who}: wrap must be 'repeat' or 'clamp', got ${JSON.stringify(wrap)}`);
  if (!FILTERS.includes(filter)) throw new RangeError(`${who}: filter must be 'trilinear', 'bilinear' or 'nearest', got ${JSON.stringify(filter)}`);
  finite(who, 'mipBias', mipBias);
  const base = new Float32Array(w * h * 3), g = channels === 1 ? 0 : 1, b = channels === 1 ? 0 : 2;
  for (let i = 0, s = 0; i < w * h; i++, s += channels) {
    base[i * 3] = LINEAR[data[s]]; base[i * 3 + 1] = LINEAR[data[s + g]]; base[i * 3 + 2] = LINEAR[data[s + b]];
  }
  const level = (lw, lh, d) => ({ w: lw, h: lh, data: d, mW: (lw & (lw - 1)) === 0 ? lw - 1 : -1, mH: (lh & (lh - 1)) === 0 ? lh - 1 : -1 });
  const levels = [level(w, h, base)];
  for (let cw = w, ch = h, prev = base; cw > 1 || ch > 1;) {
    const nw = Math.max(1, cw >> 1), nh = Math.max(1, ch >> 1), next = new Float32Array(nw * nh * 3);
    const oddW = cw > 1 && (cw & 1), oddH = ch > 1 && (ch & 1);
    for (let y = 0; y < nh; y++) {
      const r0 = Math.min(ch - 1, y * 2) * cw, r1 = Math.min(ch - 1, y * 2 + 1) * cw, r2 = oddH ? (y * 2 + 2) * cw : r0;
      const wy0 = oddH ? (nh - y) / ch : 0.5, wy1 = oddH ? nh / ch : 0.5, wy2 = oddH ? (y + 1) / ch : 0;
      for (let x = 0; x < nw; x++) {
        const x0 = Math.min(cw - 1, x * 2), x1 = Math.min(cw - 1, x * 2 + 1), x2 = oddW ? x * 2 + 2 : x0;
        const wx0 = oddW ? (nw - x) / cw : 0.5, wx1 = oddW ? nw / cw : 0.5, wx2 = oddW ? (x + 1) / cw : 0;
        const p0 = (r0 + x0) * 3, p1 = (r0 + x1) * 3, p2 = (r0 + x2) * 3;
        const q0 = (r1 + x0) * 3, q1 = (r1 + x1) * 3, q2 = (r1 + x2) * 3;
        const s0 = (r2 + x0) * 3, s1 = (r2 + x1) * 3, s2 = (r2 + x2) * 3, o = (y * nw + x) * 3;
        for (let k = 0; k < 3; k++) {
          let v = (prev[p0 + k] * wx0 + prev[p1 + k] * wx1 + prev[p2 + k] * wx2) * wy0
            + (prev[q0 + k] * wx0 + prev[q1 + k] * wx1 + prev[q2 + k] * wx2) * wy1;
          if (oddH) v += (prev[s0 + k] * wx0 + prev[s1 + k] * wx1 + prev[s2 + k] * wx2) * wy2;
          next[o + k] = v;
        }
      }
    }
    levels.push(level(nw, nh, next));
    cw = nw; ch = nh; prev = next;
  }
  return { w, h, levels, maxLevel: levels.length - 1, wrap, filter, mipBias };
}

// Textures and meshes are checked by shape, not identity, so a structured clone
// of one (a solved state from a worker) still draws.
const isTexture = (t) => !!t && Array.isArray(t.levels) && t.levels.length >= 1 && t.maxLevel === t.levels.length - 1
  && (t.wrap === 'repeat' || t.wrap === 'clamp') && FILTERS.includes(t.filter) && Number.isFinite(t.mipBias)
  && t.levels.every((l) => l && Number.isInteger(l.w) && l.w > 0 && Number.isInteger(l.h) && l.h > 0
    && l.data instanceof Float32Array && l.data.length === l.w * l.h * 3 && (l.mW === -1 || l.mW === l.w - 1) && (l.mH === -1 || l.mH === l.h - 1));
const isMesh = (m) => {
  if (!(m && Number.isInteger(m.count) && m.count >= 0 && m.positions instanceof Float32Array && m.positions.length === m.count * 9
    && m.normals instanceof Float32Array && m.normals.length === m.count * 9 && m.uvs instanceof Float32Array && m.uvs.length === m.count * 6)) return false;
  const mt = m.material;
  return !!mt && Array.isArray(mt.color) && mt.color.length === 3 && mt.color.every(Number.isFinite) && (mt.texture === null || isTexture(mt.texture))
    && [mt.specular, mt.shininess, mt.metallic, mt.ambient].every(Number.isFinite);
};

function wrapIndex(i, n, mask, repeat) {
  if (repeat) return mask >= 0 ? i & mask : ((i % n) + n) % n;
  return i < 0 ? 0 : i >= n ? n - 1 : i;
}

function bilinear(lv, u, v, repeat, out) {
  const { w, h, data, mW, mH } = lv;
  const fx = u * w - 0.5, fy = v * h - 0.5, fx0 = Math.floor(fx), fy0 = Math.floor(fy), tx = fx - fx0, ty = fy - fy0;
  const x0 = wrapIndex(fx0, w, mW, repeat), x1 = wrapIndex(fx0 + 1, w, mW, repeat);
  const y0 = wrapIndex(fy0, h, mH, repeat), y1 = wrapIndex(fy0 + 1, h, mH, repeat);
  const a = (y0 * w + x0) * 3, b = (y0 * w + x1) * 3, c = (y1 * w + x0) * 3, d = (y1 * w + x1) * 3;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  for (let k = 0; k < 3; k++) out[k] = data[a + k] * w00 + data[b + k] * w10 + data[c + k] * w01 + data[d + k] * w11;
}

const MIP_A = new Float32Array(3), MIP_B = new Float32Array(3);
function sampleTexture(tex, u, v, lod, out) {
  const repeat = tex.wrap === 'repeat';
  if (tex.filter === 'nearest') {
    const lv = tex.levels[0];
    const o = (wrapIndex(Math.floor(v * lv.h), lv.h, lv.mH, repeat) * lv.w + wrapIndex(Math.floor(u * lv.w), lv.w, lv.mW, repeat)) * 3;
    out[0] = lv.data[o]; out[1] = lv.data[o + 1]; out[2] = lv.data[o + 2];
    return;
  }
  const l = tex.filter === 'bilinear' ? 0 : lod + tex.mipBias;
  if (l <= 0) return bilinear(tex.levels[0], u, v, repeat, out);
  if (l >= tex.maxLevel) return bilinear(tex.levels[tex.maxLevel], u, v, repeat, out);
  const l0 = Math.floor(l), f = l - l0;
  bilinear(tex.levels[l0], u, v, repeat, MIP_A);
  bilinear(tex.levels[l0 + 1], u, v, repeat, MIP_B);
  for (let k = 0; k < 3; k++) out[k] = MIP_A[k] + (MIP_B[k] - MIP_A[k]) * f;
}

// The eye, axes and focal length (or orthographic scale) of a camera() of
// core/solid.js, read back from its 3 x 4 matrix.
function unpackCamera(cam) {
  const m = cam && cam.matrix;
  if (!(Array.isArray(cam && cam.eye) && cam.eye.length === 3 && cam.eye.every(Number.isFinite) && Array.isArray(m) && m.length === 3 && m.every((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite)))) {
    throw new TypeError('render: takes a camera made by camera() of core/solid.js');
  }
  const eye = cam.eye, fLen = Math.hypot(m[2][0], m[2][1], m[2][2]);
  if (fLen > 0.5) {
    const fwd = [m[2][0] / fLen, m[2][1] / fLen, m[2][2] / fLen];
    const along = (r) => r[0] * fwd[0] + r[1] * fwd[1] + r[2] * fwd[2];
    const cx = along(m[0]), cy = along(m[1]);
    const rx = [0, 1, 2].map((i) => m[0][i] - cx * fwd[i]), focal = Math.hypot(...rx);
    if (!(focal > 0)) throw new TypeError('render: takes a camera made by camera() of core/solid.js');
    return { eye, fwd, right: rx.map((v) => v / focal), up: unit3([0, 1, 2].map((i) => cy * fwd[i] - m[1][i])), focal, ortho: false, cx, cy };
  }
  const scale = Math.hypot(m[0][0], m[0][1], m[0][2]);
  if (!(scale > 0)) throw new TypeError('render: takes a camera made by camera() of core/solid.js');
  const right = [m[0][0] / scale, m[0][1] / scale, m[0][2] / scale], up = unit3([-m[1][0], -m[1][1], -m[1][2]]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return { eye, fwd: unit3(cross3(up, right)), right, up, focal: scale, ortho: true, cx: m[0][3] + scale * dot(right, eye), cy: m[1][3] - scale * dot(up, eye) };
}

// Newell's normal of a planar ring: outward for a ring wound counter-clockwise seen from outside.
function faceNormal(pts) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return unit3([nx, ny, nz]);
}

// A face's ring as triangles of point indices, ear cut on the face's own plane so
// a concave face (an L, a star) covers only itself, each wound as the ring is.
function faceTriangles(ring, pts, n) {
  if (ring.length === 3) return [ring];
  const u = unit3(cross3(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross3(n, u);
  const flat = ring.map((i) => { const p = pts[i]; return [p[0] * u[0] + p[1] * u[1] + p[2] * u[2], p[0] * v[0] + p[1] * v[1] + p[2] * v[2]]; });
  const index = earcut(flat.flat()), out = [];
  for (let k = 0; k < index.length; k += 3) {
    const [a, b, c] = [index[k], index[k + 1], index[k + 2]];
    const area = (flat[b][0] - flat[a][0]) * (flat[c][1] - flat[a][1]) - (flat[b][1] - flat[a][1]) * (flat[c][0] - flat[a][0]);
    out.push(area >= 0 ? [ring[a], ring[b], ring[c]] : [ring[a], ring[c], ring[b]]);
  }
  return out;
}

const turnOf = (p, o) => Math.atan2(p[1] - o[1], p[0] - o[0]) / (Math.PI * 2) + 0.5;

// `ref` is the turn of the face's first point: each 'cylindrical' u is taken
// within half a turn of it, so a face across the seam does not span the whole texture.
function projectUV(p, n, mode, s, o, ref) {
  const x = (p[0] - o[0]) * s, y = (p[1] - o[1]) * s, z = (p[2] - o[2]) * s;
  if (mode === 'planar') return [x, y];
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]), facesZ = az >= ax && az >= ay;
  if (mode === 'cylindrical' && !facesZ) { const turn = turnOf(p, o); return [(turn + Math.round(ref - turn)) * s, z]; }
  return facesZ ? [x, y] : ax >= ay ? [y, z] : [x, z];
}

function material(who, mat = {}) {
  if (!mat || typeof mat !== 'object') throw new TypeError(`${who}: material must be an object such as { color: '#ffffff' }`);
  const { color = '#ffffff', texture = null, specular = 0, shininess = 32, metallic = 0, ambient = 1 } = mat;
  if (texture !== null && !isTexture(texture)) throw new TypeError(`${who}: material.texture must come from createTexture`);
  finite(who, 'material.specular', specular, 0);
  finite(who, 'material.ambient', ambient, 0);
  if (!(finite(who, 'material.shininess', shininess) > 0)) throw new RangeError(`${who}: material.shininess must be over 0, got ${shininess}`);
  if (!(finite(who, 'material.metallic', metallic, 0) <= 1)) throw new RangeError(`${who}: material.metallic must be from 0 to 1, got ${metallic}`);
  return { color: linearColour(who, 'material.color', color), texture, specular, shininess, metallic, ambient };
}

/**
 * A solid `{ points, faces }` of core/solid.js as triangles to `render`, in
 * `material` { color, texture, specular, shininess, metallic, ambient }. A
 * face marked `soft` (a curved side) is lit smooth across its facets.
 * `opt.uvMode` lays the texture on: 'box' (default; each face from the axis it
 * faces most), 'planar' (x and y) or 'cylindrical' (u once round z through
 * `uvOrigin`, v along z; faces turned up or down take x and y); `uvScale`
 * repeats it per world unit, and per turn for a 'cylindrical' u; `castShadow`,
 * `receiveShadow` (both default true) and `doubleSided` (default false: faces
 * turned away from the eye are left out).
 */
function solidToMesh(solid, mat = {}, opt = {}) {
  const who = 'solidToMesh';
  if (!(solid && Array.isArray(solid.points) && Array.isArray(solid.faces))) throw new TypeError(`${who}: takes a solid { points, faces }, such as box() of core/solid.js gives`);
  const { uvMode = 'box', uvScale = 1, uvOrigin = [0, 0, 0], castShadow = true, receiveShadow = true, doubleSided = false } = opt;
  if (!UV_MODES.includes(uvMode)) throw new RangeError(`${who}: uvMode must be 'box', 'planar' or 'cylindrical', got ${JSON.stringify(uvMode)}`);
  finite(who, 'uvScale', uvScale);
  point3(who, 'uvOrigin', uvOrigin);
  const mt = material(who, mat), pts = solid.points;
  for (const p of pts) point3(who, 'a point', p);
  for (const f of solid.faces) {
    if (!(f && Array.isArray(f.ring) && f.ring.every((i) => Number.isInteger(i) && i >= 0 && i < pts.length))) throw new TypeError(`${who}: every face must be { ring } of point indices`);
  }
  const faces = solid.faces.filter((f) => f.ring.length >= 3);
  const fNormals = faces.map((f) => faceNormal(f.ring.map((i) => pts[i])));
  const smooth = new Map();
  faces.forEach((f, fi) => {
    if (!f.soft) return;
    for (const pi of f.ring) {
      const k = `${pi}:${f.soft}`, v = smooth.get(k) || [0, 0, 0];
      for (let c = 0; c < 3; c++) v[c] += fNormals[fi][c];
      smooth.set(k, v);
    }
  });
  for (const [k, v] of smooth) smooth.set(k, unit3(v));
  const tris = faces.map((f, fi) => faceTriangles(f.ring, pts, fNormals[fi]));
  const count = tris.reduce((n, list) => n + list.length, 0);
  const positions = new Float32Array(count * 9), normals = new Float32Array(count * 9), uvs = new Float32Array(count * 6);
  let t = 0;
  faces.forEach((f, fi) => {
    const fn = fNormals[fi], vn = (pi) => (f.soft ? smooth.get(`${pi}:${f.soft}`) : fn), ref = turnOf(pts[f.ring[0]], uvOrigin);
    const put = (slot, pi) => {
      const p = pts[pi], n = vn(pi), uv = projectUV(p, fn, uvMode, uvScale, uvOrigin, ref);
      positions.set(p, t * 9 + slot * 3); normals.set(n, t * 9 + slot * 3); uvs.set(uv, t * 6 + slot * 2);
    };
    for (const [a, b, c] of tris[fi]) { put(0, a); put(1, b); put(2, c); t++; }
  });
  return { positions, normals, uvs, count, material: mt, castShadow: !!castShadow, receiveShadow: !!receiveShadow, doubleSided: !!doubleSided };
}

/**
 * A sphere of `radius` round `center` as triangles to `render`, lit smooth,
 * with `opt.stacks` (default 16) by `opt.slices` (default 28) facets and the
 * texture laid round it `opt.uvScale` times ([across, down], default [2, 1]).
 */
function sphereMesh(center, radius, mat = {}, opt = {}) {
  const who = 'sphereMesh';
  point3(who, 'center', center);
  if (!(finite(who, 'radius', radius) > 0)) throw new RangeError(`${who}: radius must be over 0, got ${radius}`);
  const { stacks = 16, slices = 28, uvScale = [2, 1], castShadow = true, receiveShadow = true } = opt;
  for (const [what, n] of [['stacks', stacks], ['slices', slices]]) {
    if (!(Number.isInteger(n) && n >= 3 && n <= 1024)) throw new RangeError(`${who}: ${what} must be a whole number from 3 to 1024, got ${n}`);
  }
  const [us, vs] = Array.isArray(uvScale) ? uvScale : [uvScale, uvScale];
  finite(who, 'uvScale', us); finite(who, 'uvScale', vs);
  const mt = material(who, mat), count = 2 * slices * (stacks - 1);
  const positions = new Float32Array(count * 9), normals = new Float32Array(count * 9), uvs = new Float32Array(count * 6);
  const vert = (j, i) => {
    const phi = (j / stacks) * Math.PI, th = (i / slices) * Math.PI * 2, s = Math.sin(phi);
    const n = [s * Math.cos(th), s * Math.sin(th), Math.cos(phi)];
    return [n.map((v, k) => center[k] + radius * v), n, [(i / slices) * us, (j / stacks) * vs]];
  };
  let t = 0;
  const push = (...vs3) => {
    vs3.forEach(([p, n, uv], k) => { positions.set(p, t * 9 + k * 3); normals.set(n, t * 9 + k * 3); uvs.set(uv, t * 6 + k * 2); });
    t++;
  };
  for (let j = 0; j < stacks; j++) {
    for (let i = 0; i < slices; i++) {
      const a = vert(j, i), b = vert(j, i + 1), c = vert(j + 1, i), d = vert(j + 1, i + 1);
      if (j > 0) push(a, c, b);
      if (j + 1 < stacks) push(b, c, d);
    }
  }
  return { positions, normals, uvs, count, material: mt, castShadow: !!castShadow, receiveShadow: !!receiveShadow, doubleSided: false };
}

// One vertex in camera space, clipped: [x, y, depth, u, v, nx, ny, nz, wx, wy, wz].
const STRIDE = 11;
const CLIP_IN = new Float64Array(3 * STRIDE), CLIP_OUT = new Float64Array(4 * STRIDE);
// The triangle in CLIP_IN cut by the plane depth = near; returns its vertex count in CLIP_OUT.
function clipNear(near) {
  let n = 0;
  for (let i = 0; i < 3; i++) {
    const a = i * STRIDE, b = ((i + 1) % 3) * STRIDE, za = CLIP_IN[a + 2], zb = CLIP_IN[b + 2], inA = za >= near;
    if (inA) { for (let k = 0; k < STRIDE; k++) CLIP_OUT[n * STRIDE + k] = CLIP_IN[a + k]; n++; }
    if (inA !== (zb >= near)) {
      const t = (near - za) / (zb - za);
      for (let k = 0; k < STRIDE; k++) CLIP_OUT[n * STRIDE + k] = CLIP_IN[a + k] + (CLIP_IN[b + k] - CLIP_IN[a + k]) * t;
      CLIP_OUT[n * STRIDE + 2] = near;
      n++;
    }
  }
  return n;
}

// The first and last x of a row where all three edge functions are 0 or more, packed, or -1.
function rowSpan(w0, w1, w2, dx0, dx1, dx2, minX, maxX) {
  let xL = minX, xR = maxX;
  if (dx0 > 0) xL = Math.max(xL, minX + Math.ceil(-w0 / dx0)); else if (dx0 < 0) xR = Math.min(xR, minX + Math.floor(-w0 / dx0)); else if (w0 < 0) return -1;
  if (dx1 > 0) xL = Math.max(xL, minX + Math.ceil(-w1 / dx1)); else if (dx1 < 0) xR = Math.min(xR, minX + Math.floor(-w1 / dx1)); else if (w1 < 0) return -1;
  if (dx2 > 0) xL = Math.max(xL, minX + Math.ceil(-w2 / dx2)); else if (dx2 < 0) xR = Math.min(xR, minX + Math.floor(-w2 / dx2)); else if (w2 < 0) return -1;
  return xL <= xR ? (xL | (xR << 16)) : -1;
}

/**
 * A renderer drawing `w` x `h` pixels (each side 1 to 16384), with a shadow
 * map `opt.shadowSize` texels square (default 512, 0 for none) and
 * `opt.samples` coverage samples a pixel, 1 (default), 4 or 8: over 1, edges
 * come out smooth, each sample keeping its own depth and their colours added up
 * as light, and without a background alpha is the covered share. Returns
 * `{ w, h, rgba, depth, render, present }`: `render(meshes, cam, opt)` draws a
 * frame into `rgba` and returns it as an image `{ w, h, channels: 4, data }`;
 * `present(g, x, y, dw, dh)` puts the last frame on a raster surface. Keep one
 * renderer per size and reuse it across frames.
 */
function createRenderer(w, h, opt = {}) {
  const who = 'createRenderer';
  if (!(Number.isInteger(w) && Number.isInteger(h) && w >= 1 && h >= 1 && w <= MAX_SIDE && h <= MAX_SIDE)) {
    throw new RangeError(`${who}: w and h must be whole numbers of pixels from 1 to ${MAX_SIDE}, got ${w} x ${h}`);
  }
  const { shadowSize = 512, samples = 1 } = opt;
  if (!(Number.isInteger(shadowSize) && shadowSize >= 0 && shadowSize <= 4096)) throw new RangeError(`${who}: shadowSize must be a whole number from 0 to 4096, got ${shadowSize}`);
  if (samples !== 1 && samples !== 4 && samples !== 8) throw new RangeError(`${who}: samples must be 1, 4 or 8, got ${typeof samples === 'string' ? JSON.stringify(samples) : String(samples)}`);
  const rgba = new Uint8Array(w * h * 4), u32 = new Uint32Array(rgba.buffer), depth = new Float32Array(w * h);
  const shadowBuf = shadowSize > 0 ? new Float32Array(shadowSize * shadowSize) : null;
  const presented = new WeakMap();
  const image = { w, h, channels: 4, data: rgba };

  // With several samples a pixel: 1/depth of each sample (0 where nothing is), one
  // colour a pixel in linear light, and only where triangles share a pixel a slot
  // of one colour a sample in `split` (`slot` holds its number, from 1; 0 is none).
  const AT = SAMPLES[samples] || null, S = samples, FULL = (1 << S) - 1;
  // `inv` is kept unrounded: against a rounded depth, a surface just behind could beat the one in front.
  const inv = AT && new Float64Array(w * h * S), plain = AT && new Float32Array(w * h * 3), slot = AT && new Int32Array(w * h);
  const AX = Float64Array.from(AT || [], (p) => p[0]), AY = Float64Array.from(AT || [], (p) => p[1]);
  const FIRST = new Int32Array(S), LAST = new Int32Array(S), STEP = new Float64Array(S);
  let split = AT && new Float32Array(4096 * S * 3), used = 0;

  // The place in `split` of a pixel's colours, one a sample; a new slot starts with the pixel's one colour.
  function splitAt(idx) {
    if (slot[idx]) return (slot[idx] - 1) * S * 3;
    const at = used++ * S * 3;
    if (used * S * 3 > split.length) { const more = new Float32Array(split.length * 2); more.set(split); split = more; }
    slot[idx] = used;
    for (let k = 0; k < S * 3; k++) split[at + k] = plain[idx * 3 + k % 3];
    return at;
  }

  // Clear the samples to `back`, a linear colour, or to nothing when null.
  function clearSamples(back) {
    inv.fill(0); slot.fill(0); used = 0;
    if (!back) plain.fill(0);
    else for (let i = 0; i < plain.length; i += 3) { plain[i] = back[0]; plain[i + 1] = back[1]; plain[i + 2] = back[2]; }
  }

  // Each pixel's samples added up as light, with the display curve last; with no background, only the covered ones, and alpha is their share.
  function resolveSamples(opaque) {
    for (let i = 0; i < w * h; i++) {
      let r = plain[i * 3], g = plain[i * 3 + 1], b = plain[i * 3 + 2], a = opaque || inv[i * S] > 0 ? 255 : 0;
      if (slot[i]) {
        let n = 0, at = (slot[i] - 1) * S * 3;
        r = g = b = 0;
        for (let k = 0; k < S; k++, at += 3) if (opaque || inv[i * S + k] > 0) { r += split[at]; g += split[at + 1]; b += split[at + 2]; n++; }
        r /= n; g /= n; b /= n;
        a = Math.round(255 * n / S);
      }
      u32[i] = (a << 24) | (toByte(b) << 16) | (toByte(g) << 8) | toByte(r);
    }
  }

  // A depth map seen from the sun, along -lightDir, fitted round every caster.
  function shadowMap(meshes, lightDir) {
    shadowBuf.fill(Infinity);
    const lFwd = [-lightDir[0], -lightDir[1], -lightDir[2]];
    const lRight = unit3(cross3(lFwd, Math.abs(lFwd[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), lUp = cross3(lRight, lFwd);
    const along = (a, pos, i) => pos[i] * a[0] + pos[i + 1] * a[1] + pos[i + 2] * a[2];
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const mesh of meshes) {
      if (!mesh.castShadow) continue;
      for (let i = 0; i < mesh.count * 9; i += 3) {
        const u = along(lRight, mesh.positions, i), v = along(lUp, mesh.positions, i);
        uMin = Math.min(uMin, u); uMax = Math.max(uMax, u); vMin = Math.min(vMin, v); vMax = Math.max(vMax, v);
      }
    }
    const span = Math.max(uMax - uMin, vMax - vMin);
    if (!(span > 0)) return null;
    uMin -= span * 0.02; vMin -= span * 0.02;
    const size = shadowSize, sx = (size - 1) / (span * 1.04), texelWorld = span * 1.04 / size;
    for (const mesh of meshes) {
      if (!mesh.castShadow) continue;
      const pos = mesh.positions;
      for (let t = 0; t < mesh.count; t++) {
        const o = t * 9;
        const ax = (along(lRight, pos, o) - uMin) * sx, ay = (along(lUp, pos, o) - vMin) * sx, az = along(lFwd, pos, o);
        let bx = (along(lRight, pos, o + 3) - uMin) * sx, by = (along(lUp, pos, o + 3) - vMin) * sx, bz = along(lFwd, pos, o + 3);
        let cx = (along(lRight, pos, o + 6) - uMin) * sx, cy = (along(lUp, pos, o + 6) - vMin) * sx, cz = along(lFwd, pos, o + 6);
        let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (Math.abs(area) < 1e-9) continue;
        if (area < 0) { [bx, cx] = [cx, bx]; [by, cy] = [cy, by]; [bz, cz] = [cz, bz]; area = -area; }
        const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
        const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
        const e0x = by - cy, e0y = cx - bx, e1x = cy - ay, e1y = ax - cx, e2x = ay - by, e2y = bx - ax;
        const dzdx = (e0x * az + e1x * bz + e2x * cz) / area, dzdy = (e0y * az + e1y * bz + e2y * cz) / area;
        const px = minX + 0.5, py = minY + 0.5;
        let w0 = (cx - bx) * (py - by) - (cy - by) * (px - bx), w1 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx), w2 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
        let zRow = (w0 * az + w1 * bz + w2 * cz) / area;
        for (let y = minY; y <= maxY; y++, w0 += e0y, w1 += e1y, w2 += e2y, zRow += dzdy) {
          const sp = rowSpan(w0, w1, w2, e0x, e1x, e2x, minX, maxX);
          if (sp < 0) continue;
          const xL = sp & 0xffff, xR = sp >>> 16;
          for (let x = xL, z = zRow + (xL - minX) * dzdx; x <= xR; x++, z += dzdx) if (z < shadowBuf[y * size + x]) shadowBuf[y * size + x] = z;
        }
      }
    }
    return { lRight, lUp, lFwd, uMin, vMin, sx, size, texelWorld };
  }

  // How much sun reaches (wx, wy, wz), 0 to 1: four depth tests mixed bilinearly,
  // pushed off the surface along its normal so it does not shade itself.
  function lit(sm, wx, wy, wz, nx, ny, nz, ndotl) {
    const nBias = sm.texelWorld * (1.25 + 1.5 * (1 - ndotl));
    const px = wx + nx * nBias, py = wy + ny * nBias, pz = wz + nz * nBias;
    const u = (px * sm.lRight[0] + py * sm.lRight[1] + pz * sm.lRight[2] - sm.uMin) * sm.sx;
    const v = (px * sm.lUp[0] + py * sm.lUp[1] + pz * sm.lUp[2] - sm.vMin) * sm.sx;
    const z = px * sm.lFwd[0] + py * sm.lFwd[1] + pz * sm.lFwd[2] - sm.texelWorld * 0.45;
    if (u < 0 || v < 0 || u >= sm.size - 1 || v >= sm.size - 1) return 1;
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, r0 = y0 * sm.size + x0, r1 = r0 + sm.size, b = shadowBuf;
    const s00 = z <= b[r0] ? 1 : 0, s10 = z <= b[r0 + 1] ? 1 : 0, s01 = z <= b[r1] ? 1 : 0, s11 = z <= b[r1 + 1] ? 1 : 0;
    return (s00 + (s10 - s00) * fx) * (1 - fy) + (s01 + (s11 - s01) * fx) * fy;
  }

  const texel = new Float32Array(3);
  // Interpolated per pixel: 1/depth (depth itself when orthographic), then u, v, normal and world point over depth.
  const SLOTS = 9, DX = new Float64Array(SLOTS), DY = new Float64Array(SLOTS), ROW = new Float64Array(SLOTS), CUR = new Float64Array(SLOTS), MID = new Float64Array(SLOTS);

  // A pixel centre on an edge goes to the triangle for which that edge runs
  // down the screen, or leftward when level: of two triangles sharing the edge,
  // wound alike, exactly one. -1 (one unit of the snapped grid) leaves it out.
  const own = (ax, ay, bx, by) => ((ay === by && bx < ax) || by > ay ? 0 : -1);

  // One screen triangle, wound so its area is positive; every attribute is
  // carried divided by depth, so it is linear across the screen.
  function rasterTri(verts, i0, i1, i2, fx0, fy0, fx1, fy1, fx2, fy2, flip, c) {
    const sx0 = Math.round(fx0 * SUB), sy0 = Math.round(fy0 * SUB), sx1 = Math.round(fx1 * SUB), sy1 = Math.round(fy1 * SUB), sx2 = Math.round(fx2 * SUB), sy2 = Math.round(fy2 * SUB);
    const area = (sx1 - sx0) * (sy2 - sy0) - (sy1 - sy0) * (sx2 - sx0);
    if (!(area > 0)) return;
    const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2) / SUB)), maxX = Math.min(w - 1, Math.ceil(Math.max(sx0, sx1, sx2) / SUB) - 1);
    const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2) / SUB)), maxY = Math.min(h - 1, Math.ceil(Math.max(sy0, sy1, sy2) / SUB) - 1);
    if (minX > maxX || minY > maxY) return;
    // Edge values change by these per pixel step.
    const e0x = (sy1 - sy2) * SUB, e0y = (sx2 - sx1) * SUB, e1x = (sy2 - sy0) * SUB, e1y = (sx0 - sx2) * SUB, e2x = (sy0 - sy1) * SUB, e2y = (sx1 - sx0) * SUB;
    const b0 = own(sx1, sy1, sx2, sy2), b1 = own(sx2, sy2, sx0, sy0), b2 = own(sx0, sy0, sx1, sy1);
    const { ortho } = c;
    const q0 = ortho ? 1 : 1 / verts[i0 + 2], q1 = ortho ? 1 : 1 / verts[i1 + 2], q2 = ortho ? 1 : 1 / verts[i2 + 2];
    const px = minX * SUB + SUB / 2, py = minY * SUB + SUB / 2;
    const w0 = (sx2 - sx1) * (py - sy1) - (sy2 - sy1) * (px - sx1), w1 = (sx0 - sx2) * (py - sy2) - (sy0 - sy2) * (px - sx2), w2 = (sx1 - sx0) * (py - sy0) - (sy1 - sy0) * (px - sx0);
    for (let k = 0; k < SLOTS; k++) {
      const s = k + 2, nk = k >= 3 && k <= 5 ? flip : 1;
      const a = k === 0 ? (ortho ? verts[i0 + 2] : q0) : verts[i0 + s] * nk * q0;
      const b = k === 0 ? (ortho ? verts[i1 + 2] : q1) : verts[i1 + s] * nk * q1;
      const d = k === 0 ? (ortho ? verts[i2 + 2] : q2) : verts[i2 + s] * nk * q2;
      DX[k] = (e0x * a + e1x * b + e2x * d) / area;
      DY[k] = (e0y * a + e1y * b + e2y * d) / area;
      ROW[k] = (w0 * a + w1 * b + w2 * d) / area;
    }
    const tex = c.tex, tw = tex ? tex.w : 1, th = tex ? tex.h : 1, needLod = tex && tex.filter === 'trilinear';
    if (AT) for (let k = 0; k < S; k++) STEP[k] = (DX[0] * AX[k] + DY[0] * AY[k]) / SUB;
    let r0 = w0 + b0, r1 = w1 + b1, r2 = w2 + b2;
    for (let y = minY; y <= maxY; y++) {
      // The pixels of this row the triangle reaches, and from allL to allR the ones it covers whole.
      let xL = MAX_SIDE, xR = -1, allL = 0, allR = MAX_SIDE;
      if (AT) {
        for (let k = 0; k < S; k++) {
          const ox = AX[k] / SUB, oy = AY[k] / SUB;
          const sp = rowSpan(r0 + e0x * ox + e0y * oy, r1 + e1x * ox + e1y * oy, r2 + e2x * ox + e2y * oy, e0x, e1x, e2x, minX, maxX);
          const a = sp < 0 ? MAX_SIDE : sp & 0xffff, b = sp < 0 ? -1 : sp >>> 16;
          FIRST[k] = a; LAST[k] = b;
          if (a < xL) xL = a;
          if (b > xR) xR = b;
          if (a > allL) allL = a;
          if (b < allR) allR = b;
        }
      } else {
        const sp = rowSpan(r0, r1, r2, e0x, e1x, e2x, minX, maxX);
        if (sp >= 0) { xL = sp & 0xffff; xR = sp >>> 16; }
      }
      if (xL <= xR) {
        for (let k = 0; k < SLOTS; k++) CUR[k] = ROW[k] + (xL - minX) * DX[k];
        for (let x = xL; x <= xR; x++) {
          const idx = y * w + x;
          // `won` has a bit for each sample this triangle is nearest at; the light is worked out once, at `P`.
          let z = ortho ? CUR[0] : 1 / CUR[0], P = CUR, won = 0;
          if (AT) {
            const whole = x >= allL && x <= allR;
            let mx = 0, my = 0, n = 0, top = 0;
            for (let k = 0; k < S; k++) {
              if (!whole) {
                if (x < FIRST[k] || x > LAST[k]) continue;
                mx += AX[k]; my += AY[k]; n++;
              }
              const q = ortho ? 1 / (CUR[0] + STEP[k]) : CUR[0] + STEP[k];
              if (q > inv[idx * S + k] && q < c.nearInv) { inv[idx * S + k] = q; won |= 1 << k; if (q > top) top = q; }
            }
            if (won) {
              if (1 / top < depth[idx]) depth[idx] = 1 / top;
              if (!whole) {
                // The middle of the samples it covers: the pixel's centre may lie outside the triangle.
                mx /= n * SUB; my /= n * SUB;
                for (let k = 0; k < SLOTS; k++) MID[k] = CUR[k] + DX[k] * mx + DY[k] * my;
                P = MID; z = ortho ? MID[0] : 1 / MID[0];
              }
            }
          } else if (z > c.near && z < depth[idx]) { won = 1; depth[idx] = z; }
          if (won) {
            const iq = ortho ? 1 : z, u = P[1] * iq, v = P[2] * iq;
            let ar = c.cr, ag = c.cg, ab = c.cb, lod = 0;
            if (tex) {
              if (needLod) {
                // How many texels one pixel step crosses, from the derivatives of u/q and 1/q.
                const dq = ortho ? 0 : 1;
                const dudx = (DX[1] - u * DX[0] * dq) * iq * tw, dudy = (DY[1] - u * DY[0] * dq) * iq * tw;
                const dvdx = (DX[2] - v * DX[0] * dq) * iq * th, dvdy = (DY[2] - v * DY[0] * dq) * iq * th;
                const rho2 = Math.max(dudx * dudx + dvdx * dvdx, dudy * dudy + dvdy * dvdy);
                lod = rho2 > 1 ? 0.5 * Math.log2(rho2) : 0;
              }
              sampleTexture(tex, u, v, lod, texel);
              ar *= texel[0]; ag *= texel[1]; ab *= texel[2];
            }
            let nx = P[3] * iq, ny = P[4] * iq, nz = P[5] * iq;
            // Math.hypot takes several times as long, and this runs for every pixel drawn.
            const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (nl > 1e-8) { nx /= nl; ny /= nl; nz /= nl; }
            const wx = P[6] * iq, wy = P[7] * iq, wz = P[8] * iq;
            const ndotl = nx * c.lx + ny * c.ly + nz * c.lz;
            const skyW = (0.5 + 0.5 * nz) * c.skyPower * c.ambient, gndW = (0.5 - 0.5 * nz) * c.gndPower * c.ambient;
            const sh = c.sm && c.receive && ndotl > 0 ? lit(c.sm, wx, wy, wz, nx, ny, nz, ndotl) : 1;
            const diff = ndotl > 0 ? ndotl * c.sunPower * sh : 0;
            let lr = ar * (c.sun[0] * diff + c.sky[0] * skyW + c.gnd[0] * gndW);
            let lg = ag * (c.sun[1] * diff + c.sky[1] * skyW + c.gnd[1] * gndW);
            let lb = ab * (c.sun[2] * diff + c.sky[2] * skyW + c.gnd[2] * gndW);
            if (c.specular > 0 && diff > 0) {
              // An orthographic camera sees every point from one direction.
              let vx = -c.fwd[0], vy = -c.fwd[1], vz = -c.fwd[2];
              if (!c.ortho) { vx = c.eye[0] - wx; vy = c.eye[1] - wy; vz = c.eye[2] - wz; const vl = Math.sqrt(vx * vx + vy * vy + vz * vz); vx /= vl; vy /= vl; vz /= vl; }
              const hx = c.lx + vx, hy = c.ly + vy, hz = c.lz + vz, hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
              const ndoth = hl > 1e-8 ? (nx * hx + ny * hy + nz * hz) / hl : 0;
              if (ndoth > 0) {
                // A highlight on a surface seen small widens and dims with its mip level, so it does not sparkle.
                const damp = 1 / (1 + lod * 0.45);
                const s = ndoth ** Math.max(4, c.shininess * damp) * c.specular * c.sunPower * sh * damp, m = c.metallic;
                lr += s * c.sun[0] * (1 + (ar - 1) * m); lg += s * c.sun[1] * (1 + (ag - 1) * m); lb += s * c.sun[2] * (1 + (ab - 1) * m);
              }
            }
            if (c.fog && z > c.fog.start) {
              const ft = Math.min(1, (z - c.fog.start) / (c.fog.end - c.fog.start)), fe = ft * ft * (3 - 2 * ft);
              lr += (c.fog.color[0] - lr) * fe; lg += (c.fog.color[1] - lg) * fe; lb += (c.fog.color[2] - lb) * fe;
            }
            if (!AT) u32[idx] = 0xff000000 | (toByte(lb) << 16) | (toByte(lg) << 8) | toByte(lr);
            else {
              // Cut at white before the sum, or a bright highlight would keep its staircase.
              lr = Math.min(1, lr); lg = Math.min(1, lg); lb = Math.min(1, lb);
              // A pixel keeps its slot for the whole frame, so there are never more slots than pixels.
              if (won === FULL && !slot[idx]) { plain[idx * 3] = lr; plain[idx * 3 + 1] = lg; plain[idx * 3 + 2] = lb; }
              else for (let k = 0, at = splitAt(idx); k < S; k++, at += 3) if (won & (1 << k)) { split[at] = lr; split[at + 1] = lg; split[at + 2] = lb; }
            }
          }
          for (let k = 0; k < SLOTS; k++) CUR[k] += DX[k];
        }
      }
      r0 += e0y; r1 += e1y; r2 += e2y;
      for (let k = 0; k < SLOTS; k++) ROW[k] += DY[k];
    }
  }

  /**
   * Draw `meshes` seen by `cam` into a fresh frame. Options: `frame`, the
   * camera's [x, y, w, h] in design units laid over the whole buffer (default
   * [0, 0, w, h]); `near` (default 0.05 world units), the depth at which
   * triangles are cut; `background`, a colour to clear to (default none: every
   * pixel no mesh covers stays transparent); `light` { dir, color, intensity,
   * sky, skyIntensity, ground, groundIntensity }, a sun shining along -dir and
   * a sky above (+z) and ground below lighting every surface, all white by
   * default; `shadows` (default true); `fog` { color, start, end }, mixing to
   * `color` between those depths (default none, as `false` is).
   */
  function render(meshes, cam, ropt = {}) {
    const rw = 'render';
    if (!(Array.isArray(meshes) && meshes.every(isMesh))) throw new TypeError(`${rw}: meshes must be a list of meshes from solidToMesh or sphereMesh`);
    const cd = unpackCamera(cam);
    const { frame = [0, 0, w, h], near = 0.05, background, light = {}, shadows = true, fog = null } = ropt;
    if (!(Array.isArray(frame) && frame.length === 4 && frame.every(Number.isFinite) && frame[2] > 0 && frame[3] > 0)) throw new RangeError(`${rw}: frame must be [x, y, w, h] with a positive size, got ${JSON.stringify(frame)}`);
    if (!(finite(rw, 'near', near) > 0)) throw new RangeError(`${rw}: near must be over 0, got ${near}`);
    const { dir = [0.55, -0.45, 0.72], color = '#ffffff', intensity = 1, sky = '#ffffff', skyIntensity = 0.3, ground = '#ffffff', groundIntensity = 0.15 } = light;
    const ld = unit3(point3(rw, 'light.dir', dir));
    const c = {
      ortho: cd.ortho, near, nearInv: 1 / near, eye: cd.eye, fwd: cd.fwd, lx: ld[0], ly: ld[1], lz: ld[2],
      sun: linearColour(rw, 'light.color', color), sunPower: finite(rw, 'light.intensity', intensity, 0),
      sky: linearColour(rw, 'light.sky', sky), skyPower: finite(rw, 'light.skyIntensity', skyIntensity, 0),
      gnd: linearColour(rw, 'light.ground', ground), gndPower: finite(rw, 'light.groundIntensity', groundIntensity, 0),
      fog: null, sm: null,
    };
    if (fog !== null && fog !== false) {
      if (!(fog && finite(rw, 'fog.start', fog.start, 0) < finite(rw, 'fog.end', fog.end))) throw new RangeError(`${rw}: fog must be { color, start, end } with start under end`);
      c.fog = { color: linearColour(rw, 'fog.color', fog.color), start: fog.start, end: fog.end };
    }
    depth.fill(Infinity);
    const back = background === undefined || background === null ? null : linearColour(rw, 'background', background);
    if (AT) clearSamples(back);
    else u32.fill(back ? 0xff000000 | (toByte(back[2]) << 16) | (toByte(back[1]) << 8) | toByte(back[0]) : 0);
    if (shadows && shadowBuf) c.sm = shadowMap(meshes, ld);

    const kx = w / frame[2], ky = h / frame[3], cx = (cd.cx - frame[0]) * kx, cy = (cd.cy - frame[1]) * ky, fx = cd.focal * kx, fy = cd.focal * ky;
    const [ex, ey, ez] = cd.eye, [rx, ry, rz] = cd.right, [ux, uy, uz] = cd.up, [vx, vy, vz] = cd.fwd;
    for (const mesh of meshes) {
      const pos = mesh.positions, nrm = mesh.normals, uv = mesh.uvs, mt = mesh.material;
      Object.assign(c, { tex: mt.texture, cr: mt.color[0], cg: mt.color[1], cb: mt.color[2], specular: mt.specular, shininess: mt.shininess, metallic: mt.metallic, ambient: mt.ambient, receive: mesh.receiveShadow });
      for (let t = 0; t < mesh.count; t++) {
        let behind = 0, past = 0;
        for (let k = 0; k < 3; k++) {
          const p = t * 9 + k * 3, dx = pos[p] - ex, dy = pos[p + 1] - ey, dz = pos[p + 2] - ez, d = k * STRIDE;
          CLIP_IN[d] = dx * rx + dy * ry + dz * rz; CLIP_IN[d + 1] = dx * ux + dy * uy + dz * uz; CLIP_IN[d + 2] = dx * vx + dy * vy + dz * vz;
          CLIP_IN[d + 3] = uv[t * 6 + k * 2]; CLIP_IN[d + 4] = uv[t * 6 + k * 2 + 1];
          CLIP_IN[d + 5] = nrm[p]; CLIP_IN[d + 6] = nrm[p + 1]; CLIP_IN[d + 7] = nrm[p + 2];
          CLIP_IN[d + 8] = pos[p]; CLIP_IN[d + 9] = pos[p + 1]; CLIP_IN[d + 10] = pos[p + 2];
          if (CLIP_IN[d + 2] < near) behind++; else if (CLIP_IN[d + 2] > near) past++;
        }
        // One lying on the near plane is left out whole; with one sample a pixel, rounding still decides, as it always has.
        if (behind === 3 || (AT && !past)) continue;
        const verts = behind ? CLIP_OUT : CLIP_IN, n = behind ? clipNear(near) : 3;
        for (let f = 1; f + 1 < n; f++) {
          let i1 = f * STRIDE, i2 = (f + 1) * STRIDE;
          const sxy = (i) => { const q = cd.ortho ? 1 : 1 / verts[i + 2]; return [cx + fx * verts[i] * q, cy - fy * verts[i + 1] * q]; };
          const [sx0, sy0] = sxy(0);
          let [sx1, sy1] = sxy(i1), [sx2, sy2] = sxy(i2);
          const area = (sx1 - sx0) * (sy2 - sy0) - (sy1 - sy0) * (sx2 - sx0);
          if (Math.abs(area) < 1e-9) continue;
          let flip = 1;
          // Outward faces wind clockwise on a screen whose y runs down; one wound the other way faces away.
          if (area > 0) { if (!mesh.doubleSided) continue; flip = -1; } else { [i1, i2] = [i2, i1]; [sx1, sx2] = [sx2, sx1]; [sy1, sy2] = [sy2, sy1]; }
          rasterTri(verts, 0, i1, i2, sx0, sy0, sx1, sy1, sx2, sy2, flip, c);
        }
      }
    }
    if (AT) resolveSamples(back !== null);
    return image;
  }

  /**
   * Put the last frame on raster surface `g` at [x, y, dw, dh] (default
   * [0, 0, w, h]) in its current units, smoothed when it lands on more or
   * fewer device pixels than the frame has. A vector surface refuses by name,
   * unless it records drawImage, as recordMarks (tools/contact-sheet.js) does:
   * that gets one drawImage of the frame's size. Another surface without a
   * canvas, such as the benchmark's null surface, gets nothing.
   */
  function present(g, x = 0, y = 0, dw = w, dh = h) {
    if (![x, y, dw, dh].every(Number.isFinite)) throw new RangeError(`present: x, y, w and h must be finite numbers, got ${x}, ${y}, ${dw}, ${dh}`);
    if (!g || !g.canvas || typeof g.drawImage !== 'function') {
      if (!g || g.kind !== 'vector') return;
      try {
        g.drawImage({ width: w, height: h }, x, y, dw, dh);
        return;
      } catch {
        throw new Error('present: a vector surface has no pixels; a piece that renders filled solids declares outputs: [\'raster\']');
      }
    }
    let copy = presented.get(g.canvas);
    if (!copy) {
      const cv = sibling(g.canvas, w, h);
      if (!cv) throw new Error('present: this surface\'s canvas has no document and there is no OffscreenCanvas, so the frame has no canvas to go on');
      // Backed as the target is: a copy between a CPU-backed and a GPU-backed canvas can shift a colour by a few levels.
      const attrs = typeof g.getContextAttributes === 'function' ? g.getContextAttributes() : {};
      const cg = cv.getContext('2d', { willReadFrequently: attrs.willReadFrequently });
      presented.set(g.canvas, copy = { cv, cg, img: cg.createImageData(w, h) });
    }
    copy.img.data.set(rgba);
    copy.cg.putImageData(copy.img, 0, 0);
    const m = typeof g.getTransform === 'function' ? g.getTransform() : null;
    const kx = m ? Math.hypot(m.a, m.b) : 1, ky = m ? Math.hypot(m.c, m.d) : 1;
    g.save();
    try {
      g.imageSmoothingEnabled = Math.abs(dw * kx - w) > 1e-6 || Math.abs(dh * ky - h) > 1e-6;
      g.imageSmoothingQuality = 'high';
      g.drawImage(copy.cv, x, y, dw, dh);
    } finally {
      g.restore();
    }
  }

  return { w, h, rgba, depth, render, present };
}

module.exports = { createTexture, solidToMesh, sphereMesh, createRenderer };
