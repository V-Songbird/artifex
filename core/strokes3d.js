'use strict';
/*@LAYOUT_INDEX
 * strokes3d.js: brush marks that stand in space, over a frame of raster3d.js.
 *   colourOf    a mark's colour as light, kept by its text
 *   view        the camera's axes and scale, in the renderer's pixels
 *   checkMark   refuses a mark that has no place, size or strength
 *   layStrokes  sorts, projects and lays the marks, one depth test a pixel
 */
const { rgb, toLinear, toSRGB } = require('./colour.js');

const WHO = 'layStrokes';
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => toLinear(v / 255));
const BYTE = Uint8Array.from({ length: 4097 }, (_, v) => Math.round(255 * toSRGB(v / 4096)));
// A mark whose middle is nearer to the eye than this is left out; render cuts triangles there by default.
const NEAR = 0.05;
// Paint weaker than this is left out: white over black, it moves a colour by one level of 255.
const FAINT = 0.0003;
// Added to a mark's spread on both axes, in square pixels, so its edge is never sharper than the pixels and a thin one does not vanish between two rows of them.
const PIXEL = 0.25;

// A value as a refusal shows it, cut short: a wrong field may hold a whole list, a circle or a bigint.
const start = (_, x) => (x && x.length > 120 && typeof x.slice === 'function' ? x.slice(0, 120) : x);
function shown(v) {
  let s;
  try { s = typeof v === 'number' || typeof v === 'bigint' ? String(v) : String(JSON.stringify(v, start)); } catch { s = Object.prototype.toString.call(v); }
  return s.length > 120 ? `${s.slice(0, 120)}...` : s;
}
// Counted by place, since every() passes over the holes of a list.
const isNumbers = (list, n) => Array.isArray(list) && list.length === n && Array.from(list).every(Number.isFinite);
const isPoint = (p) => Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const known = new Map();
function colourOf(c, i) {
  // Light a piece works out falls a little under 0 or over 1 at times, so it is cut there, as render cuts at white.
  if (isPoint(c)) return Math.min(c[0], c[1], c[2]) >= 0 && Math.max(c[0], c[1], c[2]) <= 1 ? c : c.map((x) => Math.min(1, Math.max(0, x)));
  let v = typeof c === 'string' ? known.get(c) : undefined;
  if (v) return v;
  try {
    if (typeof c !== 'string') throw new TypeError('not a colour');
    v = rgb(c).slice(0, 3).map(toLinear);
  } catch {
    throw new TypeError(`${WHO}: mark ${i}: colour must be a colour such as '#ffffff', or [r, g, b] as light from 0 to 1, got ${shown(c)}`);
  }
  if (known.size > 50000) known.clear();
  known.set(c, v);
  return v;
}

function view(cam, frame, w, h) {
  const m = cam && cam.matrix;
  if (!(isPoint(cam && cam.eye) && Array.isArray(m) && m.length === 3 && Array.from(m).every((r) => isNumbers(r, 4)))) {
    throw new TypeError(`${WHO}: takes a camera made by camera() of core/solid.js`);
  }
  const far = Math.hypot(m[2][0], m[2][1], m[2][2]);
  if (!(far > 0.5)) throw new TypeError(`${WHO}: takes a camera with perspective, got an orthographic one; give camera() a finite lens`);
  const fwd = m[2].slice(0, 3).map((v) => v / far), cx = dot(m[0], fwd), cy = dot(m[1], fwd);
  const right = fwd.map((v, i) => m[0][i] - cx * v), down = fwd.map((v, i) => m[1][i] - cy * v), focal = Math.hypot(...right);
  if (!(focal > 0)) throw new TypeError(`${WHO}: takes a camera made by camera() of core/solid.js`);
  const kx = w / frame[2], ky = h / frame[3];
  // A shutter with jitter moves the solids inside their frame (render in raster3d.js), so the marks move as far.
  const [jx, jy] = globalThis.__artifexShutterShift || [0, 0];
  return {
    fwd, right: right.map((v) => v / focal), down: down.map((v) => v / focal),
    fx: focal * kx, fy: focal * ky, cx: (cx - frame[0]) * kx + jx, cy: (cy - frame[1]) * ky + jy,
  };
}

function checkMark(mark, i) {
  if (!mark || typeof mark !== 'object') throw new TypeError(`${WHO}: mark ${i} must be { at, along, across, colour }, got ${shown(mark)}`);
  for (const key of ['at', 'along', 'across']) {
    if (!isPoint(mark[key])) throw new TypeError(`${WHO}: mark ${i}: ${key} must be a finite [x, y, z], got ${shown(mark[key])}`);
  }
  const { alpha = 0.95, firm = 0 } = mark;
  if (!(typeof alpha === 'number' && alpha >= 0 && alpha <= 1)) throw new RangeError(`${WHO}: mark ${i}: alpha must be from 0 to 1, got ${shown(alpha)}`);
  if (firm !== 0 && firm !== 1 && firm !== 2 && firm !== 3) throw new RangeError(`${WHO}: mark ${i}: firm must be 0, 1, 2 or 3, got ${shown(firm)}`);
}

/**
 * Lay `marks` over the frame that `renderer` (createRenderer in raster3d.js)
 * has just drawn with the same `cam`, before `present`. A mark is an oriented
 * dab of paint standing in space: a solid in front hides it pixel by pixel, it
 * hides what lies behind, and it turns, narrows and shrinks with the camera.
 * Each is `{ at, along, across, colour, alpha, firm }`: `at` its middle,
 * [x, y, z] in the world; `along` and `across` vectors from the middle to its
 * tip and to its side; `colour` as the piece writes colours, or [r, g, b] as
 * light from 0 to 1; `alpha` 0 to 1 (default 0.95); `firm` from 0, a soft
 * airbrush (default), to 3, a dab with a clean edge. No light falls on a mark:
 * its colour is the one it shows. Options: `frame`, the same as in `render`
 * (default the whole buffer). Marks are laid far to near whatever their order
 * in the list; of two at the same depth, the later goes on top. The camera must have perspective. Returns the frame, as
 * `render` does; `renderer.depth` keeps the solids' depths only.
 *
 * Example:
 *   r.render(meshes, cam, { frame });
 *   layStrokes(r, cam, marks, { frame });
 *   r.present(g, 0, 0, W, H);
 */
function layStrokes(renderer, cam, marks, opt = {}) {
  const { w: W, h: H, rgba, depth } = renderer || {};
  if (!(depth instanceof Float32Array && rgba instanceof Uint8Array && depth.length === W * H && rgba.length === W * H * 4)) {
    throw new TypeError(`${WHO}: renderer must come from createRenderer of core/raster3d.js`);
  }
  if (!Array.isArray(marks)) throw new TypeError(`${WHO}: marks must be a list of { at, along, across, colour }, got ${shown(marks)}`);
  const { frame = [0, 0, W, H] } = opt;
  if (!(isNumbers(frame, 4) && frame[2] > 0 && frame[3] > 0)) throw new RangeError(`${WHO}: frame must be [x, y, w, h] with a positive size, got ${shown(frame)}`);
  const v = view(cam, frame, W, H), n = marks.length, paint = new Array(n), z = new Float64Array(n), order = [];
  const [ex, ey, ez] = cam.eye, [rx, ry, rz] = v.right, [ox, oy, oz] = v.down, [nx, ny, nz] = v.fwd;
  for (let i = 0; i < n; i++) {
    checkMark(marks[i], i);
    paint[i] = colourOf(marks[i].colour, i);
    const p = marks[i].at;
    z[i] = (p[0] - ex) * nx + (p[1] - ey) * ny + (p[2] - ez) * nz;
    if (z[i] >= NEAR) order.push(i);
  }
  order.sort((a, b) => z[b] - z[a] || a - b);

  // The pixels some mark reaches, as light times alpha; the others keep their bytes.
  let out = null, touched = null;
  for (const i of order) {
    const { at, along, across, alpha = 0.95, firm = 0 } = marks[i], d = z[i], [cr, cg, cb] = paint[i];
    const px = at[0] - ex, py = at[1] - ey, pz = at[2] - ez, tx = (px * rx + py * ry + pz * rz) / d, ty = (px * ox + py * oy + pz * oz) / d;
    const sx = v.cx + v.fx * tx, sy = v.cy + v.fy * ty, kx = v.fx / d, ky = v.fy / d;
    // At its tip a mark keeps 14% of its strength, however firm: firm squares the distance so many times.
    const spread = 1 / Math.pow(4, 1 / (1 << firm));
    // Its three axes seen through the camera, summed as variances; the third is a quarter as thick as it is wide.
    let xx = PIXEL, xy = 0, yy = PIXEL, ia = 0, ib = 0, ic = 0, gx = 0, gy = 0, zz = 0, zx = 0, zy = 0;
    const thin = 0.25 / (Math.hypot(along[0], along[1], along[2]) || 1e-9);
    for (let j = 0; j < 3; j++) {
      if (j === 2) {
        // How its depth runs across the screen, from its length and width alone: with its thickness or the pixel in, a mark lying on a surface would tilt out of it.
        const fx = xx - PIXEL + 1e-6, fy = yy - PIXEL + 1e-6, flat = fx * fy - xy * xy;
        gx = (fy * zx - xy * zy) / flat; gy = (fx * zy - xy * zx) / flat;
      }
      const a0 = j === 0 ? along[0] : j === 1 ? across[0] : (along[1] * across[2] - along[2] * across[1]) * thin;
      const a1 = j === 0 ? along[1] : j === 1 ? across[1] : (along[2] * across[0] - along[0] * across[2]) * thin;
      const a2 = j === 0 ? along[2] : j === 1 ? across[2] : (along[0] * across[1] - along[1] * across[0]) * thin;
      const f = a0 * nx + a1 * ny + a2 * nz, p = kx * (a0 * rx + a1 * ry + a2 * rz - tx * f), q = ky * (a0 * ox + a1 * oy + a2 * oz - ty * f);
      xx += p * p * spread; xy += p * q * spread; yy += q * q * spread;
      if (j < 2) { zx += p * f * spread; zy += q * f * spread; zz += f * f * spread; }
    }
    const det = xx * yy - xy * xy;
    ia = yy / det; ib = -xy / det; ic = xx / det;
    // The paint of a mark thinner than a pixel is spread over the pixel, so it fades instead of growing.
    const bare = Math.sqrt(Math.max(0, (xx - PIXEL) * (yy - PIXEL) - xy * xy) / det), strong = alpha * (firm ? Math.min(1, bare * 1.05) : bare);
    if (!(strong > FAINT)) continue;
    let far = 2 * Math.log(strong / FAINT);
    for (let s = 0; s < firm; s++) far = Math.sqrt(far);
    // Seen edge on, that slope is steep, so no part is taken to lie much farther or nearer than its ends.
    const high = Math.sqrt(far * yy), ends = 1.5 * Math.sqrt(far * zz);
    const bite = 4 / Math.max(1e-9, Math.hypot(across[0], across[1], across[2]));
    const y0 = Math.max(0, Math.ceil(sy - high - 0.5)), y1 = Math.min(H - 1, Math.floor(sy + high - 0.5)), broad = Math.sqrt(far * xx);
    if (y0 > y1 || sx + broad < 0 || sx - broad > W) continue;
    if (!out) { out = new Float32Array(W * H * 4); touched = new Uint8Array(W * H); }
    for (let y = y0; y <= y1; y++) {
      // The part of the row inside the mark's ellipse, a pixel wider each way; the test below decides.
      const uy = y + 0.5 - sy, mid = sx - ib * uy / ia - 0.5, half = Math.sqrt(Math.max(0, (far - uy * uy / yy) / ia)) + 1;
      const x0 = Math.max(0, Math.ceil(mid - half)), x1 = Math.min(W - 1, Math.floor(mid + half));
      for (let x = x0; x <= x1; x++) {
        const ux = x + 0.5 - sx;
        let q = ia * ux * ux + 2 * ib * ux * uy + ic * uy * uy;
        if (q > far) continue;
        const k = y * W + x, here = depth[k], o = k * 4;
        // Whole at the solid or in front of it, gone once it is deeper than the mark is thick: a mark lying on a surface neither sinks nor flickers.
        let seen = 1;
        if (here !== Infinity) {
          // One over the depth of a flat thing runs straight across the screen; its depth does not.
          const deeper = d / Math.max(0.01, 1 - (gx * ux + gy * uy) / d) - d;
          // A twentieth of slack: render sets a solid's corners on sixteenths of a pixel, which moves its depth a little.
          seen = 1.05 + (here - d - (deeper > ends ? ends : deeper < -ends ? -ends : deeper)) * bite;
          if (seen <= 0) continue;
          if (seen > 1) seen = 1;
        }
        if (!touched[k]) {
          touched[k] = 1;
          const a = rgba[o + 3] / 255;
          out[o] = LINEAR[rgba[o]] * a; out[o + 1] = LINEAR[rgba[o + 1]] * a; out[o + 2] = LINEAR[rgba[o + 2]] * a; out[o + 3] = a;
        }
        for (let s = 0; s < firm; s++) q *= q;
        const a = strong * seen * Math.exp(-0.5 * q);
        out[o] += (cr - out[o]) * a; out[o + 1] += (cg - out[o + 1]) * a; out[o + 2] += (cb - out[o + 2]) * a; out[o + 3] += (1 - out[o + 3]) * a;
      }
    }
  }
  for (let k = 0, o = 0; out && k < touched.length; k++, o += 4) {
    const a = out[o + 3], share = Math.round(255 * a), s = 4096 / a;
    if (!touched[k] || !share) continue;
    for (let c = 0; c < 3; c++) rgba[o + c] = BYTE[Math.min(4096, out[o + c] * s + 0.5 | 0)];
    rgba[o + 3] = share;
  }
  return { w: W, h: H, channels: 4, data: rgba };
}

module.exports = { layStrokes };
