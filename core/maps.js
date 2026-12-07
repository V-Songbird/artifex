// A surface built as maps: grids of numbers a piece composes like a graph of
// nodes. A height comes first; light, hollows and wear are derived from it;
// colour comes last, read through a ramp and laid by masks. Every function
// returns a new map and changes none it is given.
'use strict';

const { rgb, toLinear, toSRGB } = require('./colour.js');
const { blue2 } = require('./rand.js');

// The most cells one map may hold: 4096 x 4096.
const MAX_CELLS = 2 ** 24;

function sized(w, h, who) {
  if (!(Number.isInteger(w) && w >= 1 && Number.isInteger(h) && h >= 1 && w * h <= MAX_CELLS)) {
    throw new RangeError(`${who}: w and h must be whole numbers of cells, 1 or more, with at most ${MAX_CELLS} cells in all, got ${w} x ${h}`);
  }
}

function mapOf(m, who) {
  if (!(m && m.data instanceof Float32Array && m.data.length === m.w * m.h)) throw new TypeError(`${who}: takes a map, such as fill(w, h, 0)`);
  return m;
}

function alike(a, b, who) {
  if (mapOf(a, who).w !== mapOf(b, who).w || a.h !== b.h) throw new RangeError(`${who}: its maps must have one size, got ${a.w} x ${a.h} and ${b.w} x ${b.h}`);
}

function amount(v, who, what) {
  if (!Number.isFinite(v)) throw new RangeError(`${who}: ${what} must be a finite number, got ${v}`);
  return v;
}

/** A w x h map, { w, h, data: Float32Array }, row by row from the top left, holding `value`: a number, or a function (x, y) of a cell's column and row. */
function fill(w, h, value = 0) {
  sized(w, h, 'fill');
  const data = new Float32Array(w * h);
  if (typeof value === 'function') {
    for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) data[p] = value(x, y);
  } else data.fill(amount(value, 'fill', 'value'));
  return { w, h, data };
}

/**
 * Gradient noise about 0.5, in [0, 1), from `R`. `scale` (default 64) is the size in cells
 * of its largest features, one number or [across, down] for a grain that runs
 * one way. `octaves` (default 1, at most 12) adds finer copies, each half the
 * size and `gain` (default 0.5) the strength of the one before; an octave
 * finer than a cell is not added. `name` (default 'map') separates one noise
 * from another. The noise is a window on one endless field: a larger map
 * with the same name holds the smaller one in its top left corner.
 */
function noise(R, w, h, opt = {}) {
  sized(w, h, 'noise');
  const { scale = 64, octaves = 1, gain = 0.5, name = 'map' } = opt;
  const [sx, sy] = Array.isArray(scale) ? scale : [scale, scale];
  if (!(sx > 0 && sy > 0 && Number.isFinite(sx + sy) && w / sx < 32768 && h / sy < 32768)) throw new RangeError(`noise: scale must be a positive size in cells, or [across, down], got ${scale}`);
  if (!(Number.isInteger(octaves) && octaves >= 1 && octaves <= 12)) throw new RangeError(`noise: octaves must be a whole number from 1 to 12, got ${octaves}`);
  if (!(gain > 0 && gain <= 1)) throw new RangeError(`noise: gain must be over 0 and at most 1, got ${gain}`);
  if (typeof name !== 'string') throw new TypeError(`noise: name must be a string, got ${typeof name}`);
  const data = new Float32Array(w * h), left = new Int32Array(w), tx = new Float32Array(w), fx = new Float32Array(w);
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  let total = 0;
  for (let o = 0, amp = 1; o < octaves; o++, amp *= gain) {
    const cx = sx / 2 ** o, cy = sy / 2 ** o;
    if (o > 0 && cx < 1 && cy < 1) break;
    // One unit gradient per lattice point; a cell's value is the four nearest
    // slopes read at it and joined by a curve flat to its second derivative,
    // so a height made of this noise lights without showing the lattice.
    const cols = Math.floor((w - 1) / cx) + 2, rows = Math.floor((h - 1) / cy) + 2, gx = new Float32Array(cols * rows), gy = new Float32Array(cols * rows), key = `octave ${o}`;
    for (let j = 0, k = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++, k++) { const turn = R(name, key, (i << 16) | j) * Math.PI * 2; gx[k] = Math.cos(turn); gy[k] = Math.sin(turn); }
    }
    for (let x = 0; x < w; x++) { const u = x / cx; left[x] = Math.floor(u); tx[x] = u - left[x]; fx[x] = fade(tx[x]); }
    for (let y = 0, p = 0; y < h; y++) {
      const v = y / cy, ty = v - Math.floor(v), fy = fade(ty), top = Math.floor(v) * cols, low = top + cols;
      for (let x = 0; x < w; x++, p++) {
        const a = top + left[x], b = low + left[x], t = tx[x];
        const up = gx[a] * t + gy[a] * ty, upRight = gx[a + 1] * (t - 1) + gy[a + 1] * ty;
        const down = gx[b] * t + gy[b] * (ty - 1), downRight = gx[b + 1] * (t - 1) + gy[b + 1] * (ty - 1);
        const high = up + (upRight - up) * fx[x];
        data[p] += amp * (high + (down + (downRight - down) * fx[x] - high) * fy);
      }
    }
    total += amp;
  }
  // A gradient noise lies within sqrt(1/2) of zero; the map holds it about 0.5.
  for (let p = 0; p < data.length; p++) data[p] = Math.min(0.999999, Math.max(0, 0.5 + data[p] / total * Math.SQRT1_2));
  return { w, h, data };
}

/**
 * The surface cut into cells, each round one point of a jittered lattice, as
 * four maps: `value`, one number in [0, 1) for the whole cell; `edge`, how
 * far each place lies from the cell's nearest border, 0 on it, in map cells
 * (measured along the cell's short side when `scale` differs each way);
 * and `x` and `y`, where a place lies from its cell's point, in units of
 * `scale`, so about -0.5 to 0.5 across a cell. Break lines come from here,
 * not from the height: give each cell a level from `value`, a tilt from `x`
 * and `y`, a bevel from `edge`. `scale` (default 64) is the cell's size in
 * map cells, one number or [across, down]; `jitter` (default 1, from 0 to 1)
 * is how far a point strays from its lattice place; `name` (default 'cells')
 * separates one cutting from another. A window on one endless field, as
 * `noise` is.
 */
function cells(R, w, h, opt = {}) {
  sized(w, h, 'cells');
  const { scale = 64, jitter = 1, name = 'cells' } = opt;
  const [sx, sy] = Array.isArray(scale) ? scale : [scale, scale];
  if (!(sx > 0 && sy > 0 && Number.isFinite(sx + sy) && w / sx < 32768 && h / sy < 32768)) throw new RangeError(`cells: scale must be a positive size in cells, or [across, down], got ${scale}`);
  if (!(jitter >= 0 && jitter <= 1)) throw new RangeError(`cells: jitter must be a share from 0 to 1, got ${jitter}`);
  if (typeof name !== 'string') throw new TypeError(`cells: name must be a string, got ${typeof name}`);
  // Lattice points two places past every side, so a cell's five by five
  // neighbourhood always holds its nearest point and the ones that bound it.
  const cols = Math.floor((w - 1) / sx) + 5, rows = Math.floor((h - 1) / sy) + 5, n = cols * rows;
  const px = new Float32Array(n), py = new Float32Array(n), pv = new Float32Array(n);
  for (let j = 0, k = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++, k++) {
      const at = (((i - 2) & 0xffff) << 16) | ((j - 2) & 0xffff);
      px[k] = i - 1.5 + jitter * (R(name, 'x', at) - 0.5);
      py[k] = j - 1.5 + jitter * (R(name, 'y', at) - 0.5);
      pv[k] = R(name, 'value', at);
    }
  }
  // Distances are measured in units of `scale`, each way on its own, so a
  // scale longer one way gives cells longer that way and the neighbourhood
  // of five by five lattice places still holds every point that matters.
  const value = new Float32Array(w * h), edge = new Float32Array(w * h), ox = new Float32Array(w * h), oy = new Float32Array(w * h);
  const near = new Int32Array(25), far = new Float32Array(25), short = Math.min(sx, sy);
  for (let y = 0, p = 0; y < h; y++) {
    const v = y / sy, cj = Math.floor(v);
    for (let x = 0; x < w; x++, p++) {
      const u = x / sx, ci = Math.floor(u);
      let best = 0, count = 0;
      for (let j = cj; j < cj + 5; j++) {
        for (let i = ci, k = j * cols + ci; i < ci + 5; i++, k++, count++) {
          near[count] = k;
          far[count] = (u - px[k]) ** 2 + (v - py[k]) ** 2;
          if (far[count] < far[best]) best = count;
        }
      }
      // The border with each other point is the line half way to it.
      const b = near[best];
      let border = Infinity;
      for (let c = 0; c < 25; c++) {
        if (c === best) continue;
        const k = near[c], gap = Math.hypot(px[k] - px[b], py[k] - py[b]);
        if (gap > 0) border = Math.min(border, (far[c] - far[best]) / (2 * gap));
      }
      value[p] = pv[b]; edge[p] = border * short; ox[p] = u - px[b]; oy[p] = v - py[b];
    }
  }
  return { value: { w, h, data: value }, edge: { w, h, data: edge }, x: { w, h, data: ox }, y: { w, h, data: oy } };
}

/**
 * `m` read through a bend: each cell takes the value found `reach` cells away
 * across and down, times how far `dx` and `dy` lie from 0.5 at that cell, so a
 * noise in [0, 1) bends evenly both ways. Read between cells; past an edge
 * the map is read mirrored, so a bend drags no smear in from the border.
 */
function warp(m, dx, dy, reach) {
  alike(m, dx, 'warp');
  alike(m, dy, 'warp');
  amount(reach, 'warp', 'reach');
  const { w, h, data } = m, out = new Float32Array(w * h);
  const mirror = (v, last) => { if (last === 0) return 0; const t = Math.abs(v) % (2 * last); return t > last ? 2 * last - t : t; };
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const u = mirror(x + reach * (dx.data[p] - 0.5), w - 1), v = mirror(y + reach * (dy.data[p] - 0.5), h - 1);
      const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), tx = u - x0;
      const top = data[y0 * w + x0] + (data[y0 * w + x1] - data[y0 * w + x0]) * tx, low = data[y1 * w + x0] + (data[y1 * w + x1] - data[y1 * w + x0]) * tx;
      out[p] = top + (low - top) * (v - y0);
    }
  }
  return { w, h, data: out };
}

/** `m` with `lo` moved to 0 and `hi` to 1, held between them, then raised to `gamma`. A `hi` under `lo` turns it over; the two close together make a mask. */
function levels(m, lo = 0, hi = 1, gamma = 1) {
  mapOf(m, 'levels');
  if (!(Number.isFinite(lo) && Number.isFinite(hi) && lo !== hi)) throw new RangeError(`levels: lo and hi must be two different finite numbers, got ${lo} and ${hi}`);
  if (!(gamma > 0 && Number.isFinite(gamma))) throw new RangeError(`levels: gamma must be a positive finite number, got ${gamma}`);
  const out = new Float32Array(m.data.length), k = 1 / (hi - lo);
  for (let p = 0; p < out.length; p++) {
    const v = Math.min(1, Math.max(0, (m.data[p] - lo) * k));
    out[p] = gamma === 1 ? v : v ** gamma;
  }
  return { w: m.w, h: m.h, data: out };
}

/**
 * `m` cut into `n` flat steps to a unit of height, as layers or terraces: a
 * height read through `shade` and `relief` then has a lit or dark riser where
 * each layer ends. `soft` (default 0.1, from 0 to 1) is the share of a step
 * its riser takes; 0 makes a wall. With `opt.antialias: true` (default
 * false), a cell beside another step, in its 3 x 3 neighbourhood, takes the
 * mean of 4 x 4 places read between cells, so the edge carries its coverage;
 * every other cell keeps its exact value. That suits a height that crosses
 * its levels smoothly. A flat area whose value is exactly on a level, such as
 * a 0/1 map or a map clamped by `levels` (or just above a level), shrinks
 * beside lower neighbours, because any sample that mixes in a lower neighbour
 * falls below the level, and a one-cell feature can lose its step: pass the
 * smooth height before it is cut or clamped.
 */
function steps(m, n, soft = 0.1, opt = {}) {
  mapOf(m, 'steps');
  if (!(n > 0 && Number.isFinite(n))) throw new RangeError(`steps: n must be a positive number of steps, got ${n}`);
  if (!(soft >= 0 && soft <= 1)) throw new RangeError(`steps: soft must be a share from 0 to 1, got ${soft}`);
  const { antialias = false } = opt;
  if (typeof antialias !== 'boolean') throw new TypeError(`steps: antialias must be true or false, got ${typeof antialias}`);
  const { w, h, data } = m, out = new Float32Array(data.length);
  const profile = (value) => {
    const t = value * n, floor = Math.floor(t), r = soft === 0 ? 0 : Math.max(0, (t - floor - 1 + soft) / soft);
    return (floor + r * r * (3 - 2 * r)) / n;
  };
  for (let p = 0; p < out.length; p++) out[p] = profile(data[p]);
  if (!antialias) return { w, h, data: out };
  for (let y = 0, p = 0; y < h; y++) {
    const up = Math.max(0, y - 1), down = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++, p++) {
      const left = Math.max(0, x - 1), right = Math.min(w - 1, x + 1), own = Math.floor(data[p] * n);
      // Where all nine cells lie on one step, no place read between them crosses a level.
      let edge = false;
      for (let j = up; j <= down && !edge; j++) for (let i = left; i <= right && !edge; i++) edge = Math.floor(data[j * w + i] * n) !== own;
      if (!edge) continue;
      let sum = 0;
      for (let sy = -0.375; sy < 0.5; sy += 0.25) {
        const v = Math.min(h - 1, Math.max(0, y + sy)), y0 = Math.floor(v), top = y0 * w, low = Math.min(h - 1, y0 + 1) * w;
        for (let sx = -0.375; sx < 0.5; sx += 0.25) {
          const u = Math.min(w - 1, Math.max(0, x + sx)), x0 = Math.floor(u), x1 = Math.min(w - 1, x0 + 1), tx = u - x0;
          const a = data[top + x0] + (data[top + x1] - data[top + x0]) * tx, b = data[low + x0] + (data[low + x1] - data[low + x0]) * tx;
          sum += profile(a + (b - a) * (v - y0));
        }
      }
      out[p] = sum / 16;
    }
  }
  return { w, h, data: out };
}

// One running mean of 2r + 1 cells along each of `count` lines, edges held.
function boxPass(src, dst, count, length, stride, step, r) {
  const scale = 1 / (2 * r + 1);
  for (let line = 0; line < count; line++) {
    const s = line * step, first = src[s], last = src[s + (length - 1) * stride];
    let sum = first * (r + 1);
    for (let k = 0; k < r; k++) sum += src[s + Math.min(length - 1, k) * stride];
    for (let k = 0; k < length; k++) {
      sum += (k + r < length ? src[s + (k + r) * stride] : last) - (k - r - 1 >= 0 ? src[s + (k - r - 1) * stride] : first);
      dst[s + k * stride] = sum * scale;
    }
  }
}

/** `m` blurred by about a Gaussian of `sigma` cells: three running means, so the cost does not grow with `sigma`. Edges held. */
function blur(m, sigma) {
  mapOf(m, 'blur');
  if (!(sigma >= 0 && Number.isFinite(sigma))) throw new RangeError(`blur: sigma must be a finite number of cells, 0 or more, got ${sigma}`);
  const { w, h } = m, ideal = Math.sqrt(4 * sigma * sigma + 1);
  let lower = Math.floor(ideal), a = Float32Array.from(m.data), b = new Float32Array(a.length);
  if (lower % 2 === 0) lower--;
  const few = Math.round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4));
  for (let pass = 0; pass < 3; pass++) {
    const r = ((pass < few ? lower : lower + 2) - 1) / 2;
    if (r < 1) continue;
    boxPass(a, b, h, w, 1, w, r);
    boxPass(b, a, w, h, w, 1, r);
  }
  return { w, h, data: a };
}

/**
 * `map` smoothed along the edges of `guide`, a map of its size that may be
 * `map` itself (the guided filter, He, Sun and Tang 2010): within each square
 * window of 2 * `radius` + 1 cells, the result is the straight line of
 * `guide` that fits `map` best, and a cell takes the mean of its windows'
 * lines. `eps` is in the guide's squared units: where the guide's variance in
 * a window is well over it, as across an edge, the edge is kept; well under
 * it, the map is smoothed to about its box mean taken twice. `radius` is a
 * whole number of cells, 0 for a copy. Edges held, and a window reaches no
 * further along an axis than the map is long. Running means, so the cost
 * does not grow with `radius`.
 */
function guidedFilter(map, guide, radius, eps) {
  alike(map, guide, 'guidedFilter');
  if (!(Number.isInteger(radius) && radius >= 0)) throw new RangeError(`guidedFilter: radius must be a whole number of cells, 0 or more, got ${radius}`);
  if (!(eps > 0 && Number.isFinite(eps))) throw new RangeError(`guidedFilter: eps must be a positive finite number, got ${eps}`);
  const { w, h } = map, P = map.data, I = guide.data, n = P.length;
  for (const [what, data] of [['map', P], ['guide', I]]) {
    for (let p = 0; p < n; p++) if (!Number.isFinite(data[p])) throw new RangeError(`guidedFilter: ${what} cell (${p % w}, ${Math.floor(p / w)}) must be finite, got ${data[p]}`);
  }
  if (radius === 0) return { w, h, data: Float32Array.from(P) };
  // boxPass sets up over its radius on every line; held to the map, that set-up stays within the cells.
  const rx = Math.min(radius, w - 1), ry = Math.min(radius, h - 1), across = new Float64Array(n);
  const box = (a) => { boxPass(a, across, h, w, 1, w, rx); boxPass(across, a, w, h, w, 1, ry); return a; };
  const meanI = box(Float64Array.from(I)), meanP = box(Float64Array.from(P));
  const a = new Float64Array(n), b = new Float64Array(n);
  for (let p = 0; p < n; p++) { a[p] = I[p] * P[p]; b[p] = I[p] * I[p]; }
  box(a);
  box(b);
  for (let p = 0; p < n; p++) {
    a[p] = (a[p] - meanI[p] * meanP[p]) / (Math.max(0, b[p] - meanI[p] * meanI[p]) + eps);
    b[p] = meanP[p] - a[p] * meanI[p];
  }
  box(a);
  box(b);
  const out = new Float32Array(n);
  for (let p = 0; p < n; p++) out[p] = a[p] * I[p] + b[p];
  return { w, h, data: out };
}

/**
 * `m` dragged down the slopes of another map: each cell takes the fold of
 * the values found from it up the slope of `slope`, at `samples` places
 * (default 16, at most 64) along a line `reach` cells long (default 8) where
 * that slope is an average one, shorter where it is gentle and at most twice
 * as long where it is steep. `mode` is the fold: 'mean' (default) smears,
 * 'min' eats what is high away, 'max' spreads it. Wear made this way is
 * uneven and lopsided: a rough `slope` chips an edge, and a ramp drags
 * everything one way. A flat `slope` leaves `m` as it is.
 */
function slopeBlur(m, slope, opt = {}) {
  alike(m, slope, 'slopeBlur');
  const { reach = 8, samples = 16, mode = 'mean' } = opt;
  amount(reach, 'slopeBlur', 'reach');
  if (!(Number.isInteger(samples) && samples >= 1 && samples <= 64)) throw new RangeError(`slopeBlur: samples must be a whole number from 1 to 64, got ${samples}`);
  if (!['mean', 'min', 'max'].includes(mode)) throw new TypeError(`slopeBlur: mode must be 'mean', 'min' or 'max', got ${JSON.stringify(mode)}`);
  const { w, h, data } = m, s = slope.data, gx = new Float32Array(w * h), gy = new Float32Array(w * h), out = Float32Array.from(data);
  let square = 0;
  for (let y = 0, p = 0; y < h; y++) {
    const up = Math.max(0, y - 1) * w, down = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++, p++) {
      gx[p] = (s[y * w + Math.min(w - 1, x + 1)] - s[y * w + Math.max(0, x - 1)]) / 2;
      gy[p] = (s[down + x] - s[up + x]) / 2;
      square += gx[p] * gx[p] + gy[p] * gy[p];
    }
  }
  const average = Math.sqrt(square / (w * h));
  if (average === 0 || reach === 0) return { w, h, data: out };
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      const steep = Math.hypot(gx[p], gy[p]), k = Math.min(2, steep / average) * reach / samples / (steep || 1);
      let fold = data[p];
      for (let i = 1; i <= samples; i++) {
        const u = Math.min(w - 1, Math.max(0, x + gx[p] * k * i)), v = Math.min(h - 1, Math.max(0, y + gy[p] * k * i));
        const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), tx = u - x0;
        const top = data[y0 * w + x0] + (data[y0 * w + x1] - data[y0 * w + x0]) * tx, low = data[y1 * w + x0] + (data[y1 * w + x1] - data[y1 * w + x0]) * tx;
        const found = top + (low - top) * (v - y0);
        fold = mode === 'mean' ? fold + found : mode === 'min' ? Math.min(fold, found) : Math.max(fold, found);
      }
      out[p] = mode === 'mean' ? fold / (samples + 1) : fold;
    }
  }
  return { w, h, data: out };
}

/** A map whose every cell is `fn` of the same cell of each map given: `combine((a, b) => a * b, height, mask)`. */
function combine(fn, ...maps) {
  if (typeof fn !== 'function' || maps.length === 0) throw new TypeError('combine: takes a function, then one map or more');
  for (const m of maps) alike(maps[0], m, 'combine');
  const [a, b, c] = maps.map((m) => m.data), out = new Float32Array(a.length);
  if (maps.length === 1) for (let p = 0; p < out.length; p++) out[p] = fn(a[p]);
  else if (maps.length === 2) for (let p = 0; p < out.length; p++) out[p] = fn(a[p], b[p]);
  else if (maps.length === 3) for (let p = 0; p < out.length; p++) out[p] = fn(a[p], b[p], c[p]);
  else for (let p = 0; p < out.length; p++) out[p] = fn(...maps.map((m) => m.data[p]));
  return { w: maps[0].w, h: maps[0].h, data: out };
}

/**
 * The light a height takes, 0 to 1: the cosine between each cell's facing and
 * `light`, [x, y, z] towards the lamp with y down the map and z out of it
 * (default [-1, -1, 1], from the upper left). `scale` (default 1) is how many
 * cells one unit of height stands: larger is a deeper relief. A flat cell
 * takes the lamp's own height, about 0.58 by default, so light and dark
 * slopes lie to either side of it.
 */
function shade(height, opt = {}) {
  mapOf(height, 'shade');
  const { light = [-1, -1, 1], scale = 1 } = opt;
  if (!(Array.isArray(light) && light.length === 3 && light.every(Number.isFinite) && Math.hypot(...light) > 0)) throw new RangeError('shade: light must be [x, y, z] towards the lamp, not all zero');
  amount(scale, 'shade', 'scale');
  const { w, h, data } = height, out = new Float32Array(w * h), n = Math.hypot(...light), lx = light[0] / n, ly = light[1] / n, lz = light[2] / n;
  for (let y = 0, p = 0; y < h; y++) {
    const up = Math.max(0, y - 1) * w, down = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++, p++) {
      const gx = (data[y * w + Math.min(w - 1, x + 1)] - data[y * w + Math.max(0, x - 1)]) * scale / 2, gy = (data[down + x] - data[up + x]) * scale / 2;
      out[p] = Math.max(0, (lz - gx * lx - gy * ly) / Math.sqrt(gx * gx + gy * gy + 1));
    }
  }
  return { w, h, data: out };
}

/** How far each cell of a height stands above its surroundings, `sigma` cells wide: over 0 on what stands out, where wear and light catch, and under 0 in the hollows, where dirt and shadow sit. */
function relief(height, sigma) {
  const soft = blur(mapOf(height, 'relief'), sigma);
  for (let p = 0; p < soft.data.length; p++) soft.data[p] = height.data[p] - soft.data[p];
  return soft;
}

// Exact 1D squared Euclidean distance transform (Felzenszwalb and Huttenlocher 2012) over n samples.
function edt1d(f, n, out, v, z) {
  let k = -1;
  for (let q = 0; q < n; q++) {
    const fq = f[q];
    if (fq === Infinity) continue;
    if (k < 0) {
      k = 0; v[0] = q; z[0] = -Infinity; z[1] = Infinity;
      continue;
    }
    let s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]));
    while (s <= z[k]) {
      k--;
      s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]));
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  if (k < 0) { out.fill(Infinity, 0, n); return; }
  for (let q = 0, i = 0; q < n; q++) {
    while (z[i + 1] < q) i++;
    const d = q - v[i];
    out[q] = d * d + f[v[i]];
  }
}

function edt2d(w, h, pred) {
  const max = Math.max(w, h);
  const f = new Float64Array(max), row = new Float64Array(max), v = new Int32Array(max), z = new Float64Array(max + 1);
  const grid = new Float64Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const base = y * w;
    for (let x = 0; x < w; x++) f[x] = pred(base + x) ? 0 : Infinity;
    edt1d(f, w, row, v, z);
    for (let x = 0; x < w; x++) grid[base + x] = row[x];
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, row, v, z);
    for (let y = 0; y < h; y++) out[y * w + x] = Math.sqrt(row[y]);
  }
  return out;
}

/**
 * Exact 2D Euclidean distance in cells from every cell of `m` to the nearest
 * cell at or above `opt.threshold` (default 0.5), in linear O(w * h) time
 * (Felzenszwalb and Huttenlocher 2012). With `opt.signed: true`, returns signed
 * distance to the mask's cell-edge boundary: positive outside, negative inside.
 */
function distance(m, opt = {}) {
  mapOf(m, 'distance');
  const { threshold = 0.5, signed = false } = opt;
  amount(threshold, 'distance', 'threshold');
  if (typeof signed !== 'boolean') throw new TypeError(`distance: signed must be true or false, got ${typeof signed}`);
  const { w, h, data } = m;
  const outside = edt2d(w, h, (p) => data[p] >= threshold);
  if (!signed) return { w, h, data: outside };
  const inside = edt2d(w, h, (p) => data[p] < threshold);
  for (let p = 0; p < outside.length; p++) {
    outside[p] = outside[p] > 0 ? outside[p] - 0.5 : inside[p] > 0 ? 0.5 - inside[p] : -Infinity;
  }
  return { w, h, data: outside };
}

function buildSat(data, w, h, who) {
  const stride = w + 1, table = new Float64Array(stride * (h + 1));
  for (let y = 0, p = 0; y < h; y++) {
    let row = 0;
    const prev = y * stride, cur = prev + stride;
    for (let x = 0; x < w; x++, p++) {
      const v = data[p];
      if (!Number.isFinite(v)) throw new RangeError(`${who}: cell (${x}, ${y}) must be finite, got ${v}`);
      row += v;
      table[cur + x + 1] = table[prev + x + 1] + row;
    }
  }
  return table;
}

function satRead(table, w, h, u, v) {
  const stride = w + 1;
  const cx = u <= 0 ? 0 : u >= w ? w : u;
  const cy = v <= 0 ? 0 : v >= h ? h : v;
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const fx = cx - x0, fy = cy - y0;
  if (fx === 0 && fy === 0) return table[y0 * stride + x0];
  const x1 = x0 < w ? x0 + 1 : w, y1 = y0 < h ? y0 + 1 : h;
  const a = y0 * stride, b = y1 * stride;
  const top = table[a + x0] + (table[a + x1] - table[a + x0]) * fx;
  const low = table[b + x0] + (table[b + x1] - table[b + x0]) * fx;
  return top + (low - top) * fy;
}

/**
 * A Float64Array summed-area table over `m`, { w, h, table, sum, mean }:
 * `sum(x0, y0, x1, y1)` integrates [x0, x1] x [y0, y1] clamped to the map in
 * O(1), and `mean(x, y, r)` averages the continuous (2r + 1) x (2r + 1) box
 * round cell (x, y) without Float32 cancellation on full-frame grids.
 */
function summedArea(m) {
  mapOf(m, 'summedArea');
  const { w, h, data } = m, table = buildSat(data, w, h, 'summedArea');
  const sum = (x0, y0, x1, y1) => {
    if (![x0, y0, x1, y1].every(Number.isFinite)) throw new RangeError(`summedArea.sum: bounds must be finite numbers, got ${x0}, ${y0}, ${x1}, ${y1}`);
    const ax = Math.max(0, Math.min(w, x0)), bx = Math.max(0, Math.min(w, x1));
    const ay = Math.max(0, Math.min(h, y0)), by = Math.max(0, Math.min(h, y1));
    if (bx <= ax || by <= ay) return 0;
    return satRead(table, w, h, bx, by) - satRead(table, w, h, ax, by) - satRead(table, w, h, bx, ay) + satRead(table, w, h, ax, ay);
  };
  const mean = (x, y, r = 0) => {
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r) && r >= 0)) {
      throw new RangeError(`summedArea.mean: x, y and non-negative r must be finite, got ${x}, ${y}, ${r}`);
    }
    const ax = Math.max(0, Math.min(w, x - r)), bx = Math.max(0, Math.min(w, x + 1 + r));
    const ay = Math.max(0, Math.min(h, y - r)), by = Math.max(0, Math.min(h, y + 1 + r));
    const area = (bx - ax) * (by - ay);
    return area > 0 ? (satRead(table, w, h, bx, by) - satRead(table, w, h, ax, by) - satRead(table, w, h, bx, ay) + satRead(table, w, h, ax, ay)) / area : 0;
  };
  return { w, h, table, sum, mean };
}

/**
 * Thin-lens Circle of Confusion radius in cells for a positive `depth` map:
 * `min(max, aperture * |z - focus| / z)`, 0 at `focus` (default 1) and capped
 * at `max` (default 64) for `aperture` (default 8).
 */
function coc(depth, opt = {}) {
  mapOf(depth, 'coc');
  const { focus = 1, aperture = 8, max = 64 } = opt;
  if (!(Number.isFinite(focus) && focus > 0)) throw new RangeError(`coc: focus must be a positive finite depth, got ${focus}`);
  if (!(Number.isFinite(aperture) && aperture >= 0)) throw new RangeError(`coc: aperture must be a finite number, 0 or more, got ${aperture}`);
  if (!(Number.isFinite(max) && max >= 0)) throw new RangeError(`coc: max must be a finite number of cells, 0 or more, got ${max}`);
  const { w, h, data } = depth, out = new Float32Array(w * h);
  for (let p = 0; p < out.length; p++) {
    const z = data[p];
    if (!(Number.isFinite(z) && z > 0)) throw new RangeError(`coc: depth must be positive and finite at every cell, got ${z}`);
    out[p] = Math.min(max, aperture * Math.abs(z - focus) / z);
  }
  return { w, h, data: out };
}

/**
 * `m` blurred at each cell by `radius` — a non-negative number, `(x, y) => r`
 * or a map of radii such as `coc(depth)` or scaled `distance(mask)` — in O(1)
 * per cell and pass via Float64 summed-area tables (`opt.passes` 1 to 4, default 1).
 */
function variableBlur(m, radius, opt = {}) {
  mapOf(m, 'variableBlur');
  const { passes = 1 } = opt;
  if (!(Number.isInteger(passes) && passes >= 1 && passes <= 4)) {
    throw new RangeError(`variableBlur: passes must be a whole number from 1 to 4, got ${passes}`);
  }
  const { w, h } = m, n = w * h, radii = new Float32Array(n), scale = 1 / Math.sqrt(passes);
  if (typeof radius === 'number') {
    if (!(Number.isFinite(radius) && radius >= 0)) throw new RangeError(`variableBlur: radius must be a finite number of cells, 0 or more, got ${radius}`);
    radii.fill(radius * scale);
  } else if (typeof radius === 'function') {
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const r = radius(x, y);
        if (!(Number.isFinite(r) && r >= 0)) throw new RangeError(`variableBlur: radius at (${x}, ${y}) must be 0 or more, got ${r}`);
        radii[p] = r * scale;
      }
    }
  } else {
    alike(m, radius, 'variableBlur');
    for (let p = 0; p < n; p++) {
      const r = radius.data[p];
      if (!(Number.isFinite(r) && r >= 0)) throw new RangeError(`variableBlur: radius must be 0 or more at every cell, got ${r}`);
      radii[p] = r * scale;
    }
  }
  const cur = Float32Array.from(m.data), next = new Float32Array(n), stride = w + 1;
  for (let pass = 0; pass < passes; pass++) {
    const table = buildSat(cur, w, h, 'variableBlur');
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const r = radii[p];
        if (r === 0) { next[p] = cur[p]; continue; }
        const ax = x > r ? x - r : 0, bx = x + 1 + r < w ? x + 1 + r : w;
        const ay = y > r ? y - r : 0, by = y + 1 + r < h ? y + 1 + r : h;
        const ax0 = ax | 0, bx0 = bx | 0, ay0 = ay | 0, by0 = by | 0;
        const afx = ax - ax0, bfx = bx - bx0, afy = ay - ay0, bfy = by - by0;
        const ax1 = ax0 < w ? ax0 + 1 : w, bx1 = bx0 < w ? bx0 + 1 : w;
        const rA0 = ay0 * stride, rA1 = (ay0 < h ? ay0 + 1 : h) * stride;
        const rB0 = by0 * stride, rB1 = (by0 < h ? by0 + 1 : h) * stride;
        const c00 = table[rA0 + ax0] + (table[rA0 + ax1] - table[rA0 + ax0]) * afx + (table[rA1 + ax0] + (table[rA1 + ax1] - table[rA1 + ax0]) * afx - (table[rA0 + ax0] + (table[rA0 + ax1] - table[rA0 + ax0]) * afx)) * afy;
        const c10 = table[rA0 + bx0] + (table[rA0 + bx1] - table[rA0 + bx0]) * bfx + (table[rA1 + bx0] + (table[rA1 + bx1] - table[rA1 + bx0]) * bfx - (table[rA0 + bx0] + (table[rA0 + bx1] - table[rA0 + bx0]) * bfx)) * afy;
        const c01 = table[rB0 + ax0] + (table[rB0 + ax1] - table[rB0 + ax0]) * afx + (table[rB1 + ax0] + (table[rB1 + ax1] - table[rB1 + ax0]) * afx - (table[rB0 + ax0] + (table[rB0 + ax1] - table[rB0 + ax0]) * afx)) * bfy;
        const c11 = table[rB0 + bx0] + (table[rB0 + bx1] - table[rB0 + bx0]) * bfx + (table[rB1 + bx0] + (table[rB1 + bx1] - table[rB1 + bx0]) * bfx - (table[rB0 + bx0] + (table[rB0 + bx1] - table[rB0 + bx0]) * bfx)) * bfy;
        next[p] = (c11 - c01 - c10 + c00) / ((bx - ax) * (by - ay));
      }
    }
    cur.set(next);
  }
  return { w, h, data: cur };
}

// Display bytes to linear light, and linear light in 4096 steps back to bytes.
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => toLinear(v / 255));
const BYTE = Uint8Array.from({ length: 4097 }, (_, v) => Math.round(toSRGB(v / 4096) * 255));
const byte = (linear) => BYTE[Math.round(Math.min(1, Math.max(0, linear)) * 4096)];

function ditherOpt(opt, who) {
  if (!opt || typeof opt !== 'object' || Array.isArray(opt)) throw new TypeError(`${who}: opt must be an options object`);
  const { R, dither = 1, name = 'dither' } = opt;
  if (!(Number.isFinite(dither) && dither >= 0 && dither <= 1)) throw new RangeError(`${who}: dither must be a number in [0, 1], got ${dither}`);
  if (dither > 0 && typeof R !== 'function') throw new TypeError(`${who}: dither requires an addressed source R from rng(seed)`);
  if (typeof name !== 'string') throw new TypeError(`${who}: name must be a string, got ${typeof name}`);
  return { R, dither, name };
}

/**
 * The map as an image `show` draws, { w, h, channels: 3, data }: each cell's
 * value, held to 0..1, read through `stops`, colours from the one at 0 to the
 * one at 1, evenly spaced and mixed in linear light. Pass `{ R, dither, name }`
 * to blue-noise dither continuous sRGB tones before 8-bit rounding.
 */
function toImage(m, stops, opt) {
  mapOf(m, 'toImage');
  if (!(Array.isArray(stops) && stops.length >= 1)) throw new TypeError('toImage: stops must be a list of one colour or more, such as [\'#2b2b2b\', \'#d8d2c4\']');
  const colours = stops.map((s) => rgb(s).slice(0, 3).map(toLinear));
  // `dither: 0` takes the undithered path below, bit for bit the same as leaving `opt` out.
  const dithered = opt === undefined ? null : ditherOpt(opt, 'toImage');
  if (dithered && dithered.dither > 0) {
    const { R, dither, name } = dithered;
    const { w, h } = m, last = colours.length - 1, data = new Uint8Array(w * h * 3);
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const u = Math.min(1, Math.max(0, m.data[p])) * last, i = last ? Math.min(last - 1, Math.floor(u)) : 0;
        const a = colours[i], b = colours[i + 1] || a, f = u - i;
        const n = dither > 0 ? dither * (blue2(R, x, y, name) - 0.5) : 0;
        for (let c = 0; c < 3; c++) {
          data[p * 3 + c] = Math.min(255, Math.max(0, Math.round(255 * toSRGB(a[c] + (b[c] - a[c]) * f) + n)));
        }
      }
    }
    return { w, h, channels: 3, data };
  }
  const STEPS = 1024, table = new Uint8Array((STEPS + 1) * 3);
  for (let k = 0; k <= STEPS; k++) {
    const u = k / STEPS * (colours.length - 1), i = Math.min(colours.length - 2, Math.floor(u)), a = colours[Math.max(0, i)], b = colours[i + 1] || a;
    for (let c = 0; c < 3; c++) table[k * 3 + c] = byte(a[c] + (b[c] - a[c]) * (u - i));
  }
  const data = new Uint8Array(m.data.length * 3);
  for (let p = 0; p < m.data.length; p++) {
    const k = Math.round(Math.min(1, Math.max(0, m.data[p])) * STEPS) * 3;
    data[p * 3] = table[k]; data[p * 3 + 1] = table[k + 1]; data[p * 3 + 2] = table[k + 2];
  }
  return { w: m.w, h: m.h, channels: 3, data };
}

/** The RGB image `img` with `colour` laid over it by `mask`: 0 leaves a pixel, 1 replaces it, mixed in linear light. Pass `{ R, dither, name }` to blue-noise dither the mix. */
function over(img, colour, mask, opt) {
  mapOf(mask, 'over');
  if (!(img && img.data instanceof Uint8Array && img.channels === 3 && img.w === mask.w && img.h === mask.h)) throw new TypeError('over: takes an RGB image from toImage and a mask of its size');
  const tint = rgb(colour).slice(0, 3).map(toLinear), data = new Uint8Array(img.data.length);
  // `dither: 0` takes the undithered path below, bit for bit the same as leaving `opt` out.
  const dithered = opt === undefined ? null : ditherOpt(opt, 'over');
  if (dithered && dithered.dither > 0) {
    const { R, dither, name } = dithered;
    for (let y = 0, p = 0; y < img.h; y++) {
      for (let x = 0; x < img.w; x++, p++) {
        const k = Math.min(1, Math.max(0, mask.data[p]));
        const n = k > 0 && dither > 0 ? dither * (blue2(R, x, y, name) - 0.5) : 0;
        for (let c = 0; c < 3; c++) {
          const v = LINEAR[img.data[p * 3 + c]];
          data[p * 3 + c] = k === 0 ? img.data[p * 3 + c] : Math.min(255, Math.max(0, Math.round(255 * toSRGB(v + (tint[c] - v) * k) + n)));
        }
      }
    }
    return { w: img.w, h: img.h, channels: 3, data };
  }
  for (let p = 0; p < mask.data.length; p++) {
    const k = Math.min(1, Math.max(0, mask.data[p]));
    for (let c = 0; c < 3; c++) { const v = LINEAR[img.data[p * 3 + c]]; data[p * 3 + c] = k === 0 ? img.data[p * 3 + c] : byte(v + (tint[c] - v) * k); }
  }
  return { w: img.w, h: img.h, channels: 3, data };
}

/**
 * Multi-scale pull-push + isotropic 9-point harmonic diffusion inpainting over
 * masked cells (`mask >= threshold`, or `alpha === 0` when `mask` is null on a
 * 4-channel RGBA image). Accepts either `{ w, h, channels, data: Uint8Array }`
 * or a scalar map `{ w, h, data: Float32Array }`, leaving every unmasked cell
 * bit-identical.
 */
function inpaintMask(img, mask, opt = {}) {
  if (opt !== undefined && (!opt || typeof opt !== 'object' || Array.isArray(opt))) {
    throw new TypeError('inpaintMask: opt must be an options object');
  }
  const { threshold = 0.5, passes = 24 } = opt;
  if (!(Number.isFinite(threshold) && threshold > 0 && threshold <= 1)) {
    throw new RangeError(`inpaintMask: threshold must be in (0, 1], got ${threshold}`);
  }
  if (!(Number.isInteger(passes) && passes >= 1 && passes <= 200)) {
    throw new RangeError(`inpaintMask: passes must be a whole number from 1 to 200, got ${passes}`);
  }
  const isMap = Boolean(img && img.data instanceof Float32Array && Number.isInteger(img.w) && img.w >= 1 && Number.isInteger(img.h) && img.h >= 1 && img.data.length === img.w * img.h);
  const isImg = Boolean(!isMap && img && img.data instanceof Uint8Array && Number.isInteger(img.w) && img.w >= 1 && Number.isInteger(img.h) && img.h >= 1 && [1, 3, 4].includes(img.channels) && img.data.length === img.w * img.h * img.channels);
  if (!isMap && !isImg) {
    throw new TypeError('inpaintMask: takes a solved image { w, h, channels, data } or a map { w, h, data }');
  }
  const { w, h } = img;
  sized(w, h, 'inpaintMask');
  const n = w * h, hole0 = new Uint8Array(n);
  if (mask == null) {
    if (!(isImg && img.channels === 4)) {
      throw new TypeError('inpaintMask: mask is required unless img is a 4-channel RGBA image');
    }
    for (let p = 0; p < n; p++) if (img.data[p * 4 + 3] === 0) hole0[p] = 1;
  } else if (typeof mask === 'function') {
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const raw = mask(x, y);
        const mv = typeof raw === 'boolean' ? (raw ? 1 : 0) : amount(raw, 'inpaintMask', `mask(${x}, ${y})`);
        if (mv >= threshold) hole0[p] = 1;
      }
    }
  } else if (mask instanceof Uint8Array || mask instanceof Uint8ClampedArray || mask instanceof Float32Array || mask instanceof Float64Array) {
    if (mask.length !== n) throw new RangeError(`inpaintMask: mask length must be ${n}, got ${mask.length}`);
    for (let p = 0; p < n; p++) {
      const mv = amount(mask[p], 'inpaintMask', 'mask');
      if (mv >= threshold) hole0[p] = 1;
    }
  } else if (mask && typeof mask === 'object' && (mask.data instanceof Uint8Array || mask.data instanceof Uint8ClampedArray || mask.data instanceof Float32Array || mask.data instanceof Float64Array)) {
    sized(mask.w, mask.h, 'inpaintMask');
    if (mask.data.length !== mask.w * mask.h) throw new RangeError(`inpaintMask: mask data length must be ${mask.w * mask.h}, got ${mask.data.length}`);
    if (mask.w !== w || mask.h !== h) throw new RangeError(`inpaintMask: mask size ${mask.w} x ${mask.h} must match image ${w} x ${h}`);
    for (let p = 0; p < n; p++) {
      const mv = amount(mask.data[p], 'inpaintMask', 'mask');
      if (mv >= threshold) hole0[p] = 1;
    }
  } else {
    mapOf(mask, 'inpaintMask');
  }

  let holeCount = 0;
  for (let p = 0; p < n; p++) holeCount += hole0[p];
  if (holeCount === 0) {
    return isMap ? { w, h, data: img.data.slice() } : { w, h, channels: img.channels, data: img.data.slice() };
  }

  const planes = isMap ? 1 : (img.channels === 1 ? 1 : 3);
  const vals0 = Array.from({ length: planes }, () => new Float32Array(n));
  const wt0 = new Float32Array(n);
  const holeL0 = new Uint8Array(n);
  let knownAny = false;
  for (let p = 0; p < n; p++) {
    if (hole0[p]) { holeL0[p] = 1; continue; }
    if (isMap) {
      const v = amount(img.data[p], 'inpaintMask', 'cell');
      vals0[0][p] = v; wt0[p] = 1; knownAny = true;
    } else if (img.channels === 1) {
      vals0[0][p] = img.data[p] / 255; wt0[p] = 1; knownAny = true;
    } else {
      const o = p * img.channels;
      const a = img.channels === 4 ? img.data[o + 3] / 255 : 1;
      if (a <= 0) { holeL0[p] = 1; continue; }
      vals0[0][p] = LINEAR[img.data[o]];
      vals0[1][p] = LINEAR[img.data[o + 1]];
      vals0[2][p] = LINEAR[img.data[o + 2]];
      wt0[p] = a;
      knownAny = true;
    }
  }
  if (!knownAny) {
    return isMap ? { w, h, data: img.data.slice() } : { w, h, channels: img.channels, data: img.data.slice() };
  }

  const levels = [{ w, h, hole: holeL0, vals: vals0, wt: wt0 }];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const prev = levels[levels.length - 1];
    const cw = (prev.w + 1) >> 1, ch = (prev.h + 1) >> 1, cn = cw * ch;
    const chole = new Uint8Array(cn), cwt = new Float32Array(cn);
    const cvals = Array.from({ length: planes }, () => new Float32Array(cn));
    for (let cy = 0, cp = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++, cp++) {
        let sw = 0;
        for (let dy = 0; dy < 2; dy++) {
          const fy = cy * 2 + dy;
          if (fy >= prev.h) continue;
          for (let dx = 0; dx < 2; dx++) {
            const fx = cx * 2 + dx;
            if (fx >= prev.w) continue;
            const fp = fy * prev.w + fx, fw = prev.wt[fp];
            if (fw <= 0) continue;
            sw += fw;
            for (let c = 0; c < planes; c++) cvals[c][cp] += prev.vals[c][fp] * fw;
          }
        }
        if (sw > 0) {
          for (let c = 0; c < planes; c++) cvals[c][cp] /= sw;
          cwt[cp] = 1;
        } else {
          chole[cp] = 1;
        }
      }
    }
    levels.push({ w: cw, h: ch, hole: chole, vals: cvals, wt: cwt });
  }

  for (let lv = levels.length - 1; lv >= 0; lv--) {
    const cur = levels[lv], lw = cur.w, lh = cur.h, ln = lw * lh;
    if (lv < levels.length - 1) {
      const coarse = levels[lv + 1], cw = coarse.w, ch = coarse.h;
      for (let y = 0, p = 0; y < lh; y++) {
        const gy = Math.min(ch - 1, Math.max(0, (y + 0.5) * 0.5 - 0.5));
        const y0 = Math.floor(gy), y1 = Math.min(ch - 1, y0 + 1), fy = gy - y0;
        for (let x = 0; x < lw; x++, p++) {
          if (!cur.hole[p]) continue;
          const gx = Math.min(cw - 1, Math.max(0, (x + 0.5) * 0.5 - 0.5));
          const x0 = Math.floor(gx), x1 = Math.min(cw - 1, x0 + 1), fx = gx - x0;
          const a = y0 * cw + x0, b = y0 * cw + x1, c0 = y1 * cw + x0, d = y1 * cw + x1;
          for (let c = 0; c < planes; c++) {
            const cv = coarse.vals[c];
            const top = cv[a] + (cv[b] - cv[a]) * fx;
            const bot = cv[c0] + (cv[d] - cv[c0]) * fx;
            cur.vals[c][p] = top + (bot - top) * fy;
          }
        }
      }
    }
    let hc = 0;
    for (let p = 0; p < ln; p++) hc += cur.hole[p];
    if (hc === 0) continue;
    const holes = new Int32Array(hc);
    for (let p = 0, k = 0; p < ln; p++) if (cur.hole[p]) holes[k++] = p;
    for (let sweep = 0; sweep < passes; sweep++) {
      const rev = (sweep & 1) === 1;
      for (let idx = 0; idx < hc; idx++) {
        const p = holes[rev ? hc - 1 - idx : idx];
        const x = p % lw, y = (p - x) / lw;
        let sw = 0, s0 = 0, s1 = 0, s2 = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= lh) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= lw) continue;
            const np = ny * lw + nx;
            const nw = dx === 0 || dy === 0 ? 1 : 0.5;
            sw += nw;
            s0 += cur.vals[0][np] * nw;
            if (planes > 1) { s1 += cur.vals[1][np] * nw; s2 += cur.vals[2][np] * nw; }
          }
        }
        if (sw > 0) {
          cur.vals[0][p] = s0 / sw;
          if (planes > 1) { cur.vals[1][p] = s1 / sw; cur.vals[2][p] = s2 / sw; }
        }
      }
    }
  }

  const out = img.data.slice();
  for (let p = 0; p < n; p++) {
    if (!hole0[p]) continue;
    if (isMap) {
      out[p] = vals0[0][p];
    } else if (img.channels === 1) {
      out[p] = Math.round(Math.min(1, Math.max(0, vals0[0][p])) * 255);
    } else {
      const o = p * img.channels;
      out[o] = byte(vals0[0][p]);
      out[o + 1] = byte(vals0[1][p]);
      out[o + 2] = byte(vals0[2][p]);
      if (img.channels === 4) out[o + 3] = 255;
    }
  }
  return isMap ? { w, h, data: out } : { w, h, channels: img.channels, data: out };
}

/**
 * Inflate a 2D silhouette (either a scalar mask `{ w, h, data }` with inside > 0.5
 * or closed polygon ring(s) `[[[x, y], ...], ...]` with `{ w, h, box }`) into a
 * smooth 2.5D height + unit normal field `{ w, h, height, nx, ny, nz, mask }`.
 */
function inflateOutline(input, opt = {}) {
  if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) {
    throw new TypeError('inflateOutline: opt must be an options object');
  }
  let maskMap;
  if (input && input.data instanceof Float32Array && Number.isInteger(input.w) && Number.isInteger(input.h) && input.data.length === input.w * input.h) {
    sized(input.w, input.h, 'inflateOutline');
    maskMap = fill(input.w, input.h, (x, y) => (input.data[y * input.w + x] > 0.5 ? 1 : 0));
  } else if (
    (Array.isArray(input) && input.length > 0)
    || (input && typeof input === 'object' && (Array.isArray(input.outer) || Array.isArray(input.points)))
  ) {
    const polyInput = Array.isArray(input)
      ? input
      : [input.outer || input.points, ...(Array.isArray(input.holes) ? input.holes : [])];
    const rings = Array.isArray(polyInput[0]) && Array.isArray(polyInput[0][0]) ? polyInput : [polyInput];
    for (const r of rings) {
      if (!Array.isArray(r) || r.length < 3 || !r.every((p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
        throw new TypeError('inflateOutline: rings must be closed polygons of at least 3 finite [x, y] points');
      }
    }
    const { w = 128, h = 128 } = opt;
    const box = opt.box ?? opt.bounds ?? [0, 0, w, h];
    sized(w, h, 'inflateOutline');
    if (!(Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)) {
      throw new RangeError('inflateOutline: box must be [x, y, w, h] with positive width and height');
    }
    const [bx, by, bw, bh] = box;
    const data = new Float32Array(w * h);
    for (let j = 0; j < h; j++) {
      const py = by + ((j + 0.5) / h) * bh;
      const xs = [];
      for (const r of rings) {
        for (let k = 0, m = r.length - 1; k < r.length; m = k++) {
          const [x0, y0] = r[m], [x1, y1] = r[k];
          if ((y0 > py) !== (y1 > py)) xs.push(x0 + ((py - y0) * (x1 - x0)) / (y1 - y0));
        }
      }
      if (!xs.length) continue;
      xs.sort((a, b) => a - b);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const c0 = Math.max(0, Math.ceil(((xs[s] - bx) / bw) * w - 0.5));
        const c1 = Math.min(w - 1, Math.floor(((xs[s + 1] - bx) / bw) * w - 0.5));
        for (let i = c0; i <= c1; i++) data[j * w + i] = 1;
      }
    }
    maskMap = { w, h, data };
  } else {
    throw new TypeError('inflateOutline: input must be a mask { w, h, data } or closed polygon ring(s)');
  }

  const { w, h } = maskMap, n = w * h;
  const { radius = null, height: heightScale = 1, smooth = 1.5, profile = 'sphere' } = opt;
  if (radius !== null && !(Number.isFinite(radius) && radius > 0)) {
    throw new RangeError(`inflateOutline: radius must be a number over 0, got ${radius}`);
  }
  if (!(Number.isFinite(heightScale) && heightScale > 0)) {
    throw new RangeError(`inflateOutline: height must be a number over 0, got ${heightScale}`);
  }
  if (!(Number.isFinite(smooth) && smooth >= 0)) {
    throw new RangeError(`inflateOutline: smooth must be 0 or more, got ${smooth}`);
  }
  if (profile !== 'sphere' && profile !== 'pillow' && profile !== 'ridge') {
    throw new RangeError(`inflateOutline: profile must be 'sphere', 'pillow' or 'ridge', got ${JSON.stringify(profile)}`);
  }

  const outside = fill(w, h, (x, y) => (maskMap.data[y * w + x] > 0.5 ? 0 : 1));
  const dist = distance(outside).data;
  let maxD = 0;
  for (let p = 0; p < n; p++) if (Number.isFinite(dist[p]) && dist[p] > maxD) maxD = dist[p];
  const refR = radius ?? Math.max(1, maxD);
  const hRaw = new Float32Array(n);
  if (maxD > 0 && maxD < Infinity) {
    for (let p = 0; p < n; p++) {
      if (maskMap.data[p] <= 0.5) continue;
      const u = Math.min(1, Math.max(0, dist[p] / refR));
      if (profile === 'sphere') hRaw[p] = Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u)));
      else if (profile === 'pillow') hRaw[p] = 1 - (1 - u) ** 3;
      else hRaw[p] = u;
    }
  } else if (maxD === Infinity) {
    hRaw.fill(1);
  }
  const heightMap = smooth > 0 ? blur({ w, h, data: hRaw }, smooth) : { w, h, data: hRaw };
  for (let p = 0; p < n; p++) if (maskMap.data[p] <= 0.5) heightMap.data[p] = 0;

  const nxData = new Float32Array(n), nyData = new Float32Array(n), nzData = new Float32Array(n);
  const scaleZ = heightScale * refR;
  const hd = heightMap.data;
  for (let y = 0, p = 0; y < h; y++) {
    const ym = Math.max(0, y - 1), yp = Math.min(h - 1, y + 1), dySpan = Math.max(1, yp - ym);
    for (let x = 0; x < w; x++, p++) {
      if (maskMap.data[p] <= 0.5) continue;
      const xm = Math.max(0, x - 1), xp = Math.min(w - 1, x + 1), dxSpan = Math.max(1, xp - xm);
      const dzdx = ((hd[y * w + xp] - hd[y * w + xm]) * scaleZ) / dxSpan;
      const dzdy = ((hd[yp * w + x] - hd[ym * w + x]) * scaleZ) / dySpan;
      // Map y grows down (matching shade()): outward normal is (-dz/dx, -dz/dy, 1).
      const vx = -dzdx, vy = -dzdy, vz = 1;
      const len = Math.hypot(vx, vy, vz) || 1;
      nxData[p] = vx / len; nyData[p] = vy / len; nzData[p] = vz / len;
    }
  }
  return {
    w, h,
    height: heightMap,
    nx: { w, h, data: nxData },
    ny: { w, h, data: nyData },
    nz: { w, h, data: nzData },
    mask: maskMap,
  };
}

/**
 * Evaluate directional + wrap + rim + Blinn-Phong specular shading in `[0, 1]`
 * from a 3D surface normal buffer: accepts `{ nx, ny, nz }` maps (from
 * `inflateOutline`) or `{ w, h, normal, hit? }` (from `marchSdf` in `core/solid.js`).
 */
function shadeNormal(normals, opt = {}) {
  if (!normals || typeof normals !== 'object') {
    throw new TypeError('shadeNormal: takes { nx, ny, nz } maps or { w, h, normal, hit? } from marchSdf');
  }
  if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) {
    throw new TypeError('shadeNormal: opt must be an options object');
  }
  const {
    light = [-0.5, -0.5, 0.7],
    view = [0, 0, 1],
    ambient = 0.15,
    wrap = 0.2,
    spec: rawSpec = 0,
    specular,
    shininess = 24,
    rim = 0,
  } = opt;
  const spec = specular !== undefined ? specular : rawSpec;
  if (!Array.isArray(light) || light.length !== 3 || !light.every(Number.isFinite) || Math.hypot(...light) === 0) {
    throw new RangeError('shadeNormal: light must be a non-zero finite [x, y, z] vector');
  }
  if (!Array.isArray(view) || view.length !== 3 || !view.every(Number.isFinite) || Math.hypot(...view) === 0) {
    throw new RangeError('shadeNormal: view must be a non-zero finite [x, y, z] vector');
  }
  if (!(Number.isFinite(ambient) && ambient >= 0 && ambient <= 1)) throw new RangeError(`shadeNormal: ambient must be in [0, 1], got ${ambient}`);
  if (!(Number.isFinite(wrap) && wrap >= 0 && wrap <= 1)) throw new RangeError(`shadeNormal: wrap must be in [0, 1], got ${wrap}`);
  if (!(Number.isFinite(spec) && spec >= 0)) throw new RangeError(`shadeNormal: spec must be 0 or more, got ${spec}`);
  if (!(Number.isFinite(shininess) && shininess > 0)) throw new RangeError(`shadeNormal: shininess must be over 0, got ${shininess}`);
  if (!(Number.isFinite(rim) && rim >= 0)) throw new RangeError(`shadeNormal: rim must be 0 or more, got ${rim}`);

  let w, h, packed = null, nx, ny, nz, hit = null;
  if (normals.normal instanceof Float32Array && Number.isInteger(normals.w) && Number.isInteger(normals.h) && normals.normal.length === normals.w * normals.h * 3) {
    w = normals.w; h = normals.h;
    sized(w, h, 'shadeNormal');
    packed = normals.normal;
    if (normals.hit instanceof Uint8Array && normals.hit.length === w * h) hit = normals.hit;
  } else if (normals.nx && normals.ny && normals.nz) {
    mapOf(normals.nx, 'shadeNormal');
    alike(normals.nx, normals.ny, 'shadeNormal');
    alike(normals.nx, normals.nz, 'shadeNormal');
    w = normals.nx.w; h = normals.nx.h;
    nx = normals.nx.data; ny = normals.ny.data; nz = normals.nz.data;
    if (normals.mask && normals.mask.data instanceof Float32Array && normals.mask.data.length === w * h) hit = normals.mask.data;
  } else {
    throw new TypeError('shadeNormal: takes { nx, ny, nz } maps or { w, h, normal, hit? } from marchSdf');
  }

  const ll = Math.hypot(...light), lx = light[0] / ll, ly = light[1] / ll, lz = light[2] / ll;
  const vl = Math.hypot(...view), vx = view[0] / vl, vy = view[1] / vl, vz = view[2] / vl;
  let hx = lx + vx, hy = ly + vy, hz = lz + vz;
  const hl = Math.hypot(hx, hy, hz) || 1;
  hx /= hl; hy /= hl; hz /= hl;

  const n = w * h, out = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    if (hit && hit[p] <= 0) continue;
    const x = packed ? packed[p * 3] : nx[p];
    const y = packed ? packed[p * 3 + 1] : ny[p];
    const z = packed ? packed[p * 3 + 2] : nz[p];
    if (x === 0 && y === 0 && z === 0) continue;
    const nl = x * lx + y * ly + z * lz;
    const diff = Math.max(0, (nl + wrap) / (1 + wrap));
    let val = ambient + (1 - ambient) * diff;
    if (spec > 0 && nl > 0) {
      const nh = Math.max(0, x * hx + y * hy + z * hz);
      val += spec * (nh ** shininess);
    }
    if (rim > 0) {
      const nv = Math.max(0, x * vx + y * vy + z * vz);
      val += rim * ((1 - nv) ** 2);
    }
    out[p] = Math.min(1, Math.max(0, val));
  }
  return { w, h, data: out };
}

module.exports = { fill, noise, cells, warp, levels, steps, blur, guidedFilter, slopeBlur, combine, shade, relief, inflateOutline, shadeNormal, distance, summedArea, coc, variableBlur, toImage, over, inpaintMask };
