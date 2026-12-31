// Paint on a sheet of pixels held in memory: areas whose paint breaks up on a
// tooth, strokes with bristles, dabs, hairs, specks and light, for the styles a
// smooth vector fill cannot reach. It needs no canvas, so Node and the browser
// give the same picture; `image()` hands it to `show` of core/image.js.
//
// Subject-neutral: outlines, lines, colours and sizes come from the caller, and
// no option has a value that belongs to one style. Lengths are sheet pixels, y
// runs down, and every random choice comes from the sheet's seed.
/*@LAYOUT_INDEX
 * colours   paintOf, ramp: css, gradients and functions read per pixel
 * noise     cloud, evenField: a tooth spread evenly over 0..1, so it is a coverage
 * regions   coverage, regionOf: outlines to pixels, with the distance to the edge
 * sheet     lay, wash, stroke, hairs, hatch, dots, specks, dabs, stamp: the marks
 * light     glow, shade, relief, volume, rim, band, side, depth: maps and light over what is painted
 * finish    blur, wander, steps, cells, repaint, grade, image, print
 * lines     fringe, tuft: lists of lines for `hairs`; moved: a drawing set elsewhere
 */
'use strict';

const { rng } = require('../../../core/rand.js');
const { distance } = require('../../../core/maps.js');
const { rgb, toLinear, toSRGB, oklabOfLinear } = require('../../../core/colour.js');
const { resample } = require('../../../core/geom.js');

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => { const t = clamp01(v); return t * t * (3 - 2 * t); };
const bad = (who, what) => new Error(`paint ${who}: ${what}`);
// A range [least, most], or one number for both ends.
const pair = (who, name, v) => { const p = Array.isArray(v) ? v : [v, v]; if (p.length !== 2 || !p.every(Number.isFinite)) throw bad(who, `${name} takes a number or two, got ${JSON.stringify(v)}`); return p; };

// Display values to linear light and back, by table: these run per pixel.
const STEPS = 4096;
const LIN = Float32Array.from({ length: STEPS + 2 }, (_, i) => toLinear(Math.min(1, i / STEPS)));
const DISP = Float32Array.from({ length: STEPS + 2 }, (_, i) => toSRGB(Math.min(1, (i / STEPS) ** 2)));
const lin = (v) => { if (v <= 0) return 0; if (v >= 1) return 1; const f = v * STEPS, i = f | 0; return LIN[i] + (LIN[i + 1] - LIN[i]) * (f - i); };
const disp = (v) => { if (v <= 0) return 0; if (v >= 1) return 1; const f = Math.sqrt(v) * STEPS, i = f | 0; return DISP[i] + (DISP[i + 1] - DISP[i]) * (f - i); };

// ---- colours ----------------------------------------------------------------

const css = new Map();
function solid(who, c) {
  if (Array.isArray(c) && c.length >= 3 && c.every(Number.isFinite)) return c;
  let v = css.get(c);
  if (!v) {
    try { v = rgb(c).slice(0, 3); } catch { throw bad(who, `a colour is '#rrggbb', [r, g, b] from 0 to 1, a gradient or a function, got ${JSON.stringify(c)}`); }
    css.set(c, v);
  }
  return v;
}

// OKLab and back, on display values, so ramps and jitter move as the eye sees.
function toLab(c) { return oklabOfLinear([lin(c[0]), lin(c[1]), lin(c[2])]); }
function fromLab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [disp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), disp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), disp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

/** Colours at stops `[[0, '#..'], [1, '#..']]` as a function of 0..1, mixed evenly to the eye. */
function ramp(stops) {
  if (!Array.isArray(stops) || !stops.length) throw bad('ramp', 'takes [[offset, colour], ...]');
  const N = 256, table = [];
  const at = stops.map(([t, c]) => [t, toLab(solid('ramp', c))]);
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    let k = 0;
    while (k < at.length - 1 && at[k + 1][0] < t) k++;
    const [t0, c0] = at[k], [t1, c1] = at[Math.min(at.length - 1, k + 1)];
    const u = t1 > t0 ? clamp01((t - t0) / (t1 - t0)) : 0;
    table.push(fromLab([0, 1, 2].map((j) => c0[j] + (c1[j] - c0[j]) * u)));
  }
  return (t) => table[Math.round(clamp01(t) * N)];
}

// A colour argument as a function (x, y) => [r, g, b] in display values.
function paintOf(who, c) {
  if (typeof c === 'function') return c;
  if (c && c.stops) {
    const r = ramp(c.stops);
    if (c.at) { const [cx, cy] = c.at, R = c.r; if (!(R > 0)) throw bad(who, 'a round gradient is { at: [x, y], r, stops }'); return (x, y) => r(Math.hypot(x - cx, y - cy) / R); }
    if (!c.from || !c.to) throw bad(who, 'a straight gradient is { from: [x, y], to: [x, y], stops }');
    const [x0, y0] = c.from, dx = c.to[0] - x0, dy = c.to[1] - y0, n = dx * dx + dy * dy || 1;
    return (x, y) => r(((x - x0) * dx + (y - y0) * dy) / n);
  }
  const v = solid(who, c);
  return () => v;
}

// ---- noise ------------------------------------------------------------------

const GX = new Float32Array(256), GY = new Float32Array(256);
for (let i = 0; i < 256; i++) { GX[i] = Math.cos((i / 256) * Math.PI * 2); GY[i] = Math.sin((i / 256) * Math.PI * 2); }
function hash2(x, y, s) {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ s;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
// Gradient noise, about -0.7 to 0.7, one feature per unit.
function grad(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi;
  const fu = u * u * u * (u * (u * 6 - 15) + 10), fv = v * v * v * (v * (v * 6 - 15) + 10);
  const a = hash2(xi, yi, s) & 255, b = hash2(xi + 1, yi, s) & 255, c = hash2(xi, yi + 1, s) & 255, d = hash2(xi + 1, yi + 1, s) & 255;
  const n00 = GX[a] * u + GY[a] * v, n10 = GX[b] * (u - 1) + GY[b] * v, n01 = GX[c] * u + GY[c] * (v - 1), n11 = GX[d] * (u - 1) + GY[d] * (v - 1);
  const top = n00 + (n10 - n00) * fu, low = n01 + (n11 - n01) * fu;
  return top + (low - top) * fv;
}
// Octaves of it, each half the size and `gain` the strength of the last.
function cloud(x, y, s, octaves, gain) {
  let sum = 0, amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) { sum += amp * grad(x, y, s + o * 7919); total += amp; amp *= gain; x *= 2; y *= 2; }
  return sum / total;
}
// The share of such noise under a value, so a noise becomes an even 0..1.
const EVEN = new Map();
function evenOf(octaves, gain) {
  const key = octaves + '|' + gain;
  let t = EVEN.get(key);
  if (!t) {
    const N = 60000, v = new Float32Array(N);
    for (let i = 0; i < N; i++) v[i] = cloud((i * 0.754877666) % 911, (i * 0.569840296) % 877, 12345, octaves, gain);
    v.sort();
    t = new Float32Array(1025);
    for (let i = 0, k = 0; i <= 1024; i++) { const at = i / 512 - 1; while (k < N && v[k] < at) k++; t[i] = k / N; }
    // Kept for the teeth used last: a gain that changes with every frame would fill the memory.
    if (EVEN.size >= 64) EVEN.delete(EVEN.keys().next().value);
  } else EVEN.delete(key);
  EVEN.set(key, t);
  return t;
}
const evenly = (t, v) => { const f = (v < -1 ? 0 : v > 1 ? 2 : v + 1) * 512, i = f | 0; return i >= 1024 ? t[1024] : t[i] + (t[i + 1] - t[i]) * (f - i); };

const KINDS = ['cloud', 'grain', 'ridge', 'cell', 'weave'];
const TOOTH = ['kind', 'size', 'stretch', 'angle', 'octaves', 'gain', 'name'];
function toothSpec(who, t) {
  const o = typeof t === 'number' ? { size: t } : { ...t };
  for (const k of Object.keys(o)) if (!TOOTH.includes(k)) throw bad(who, `no tooth option ${k}; it takes ${TOOTH.join(', ')}`);
  const { kind = 'cloud', size = 8, stretch = 1, angle = 0, octaves = kind === 'cloud' ? 3 : 1, gain = 0.6, name = 'tooth' } = o;
  if (!KINDS.includes(kind)) throw bad(who, `tooth kind takes ${KINDS.join(', ')}, got ${JSON.stringify(kind)}`);
  if (!(size > 0) || !(stretch > 0)) throw bad(who, 'tooth size and stretch take numbers above 0');
  if (![size, size * stretch, 1 / size, 1 / (size * stretch), angle].every(Number.isFinite)) throw bad(who, `tooth size, stretch and angle take numbers with a scale, got ${size}, ${stretch} and ${angle}`);
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 16) throw bad(who, `tooth octaves take a whole number from 1 to 16, got ${octaves}`);
  if (!(gain >= 0 && gain <= 16)) throw bad(who, `tooth gain takes a number from 0 to 16, got ${gain}`);
  return { kind, size, stretch, angle, octaves, gain, name };
}
// A tooth as (x, y) => 0..1, spread evenly: the share of it under c is c, so
// paint of coverage c lands on c of the surface.
function toothAt(R, spec) {
  const { kind, size, stretch, angle, name } = spec;
  const s = Math.floor(R('tooth', name + kind) * 4294967296) | 0;
  if (kind === 'cloud' || kind === 'ridge') return noiseTooth(spec, s);
  const c = Math.cos(angle) / (size * stretch), d = Math.sin(angle) / (size * stretch), e = -Math.sin(angle) / size, f = Math.cos(angle) / size;
  if (kind === 'grain') {
    return (x, y) => (hash2(Math.floor(x * c + y * d), Math.floor(x * e + y * f), s) >>> 8) / 16777216;
  }
  if (kind === 'cell') {
    // Flat patches round scattered points, each with its own level. Counted by
    // offset, since adding 1 to a huge index may leave it as it was.
    return (x, y) => {
      const u = x * c + y * d, v = x * e + y * f, i = Math.floor(u), j = Math.floor(v);
      let best = 9, val = 0;
      for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) {
        const a = i + p, b = j + q, h = hash2(a, b, s), px = a + (h & 1023) / 1023, py = b + ((h >>> 10) & 1023) / 1023, r = (u - px) ** 2 + (v - py) ** 2;
        if (r < best) { best = r; val = (hash2(b, a, s + 17) >>> 8) / 16777216; }
      }
      return val;
    };
  }
  // Weave: threads over and under both ways, unevenly spun.
  return (x, y) => {
    const u = x * c + y * d, v = x * e + y * f, p = u + 0.35 * grad(u * 0.2, v * 0.9, s), q = v + 0.35 * grad(u * 0.9, v * 0.2, s + 5);
    const over = (Math.floor(p) + Math.floor(q)) & 1, a = Math.sin((p - Math.floor(p)) * Math.PI), b = Math.sin((q - Math.floor(q)) * Math.PI);
    return clamp01(1 - (over ? a * (0.65 + 0.35 * b) : b * (0.65 + 0.35 * a)));
  };
}
// Clumps, or with `ridge` the veins between them.
function noiseTooth({ kind, size, stretch, angle, octaves, gain }, s) {
  const even = evenOf(octaves, gain);
  // Under a thousandth of a pixel all noise is the same to the eye, and finer
  // still a number has no digits left to tell one place in it from another.
  let long = Math.max(1e-3, size * stretch), wide = Math.max(1e-3, size);
  const cos = Math.cos(angle), sin = Math.sin(angle), onCorners = (all) => all.some((v) => Math.abs(v) > 0.5) && all.every((v) => Math.abs(v - Math.round(v)) < 1e-6) && [all[0] + all[1], all[2] + all[3]].every((v) => Math.abs(v / 2 - Math.round(v / 2)) < 1e-6);
  // Where every pixel would fall on a corner of the noise, whose value there is
  // always 0, the noise is drawn a little finer.
  if (onCorners([cos / long, sin / long, -sin / wide, cos / wide])) { long /= 1.0323; wide /= 1.0323; }
  const c = cos / long, d = sin / long, e = -sin / wide, f = cos / wide;
  if (kind === 'ridge') return (x, y) => clamp01(Math.abs(evenly(even, cloud(x * c + y * d, x * e + y * f, s, octaves, gain)) * 2 - 1));
  return (x, y) => evenly(even, cloud(x * c + y * d, x * e + y * f, s, octaves, gain));
}

// The marks a brush leaves, as tables: `e` how far inside its frayed outline a
// place is and `g` the streaks of its hairs, over -PRINT..PRINT both ways.
const PRINT = 1.2, PRINT_L = 96, PRINT_W = 48;
function brushPrints(s, wide, long, rough) {
  const even = evenOf(2, 0.6), hairs = Math.min(14, Math.max(2.5, wide * 0.45)), across = Math.min(9, Math.max(1.6, wide * 0.22));
  return Array.from({ length: 12 }, (_, q) => {
    const e = new Float32Array(PRINT_L * PRINT_W), g = new Float32Array(PRINT_L * PRINT_W), o = q * 37.7;
    for (let j = 0, i = 0; j < PRINT_W; j++) for (let k = 0; k < PRINT_L; k++, i++) {
      const p = ((k + 0.5) / PRINT_L * 2 - 1) * PRINT, z = ((j + 0.5) / PRINT_W * 2 - 1) * PRINT;
      e[i] = 1 - (Math.abs(p) ** 3 + Math.abs(z) ** 2.6) + (rough > 0 ? rough * 1.4 * (evenly(even, cloud(p * long * across + o, z * across - o, s + 9, 2, 0.6)) - 0.5) : 0);
      g[i] = evenly(even, cloud(p * 1.6 + o, z * hairs + o, s, 2, 0.6));
    }
    return { e, g };
  });
}

// What a textured brush tip leaves in one press, as tables over -1..1 both
// ways: `e` how far inside its frayed outline a place is, as a share of its
// radius, and `g` the grain that opens first where the paint runs dry.
const TIPS = ['sponge', 'chalk', 'bristle', 'leaf', 'spray'], TIP_N = 64, TIP_MANY = 24;
function tipPrints(R, s, tip) {
  const own = typeof tip === 'function', even = evenOf(2, 0.6), fray = { sponge: 0.16, chalk: 0.4, bristle: 0.05, leaf: 0.05, spray: 0.02 }[tip] || 0;
  return Array.from({ length: TIP_MANY }, (_, q) => {
    const id = `tip ${q}`, r = (p, i, a, b) => a + (b - a) * R(id, p, i), o = q * 53.7, many = (a, b) => Math.round(r('many', 0, a, b));
    const round = (n, make) => Array.from({ length: n }, (_, i) => { const [x, y, z] = make(i); return (u, v) => z - Math.hypot(u - x, v - y); });
    const parts = own ? [(u, v) => tip(u, v, q)]
      : tip === 'chalk' ? round(1, () => [0, 0, 0.78])
      : tip === 'bristle' ? round(many(11, 18), (i) => { const t = r('t', i, 0, 6.283), d = Math.sqrt(R(id, 'd', i)); return [0.86 * d * Math.cos(t), 0.4 * d * Math.sin(t), r('z', i, 0.05, 0.14)]; })
      : tip === 'spray' ? round(many(20, 44), (i) => { const t = r('t', i, 0, 6.283), d = 0.92 * R(id, 'd', i) ** 0.7; return [d * Math.cos(t), d * Math.sin(t), 0.02 + 0.1 * R(id, 'z', i) ** 3]; })
      : tip === 'leaf' ? Array.from({ length: many(3, 6) }, (_, i) => { const a = r('t', i, 0, 6.283), c = Math.cos(a), n = Math.sin(a), long = r('long', i, 0.34, 0.5), wide = long * r('wide', i, 0.3, 0.5); return (u, v) => { const p = (u * c + v * n - 0.42) / long, z = Math.abs(-u * n + v * c) / wide; return (1 - p * p - z) * wide; }; })
      : round(many(8, 16), (i) => { const t = r('t', i, 0, 6.283), d = 0.62 * Math.sqrt(R(id, 'd', i)); return [d * Math.cos(t), d * Math.sin(t) * r('flat', 0, 0.65, 1), r('z', i, 0.15, 0.36)]; });
    const e = new Float32Array(TIP_N * TIP_N), g = new Float32Array(TIP_N * TIP_N);
    for (let j = 0, i = 0; j < TIP_N; j++) for (let k = 0; k < TIP_N; k++, i++) {
      const u = ((k + 0.5) / TIP_N) * 2 - 1, v = ((j + 0.5) / TIP_N) * 2 - 1;
      let f = -1; for (const part of parts) f = Math.max(f, part(u, v));
      e[i] = f + (fray ? fray * (evenly(even, cloud(u * 4.5 + o, v * 4.5 - o, s + 3, 2, 0.6)) - 0.5) : 0);
      g[i] = evenly(even, cloud(u * 7 + o, v * 7 + o, s, 2, 0.6));
    }
    return { e, g };
  });
}

// ---- regions ----------------------------------------------------------------

// How much of each pixel of box [x0, y0, x1, y1] the rings cover, 0..1: five
// scan lines a pixel, exact across. Overlaps join and a ring wound the other
// way inside another cuts a hole (non-zero winding), unless `evenodd`.
function coverage(rings, [x0, y0, x1, y1], evenodd = false) {
  const w = x1 - x0, h = y1 - y0, out = new Float32Array(w * h), SUB = 5, edges = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (a[1] === b[1]) continue;
      const up = a[1] < b[1], p = up ? a : b, q = up ? b : a;
      edges.push({ y0: p[1], y1: q[1], x: p[0], k: (q[0] - p[0]) / (q[1] - p[1]), dir: up ? 1 : -1 });
    }
  }
  edges.sort((a, b) => a.y0 - b.y0);
  let next = 0, live = [];
  const hits = [];
  for (let y = 0; y < h; y++) {
    for (let s = 0; s < SUB; s++) {
      const yc = y0 + y + (s + 0.5) / SUB;
      while (next < edges.length && edges[next].y0 <= yc) live.push(edges[next++]);
      if (!live.length) continue;
      live = live.filter((e) => e.y1 > yc);
      hits.length = 0;
      for (const e of live) hits.push([e.x + (yc - e.y0) * e.k - x0, e.dir]);
      hits.sort((a, b) => a[0] - b[0]);
      let wind = 0;
      for (let i = 0; i + 1 < hits.length; i++) {
        wind += evenodd ? 1 : hits[i][1];
        if (evenodd ? !(wind & 1) : wind === 0) continue;
        const a = Math.max(0, hits[i][0]), b = Math.min(w, hits[i + 1][0]);
        if (b <= a) continue;
        const i0 = Math.floor(a), i1 = Math.min(w - 1, Math.floor(b)), row = y * w;
        if (i0 === i1) out[row + i0] += (b - a) / SUB;
        else {
          out[row + i0] += (i0 + 1 - a) / SUB;
          for (let x = i0 + 1; x < i1; x++) out[row + x] += 1 / SUB;
          out[row + i1] += (b - i1) / SUB;
        }
      }
    }
  }
  for (let i = 0; i < out.length; i++) if (out[i] > 1) out[i] = 1;
  return out;
}

const isPoint = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/**
 * A sheet of `w` x `h` pixels on `ground` (a colour, a gradient or a function
 * (x, y) => [r, g, b]), every random choice from `seed`. `px` holds display
 * values from 0 to 1, three a pixel.
 */
function sheet(w, h, { seed = 1, ground = '#ffffff' } = {}) {
  if (!(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w * h <= 2 ** 24)) throw bad('sheet', `w and h take whole numbers of pixels, at most 2^24 in all, got ${w} x ${h}`);
  const R = rng(seed), px = new Float32Array(w * h * 3);
  let marks = 0;
  const tips = new Map();

  const each = (fn) => { for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) fn(x + 0.5, y + 0.5, i); };
  { const c = paintOf('sheet', ground); each((x, y, i) => { const v = c(x, y); px[i * 3] = v[0]; px[i * 3 + 1] = v[1]; px[i * 3 + 2] = v[2]; }); }

  // An outline, several, 'all', a function (x, y) => 0..1 or a region, as a
  // region { x0, y0, w, h, a, d }: `a` how much of each pixel it covers, `d`
  // the distance to its edge, inside above 0. `pad` keeps room round it.
  function region(shape, { pad = 0, evenodd = false } = {}) {
    if (shape && shape.a && shape.sheet === px) {
      if (shape.pad >= pad || shape.whole) return shape;
      if (shape.rings) return region(shape.rings, { pad, evenodd: shape.evenodd });
      const grown = blank(shape.x0 - pad, shape.y0 - pad, shape.x0 + shape.w + pad, shape.y0 + shape.h + pad);
      for (let y = 0; y < grown.h; y++) for (let x = 0; x < grown.w; x++) grown.a[y * grown.w + x] = shape.at(x + grown.x0, y + grown.y0);
      grown.pad = pad;
      return grown;
    }
    if (shape === 'all' || shape == null) { const r = blank(0, 0, w, h); r.a.fill(1); r.whole = true; return r; }
    if (typeof shape === 'function') { const r = blank(0, 0, w, h); each((x, y, i) => { r.a[i] = clamp01(shape(x, y)); }); r.whole = true; return r; }
    const rings = isPoint(shape[0]) ? [shape] : shape;
    if (!Array.isArray(rings) || !rings.length || !rings.every((q) => Array.isArray(q) && q.length > 2 && q.every(isPoint))) throw bad('region', 'takes an outline [[x, y], ...], a list of them, a function (x, y) => 0..1, a region or \'all\'');
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of rings) for (const [x, y] of q) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const r = blank(Math.floor(x0) - pad - 1, Math.floor(y0) - pad - 1, Math.ceil(x1) + pad + 1, Math.ceil(y1) + pad + 1);
    if (r.w && r.h) r.a = coverage(rings, [r.x0, r.y0, r.x0 + r.w, r.y0 + r.h], evenodd);
    Object.assign(r, { rings, pad, evenodd, span: [x0, y0, x1, y1] });
    return r;
  }
  function blank(x0, y0, x1, y1) {
    // Kept a little past the sheet, so an edge off it does not count as near.
    const M = 64, a = Math.max(-M, Math.floor(x0)), b = Math.max(-M, Math.floor(y0)), c = Math.min(w + M, Math.ceil(x1)), e = Math.min(h + M, Math.ceil(y1));
    const rw = Math.max(0, c - a), rh = Math.max(0, e - b);
    const r = { sheet: px, x0: a, y0: b, w: rw, h: rh, a: new Float32Array(rw * rh), pad: 0, span: [a, b, c, e], dist: null };
    r.at = (x, y) => { const i = Math.floor(x) - r.x0, j = Math.floor(y) - r.y0; return i >= 0 && j >= 0 && i < r.w && j < r.h ? r.a[j * r.w + i] : 0; };
    return r;
  }
  // The distance of every pixel of a region to its edge, inside above 0.
  function depthOf(r) {
    if (!r.dist) {
      if (!r.w || !r.h) return (r.dist = new Float32Array(0));
      const d = distance({ w: r.w, h: r.h, data: r.a }, { signed: true }).data;
      const lim = Math.max(w, h);
      r.dist = Float32Array.from(d, (v, i) => { const inside = -v; return Math.abs(inside) < 1 ? r.a[i] - 0.5 + Math.trunc(inside) : inside > lim ? lim : inside < -lim ? -lim : inside; });
    }
    return r.dist;
  }
  // Regions made of any number of regions, pixel by pixel, the first with each of the others in turn.
  const joined = (fn) => (first, ...others) => others.reduce((A, b) => {
    const B = region(b), r = blank(Math.min(A.x0, B.x0), Math.min(A.y0, B.y0), Math.max(A.x0 + A.w, B.x0 + B.w), Math.max(A.y0 + A.h, B.y0 + B.h));
    for (let y = 0, i = 0; y < r.h; y++) for (let x = 0; x < r.w; x++, i++) r.a[i] = fn(A.at(x + r.x0, y + r.y0), B.at(x + r.x0, y + r.y0));
    return r;
  }, region(first));
  const union = joined((a, b) => a + b - a * b), cut = joined((a, b) => a * (1 - b)), meet = joined((a, b) => a * b);

  const MODES = {
    normal: null,
    multiply: (a, b) => a * b,
    screen: (a, b) => 1 - (1 - a) * (1 - b),
    overlay: (a, b) => (a < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b)),
    soft: (a, b) => (b < 0.5 ? a - (1 - 2 * b) * a * (1 - a) : a + (2 * b - 1) * ((a < 0.25 ? ((16 * a - 12) * a + 4) * a : Math.sqrt(a)) - a)),
    darken: Math.min,
    lighten: Math.max,
    // Light adds as light does.
    add: (a, b, k) => disp(lin(a) + lin(b) * k),
  };
  // Every mark lands here: colour [r, g, b] over pixel i at strength k.
  function put(i, c, k, mode) {
    const o = i * 3;
    if (!mode) { px[o] += (c[0] - px[o]) * k; px[o + 1] += (c[1] - px[o + 1]) * k; px[o + 2] += (c[2] - px[o + 2]) * k; return; }
    if (mode === MODES.add) { px[o] = mode(px[o], c[0], k); px[o + 1] = mode(px[o + 1], c[1], k); px[o + 2] = mode(px[o + 2], c[2], k); return; }
    for (let q = 0; q < 3; q++) px[o + q] += (clamp01(mode(px[o + q], c[q])) - px[o + q]) * k;
  }
  const modeOf = (who, m) => { if (m === undefined) return null; if (!Object.hasOwn(MODES, m)) throw bad(who, `mode takes ${Object.keys(MODES).join(', ')}, got ${JSON.stringify(m)}`); return MODES[m]; };
  const only = (who, o, keys) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw bad(who, `no option ${k}; it takes ${keys.join(', ')}`); };
  // `inside` and `outside` keep a mark in or out of other regions.
  function gate(inside, outside) {
    const A = inside == null ? null : region(inside), B = outside == null ? null : region(outside);
    if (!A && !B) return null;
    return (x, y) => (A ? A.at(x, y) : 1) * (B ? 1 - B.at(x, y) : 1);
  }
  const field = (v, name) => (typeof v === 'function' ? v : v && v.data ? (x, y) => v.data[Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))] : Number.isFinite(v) ? () => v : (() => { throw bad(name, 'takes a number, a map or a function (x, y)'); })());
  // Colour that wanders: { size, light, chroma, hue, name } in OKLCh steps.
  function mottled(who, paint, m) {
    if (!m) return paint;
    only(who + ' mottle', m, ['size', 'light', 'chroma', 'hue', 'name', 'octaves', 'hard']);
    const { size = 40, light = 0, chroma = 0, hue = 0, name = 'mottle', octaves = 3, hard = 0 } = m;
    const f = [light, chroma, hue].map((v, i) => (v ? toothAt(R, toothSpec(who, { size, octaves, name: name + i })) : null));
    const cut2 = (v) => (hard ? clamp01((v - 0.5) / Math.max(0.02, 1 - hard) + 0.5) : v) * 2 - 1;
    let last = null, L = 0, C = 0, H = 0;
    return (x, y) => {
      const c = paint(x, y);
      if (c !== last) { const q = toLab(c); L = q[0]; C = Math.hypot(q[1], q[2]); H = Math.atan2(q[2], q[1]); last = c; }
      const l = L + (f[0] ? light * cut2(f[0](x, y)) : 0), k = Math.max(0, C * (1 + (f[1] ? chroma * cut2(f[1](x, y)) : 0))), a = H + (f[2] ? hue * cut2(f[2](x, y)) : 0);
      return fromLab([l, k * Math.cos(a), k * Math.sin(a)]);
    };
  }

  const LAY = ['edge', 'tooth', 'hard', 'cover', 'alpha', 'mode', 'inside', 'outside', 'mottle', 'shift'];
  /**
   * Paint `shape` in `colour`. `edge` is how many pixels the paint takes to thin
   * out across the outline (0 is a clean edge), or (x, y) => pixels, up to 60,
   * for one that is clean here and broken there; `cover`, 0 to 1 or (x, y) =>
   * 0..1, how much of the area it reaches; `tooth` the surface that breaks thin
   * paint into patches: without one it thins as an airbrush does, with one it
   * lands on the share of the tooth that `cover` and `edge` leave, the patches
   * soft at `hard` 0 and cut out at 1. `shift` moves the outline out, in pixels.
   */
  function lay(shape, colour, opt = {}) {
    only('lay', opt, LAY);
    const { edge = 0, tooth = null, hard = 0.8, cover = 1, alpha = 1, shift = 0 } = opt;
    const uneven = typeof edge === 'function', most = uneven ? 60 : edge;
    if (!Number.isFinite(most)) throw bad('lay', 'edge takes a number of pixels or a function (x, y) => pixels');
    const mode = modeOf('lay', opt.mode), r = region(shape, { pad: Math.ceil(Math.abs(most) / 2 + Math.max(0, shift) + 1) });
    const paint = mottled('lay', paintOf('lay', colour), opt.mottle), pass = gate(opt.inside, opt.outside);
    const T = tooth == null ? null : toothAt(R, toothSpec('lay', tooth)), c = field(cover, 'lay cover'), k = field(alpha, 'lay alpha');
    const d = most > 0 || shift ? depthOf(r) : null, soften = (1 - clamp01(hard)) * 0.5 + 0.02;
    for (let y = Math.max(0, -r.y0); y < r.h && y + r.y0 < h; y++) {
      for (let x = Math.max(0, -r.x0); x < r.w && x + r.x0 < w; x++) {
        const i = y * r.w + x, X = x + r.x0, Y = y + r.y0;
        let v = d ? clamp01((d[i] + shift) / Math.max(1, uneven ? Math.min(60, edge(X + 0.5, Y + 0.5)) : edge) + 0.5) : r.a[i];
        if (v <= 0) continue;
        if (pass) { const g = pass(X, Y); if (g <= 0) continue; v *= g; }
        const cv = c(X + 0.5, Y + 0.5);
        if (cv <= 0) continue;
        let a;
        // A pixel half covered: as many of them by the tooth as each by its strength, so half in all.
        if (T) { const q = d ? 1 : Math.sqrt(r.a[i]); a = smooth((((v / q) * cv) * (1 + 2 * soften) - soften - T(X + 0.5, Y + 0.5)) / (2 * soften) + 0.5) * q; }
        else a = v * cv;
        a *= k(X + 0.5, Y + 0.5);
        if (a > 0) put(Y * w + X, paint(X + 0.5, Y + 0.5), a > 1 ? 1 : a, mode);
      }
    }
    return r;
  }

  const STROKE = ['taper', 'press', 'tooth', 'hard', 'dry', 'edge', 'alpha', 'mode', 'inside', 'outside', 'mottle', 'name'];
  /**
   * One stroke `width` wide along the line `pts`. `taper` is the share of it
   * that narrows at each end (a number or [start, end]) and `press(u)` scales
   * the width along it. With a `tooth` it is a dry brush: the tooth runs along
   * the stroke, `size` across it and `stretch` times as long, and `dry`, 0 to 1,
   * how much of the paint has run out by its end, or [start, end]. `edge` softens
   * its sides; `alpha` is a number or (u) => 0..1 along it.
   */
  function stroke(pts, width, colour, opt = {}) {
    only('stroke', opt, STROKE);
    if (!Array.isArray(pts) || pts.length < 2 || !pts.every(isPoint)) throw bad('stroke', 'takes a line of two points or more');
    const { taper = 0, press = null, tooth = null, hard = 0.7, dry = 0, edge = 1.2, alpha = 1 } = opt;
    const [t0, t1] = Array.isArray(taper) ? taper : [taper, taper], [d0, d1] = Array.isArray(dry) ? dry : [0, dry], thin = typeof alpha === 'function' ? alpha : () => alpha;
    const mode = modeOf('stroke', opt.mode), paint = mottled('stroke', paintOf('stroke', colour), opt.mottle), pass = gate(opt.inside, opt.outside);
    const line = resample(pts, Math.max(1.5, Math.min(6, width / 3))), n = line.length;
    if (n < 2) return;
    const at = [0];
    for (let i = 1; i < n; i++) at.push(at[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const total = at[n - 1], half = (u) => (width / 2) * (t0 > 0 && u < t0 ? Math.sqrt(clamp01(u / t0)) : 1) * (t1 > 0 && u > 1 - t1 ? Math.sqrt(clamp01((1 - u) / t1)) : 1) * (press ? press(u) : 1);
    let most = press ? 1.6 : 1;
    if (press) for (let i = 0, many = Math.min(4096, Math.ceil(total) + 1); i <= many; i++) { const p = press(i / many); if (p > most) most = p; }
    const reach = width / 2 * most + edge + 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of line) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    x0 = Math.max(0, Math.floor(x0 - reach)); y0 = Math.max(0, Math.floor(y0 - reach)); x1 = Math.min(w, Math.ceil(x1 + reach)); y1 = Math.min(h, Math.ceil(y1 + reach));
    const bw = x1 - x0, bh = y1 - y0;
    if (bw <= 0 || bh <= 0) return;
    const best = new Float32Array(bw * bh).fill(Infinity), along = new Float32Array(bw * bh), side = new Float32Array(bw * bh);
    for (let i = 1; i < n; i++) {
      const [ax, ay] = line[i - 1], [bx, by] = line[i], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9, l = Math.sqrt(l2);
      const u0 = Math.max(x0, Math.floor(Math.min(ax, bx) - reach)), u1 = Math.min(x1, Math.ceil(Math.max(ax, bx) + reach)), v0 = Math.max(y0, Math.floor(Math.min(ay, by) - reach)), v1 = Math.min(y1, Math.ceil(Math.max(ay, by) + reach));
      for (let y = v0; y < v1; y++) for (let x = u0; x < u1; x++) {
        const qx = x + 0.5 - ax, qy = y + 0.5 - ay, t = clamp01((qx * dx + qy * dy) / l2), ex = qx - dx * t, ey = qy - dy * t, r2 = ex * ex + ey * ey, j = (y - y0) * bw + x - x0;
        if (r2 < best[j]) { best[j] = r2; along[j] = at[i - 1] + l * t; side[j] = (qx * dy - qy * dx) / l; }
      }
    }
    const name = opt.name ?? 'stroke ' + marks++, spec = tooth == null ? null : { ...toothSpec('stroke', tooth), name };
    const T = spec ? toothAt(R, { ...spec, angle: 0 }) : null, soften = (1 - clamp01(hard)) * 0.5 + 0.02, e = Math.max(0.8, edge);
    for (let y = y0, j = 0; y < y1; y++) for (let x = x0; x < x1; x++, j++) {
      if (best[j] === Infinity) continue;
      const u = along[j] / total, v = clamp01((half(u) - Math.sqrt(best[j])) / e + 0.5);
      if (v <= 0) continue;
      let a = v;
      if (T) a = smooth(((v * (1 - (d0 + (d1 - d0) * u))) * (1 + 2 * soften) - soften - T(along[j], side[j])) / (2 * soften) + 0.5) * Math.min(1, v * 2);
      if (pass) a *= pass(x, y);
      if (a > 0) put(y * w + x, paint(x + 0.5, y + 0.5), a * thin(u), mode);
    }
  }

  const HAIRS = ['width', 'alpha', 'mode', 'inside', 'outside', 'taper', 'edge'];
  /**
   * Many fine lines at once, each `{ pts, width, colour }` or only its points,
   * narrowing to a tip: hair, grass, scratches. `colour` serves those without
   * one, and `taper` is [start, end], the share of the width left at each end.
   */
  function hairs(list, colour, opt = {}) {
    only('hairs', opt, HAIRS);
    const { width = 2, alpha = 1, edge = 1 } = opt, taper = pair('hairs', 'taper', opt.taper ?? [1, 0.1]), mode = modeOf('hairs', opt.mode), pass = gate(opt.inside, opt.outside);
    const common = colour == null ? null : paintOf('hairs', colour);
    for (const hair of list) {
      const pts = Array.isArray(hair) ? hair : hair.pts, wide = (Array.isArray(hair) ? null : hair.width) ?? width, k = ((Array.isArray(hair) ? null : hair.alpha) ?? 1) * alpha;
      const paint = !Array.isArray(hair) && hair.colour != null ? paintOf('hairs', hair.colour) : common;
      if (!paint) throw bad('hairs', 'needs a colour, or one on each line');
      const n = pts.length - 1, seen = new Map();
      for (let i = 0; i < n; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
        const wa = wide / 2 * (taper[0] + (taper[1] - taper[0]) * (i / n)), wb = wide / 2 * (taper[0] + (taper[1] - taper[0]) * ((i + 1) / n)), reach = Math.max(wa, wb) + edge;
        for (let y = Math.max(0, Math.floor(Math.min(ay, by) - reach)); y < Math.min(h, Math.ceil(Math.max(ay, by) + reach)); y++) for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - reach)); x < Math.min(w, Math.ceil(Math.max(ax, bx) + reach)); x++) {
          const qx = x + 0.5 - ax, qy = y + 0.5 - ay, t = clamp01((qx * dx + qy * dy) / l2), r = Math.hypot(qx - dx * t, qy - dy * t), v = clamp01((wa + (wb - wa) * t - r) / edge + 0.5);
          if (v <= 0) continue;
          const j = y * w + x, was = seen.get(j) || 0;
          if (v > was) seen.set(j, v);
        }
      }
      for (const [j, v] of seen) { const x = j % w, y = (j / w) | 0, a = v * k * (pass ? pass(x, y) : 1); if (a > 0) put(j, paint(x + 0.5, y + 0.5), a, mode); }
    }
  }

  // The most specks or strokes one mark may lay.
  const MOST = 4e7;
  const SPECKS = ['per', 'size', 'stretch', 'angle', 'turn', 'cluster', 'alpha', 'mode', 'inside', 'outside', 'cover', 'hard', 'name'];
  /**
   * Scattered specks: `per` of them in each 100 x 100 pixels of `shape`, `size`
   * [least, most] pixels across and `stretch` times as long at `angle` (each
   * turned by up to `turn`), in any of `colours`. `cluster` { size, amount }
   * gathers them into drifts, and `cover` (x, y) => 0..1 thins them.
   */
  function specks(shape, colours, opt = {}) {
    only('specks', opt, SPECKS);
    const { per = 10, stretch = 1, angle = 0, turn = 0, cluster = null, alpha = 1, cover = 1, hard = 0.8, name = 'specks ' + marks++ } = opt, size = pair('specks', 'size', opt.size ?? [1, 3]);
    const r = region(shape), list = (Array.isArray(colours) && !Number.isFinite(colours[0]) ? colours : [colours]).map((c) => paintOf('specks', c));
    const mode = modeOf('specks', opt.mode), pass = gate(opt.inside, opt.outside), n = Math.round((r.w * r.h * per) / 1e4), c = field(cover, 'specks cover');
    if (!(per >= 0 && n <= MOST)) throw bad('specks', `per takes 0 or more, and at most ${MOST} specks in all, got ${per}`);
    const C = cluster ? toothAt(R, toothSpec('specks', { size: cluster.size ?? 60, octaves: 2, name: name + ' cluster' })) : null, amount = cluster ? cluster.amount ?? 0.7 : 0;
    for (let i = 0; i < n; i++) {
      const x = r.x0 + R(name, 'x', i) * r.w, y = r.y0 + R(name, 'y', i) * r.h, xi = Math.floor(x), yi = Math.floor(y);
      let keep = r.at(xi, yi) * c(x, y) * (pass && pass(xi, yi) <= 0 ? 0 : 1);
      if (C) keep *= 1 - amount + amount * smooth((C(x, y) - 0.35) * 2.2);
      if (R(name, 'keep', i) >= keep) continue;
      const q = R(name, 'size', i), s = (size[0] + (size[1] - size[0]) * q * q) / 2, long = s * (1 + (stretch - 1) * R(name, 'long', i)), a = angle + turn * (R(name, 'turn', i) * 2 - 1);
      const ca = Math.cos(a), sa = Math.sin(a), paint = list[Math.floor(R(name, 'colour', i) * list.length)], reach = Math.max(s, long) + 1, e = 0.6 + (1 - hard) * s;
      for (let v = Math.max(0, Math.floor(y - reach)); v <= Math.min(h - 1, Math.ceil(y + reach)); v++) for (let u = Math.max(0, Math.floor(x - reach)); u <= Math.min(w - 1, Math.ceil(x + reach)); u++) {
        const dx = u + 0.5 - x, dy = v + 0.5 - y, p = (dx * ca + dy * sa) / Math.max(0.3, long), o = (-dx * sa + dy * ca) / Math.max(0.3, s), k = clamp01((1 - Math.hypot(p, o)) * s / e + 0.5) * Math.min(1, s * 1.6) * (pass ? pass(u, v) : 1);
        if (k > 0) put(v * w + u, paint(u, v), k * alpha, mode);
      }
    }
  }

  // The colour of one whole dab or press, moved by up to `jitter` { light, chroma, hue }.
  function jittered(col, jitter, name, q) {
    if (!(jitter.light || jitter.chroma || jitter.hue)) return col;
    const L = toLab(col), C = Math.hypot(L[1], L[2]) * (1 + (jitter.chroma || 0) * (R(name, 'chroma', q) * 2 - 1)), H = Math.atan2(L[2], L[1]) + (jitter.hue || 0) * (R(name, 'hue', q) * 2 - 1);
    return fromLab([L[0] + (jitter.light || 0) * (R(name, 'light', q) * 2 - 1), C * Math.cos(H), C * Math.sin(H)]);
  }

  const DABS = ['gap', 'size', 'long', 'flow', 'turn', 'bend', 'bristle', 'rough', 'hard', 'cover', 'alpha', 'mode', 'jitter', 'inside', 'outside', 'name', 'keep'];
  /**
   * Fill `shape` with overlapping dabs of a brush, `gap` pixels apart: `size`
   * [least, most] pixels wide and `long` times as long, laid along `flow` (an
   * angle or (x, y) => angle, each turned by up to `turn`), bending by `bend`.
   * `bristle`, 0 to 1, streaks them along their length, `rough` frays their
   * edge, `jitter` { light, chroma, hue } moves the colour of each whole dab.
   * `keep` (x, y) => 0..1 is the chance that a dab is laid there at all.
   */
  function dabs(shape, colour, opt = {}) {
    only('dabs', opt, DABS);
    const size = pair('dabs', 'size', opt.size ?? [10, 22]), { gap = 10, long = 2.4, flow = 0, turn = 0.3, bend = 0, bristle = 0.4, rough = 0.35, hard = 0.75, cover = 1, alpha = 1, jitter = {}, name = 'dabs ' + marks++, keep = 1 } = opt;
    if (!(gap >= 1)) throw bad('dabs', 'gap takes 1 or more pixels');
    const r = region(shape), paint = paintOf('dabs', colour), mode = modeOf('dabs', opt.mode), pass = gate(opt.inside, opt.outside), F = field(flow, 'dabs flow'), c = field(cover, 'dabs cover'), K = field(keep, 'dabs keep'), A = field(alpha, 'dabs alpha');
    const cols = Math.ceil(r.w / gap), rows = Math.ceil(r.h / gap), order = Array.from({ length: cols * rows }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(R(name, 'order', i) * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const s = Math.floor(R(name, 'grain') * 4294967296) | 0, soften = (1 - clamp01(hard)) * 0.5 + 0.03, prints = brushPrints(s, (size[0] + size[1]) / 4, long, rough);
    for (const q of order) {
      const x = r.x0 + ((q % cols) + R(name, 'x', q)) * gap, y = r.y0 + (((q / cols) | 0) + R(name, 'y', q)) * gap, xi = Math.floor(x), yi = Math.floor(y);
      if (r.at(xi, yi) < 0.5 || (pass && pass(xi, yi) < 0.5) || R(name, 'keep', q) >= K(x, y)) continue;
      const wide = (size[0] + (size[1] - size[0]) * R(name, 'size', q)) / 2, half = wide * long * (0.75 + 0.5 * R(name, 'long', q)), a = F(x, y) + turn * (R(name, 'turn', q) * 2 - 1), ca = Math.cos(a), sa = Math.sin(a), curl = bend * (R(name, 'bend', q) * 2 - 1);
      const col = jittered(paint(x, y), jitter, name, q), reach = Math.hypot(half, wide) + 1, cv = c(x, y), al = A(x, y), print = prints[Math.floor(R(name, 'print', q) * prints.length)], edge = Math.min(wide, 6);
      for (let v = Math.max(0, Math.floor(y - reach)); v <= Math.min(h - 1, Math.ceil(y + reach)); v++) for (let u = Math.max(0, Math.floor(x - reach)); u <= Math.min(w - 1, Math.ceil(x + reach)); u++) {
        const dx = u + 0.5 - x, dy = v + 0.5 - y, p = (dx * ca + dy * sa) / half, z = (-dx * sa + dy * ca) / wide + curl * (p * p - 0.5);
        if (p <= -PRINT || p >= PRINT || z <= -PRINT || z >= PRINT) continue;
        const o = (((z + PRINT) * (PRINT_W / 2 / PRINT)) | 0) * PRINT_L + (((p + PRINT) * (PRINT_L / 2 / PRINT)) | 0);
        let k = print.e[o] * edge + 0.5;
        if (k <= 0) continue;
        if (k > 1) k = 1;
        if (bristle > 0 || cv < 1) k *= smooth(((cv * (1 - bristle * 0.55 * (0.5 + 0.5 * p))) * (1 + 2 * soften) - soften - print.g[o]) / (2 * soften) + 0.5);
        if (pass) k *= pass(u, v);
        if (k > 0) put(v * w + u, col, k * al, mode);
      }
    }
  }

  const STAMP = ['size', 'gap', 'edge', 'uneven', 'dry', 'tip', 'angle', 'turn', 'hard', 'solid', 'cover', 'alpha', 'mode', 'jitter', 'inside', 'outside', 'name'];
  /**
   * Fill `shape` by pressing a textured `tip` again and again: 'sponge',
   * 'chalk', 'bristle', 'leaf', 'spray' or your own (x, y, k) => above 0 inside,
   * over -1..1. Each press is one colour, so tones change by clumps and never
   * run into each other. `size` [least, most] is how wide a press is and `gap`
   * how far apart they fall, as a share of it. Presses grow sparse over the
   * `edge` pixels across the outline, which `uneven` (0 to 1) lets wander, and
   * full of holes there by `dry`; well inside the paint has closed, unless
   * `solid` is false. `cover` (x, y) => 0..1 is the chance of a press.
   */
  function stamp(shape, colour, opt = {}) {
    only('stamp', opt, STAMP);
    const size = pair('stamp', 'size', opt.size ?? [14, 26]), { gap = 0.32, edge = 18, uneven = 0.4, dry = 0.5, tip = 'sponge', angle = 0, turn = Math.PI, hard = 0.9, solid = true, cover = 1, alpha = 1, jitter = {}, name = 'stamp ' + marks++ } = opt;
    if (typeof tip !== 'function' && !TIPS.includes(tip)) throw bad('stamp', `tip takes ${TIPS.join(', ')} or a function (x, y, k), got ${JSON.stringify(tip)}`);
    if (!(size[0] > 0 && size[1] >= size[0]) || !(gap > 0)) throw bad('stamp', 'size takes pixels above 0, the least first, and gap a share above 0');
    const r = region(shape, { pad: Math.ceil(edge / 2 + size[1] / 2) + 2 }), d = depthOf(r), paint = paintOf('stamp', colour), mode = modeOf('stamp', opt.mode), pass = gate(opt.inside, opt.outside), c = field(cover, 'stamp cover'), A = field(alpha, 'stamp alpha'), F = field(angle, 'stamp angle');
    const mean = (size[0] + size[1]) / 2, step = Math.max(1.5, mean * gap), U = uneven > 0 ? toothAt(R, toothSpec('stamp', { size: mean * 2.5, octaves: 3, name: name + ' edge' })) : null;
    // How far inside a place is: 0 past the edge, 1 where the paint has closed.
    const deep = (x, y) => { const i = (x | 0) - r.x0, j = (y | 0) - r.y0; return i < 0 || j < 0 || i >= r.w || j >= r.h ? 0 : clamp01(d[j * r.w + i] / Math.max(1, edge) + 0.5 + (U ? uneven * (U(x, y) - 0.5) : 0)); };
    if (solid && cover === 1) for (let y = Math.max(0, r.y0); y < Math.min(h, r.y0 + r.h); y++) for (let x = Math.max(0, r.x0); x < Math.min(w, r.x0 + r.w); x++) {
      const k = clamp01((deep(x, y) - 0.86) / 0.14) * (pass ? pass(x, y) : 1);
      if (k > 0) put(y * w + x, paint(x + 0.5, y + 0.5), k * A(x, y), mode);
    }
    const cols = Math.ceil(r.w / step), rows = Math.ceil(r.h / step), order = new Uint32Array(cols * rows).map((_, i) => i), prints = tips.get(tip) || tipPrints(R, Math.floor(R('tips', 'grain') * 4294967296) | 0, tip); tips.set(tip, prints);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(R(name, 'order', i) * (i + 1)), t = order[i]; order[i] = order[j]; order[j] = t; }
    for (const q of order) {
      const x = r.x0 + ((q % cols) + R(name, 'x', q)) * step, y = r.y0 + (((q / cols) | 0) + R(name, 'y', q)) * step;
      if (x < -size[1] || y < -size[1] || x > w + size[1] || y > h + size[1]) continue;
      const v = deep(x, y); if (R(name, 'press', q) >= v * 1.2 * c(x, y)) continue;
      const rad = (size[0] + (size[1] - size[0]) * R(name, 'size', q)) / 2, a = F(x, y) + turn * (R(name, 'turn', q) * 2 - 1), ca = Math.cos(a), sa = Math.sin(a), flip = R(name, 'flip', q) < 0.5 ? -1 : 1, col = jittered(paint(x, y), jitter, name, q), al = A(x, y), open = dry * (1 - 0.8 * v), print = prints[Math.floor(R(name, 'tip', q) * TIP_MANY)], soft = 0.9 + (1 - clamp01(hard)) * rad, reach = rad * (Math.abs(ca) + Math.abs(sa));
      for (let j = Math.max(0, Math.floor(y - reach)); j < Math.min(h, Math.ceil(y + reach)); j++) for (let i = Math.max(0, Math.floor(x - reach)); i < Math.min(w, Math.ceil(x + reach)); i++) {
        const dx = (i + 0.5 - x) / rad, dy = (j + 0.5 - y) / rad, u = dx * ca + dy * sa, z = (-dx * sa + dy * ca) * flip;
        if (u <= -1 || u >= 1 || z <= -1 || z >= 1) continue;
        const o = (((z + 1) * TIP_N / 2) | 0) * TIP_N + (((u + 1) * TIP_N / 2) | 0), e = print.e[o];
        let k = clamp01(e * rad / soft + 0.5); if (k <= 0) continue;
        // It opens most at the rim of the press, where it touches least.
        if (open > 0) k *= clamp01((print.g[o] - open * (0.35 + 0.95 * (1 - clamp01(e * 3.5)))) * 8 + 0.5);
        if (pass) k *= pass(i, j);
        if (k > 0) put(j * w + i, col, k * al, mode);
      }
    }
  }

  const WASH = ['density', 'rim', 'pool', 'grain', 'bleed', 'tooth', 'inside', 'outside', 'cover', 'name'];
  /**
   * Transparent wet colour over what is there: it stains, so two washes darken.
   * `density` is how much of it there is, `rim` { width, amount } the dark line
   * where it dried, `pool` { size, amount } how unevenly it settled, `grain` how
   * much it gathers in the `tooth` of the paper, `bleed` pixels it creeps out.
   */
  function wash(shape, colour, opt = {}) {
    only('wash', opt, WASH);
    const { density = 1, rim: dry = {}, pool = {}, grain = 0.15, bleed = 0, tooth: paper = 3, cover = 1, name = marks++ } = opt, { width = 5, amount = 0.5 } = dry, { size = 90, amount: uneven = 0.35 } = pool;
    const r = region(shape, { pad: Math.ceil(bleed * 1.5 + 2) }), d = depthOf(r), paint = paintOf('wash', colour), pass = gate(opt.inside, opt.outside), c = field(cover, 'wash cover'), T = toothAt(R, toothSpec('wash', paper)), P = toothAt(R, toothSpec('wash', { size, octaves: 4, name: 'pool ' + name })), E = toothAt(R, toothSpec('wash', { size: Math.max(10, bleed * 3), octaves: 3, gain: 0.45, name: 'creep' }));
    for (let y = Math.max(0, -r.y0); y < r.h && y + r.y0 < h; y++) for (let x = Math.max(0, -r.x0); x < r.w && x + r.x0 < w; x++) {
      const i = y * r.w + x, X = x + r.x0, Y = y + r.y0, e = d[i] + (bleed ? bleed * (E(X, Y) * 1.6 - 0.8) : 0), a = clamp01(e + 0.5);
      if (a <= 0) continue;
      const k = a * density * c(X, Y) * (pass ? pass(X, Y) : 1) * (1 + amount * Math.exp(-Math.max(0, e) / width)) * (1 + uneven * (P(X, Y) * 2 - 1)) * (1 + grain * (1 - 2 * T(X, Y)));
      if (k <= 0) continue;
      const v = paint(X, Y), o = (Y * w + X) * 3;
      for (let q = 0; q < 3; q++) px[o + q] = disp(lin(px[o + q]) * Math.max(1e-3, lin(v[q])) ** k);
    }
  }

  const HATCH = ['gap', 'angle', 'length', 'width', 'cover', 'wobble', 'cross', 'alpha', 'mode', 'inside', 'outside', 'taper', 'name'];
  /**
   * Tone made of lines: strokes `gap` pixels apart along `angle` (a number or
   * (x, y) => angle), each `length` [least, most] long and `width` wide, laid
   * where `cover` (x, y) => 0..1 asks for tone; `cross` lays a second set at
   * that angle to the first where the tone passes one half.
   */
  function hatch(shape, colour, opt = {}) {
    only('hatch', opt, HATCH);
    const length = pair('hatch', 'length', opt.length ?? [20, 60]), { gap = 6, angle = -0.8, width = 1.6, cover = 1, wobble = 0.12, cross = null, alpha = 1, taper = [0.5, 0.3], name = 'hatch ' + marks++ } = opt, r = region(shape), A = field(angle, 'hatch angle'), c = field(cover, 'hatch cover'), long = (length[0] + length[1]) / 2, cols = Math.ceil((1.8 * r.w * r.h) / (gap * long));
    if (!(gap > 0 && gap < Infinity && length[0] >= 0 && length[1] >= 0 && long > 0 && cols <= MOST)) throw bad('hatch', `gap and length take pixels above 0, and at most ${MOST} strokes in all`);
    const set = (turn, floor, tag) => {
      const list = [];
      for (let i = 0; i < cols; i++) {
        let x = r.x0 + R(name, tag + 'x', i) * r.w, y = r.y0 + R(name, tag + 'y', i) * r.h;
        // Onto the nearest line of the set, so strokes run side by side.
        const a0 = A(x, y) + turn, nx = -Math.sin(a0), ny = Math.cos(a0), off = x * nx + y * ny, to = (Math.round(off / gap) + 0.25 * (R(name, tag + 'off', i) - 0.5)) * gap - off; x += nx * to; y += ny * to;
        if (r.at(x | 0, y | 0) < 0.5 || (c(x, y) - floor) / (1 - floor) <= R(name, tag + 'tone', i) * 0.9) continue;
        const l = (length[0] + (length[1] - length[0]) * R(name, tag + 'long', i)) / 2, half = (dir) => { const pts = []; let u = x, v = y; for (let k = 0; k < 4; k++) { const a = A(u, v) + turn + wobble * (R(name, tag + 'bend', i) - 0.5); u += (Math.cos(a) * l * dir) / 4; v += (Math.sin(a) * l * dir) / 4; if (r.at(u | 0, v | 0) < 0.5) break; pts.push([u, v]); } return pts; };
        const pts = [...half(-1).reverse(), [x, y], ...half(1)];
        if (pts.length > 1) list.push({ pts, width: width * (0.7 + 0.6 * R(name, tag + 'wide', i)) });
      }
      hairs(list, colour, { alpha, taper, mode: opt.mode, inside: opt.inside, outside: opt.outside });
    };
    set(0, 0, 'a'); if (cross != null) set(cross, 0.5, 'b');
  }

  const DOTS = ['gap', 'angle', 'cover', 'most', 'soft', 'alpha', 'mode', 'inside', 'outside', 'jitter', 'name'];
  /** Tone made of a screen of dots `gap` pixels apart at `angle`, each as large as `cover` asks there (`most` the share of the gap a full one takes); `jitter` strays them, as stippling does. */
  function dots(shape, colour, opt = {}) {
    only('dots', opt, DOTS);
    const { gap = 8, angle = 0.4, cover = 0.5, most = 1.2, soft = 0.8, alpha = 1, jitter = 0 } = opt, r = region(shape), c = field(cover, 'dots cover'), paint = paintOf('dots', colour), mode = modeOf('dots', opt.mode), pass = gate(opt.inside, opt.outside), ca = Math.cos(angle), sa = Math.sin(angle), s = Math.floor((opt.name === undefined ? R('dots', 'seed', marks++) : R(opt.name, 'dots')) * 4294967296) | 0;
    for (let y = Math.max(0, r.y0); y < Math.min(h, r.y0 + r.h); y++) for (let x = Math.max(0, r.x0); x < Math.min(w, r.x0 + r.w); x++) {
      const m = r.at(x, y); if (m <= 0) continue;
      const u = (x * ca + y * sa) / gap, v = (-x * sa + y * ca) / gap, i = Math.floor(u), j = Math.floor(v), q = hash2(i, j, s), pu = i + 0.5 + jitter * ((q & 1023) / 1023 - 0.5), pv = j + 0.5 + jitter * (((q >>> 10) & 1023) / 1023 - 0.5), cx = (pu * ca - pv * sa) * gap, cy = (pu * sa + pv * ca) * gap;
      const size = Math.sqrt(clamp01(c(cx, cy)) / Math.PI) * most * gap, k = clamp01((size - Math.hypot(u - pu, v - pv) * gap) / soft + 0.5) * m * (pass ? pass(x, y) : 1);
      if (k > 0) put(y * w + x, paint(x, y), k * alpha, mode);
    }
  }

  /** Bring the picture to `n` steps of tone, as flat inks or cel paint have; `tooth` with `rough` 0 to 1 breaks the borders between steps, `keep` 0 to 1 leaves some of the smooth tone. */
  function steps(n, { tooth: T0 = null, rough = 0.15, keep = 0, inside, outside } = {}) {
    if (!(n >= 2)) throw bad('steps', 'takes 2 or more steps of tone');
    const T = T0 == null ? null : toothAt(R, toothSpec('steps', T0)), pass = gate(inside, outside);
    each((x, y, i) => {
      const g = pass ? pass(x | 0, y | 0) : 1; if (g <= 0) return;
      const o = i * 3, c = toLab([px[o], px[o + 1], px[o + 2]]), u = c[0] * n + (T ? (T(x, y) - 0.5) * rough : 0), f = Math.floor(u), t = clamp01((u - f - 0.5) * 12 + 0.5), L = (f - 0.5 + t + 0.5) / n, to = fromLab([L + (c[0] - L) * keep, c[1], c[2]]);
      for (let q = 0; q < 3; q++) px[o + q] += (to[q] - px[o + q]) * g;
    });
  }

  /** Let every outline stray as a hand does: the picture moved by up to `amount` pixels, wandering over `size`. */
  function wander({ size = 60, amount = 2, octaves = 2, inside, outside, name = 'wander ' + marks++ } = {}) {
    const was = Float32Array.from(px), pass = gate(inside, outside), A = toothAt(R, toothSpec('wander', { size, octaves, name: name + 'x' })), B = toothAt(R, toothSpec('wander', { size, octaves, name: name + 'y' }));
    each((x, y, i) => {
      const g = (pass ? pass(x | 0, y | 0) : 1) * amount * 2; if (g <= 0) return;
      const u = Math.min(w - 1.001, Math.max(0, x - 0.5 + (A(x, y) - 0.5) * g)), v = Math.min(h - 1.001, Math.max(0, y - 0.5 + (B(x, y) - 0.5) * g)), a = u | 0, b = v | 0, s = u - a, t = v - b, o = (b * w + a) * 3, e = a < w - 1 ? 3 : 0, f = b < h - 1 ? w * 3 : 0;
      for (let q = 0; q < 3; q++) px[i * 3 + q] = (was[o + q] * (1 - s) + was[o + e + q] * s) * (1 - t) + (was[o + f + q] * (1 - s) + was[o + e + f + q] * s) * t;
    });
  }

  /** The picture as square cells `size` pixels wide, each one colour, the nearest of `colours` when given. */
  function cells(size, colours = null) {
    if (!(Number.isInteger(size) && size >= 1)) throw bad('cells', 'size takes a whole number of pixels');
    const list = colours && colours.map((c) => { const v = solid('cells', c); return { v, lab: toLab(v) }; });
    for (let y = 0; y < h; y += size) for (let x = 0; x < w; x += size) {
      const c = [0, 0, 0]; let n = 0;
      for (let j = y; j < Math.min(h, y + size); j++) for (let i = x; i < Math.min(w, x + size); i++, n++) { const o = (j * w + i) * 3; for (let q = 0; q < 3; q++) c[q] += px[o + q]; }
      let to = c.map((v) => v / n);
      if (list) { const a = toLab(to); to = list.reduce((m, k) => { const e = (a[0] - k.lab[0]) ** 2 + (a[1] - k.lab[1]) ** 2 + (a[2] - k.lab[2]) ** 2; return e < m.e ? { e, v: k.v } : m; }, { e: Infinity }).v; }
      for (let j = y; j < Math.min(h, y + size); j++) for (let i = x; i < Math.min(w, x + size); i++) { const o = (j * w + i) * 3; px[o] = to[0]; px[o + 1] = to[1]; px[o + 2] = to[2]; }
    }
  }

  // ---- light and maps

  /** Light added as light adds: a glow of `colour` round `at`, `power` strong at its middle, gone `radius` away. `core` is the share that stays full, `squash` and `angle` flatten it. */
  function glow(at, radius, colour, power = 1, { core = 0, squash = 1, angle = 0, fall = 2, inside, outside } = {}) {
    const c = solid('glow', colour).map(lin), pass = gate(inside, outside), ca = Math.cos(angle), sa = Math.sin(angle);
    for (let y = Math.max(0, Math.floor(at[1] - radius)); y < Math.min(h, at[1] + radius); y++) for (let x = Math.max(0, Math.floor(at[0] - radius)); x < Math.min(w, at[0] + radius); x++) {
      const dx = x + 0.5 - at[0], dy = y + 0.5 - at[1], u = (dx * ca + dy * sa) / radius, v = (-dx * sa + dy * ca) / (radius * squash), d = Math.hypot(u, v);
      if (d >= 1) continue;
      const k = power * (d <= core ? 1 : (1 - (d - core) / (1 - core)) ** fall) * (pass ? pass(x, y) : 1), o = (y * w + x) * 3;
      if (k <= 0) continue;
      for (let q = 0; q < 3; q++) px[o + q] = disp(lin(px[o + q]) + c[q] * k);
    }
  }

  /** Multiply the light of the picture by `fn(x, y)`: a number, or [r, g, b] for tinted light. Above 1 it brightens. */
  function shade(fn, { inside, outside } = {}) {
    const pass = gate(inside, outside);
    each((x, y, i) => {
      const g = pass ? pass(x | 0, y | 0) : 1;
      if (g <= 0) return;
      const m = fn(x, y), o = i * 3;
      for (let q = 0; q < 3; q++) { const k = Array.isArray(m) ? m[q] : m; if (k !== 1) px[o + q] = disp(lin(px[o + q]) * (1 + (k - 1) * g)); }
    });
  }

  /**
   * Light raking over a surface that stands up: ridges of thick paint, canvas,
   * laid paper, thread, a cut block. `height` is (x, y) => how far a place stands
   * up, in any unit, or 'paint' for the ridges the marks left, read from their
   * changes of tone within about `size` pixels. `light` is the side the light
   * comes from and `power` how far a common slope moves it: 0.05 a hint, 0.3 thick.
   */
  function relief(height = 'paint', { light = [-1, -1], power = 0.15, size = 3, inside, outside } = {}) {
    if (height !== 'paint' && typeof height !== 'function') throw bad('relief', "height is a function (x, y) => how far a place stands up, or 'paint'");
    const pass = gate(inside, outside), far = Math.hypot(light[0], light[1]) || 1, ux = light[0] / far, uy = light[1] / far, S = new Float32Array(w * h);
    let H = new Float32Array(w * h);
    if (height === 'paint') { each((x, y, i) => { const o = i * 3; H[i] = 0.3 * px[o] + 0.6 * px[o + 1] + 0.1 * px[o + 2]; }); const low = blurPlane(H, w, h, size); for (let i = 0; i < H.length; i++) H[i] -= low[i]; H = blurPlane(H, w, h, 0.6); } else each((x, y, i) => { H[i] = height(x, y); });
    let sum = 0, n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (pass && pass(x, y) <= 0) continue;
      const i = y * w + x, l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, d = y < h - 1 ? i + w : i;
      S[i] = -((H[r] - H[l]) / Math.max(1, r - l) * ux + (H[d] - H[u]) / Math.max(1, (d - u) / w) * uy); sum += S[i] * S[i]; n++;
    }
    const common = Math.sqrt(sum / Math.max(1, n));
    if (common > 0) shade((x, y) => Math.exp(power * 3 * Math.tanh(S[(y | 0) * w + (x | 0)] / common / 3)), { inside, outside });
  }

  /** How far towards `dir` a place of `shape` lies, 0 on its far side to 1 on its near one, as a function for `cover`; `from` and `to` stretch the middle. */
  function side(shape, dir, { from = 0, to = 1 } = {}) {
    const [x0, y0, x1, y1] = region(shape).span, l = Math.hypot(dir[0], dir[1]) || 1, ux = dir[0] / l, uy = dir[1] / l;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, half = (Math.abs(ux) * (x1 - x0) + Math.abs(uy) * (y1 - y0)) / 2 || 1;
    return (x, y) => clamp01(((((x - cx) * ux + (y - cy) * uy) / half + 1) / 2 - from) / (to - from || 1e-6));
  }

  /**
   * How deep inside `shape` a place lies, for edges, rims and tones of your own:
   * `at(x, y)` in pixels, below 0 outside, where it is known for `pad` pixels
   * round; `faces(x, y, [dx, dy])` -1 to 1, how squarely the outline nearest to
   * the place looks that way, `soft` pixels evening out its small turns.
   */
  function depth(shape, { pad = 64, soft = 6 } = {}) {
    const r = region(shape, { pad }), d = depthOf(r);
    let S = null;
    return {
      at(x, y) { const i = Math.floor(x) - r.x0, j = Math.floor(y) - r.y0; return i < 0 || j < 0 || i >= r.w || j >= r.h ? -pad : d[j * r.w + i]; },
      faces(x, y, [dx, dy]) {
        const i = Math.floor(x) - r.x0, j = Math.floor(y) - r.y0;
        if (i < 1 || j < 1 || i >= r.w - 1 || j >= r.h - 1) return 0;
        S = S || blurPlane(d, r.w, r.h, soft);
        const k = j * r.w + i, gx = S[k + 1] - S[k - 1], gy = S[k + r.w] - S[k - r.w];
        return -(gx * dx + gy * dy) / ((Math.hypot(gx, gy) || 1) * (Math.hypot(dx, dy) || 1));
      },
    };
  }

  // A shape swollen into a form: its height rises from the edge over `depth`
  // pixels, softened, and its slope is a facing [nx, ny, nz].
  function swell(shape, depth, soften) {
    const r = region(shape, { pad: 2 }), d = depthOf(r), n = r.w * r.h, H = new Float32Array(n);
    let far = 0;
    for (let i = 0; i < n; i++) if (d[i] > far) far = d[i];
    const D = Math.max(1, depth ?? far);
    for (let i = 0; i < n; i++) { const u = clamp01(d[i] / D); H[i] = Math.sqrt(1 - (1 - u) ** 2) * D; }
    const S = blurPlane(H, r.w, r.h, soften ?? D * 0.18);
    return { r, S, D };
  }

  /**
   * The light a swollen `shape` takes from `light` [x, y, z] (z towards the
   * eye), 0 to 1, as a function for `cover` or a colour ramp: `depth` is how far
   * in from its edge it goes on rising (default to its middle), `soften` the
   * blur of the form and `wrap` how far light reaches round it.
   */
  function volume(shape, { light = [-0.6, -0.7, 0.6], depth, soften, wrap = 0.35 } = {}) {
    const { r, S } = swell(shape, depth, soften), l = Math.hypot(...light), [lx, ly, lz] = light.map((v) => v / l), out = new Float32Array(r.w * r.h);
    for (let y = 0, i = 0; y < r.h; y++) for (let x = 0; x < r.w; x++, i++) {
      const gx = (S[y * r.w + Math.min(r.w - 1, x + 1)] - S[y * r.w + Math.max(0, x - 1)]) / 2, gy = (S[Math.min(r.h - 1, y + 1) * r.w + x] - S[Math.max(0, y - 1) * r.w + x]) / 2, m = Math.hypot(gx, gy, 1);
      out[i] = clamp01(((-gx * lx - gy * ly + lz) / m + wrap) / (1 + wrap));
    }
    return (x, y) => { const i = Math.floor(x) - r.x0, j = Math.floor(y) - r.y0; return i >= 0 && j >= 0 && i < r.w && j < r.h ? out[j * r.w + i] : 0; };
  }

  /** The band along the edge of `shape` that faces `dir`, `width` pixels in: 1 on the edge, 0 at `width` and on the far side, for `cover`. `wrap` (-1 to 1) lets it run further round. */
  function rim(shape, dir, width, { wrap = 0 } = {}) {
    const r = region(shape, { pad: 2 }), d = depthOf(r), l = Math.hypot(dir[0], dir[1]) || 1, ux = dir[0] / l, uy = dir[1] / l, S = blurPlane(d, r.w, r.h, Math.max(1, width * 0.35));
    return (x, y) => {
      const i = Math.floor(x) - r.x0, j = Math.floor(y) - r.y0;
      if (i < 1 || j < 1 || i >= r.w - 1 || j >= r.h - 1) return 0;
      const k = j * r.w + i, gx = S[k + 1] - S[k - 1], gy = S[k + r.w] - S[k - r.w], m = Math.hypot(gx, gy) || 1, face = -(gx * ux + gy * uy) / m;
      return clamp01(1 - Math.max(0, d[k]) / width) * smooth((face + wrap) / (1 + wrap || 1e-6));
    };
  }

  /**
   * The band of `shape` from `from` to `to` pixels in from its outline (below 0
   * is outside it), its two borders `soft` pixels deep, as a function for `cover`
   * or as a shape of its own. `dir` keeps it to the side that faces that way,
   * widest there and narrowing as the outline turns, `wrap` (-1 to 1) further round.
   */
  function band(shape, { from = 0, to = 20, soft = 8, dir = null, wrap = 0 } = {}) {
    if (!(to > from) || !(soft > 0)) throw bad('band', 'to lies further in than from, and soft is above 0');
    const r = region(shape, { pad: Math.ceil(Math.max(0, -from) + soft) + 2 }), d = depthOf(r), l = dir ? Math.hypot(dir[0], dir[1]) || 1 : 1, S = dir ? blurPlane(d, r.w, r.h, Math.max(2, (to - from) * 0.35)) : null;
    return (x, y) => {
      const i = Math.floor(x) - r.x0, j = Math.floor(y) - r.y0;
      if (i < 1 || j < 1 || i >= r.w - 1 || j >= r.h - 1) return 0;
      const k = j * r.w + i, v = d[k];
      if (v < from - soft || v > to + soft) return 0;
      let g = 1;
      if (dir) { const gx = S[k + 1] - S[k - 1], gy = S[k + r.w] - S[k - r.w], m = Math.hypot(gx, gy) || 1; g = smooth((-(gx * dir[0] + gy * dir[1]) / (m * l) + wrap) / (1 + wrap || 1e-6)); if (g <= 0.01) return 0; }
      return clamp01(Math.min((v - from) / soft, (from + (to - from) * g - v) / soft) + 0.5);
    };
  }

  // ---- finish

  /** Blur the picture: `sigma` pixels, or (x, y) => sigma for a lens out of focus in places (`most` its largest). `inside` keeps it to a region. */
  function blur(sigma, { most, inside, outside } = {}) {
    const pass = gate(inside, outside);
    if (typeof sigma !== 'function') {
      if (!(sigma > 0)) return;
      for (let q = 0; q < 3; q++) {
        const a = new Float32Array(w * h);
        for (let i = 0; i < a.length; i++) a[i] = lin(px[i * 3 + q]);
        const b = gauss(a, w, h, sigma);
        for (let i = 0; i < a.length; i++) { const g = pass ? pass(i % w, (i / w) | 0) : 1; if (g > 0) px[i * 3 + q] += (disp(b[i]) - px[i * 3 + q]) * g; }
      }
      return;
    }
    // Between copies at rising blurs, picked per pixel.
    const top = most ?? 16, levels = [0, top / 8, top / 4, top / 2, top], stack = levels.map((s) => [0, 1, 2].map((q) => { const a = new Float32Array(w * h); for (let i = 0; i < a.length; i++) a[i] = lin(px[i * 3 + q]); return s ? gauss(a, w, h, s) : a; }));
    each((x, y, i) => {
      const s = Math.min(top, Math.max(0, sigma(x, y))) * (pass ? pass(x | 0, y | 0) : 1);
      let k = 0;
      while (k < 3 && levels[k + 1] < s) k++;
      const t = clamp01((s - levels[k]) / (levels[k + 1] - levels[k]));
      for (let q = 0; q < 3; q++) px[i * 3 + q] = disp(stack[k][q][i] + (stack[k + 1][q][i] - stack[k][q][i]) * t);
    });
  }

  /**
   * Paint the picture again with a brush: `passes` of dabs from broad to fine,
   * each `{ size, gap, ... }` as in `dabs`, coloured from the picture as it was.
   * Strokes follow the edges of the picture, or `flow`. `detail` (0 to 1) is how
   * strongly the fine passes keep to places that hold detail.
   */
  function repaint(passes, { flow = null, detail = 0.8, soften = 2, inside, outside } = {}) {
    const was = Float32Array.from(px), L = new Float32Array(w * h);
    for (let i = 0; i < L.length; i++) L[i] = 0.3 * was[i * 3] + 0.59 * was[i * 3 + 1] + 0.11 * was[i * 3 + 2];
    const S = blurPlane(L, w, h, soften), xx = new Float32Array(w * h), xy = new Float32Array(w * h), yy = new Float32Array(w * h), busy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x, gx = S[i + 1] - S[i - 1], gy = S[i + w] - S[i - w]; xx[i] = gx * gx; yy[i] = gy * gy; xy[i] = gx * gy; busy[i] = Math.hypot(gx, gy); }
    const [A, B, C, D] = [xx, xy, yy, busy].map((m) => blurPlane(m, w, h, 6));
    let peak = 1e-6; { const q = Float32Array.from(D).sort(); peak = Math.max(peak, q[Math.floor(q.length * 0.9)]); }
    const follow = flow || ((x, y) => { const i = Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0)); return 0.5 * Math.atan2(2 * B[i], A[i] - C[i]) + Math.PI / 2; });
    passes.forEach((p, n) => {
      const { from = 0, ...rest } = p, src = [0, 1, 2].map((q) => { const a = new Float32Array(w * h); for (let i = 0; i < a.length; i++) a[i] = was[i * 3 + q]; const s = from || (p.size ? p.size[0] * 0.18 : 2); return s > 0.4 ? blurPlane(a, w, h, s) : a; });
      const colour = (x, y) => { const i = Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0)); return [src[0][i], src[1][i], src[2][i]]; };
      const keep = n === 0 ? 1 : (x, y) => { const i = Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0)); return 1 - detail + detail * clamp01(D[i] / peak) ** 0.6; };
      dabs('all', colour, { flow: follow, keep, inside, outside, name: 'repaint ' + n, ...rest });
    });
  }

  const GRADE = ['bloom', 'contrast', 'black', 'white', 'gamma', 'chroma', 'tint', 'vignette', 'grain', 'edges', 'crisp'];
  /**
   * The last pass over everything. `bloom` { over, radius, power } spreads light
   * above `over`; `gamma`, `contrast` (-1 to 1), `black` and `white` place the tones; `chroma` scales
   * colour strength; `tint` { shadows, lights, amount } leans them; `vignette`
   * { amount, at, reach } darkens away from a point; `grain` { amount, size,
   * colour } is speckle over all of it; `edges` parts red and blue by pixels;
   * `crisp` 0 to 1 hardens every edge in tone alone, so no colour fringes it.
   */
  function grade(opt = {}) {
    only('grade', opt, GRADE);
    const { bloom, contrast = 0, black = 0, white = 1, gamma = 1, chroma = 1, tint, vignette, grain, edges, crisp = 0 } = opt;
    if (!(crisp >= 0 && crisp <= 2)) throw bad('grade', `crisp takes 0 to 1, got ${crisp}`);
    if (crisp) {
      const Y = new Float32Array(w * h); for (let i = 0; i < Y.length; i++) Y[i] = 0.25 * px[i * 3] + 0.65 * px[i * 3 + 1] + 0.1 * px[i * 3 + 2];
      const B = blurPlane(Y, w, h, 1.2);
      for (let i = 0; i < Y.length; i++) { const k = Math.min(1.5, Math.max(0.6, 1 + (crisp * 1.6 * (Y[i] - B[i])) / (B[i] + 0.06))); for (let q = 0; q < 3; q++) px[i * 3 + q] = clamp01(px[i * 3 + q] * k); }
    }
    if (bloom) {
      const { over = 0.7, radius = 30, power = 0.5 } = bloom, k = lin(over);
      const add = [0, 1, 2].map((q) => { const a = new Float32Array(w * h); for (let i = 0; i < a.length; i++) { const top = Math.max(lin(px[i * 3]), lin(px[i * 3 + 1]), lin(px[i * 3 + 2])); a[i] = top > k ? lin(px[i * 3 + q]) * (top - k) / top : 0; } const near = blurPlane(a, w, h, radius / 3), wide = blurPlane(a, w, h, radius); return near.map((v, i) => 0.5 * v + 0.5 * wide[i]); });
      for (let i = 0; i < w * h; i++) for (let q = 0; q < 3; q++) px[i * 3 + q] = disp(lin(px[i * 3 + q]) + add[q][i] * power * 2);
    }
    if (edges) {
      const was = Float32Array.from(px), at = (x, y, q) => { const u = Math.min(w - 1.001, Math.max(0, x)), v = Math.min(h - 1.001, Math.max(0, y)), i = u | 0, j = v | 0, s = u - i, t = v - j, o = (j * w + i) * 3 + q, p = o + (i < w - 1 ? 3 : 0), r = j < h - 1 ? w * 3 : 0; return (was[o] * (1 - s) + was[p] * s) * (1 - t) + (was[o + r] * (1 - s) + was[p + r] * s) * t; };
      const far = Math.hypot(w, h) / 2;
      each((x, y, i) => { const dx = (x - w / 2) / far, dy = (y - h / 2) / far; px[i * 3] = at(x - 0.5 + dx * edges, y - 0.5 + dy * edges, 0); px[i * 3 + 2] = at(x - 0.5 - dx * edges, y - 0.5 - dy * edges, 2); });
    }
    const sh = tint && tint.shadows ? toLab(solid('grade', tint.shadows)) : null, hi = tint && tint.lights ? toLab(solid('grade', tint.lights)) : null, ta = tint ? tint.amount ?? 0.3 : 0;
    const va = vignette ? vignette.amount ?? 0.4 : 0, [vx, vy] = vignette && vignette.at ? vignette.at : [w / 2, h / 2], vr = vignette ? vignette.reach ?? 0.95 * Math.hypot(w, h) / 2 : 1;
    const ga = grain ? grain.amount ?? 0.03 : 0, gs = grain ? grain.size ?? 1 : 1, G = grain ? [0, 1, 2].map((q) => toothAt(R, toothSpec('grade', gs <= 1 ? { kind: 'grain', size: 1, name: 'film' + q } : { size: gs, octaves: 2, name: 'film' + q }))) : null, gc = grain ? grain.colour ?? 0 : 0;
    const recolour = chroma !== 1 || ta > 0;
    each((x, y, i) => {
      const o = i * 3;
      if (va) { const d = clamp01(Math.hypot(x - vx, y - vy) / vr), k = 1 - va * d * d * (1.6 - 0.6 * d); px[o] = disp(lin(px[o]) * k); px[o + 1] = disp(lin(px[o + 1]) * k); px[o + 2] = disp(lin(px[o + 2]) * k); }
      if (recolour) {
        const L = toLab([px[o], px[o + 1], px[o + 2]]);
        let a = L[1] * chroma, b = L[2] * chroma;
        if (sh) { const k = ta * (1 - L[0]) ** 1.5; a += sh[1] * k; b += sh[2] * k; }
        if (hi) { const k = ta * L[0] ** 1.5; a += hi[1] * k; b += hi[2] * k; }
        const c = fromLab([L[0], a, b]);
        px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2];
      }
      for (let q = 0; q < 3; q++) {
        let v = px[o + q];
        if (gamma !== 1) v = clamp01(v) ** gamma;
        if (contrast) v += contrast * (smooth(v) - v);
        v = black + (white - black) * v;
        if (ga) { const m = G[0](x, y) * 2 - 1, n = gc ? G[q](x, y) * 2 - 1 : m; v += ga * (m * (1 - gc) + n * gc); }
        px[o + q] = v;
      }
    });
  }

  /** The picture as `{ w, h, channels: 3, data }` bytes, for `show` of core/image.js. */
  function image() {
    const data = new Uint8Array(w * h * 3);
    for (let i = 0; i < data.length; i++) { const v = px[i]; data[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0; }
    return { w, h, channels: 3, data };
  }

  /** Put the picture on a drawing surface pixel for pixel with its corner at (x, y), as a pack's proof does; a piece uses `show`. */
  function print(g, x = 0, y = 0) {
    const d = g.createImageData(w, h), b = image().data;
    for (let i = 0, o = 0; i < b.length; i += 3, o += 4) { d.data[o] = b[i]; d.data[o + 1] = b[i + 1]; d.data[o + 2] = b[i + 2]; d.data[o + 3] = 255; }
    g.putImageData(d, x, y);
  }

  /** The colour of the picture at (x, y), as [r, g, b]. */
  const pick = (x, y) => { const o = (Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))) * 3; return [px[o], px[o + 1], px[o + 2]]; };
  /** A tooth of this sheet as (x, y) => 0..1, to vary anything by. */
  const tooth = (spec) => toothAt(R, toothSpec('tooth', spec));

  return { w, h, px, R, region, union, cut, meet, lay, wash, stroke, hairs, hatch, dots, specks, dabs, stamp, glow, shade, relief, side, depth, volume, rim, band, blur, wander, steps, cells, repaint, grade, image, print, pick, tooth };
}

// A Gaussian as small as asked: running means cannot blur by less than 0.8.
function gauss(src, w, h, sigma) {
  if (sigma >= 2) return blurPlane(src, w, h, sigma);
  // Read off the curve at whole pixels, the smallest ones would be narrower still.
  const r = sigma < 0.6 ? 1 : Math.ceil(3 * sigma), k = sigma < 0.6 ? [sigma ** 2 / 2, 1 - sigma ** 2, sigma ** 2 / 2] : Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma))), all = k.reduce((a, b) => a + b, 0), mid = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let i = -r; i <= r; i++) s += k[i + r] * src[y * w + Math.min(w - 1, Math.max(0, x + i))]; mid[y * w + x] = s / all; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let i = -r; i <= r; i++) s += k[i + r] * mid[Math.min(h - 1, Math.max(0, y + i)) * w + x]; out[y * w + x] = s / all; }
  return out;
}

// About a Gaussian of `sigma` pixels, as three running means; edges are held.
function blurPlane(src, w, h, sigma) {
  if (!(sigma > 0.3)) return Float32Array.from(src);
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let low = Math.floor(ideal);
  if (low % 2 === 0) low--;
  const m = Math.round((12 * sigma * sigma - 3 * low * low - 12 * low - 9) / (-4 * low - 4));
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    const r = ((pass < m ? low : low + 2) - 1) / 2;
    if (r < 1) continue;
    const k = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let sum = a[o] * (r + 1);
      for (let x = 1; x <= r; x++) sum += a[o + Math.min(w - 1, x)];
      for (let x = 0; x < w; x++) { b[o + x] = sum * k; sum += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < w; x++) {
      let sum = b[x] * (r + 1);
      for (let y = 1; y <= r; y++) sum += b[Math.min(h - 1, y) * w + x];
      for (let y = 0; y < h; y++) { a[y * w + x] = sum * k; sum += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x]; }
    }
  }
  return a;
}

// ---- lines for `hairs` --------------------------------------------------------

/**
 * Lines standing out of the closed outline `ring`, one every `every` pixels and
 * `length` [least, most] long, leaning by up to `lean` radians and curling by up
 * to `curl`. `facing` [x, y] with `spread` keeps only the side that faces it.
 */
function fringe(ring, R, name, { every = 6, length: far = [8, 24], lean = 0.4, curl = 0.4, width: wide = [1, 3], inset = 2, facing = null, spread = 0, gather = 0 } = {}) {
  const length = pair('fringe', 'length', far), width = pair('fringe', 'width', wide);
  let area = 0;
  for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const s = Math.sign(area) || 1, pts = resample(ring, every, true), out = [];
  pts.forEach((p, i) => {
    const a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (s * (b[1] - a[1])) / l, ny = (-s * (b[0] - a[0])) / l;
    if (facing) { const f = Math.hypot(facing[0], facing[1]) || 1, k = (nx * facing[0] + ny * facing[1]) / f; if (k < -spread + (R(name, 'edge', i) - 0.5) * 0.4) return; }
    if (gather && R(name, 'group', Math.floor(i / 7)) < gather && R(name, 'skip', i) < 0.8) return;
    const long = length[0] + (length[1] - length[0]) * R(name, 'length', i) ** 1.5, tilt = lean * (R(name, 'lean', i) * 2 - 1), turn = curl * (R(name, 'curl', i) * 2 - 1), line = [];
    let x = p[0] - nx * inset, y = p[1] - ny * inset, h = Math.atan2(ny, nx) + tilt;
    for (let k = 0; k <= 6; k++) { line.push([x, y]); x += (Math.cos(h) * (long + inset)) / 6; y += (Math.sin(h) * (long + inset)) / 6; h += turn / 6; }
    out.push({ pts: line, width: width[0] + (width[1] - width[0]) * R(name, 'width', i) });
  });
  return out;
}

/** `n` blades growing from about `at` within `spread` pixels, `length` long, fanned by `fan` radians round `up` and drooping by `droop`. */
function tuft(at, R, name, { n = 9, spread = 12, length: far = [30, 70], fan = 0.9, up = -Math.PI / 2, droop = 0.5, width: wide = [2, 5] } = {}) {
  const length = pair('tuft', 'length', far), width = pair('tuft', 'width', wide);
  return Array.from({ length: n }, (_, i) => {
    const t = R(name, 'fan', i) * 2 - 1, long = length[0] + (length[1] - length[0]) * R(name, 'length', i), line = [];
    let x = at[0] + spread * (R(name, 'x', i) * 2 - 1), y = at[1], a = up + t * fan * 0.5;
    for (let k = 0; k <= 7; k++) { line.push([x, y]); x += (Math.cos(a) * long) / 7; y += (Math.sin(a) * long) / 7; a += (droop * (t + (R(name, 'droop', i) - 0.5) * 0.6)) / 7 * 2; }
    return { pts: line, width: width[0] + (width[1] - width[0]) * R(name, 'width', i) };
  });
}

/** Smooth noise in space as (x, y, z) => -1..1, one feature every `size`, in `octaves` ever finer: for the colour and relief of things made in 3D. */
function noiseAt(seed, { size = 1, octaves = 3, gain = 0.5 } = {}) {
  const s = Math.floor(rng(seed)('noise', 'seed') * 4294967296) | 0;
  // Three crossed slices of flat noise stand in for a solid one.
  const f = (x, y, z, q) => (grad(x + 0.37 * z, y - 0.29 * z, s + q) + grad(y + 0.41 * x, z - 0.23 * x, s + q + 101) + grad(z + 0.31 * y, x - 0.37 * y, s + q + 202)) * 0.95;
  return (x, y, z = 0) => { let sum = 0, amp = 1, all = 0, k = 1 / size; for (let o = 0; o < octaves; o++) { sum += amp * f(x * k, y * k, z * k, o * 7919); all += amp; amp *= gain; k *= 2; } const v = sum / all; return v < -1 ? -1 : v > 1 ? 1 : v; };
}

/**
 * A drawing set elsewhere: `pts` is one place [x, y], a line, an outline or
 * lists of them, turned by `turn` and grown by `scale` (a number or [x, y]; -1
 * mirrors) round its place `about`, which comes to lie at `at`. Draw a thing
 * once round a middle of its own, then place, tilt or resize the whole of it;
 * the marks laid over it keep the size of the hand.
 */
function moved(pts, { about = [0, 0], at = about, turn = 0, scale = 1 } = {}) {
  const [kx, ky] = Array.isArray(scale) ? scale : [scale, scale], c = Math.cos(turn), s = Math.sin(turn);
  const all = (q) => {
    if (!Array.isArray(q) || !q.length) throw bad('moved', 'takes a place [x, y], a line or lists of them');
    if (typeof q[0] !== 'number') return q.map(all);
    const u = (q[0] - about[0]) * kx, v = (q[1] - about[1]) * ky;
    return [at[0] + u * c - v * s, at[1] + u * s + v * c];
  };
  return all(pts);
}

module.exports = { sheet, ramp, fringe, tuft, moved, noiseAt, blurPlane };
