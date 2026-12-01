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

module.exports = { fill, noise, cells, warp, levels, steps, blur, guidedFilter, slopeBlur, combine, shade, relief, distance, summedArea, coc, variableBlur, toImage, over };
