// The stochastic source. ADDRESSED, never sequential.
//
// WHY THERE IS NO STREAM. A sequential generator makes every value a function of
// how many values were drawn before it, so inserting one element moves every
// element after it. On a generic piece people edit constantly -- add a mark,
// delete a row, reorder a layer -- and a stream turns each of those edits into a
// new picture. `R(entity, property, index)` hashes its arguments instead, so a
// value depends on WHAT it is for and not on WHEN it was asked for.
//
// The seed enters once, through `rng(seed)`. Nothing here reads a clock, a
// counter, or anything outside its arguments, which is what makes the whole
// determinism contract hold: (seed, playhead) -> frame, forwards, backwards and
// after a scrub.
//
// Nothing here knows what kind of art a piece makes. `entity` and `property` are
// whatever the caller calls things.

'use strict';

const FNV_PRIME = 16777619;

/** FNV-1a over a string, continuing from `h`. */
function fnv1a(str, h) {
  h = h >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/** murmur3-style finaliser. Without it, near addresses give near values. */
function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h >>> 0, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h >>> 0, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

// Separates the two halves of an address. Load-bearing: without it
// R('ab','c') and R('a','bc') are the same address, and two unrelated
// quantities in a piece move together for no reason anyone could find.
const SEP = String.fromCharCode(0);

/**
 * Build the addressed source for one seed.
 *
 *   const R = rng(7);
 *   R('stroke', 'length', 12)   // always the same number for that address
 *
 * Returns a value in [0, 1). Zero is a seed.
 */
// How many (entity, property) pairs one source will remember. Past this the
// memo stops growing and every further pair takes the long way -- slower, never
// wrong. A piece that builds a fresh entity name per mark would otherwise hold
// one cache entry per mark for the life of the render.
const MEMO_MAX = 8192;

/**
 * A value as a refusal shows it, by its kind where its text would pass for
 * another's (a BigInt reads as a number, an array as its joined items), never
 * throwing for a symbol or an object without toString.
 */
function shown(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'bigint') return `${v}n`;
  if (Array.isArray(v)) return 'an array';
  try { return String(v); } catch { return typeof v; }
}

/**
 * Build the addressed source for one seed.
 *
 *   const R = rng(7);
 *   R('stroke', 'length', 12)   // always the same number for that address
 *
 * Returns a value in [0, 1). Zero is a seed.
 *
 * THE MEMO IS NOT AN OPTIMISATION OF THE VALUES, ONLY OF THE ARITHMETIC. An
 * address is hashed in two halves: the (entity, property) pair, then the index.
 * The first half is a pure function of two strings and does not depend on the
 * index at all -- and the callers that matter ask for the same pair over and
 * over. `noise2` asks four times in a row for the four corners of one lattice
 * cell; `fbm` does that once per octave; a field sampled over a grid does it
 * once per sample point.
 *
 * So the pair's hash is remembered, and what used to be two string walks plus a
 * concatenation per call becomes two map lookups. Same hash, same value, same
 * picture -- tests/rand.test.js pins the actual numbers, and would fail if this
 * were a change rather than a shortcut.
 *
 * Keyed two levels deep rather than on `entity + SEP + property`, because
 * building that key would reintroduce the allocation this exists to remove.
 */
function rng(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error(`rng: seed must be an integer in [0, 2^32-1], got ${seed}`);
  }
  // The word salts every seed: another one would redraw every piece there is.
  const base = mix32(fnv1a('artifex', seed >>> 0));
  const memo = new Map();
  let memoSize = 0;

  return function R(entity, property, index = 0) {
    if (typeof entity !== 'string' || typeof property !== 'string') {
      throw new Error(`R(entity, property, index): entity and property must be strings, got R(${shown(entity)}, ${shown(property)}); `
        + "name what is drawn and which of its values, with the index third, such as R('mark', 'x', i)");
    }
    if (!Number.isInteger(index)) {
      throw new Error(`R(entity, property, index): index must be an integer, got ${shown(index)}; `
        + 'for a whole-number index use Math.floor, and for a value that varies smoothly with position use noise2(R, x, y) or fbm(R, x, y)');
    }
    let inner = memo.get(entity);
    let h = inner === undefined ? undefined : inner.get(property);
    if (h === undefined) {
      h = fnv1a(SEP + property, fnv1a(entity, base));
      if (memoSize < MEMO_MAX) {
        if (inner === undefined) { inner = new Map(); memo.set(entity, inner); }
        inner.set(property, h);
        memoSize++;
      }
    }
    return mix32(h ^ Math.imul(index | 0, 0x9e3779b1)) / 4294967296;
  };
}

/** Pack two lattice coordinates into one integer address. */
function cell(i, j) {
  return ((i & 0xffff) << 16) | (j & 0xffff);
}

/**
 * Value noise on the unit lattice, addressed like everything else. Smooth, in
 * [0, 1), and a pure function of (R, x, y, name).
 *
 * `name` separates one field from another: two fields sampled at the same point
 * must be independent, or every irregularity in a piece has a single cause. See
 * the five causes in skills/art/reference/stills.md.
 */
function noise2(R, x, y, name = 'field') {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('noise2: coordinates must be finite');
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a0 = R(name, 'lattice', cell(xi, yi));
  const b0 = R(name, 'lattice', cell(xi + 1, yi));
  const a1 = R(name, 'lattice', cell(xi, yi + 1));
  const b1 = R(name, 'lattice', cell(xi + 1, yi + 1));
  return (a0 + (b0 - a0) * u) * (1 - v) + (a1 + (b1 - a1) * u) * v;
}

// The gradient table for `gradient2`. Eight unit directions: the four axes and
// the four diagonals. Fixed rather than generated, and the diagonal component is
// written out as a literal instead of taken from `Math.SQRT1_2`, because this
// file promises the same number in every engine and a literal already IS that
// number. Eight is enough here: the directions only have to be spread, and a
// larger table costs a wider index for no visible gain at this lattice size.
const GRADS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071067811865476, 0.7071067811865476],
  [0.7071067811865476, -0.7071067811865476],
  [-0.7071067811865476, 0.7071067811865476],
  [-0.7071067811865476, -0.7071067811865476],
];

/** One cell's gradient, dotted with the offset from that corner to the sample. */
function gradDot(R, name, i, j, dx, dy) {
  const g = GRADS[Math.floor(R(name, 'grad', cell(i, j)) * GRADS.length)];
  return g[0] * dx + g[1] * dy;
}

/**
 * GRADIENT noise on the unit lattice -- Perlin's -- addressed like everything
 * else. In [0, 1), smooth, and a pure function of (R, x, y, name).
 *
 * WHY IT EXISTS BESIDE `noise2`. `noise2` is VALUE noise: the random number sits
 * AT the lattice point, and any fade that is flat at both ends carries it in
 * between. So across every one of its own lattice lines the field arrives flat
 * from both sides and the derivative there is zero. No fade that is flat at
 * both ends repairs that. Here the random value IS a direction at the lattice point and
 * the offset to the sample is what it acts on, so the field is moving as it
 * crosses a lattice line instead of being forced flat there. Anything that takes
 * a gradient, a curl or a hatch angle out of a field wants this one.
 *
 * The fade is Perlin's quintic, whose value and first AND second derivatives all
 * agree at both ends, so curvature is continuous across a cell boundary too and
 * a curl read off the field is smooth rather than stepped.
 *
 * The range is narrower than `noise2`'s and is deliberately not stretched to
 * fill [0, 1): with unit gradients a 2D Perlin value cannot leave +-sqrt(2)/2,
 * so scaling it to the full range would be a claim about the amplitude that is
 * not true.
 */
function gradient2(R, x, y, name = 'field') {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('gradient2: coordinates must be finite');
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  return perlin(R, name, xi, xi + 1, yi, yi + 1, x - xi, y - yi);
}

/** Gradient noise over one cell, given its corner columns and rows. */
function perlin(R, name, i0, i1, j0, j1, fx, fy) {
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const n00 = gradDot(R, name, i0, j0, fx, fy);
  const n10 = gradDot(R, name, i1, j0, fx - 1, fy);
  const n01 = gradDot(R, name, i0, j1, fx, fy - 1);
  const n11 = gradDot(R, name, i1, j1, fx - 1, fy - 1);
  const a = n00 + (n10 - n00) * u;
  const b = n01 + (n11 - n01) * u;
  return (a + (b - a) * v) * 0.5 + 0.5;
}

/**
 * `gradient2` that REPEATS: the same field every `px` units across and every
 * `py` units down, so a tile of `px` by `py` placed beside itself shows no
 * seam. The periods are whole numbers of lattice cells, from 1 to 65536, because
 * the repeat is made by wrapping the lattice column and row before they are
 * addressed; a fractional period would need a cell that is part of two tiles.
 *
 * Scale the tile, not the period: to fill a 400-unit tile with about eight
 * cells across, sample at x * 8 / 400 with a period of 8.
 */
function checkPeriod(p) {
  if (!Number.isInteger(p) || p < 1 || p > 65536) {
    throw new Error(`periodic2: a period must be an integer in [1, 65536], got ${p}`);
  }
}

function periodic2(R, x, y, px, py, name = 'field') {
  checkPeriod(px);
  checkPeriod(py);
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const i0 = ((xi % px) + px) % px;
  const j0 = ((yi % py) + py) % py;
  return perlin(R, name, i0, (i0 + 1) % px, j0, (j0 + 1) % py, x - xi, y - yi);
}

// The octave names, built once per field name and then reused.
//
// `${name}/${o}` is the same handful of strings on every call, and a field is
// sampled thousands of times per picture. Handing back the SAME string object
// each time is what lets the memo in `rng` find the pair without re-hashing the
// characters: a freshly built string carries no hash yet, an old one does.
//
// Module-level and unbounded by design: the keys are field names a piece writes
// in its source, so there are as many as the author typed.
const OCTAVE_NAMES = new Map();

function octaveNames(name, octaves) {
  let ns = OCTAVE_NAMES.get(name);
  if (ns === undefined) { ns = []; OCTAVE_NAMES.set(name, ns); }
  for (let o = ns.length; o < octaves; o++) ns.push(`${name}/${o}`);
  return ns;
}

// The frequency ratio from one octave to the next. NOT 2, and that is
// load-bearing rather than taste.
//
// With an exact doubling every octave's lattice lines land on the same
// integers, and `noise2` is value noise, whose derivative across its own
// lattice lines is zero. Those octaves share a grid of zero-gradient lines.
// At 2.17 the octaves no longer share that integer lattice.
//
// Changing this ratio changes seeded output. tests/rand.test.js compares lattice
// and off-lattice derivatives; tests/negative.js restores 2 to check that guard.
const LACUNARITY = 2.17;

/**
 * Summed octaves, normalised to [0, 1). Each octave is its OWN named field, so
 * the octaves are independent rather than one field read at two scales.
 *
 * Built on `noise2`. A piece that differentiates the result wants `gradient2`
 * under it instead -- see the note there.
 */
function fbm(R, x, y, octaves = 4, name = 'field') {
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 32) throw new RangeError('fbm: octaves must be an integer in [1, 32]');
  const ns = octaveNames(name, octaves);
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise2(R, x * f, y * f, ns[o]);
    norm += amp;
    amp *= 0.5;
    f *= LACUNARITY;
  }
  return sum / norm;
}

/**
 * Turbulence: summed octaves of `gradient2` folded about its middle, each
 * octave's distance from 0.5 doubled before it is added. Where plain fbm drifts
 * smoothly through its middle, every fold here leaves a sharp crease, so the
 * field reads as billows with dark seams between them -- smoke, marble veins,
 * crumpled cloth. Octaves, names and frequency ratio are fbm's.
 *
 * In [0, sqrt(1/2)], the fold of `gradient2`'s own range, and not stretched
 * past it for the reason given there. `remap` in core/num.js sets any other
 * range.
 */
function turbulence(R, x, y, octaves = 4, name = 'field') {
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 32) throw new RangeError('turbulence: octaves must be an integer in [1, 32]');
  const ns = octaveNames(name, octaves);
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * Math.abs(2 * gradient2(R, x * f, y * f, ns[o]) - 1);
    norm += amp;
    amp *= 0.5;
    f *= LACUNARITY;
  }
  return sum / norm;
}

// The 5-by-5 block of cells `worley2` visits, nearest ring first, so that
// `gap` below lets it skip most of the outer ring without asking R. Five wide
// because with one point per cell the second-nearest point can be up to about
// 1.8 units away, two cells over; a 3-by-3 search missed it in about one sample
// in ten thousand, each miss a jump in the cracks.
const WORLEY_CELLS = [];
for (let r = 0; r <= 2; r++) {
  for (let dj = -r; dj <= r; dj++) {
    for (let di = -r; di <= r; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) === r) WORLEY_CELLS.push([di, dj]);
    }
  }
}

/** Distance from a coordinate's fraction `f` to the cell `d` columns over. */
function gap(f, d) {
  return d > 0 ? d - f : d < 0 ? f - d - 1 : 0;
}

/**
 * Cell noise -- Worley's, the distances behind a Voronoi diagram. One seeded
 * point sits somewhere in every unit cell; `f1` is the distance from (x, y) to
 * the nearest of them and `f2` to the second nearest, so `f1 <= f2` always.
 * `id` names the nearest point's cell as an integer address, the same for
 * every sample that point owns, so `R('tile', 'hue', id)` colours one cell.
 *
 * `f1` is zero at each point and rises towards the cell's edge; `f2 - f1`
 * falls to zero exactly on the edges between two cells, so a small threshold
 * on it draws the cracks. Distances are in lattice units, `f1` below
 * sqrt(2) and `f2` below 1.81, and are not normalised: `remap` in core/num.js
 * sets the range a piece wants.
 */
function worley2(R, x, y, name = 'field') {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  let d1 = Infinity;
  let d2 = Infinity;
  let id = 0;
  for (const [di, dj] of WORLEY_CELLS) {
    const gx = gap(fx, di);
    const gy = gap(fy, dj);
    if (gx * gx + gy * gy >= d2) continue;
    const c = cell(xi + di, yi + dj);
    const dx = di + R(name, 'point x', c) - fx;
    const dy = dj + R(name, 'point y', c) - fy;
    const d = dx * dx + dy * dy;
    if (d < d1) { d2 = d1; d1 = d; id = c; } else if (d < d2) d2 = d;
  }
  return { f1: Math.sqrt(d1), f2: Math.sqrt(d2), id };
}

// A 64 x 64 toroidal Void-and-Cluster blue-noise tile (sigma = 1.5).
// Past 9 texels exp(-d^2 / (2 * 1.5^2)) is under 1.6e-8, while every cell on the
// torus sees the same 253 neighbours, so removing the tightest cluster of zeros
// in Phase III is identical to filling the largest void of ones.
const BLUE = 64;
const BLUE_CELLS = BLUE * BLUE;
const BLUE_SEEDS = 410;
const BLUE_TAPS = [];
for (let dy = -9; dy <= 9; dy++) {
  for (let dx = -9; dx <= 9; dx++) {
    if (dx * dx + dy * dy <= 81) BLUE_TAPS.push([dx, dy, Math.exp(-(dx * dx + dy * dy) / 4.5)]);
  }
}
const BLUE_DX = Int8Array.from(BLUE_TAPS, (t) => t[0]);
const BLUE_DY = Int8Array.from(BLUE_TAPS, (t) => t[1]);
const BLUE_W = Float64Array.from(BLUE_TAPS, (t) => t[2]);
const BLUE_MEMO = new WeakMap();

function splatBlue(energy, p, sign) {
  const px = p & 63, py = p >> 6;
  for (let t = 0; t < BLUE_W.length; t++) {
    energy[(((py + BLUE_DY[t]) & 63) << 6) | ((px + BLUE_DX[t]) & 63)] += sign * BLUE_W[t];
  }
}

function pickBlue(ones, energy, bit, dir) {
  let best = 0, lim = -dir * Infinity;
  for (let p = 0; p < BLUE_CELLS; p++) {
    if (ones[p] === bit && dir * energy[p] > dir * lim) { lim = energy[p]; best = p; }
  }
  return best;
}

function makeBlueTile(R, name) {
  const ones = new Uint8Array(BLUE_CELLS), base = new Float64Array(BLUE_CELLS);
  for (let p = 0; p < BLUE_CELLS; p++) base[p] = 1e-10 * R(name, 'tie', p);
  const energy = Float64Array.from(base);
  for (let placed = 0, step = 0; placed < BLUE_SEEDS; step++) {
    const p = Math.floor(R(name, 'init', step) * BLUE_CELLS);
    if (!ones[p]) { ones[p] = 1; splatBlue(energy, p, 1); placed++; }
  }
  for (let swap = 0; swap < 512; swap++) {
    const cluster = pickBlue(ones, energy, 1, 1);
    ones[cluster] = 0; splatBlue(energy, cluster, -1);
    const voidCell = pickBlue(ones, energy, 0, -1);
    ones[voidCell] = 1; splatBlue(energy, voidCell, 1);
    if (voidCell === cluster) break;
  }
  const savedOnes = Uint8Array.from(ones), savedEnergy = Float64Array.from(base);
  for (let p = 0; p < BLUE_CELLS; p++) if (savedOnes[p]) splatBlue(savedEnergy, p, 1);
  energy.set(savedEnergy);
  const rank = new Uint16Array(BLUE_CELLS);
  for (let r = BLUE_SEEDS - 1; r >= 0; r--) {
    const p = pickBlue(ones, energy, 1, 1);
    ones[p] = 0; rank[p] = r; splatBlue(energy, p, -1);
  }
  ones.set(savedOnes); energy.set(savedEnergy);
  for (let r = BLUE_SEEDS; r < BLUE_CELLS; r++) {
    const p = pickBlue(ones, energy, 0, -1);
    ones[p] = 1; rank[p] = r; splatBlue(energy, p, 1);
  }
  return Float32Array.from(rank, (r) => (r + 0.5) / BLUE_CELLS);
}

function cachedBlueTile(R, name, who) {
  if (typeof R !== 'function') throw new TypeError(`${who}: takes an addressed source R from rng(seed)`);
  if (typeof name !== 'string') throw new TypeError(`${who}: name must be a string, got ${shown(name)}`);
  let byName = BLUE_MEMO.get(R);
  let tile = byName === undefined ? undefined : byName.get(name);
  if (tile === undefined) {
    tile = makeBlueTile(R, name);
    if (byName === undefined) { byName = new Map(); BLUE_MEMO.set(R, byName); }
    if (byName.size < MEMO_MAX) byName.set(name, tile);
  }
  return tile;
}

/**
 * A deterministic 64 x 64 toroidal Void-and-Cluster blue-noise tile, row by row,
 * holding every (k + 0.5) / 4096 once in (0, 1) with mean 0.5 and suppressed
 * low-frequency energy, so quantising a ramp with `v + b - 0.5` breaks 8-bit
 * contour bands into fine grain without shifting black, white or flat colours.
 */
function blueTile(R, name = 'blue') {
  return cachedBlueTile(R, name, 'blueTile').slice();
}

/** Sample the 64 x 64 Void-and-Cluster blue-noise tile toroidally at cell (floor(x), floor(y)). */
function blue2(R, x, y, name = 'blue') {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError(`blue2: x and y must be finite numbers, got ${x}, ${y}`);
  return cachedBlueTile(R, name, 'blue2')[((Math.floor(y) & 63) << 6) | (Math.floor(x) & 63)];
}

module.exports = { rng, noise2, gradient2, periodic2, fbm, turbulence, worley2, blueTile, blue2 };
