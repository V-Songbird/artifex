// A film finish: the process that touched every pixel of a film.
//
// A piece declares it (`finish` in core/piece.js) and drawFrame applies it to
// every raster frame the same way, so a film keeps one treatment from its first
// frame to its last. Each part is optional and off unless declared:
//
//   grain     a seeded noise tile laid over the frame in soft light, at a new
//             offset on every frame, so it boils as film grain does;
//             grainSize makes it coarser or finer than the stock's own;
//   weave     the picture moving a little in the gate from frame to frame;
//   flicker   the exposure dipping a little on some frames;
//   vignette  the corners falling off;
//   grade     one print: where black and white land, a tone every hue is
//             pulled toward while each pixel keeps its lightness, a white
//             balance, a vibrance that moves dull colours most, a tone curve
//             per channel, and tints for the shadows and highlights;
//   dispersion  a lens that draws red a little larger and blue a little
//             smaller about the middle, so edges part in colour further out;
//   bloom     the brightest light spreading into a glow around it, as it
//             scatters in the lens and the emulsion;
//   halation  a reddish fringe past the edges of the brightest light, as it
//             reflects off the back of the film into its red layer;
//   linear    the bloom and halation added as light adds, in linear light, so
//             the glow also washes over lit shapes instead of staying at edges.
//
// EVERY PART IS A FUNCTION OF (SEED, FRAME). Nothing reads a clock or counts
// calls, so a frame drawn again -- by a scrub, an export or a replay -- is the
// frame it was. The dispersion, the bloom, the halation and the grade's balance,
// vibrance, curves and tints are functions of the frame's own pixels, which are.
//
// PIXELS ONLY. drawFrame applies it on a surface with a canvas. The vector
// surface, the benchmark's null surface and recording stand-ins draw the
// piece's own marks: an SVG has no pixels to finish, and a count of the
// piece's calls stays the piece's.

'use strict';

const { rng, noise2, blueTile } = require('./rand.js');
const { rgb, hex, toLinear, toSRGB, kelvinLinear } = require('./colour.js');
const { sibling } = require('./layer.js');
const { coc, variableBlur } = require('./maps.js');

const PARTS = ['grain', 'grainSize', 'weave', 'flicker', 'vignette', 'grade', 'bloom', 'halation', 'linear', 'dispersion', 'dither', 'shutter'];
const SHUTTER_KEYS = ['samples', 'angle', 'jitter'];
const GRADE = ['black', 'white', 'tone', 'toning', 'red', 'green', 'blue', 'shadows', 'highlights', 'kelvin', 'vibrance'];
const CHANNELS = ['red', 'green', 'blue'];
const CURVE = ['toe', 'mid', 'shoulder'];
const TONES = ['shadows', 'highlights'];
const TINT = ['tint', 'amount'];
const BALANCE = ['tempK', 'mix'];

// The most a dispersion may move red out and blue in, as a share of a point's
// distance from the middle of the frame.
const DISPERSION = 0.05;

// The bloom's copy of the frame holds GLOW pixels on its shorter side at any
// output scale, so the glow spreads over the same share of the frame in a
// preview and in the film. Light blooms above KNEE, a luminance out of 255, and
// more the further above it. SPREAD is the binomial kernel the copy is blurred
// with, across and then down: whole-number weights and no transcendental
// functions, so every engine computes the same sums from the same copy.
const GLOW = 90;
const KNEE = 128;
const SPREAD = [1, 8, 28, 56, 70, 56, 28, 8, 1];

// The halation blurs the same copy with the shorter binomial kernel HALO and
// keeps only the light the blur carried past where it was: a fringe outside
// bright edges, about 2 % of the frame's shorter side wide, in HALATION's
// red-orange, whatever the light's own colour.
const HALO = [1, 4, 6, 4, 1];
const HALATION = [1, 0.3, 0.1];

// `linear` multiplies both amounts by LINEAR_GAIN, so an amount adds about the
// light it adds without `linear`: the median of the gains that matched a frame's
// mean luminance on three films at two strengths, which ran from 2.3 to 3.7.
const LINEAR_GAIN = 3.25;
const LEVELS = Uint8Array.from({ length: 256 }, (_, v) => v);
const ENCODE = 1 << 14;
// The shoulder as one table, by a pixel's byte and the square root of the light
// added: sRGB packs its levels into the dark, and the root puts the table's
// columns there too. ROOT columns span one unit of root, up to 4 units of light.
const ROOT = 512;
const ROOTS = 1024;
// Linear light back to levels of 255, unrounded, at FINE even steps of light:
// near black, where sRGB is steepest, one step is a twentieth of a level.
const FINE = 1 << 16;
let decoded = null, shoulder = null, display = null, level = null, straight = null, levelStraight = null;

function linearTables() {
  decoded = Float64Array.from({ length: 256 }, (_, v) => toLinear(v / 255));
  display = Float32Array.from({ length: FINE + 1 }, (_, i) => 255 * toSRGB(i / FINE));
  // The byte each FINE step of light rounds to, and the byte it rounds to through
  // the straight curve, as the passes below would compute them one pixel at a time.
  level = Uint8Array.from(display, Math.round);
  straight = curve();
  levelStraight = Uint8Array.from(display, (v) => Math.min(255, Math.max(0, Math.round(curveAt(straight, v)))));
  const encoded = Uint8Array.from({ length: ENCODE + 1 }, (_, i) => Math.round(255 * toSRGB(i / ENCODE)));
  shoulder = new Uint8Array(256 * ROOTS);
  for (let v = 0; v < 256; v++) {
    const base = decoded[v], room = 1 - base;
    shoulder[v << 10] = v;
    for (let r = 1; r < ROOTS; r++) {
      const add = (r / ROOT) ** 2;
      shoulder[(v << 10) | r] = room > 0 ? encoded[Math.round((base + room * (1 - Math.exp(-add / room))) * ENCODE)] : v;
    }
  }
}

// The grain tile, in texels a side. The frame's shorter side holds STOCK texels
// at any output scale: grain belongs to the film stock, so a larger export
// resolves the same grain rather than finer grain.
// A piece may declare a coarser or finer stock: grainSize multiplies the grain,
// within GRAIN. Under 0.5 a grain is smaller than a pixel of a 1080 export and
// averages away; over 6 it reads as blotches, not grain.
const TILE = 512;
const STOCK = 720;
const GRAIN = [0.5, 6];

// The deepest flicker. Black at this alpha lowers white's relative luminance by
// 0.056, 0.060 with a level of 8-bit rounding, and any darker pixel by less, so
// no area of any frame dips by the 0.1 a general flash needs (WCAG 2.3.1); pure
// red's (R - G - B) x 320 falls by 19.3 at most, within the 20 of WCAG 2.0's red
// flash; its u'v' chromaticity, WCAG 2.2's red measure, moved under 0.001.
// At 0.04 pure red flashed 4 times a second at 24 fps by WCAG 2.0's measure.
const FLICKER = 0.025;

const unit = (v) => Number.isFinite(v) && v >= 0 && v <= 1;

/** Why a declared finish is invalid, or null. The validator for FIELDS.finish. */
function check(v) {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `must be null or { ${PARTS.join(', ')} }`;
  const extra = Object.keys(v).filter((k) => !PARTS.includes(k));
  if (extra.length) return `unknown key(s) in finish: ${extra.join(', ')}; known: ${PARTS.join(', ')}`;
  for (const k of ['grain', 'vignette', 'bloom', 'halation']) {
    if (k in v && !unit(v[k])) return `finish.${k} must be a number in [0, 1]`;
  }
  if ('dither' in v && !unit(v.dither)) return 'finish.dither must be a number in [0, 1]';
  if ('shutter' in v) {
    const why = checkShutter(v.shutter);
    if (why) return why;
  }
  if ('grainSize' in v && !(Number.isFinite(v.grainSize) && v.grainSize >= GRAIN[0] && v.grainSize <= GRAIN[1])) {
    return `finish.grainSize must be a number in [${GRAIN[0]}, ${GRAIN[1]}]: how many times the stock's own grain`;
  }
  if ('flicker' in v && !(unit(v.flicker) && v.flicker <= FLICKER)) {
    return `finish.flicker must be a number in [0, ${FLICKER}]: a deeper dip can flash the whole frame`;
  }
  if ('weave' in v && !(Number.isFinite(v.weave) && v.weave >= 0)) {
    return 'finish.weave must be a non-negative number of design units';
  }
  if ('linear' in v && typeof v.linear !== 'boolean') return 'finish.linear must be true or false';
  if (v.linear && !v.bloom && !v.halation) return 'finish.linear changes how bloom and halation add, so it needs one of them above 0';
  if ('dispersion' in v && !(unit(v.dispersion) && v.dispersion <= DISPERSION)) {
    return `finish.dispersion must be a number in [0, ${DISPERSION}]: the share of its distance from the middle of the frame that red and blue each move`;
  }
  if (!('grade' in v)) return null;
  const d = v.grade;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return `finish.grade must be { ${GRADE.join(', ')} }`;
  const odd = Object.keys(d).filter((k) => !GRADE.includes(k));
  if (odd.length) return `unknown key(s) in finish.grade: ${odd.join(', ')}; known: ${GRADE.join(', ')}`;
  for (const k of ['black', 'white', 'tone']) {
    if (k in d && !/^#[0-9a-f]{6}$/i.test(d[k])) return `finish.grade.${k} must be a #rrggbb colour`;
  }
  if (('tone' in d) !== ('toning' in d)) return 'finish.grade: tone and toning come together, the colour and how far toward it';
  if ('toning' in d && !unit(d.toning)) return 'finish.grade.toning must be a number in [0, 1]';
  const [B, W] = ends(d);
  if (![0, 1, 2].every((i) => W[i] > B[i])) return 'finish.grade.white must be lighter than finish.grade.black in every channel';
  for (const k of CHANNELS.filter((c) => c in d)) {
    const c = d[k], name = `finish.grade.${k}`;
    const why = shape(c, CURVE, name);
    if (why) return why;
    for (const q of ['toe', 'shoulder']) if (q in c && !unit(c[q])) return `${name}.${q} must be a number in [0, 1]`;
    if ('mid' in c && !(unit(c.mid) && c.mid > 0 && c.mid < 1)) return `${name}.mid must be a number between 0 and 1, not either end`;
  }
  for (const k of TONES.filter((t) => t in d)) {
    const t = d[k], name = `finish.grade.${k}`;
    const why = shape(t, TINT, name);
    if (why) return why;
    if (!/^#[0-9a-f]{6}$/i.test(t.tint)) return `${name}.tint must be a #rrggbb colour`;
    if (!unit(t.amount)) return `${name}.amount must be a number in [0, 1]`;
  }
  if ('kelvin' in d) {
    const why = shape(d.kelvin, BALANCE, 'finish.grade.kelvin');
    if (why) return why;
    try {
      kelvinLinear(d.kelvin.tempK, d.kelvin.mix);
    } catch (e) {
      return 'finish.grade.' + e.message.replace(/^kelvin: /, 'kelvin.');
    }
  }
  if ('vibrance' in d && !(Number.isFinite(d.vibrance) && Math.abs(d.vibrance) <= 1)) return 'finish.grade.vibrance must be a number in [-1, 1]';
  return null;
}

/** Whether the grade `d` has a white balance that changes colours: mix 0 and 6500 K, kelvinLinear's neutral, do not. */
const balances = (d) => !!d.kelvin && d.kelvin.mix !== 0 && d.kelvin.tempK !== 6500;

/** Whether the grade `d`, which may be missing, reads the frame's pixels. */
const prints = (d) => !!d && ([...CHANNELS, ...TONES].some((k) => k in d) || balances(d) || !!d.vibrance);

/** Why `v`, declared at `name`, is not an object of `known` keys, or null. */
function shape(v, known, name) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${name} must be { ${known.join(', ')} }`;
  const odd = Object.keys(v).filter((k) => !known.includes(k));
  return odd.length ? `unknown key(s) in ${name}: ${odd.join(', ')}; known: ${known.join(', ')}` : null;
}

const ends = (d) => [rgb(d.black || '#000000'), rgb(d.white || '#ffffff')];

// Per solve: its addressed source and its grain tile, released with the solve.
const solves = new WeakMap();

function source(solved) {
  let s = solves.get(solved.state);
  if (!s) solves.set(solved.state, s = { R: rng(solved.seed), tile: null });
  return s;
}

/** Where the gate holds frame `frame`: an offset in design units, at most `weave` across and half of it down. */
function gate(R, weave, frame) {
  // A slow wander with a little jitter on top, each in [-1, 1).
  const wander = (name) => 0.7 * (2 * noise2(R, frame * 0.37, 0.5, name) - 1) + 0.3 * (2 * R(name, 'jitter', frame) - 1);
  return [weave * wander('finish weave x'), 0.5 * weave * wander('finish weave y')];
}

/**
 * Before `draw`: move the picture in the gate. It is enlarged about its middle
 * just enough that no offset the weave can reach uncovers an edge.
 */
function weave(g, piece, solved, frame) {
  const a = piece.finish.weave;
  if (!a) return;
  const { w, h } = piece.size;
  const [dx, dy] = gate(source(solved).R, a, frame);
  const z = 1 + (2 * a) / Math.min(w, h);
  g.translate(w / 2 + dx, h / 2 + dy);
  g.scale(z, z);
  g.translate(-w / 2, -h / 2);
}

/**
 * After `draw`: dispersion, bloom and halation, grain, the print grade, flicker
 * and the vignette, in design units at `scale`. The dispersion comes first,
 * where the lens bends the light, and then the bloom and the halation, from the
 * light as the lens and the emulsion spread it: so the grain's boil never
 * reaches their knee and the glow changes only as the picture does, and the
 * grade, flicker and vignette then treat the glow as they treat the rest of the
 * picture. The grade tones, then in one pass balances, moves saturation, curves
 * and tints, then lands black and white, so its ends stay where it declares them.
 */
function develop(g, piece, solved, frame, scale) {
  const f = piece.finish;
  const { w, h } = piece.size;
  const s = source(solved);
  const pass = (op, alpha, style, x = 0, y = 0, pw = w, ph = h) => {
    g.globalCompositeOperation = op;
    g.globalAlpha = alpha;
    g.fillStyle = style;
    g.fillRect(x, y, pw, ph);
  };
  g.save();
  try {
    s.frame = frame;
    s.dither = f.dither || 0;
    s.ditherAt = ditherAt(f);
    g.scale(scale, scale);
    if (f.dispersion) print(g, null, s, w, h, 'dispersion', (px, pw, ph) => disperse(px, pw, ph, f.dispersion));
    if (f.bloom || f.halation) bloom(g, f, s, w, h);
    if (f.grain) {
      if (!s.tile) s.tile = tile(g, s.R);
      const k = (f.grainSize || 1) * Math.min(w, h) / STOCK;
      const ox = Math.floor(s.R('finish grain', 'x', frame) * TILE);
      const oy = Math.floor(s.R('finish grain', 'y', frame) * TILE);
      g.save();
      g.scale(k, k);
      g.translate(-ox, -oy);
      pass('soft-light', f.grain, g.createPattern(s.tile, 'repeat'), ox, oy, w / k, h / k);
      g.restore();
    }
    const d = f.grade;
    if (d && d.toning) pass('color', d.toning, d.tone);
    if (prints(d)) print(g, d, s, w, h);
    if (d && (d.black || d.white)) {
      // Multiply by (white - black) / (1 - black), then screen black: each
      // channel's 0 lands on black and its 1 on white, straight between.
      const [B, W] = ends(d);
      pass('multiply', 1, hex([0, 1, 2].map((i) => (W[i] - B[i]) / (1 - B[i]))));
      pass('screen', 1, hex(B));
    }
    if (f.flicker) pass('source-over', f.flicker * s.R('finish flicker', 'dip', frame), '#000000');
    if (f.vignette) {
      // An ellipse the frame's shape: clear inside half its size, darkest in the corners.
      g.save();
      g.translate(w / 2, h / 2);
      g.scale(w / 2, h / 2);
      const v = g.createRadialGradient(0, 0, 0.5, 0, 0, Math.SQRT2);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, '#000000');
      pass('source-over', f.vignette, v, -1, -1, 2, 2);
      g.restore();
    }
    if (s.ditherAt === 'end') {
      const blue = blueAt(s, frame);
      print(g, null, s, w, h, 'dither', (px, pw, ph) => ditherBytes(px, pw, ph, blue, f.dither));
    }
  } finally {
    g.restore();
  }
}

/**
 * A pass over the frame's own pixels, by default the grade's balance, vibrance,
 * curves and tints: copied 1:1 into a canvas kept for reading, so the frame's
 * own canvas stays where the browser keeps it, changed in place by `map`, and
 * drawn back. Both copies are of whole device pixels, at no transform: at a
 * scale that does not divide the design size, w x h covers the canvas's last
 * row and column only in part, and a 'copy' drawn back in design units would
 * half clear them.
 */
function print(g, d, s, w, h, part = 'grade', map = (px, pw, ph) => {
  const blue = s.ditherAt === 'grade' ? blueAt(s, s.frame || 0) : null;
  if (s.tables.light || s.tables.vibrance) balanced(px, pw, ph, s.tables, blue, s.dither);
  else if (blue) gradedDither(px, pw, ph, s.tables, blue, s.dither);
  else graded(px, s.tables);
}) {
  const m = g.getTransform();
  const x = Math.round(m.e), y = Math.round(m.f);
  const pw = Math.max(1, Math.round(w * m.a));
  const ph = Math.max(1, Math.round(h * m.d));
  if (!s.print || s.print.width !== pw || s.print.height !== ph) {
    s.print = sibling(g.canvas, pw, ph);
    if (!s.print) throw new Error(`finish: this surface has a canvas but no way to make another, so its ${part} cannot be drawn`);
  }
  if (d && !s.tables) s.tables = tables(d);
  const t = s.print.getContext('2d', { willReadFrequently: true });
  t.globalCompositeOperation = 'copy';
  t.imageSmoothingEnabled = false;
  t.drawImage(g.canvas, x, y, pw, ph, 0, 0, pw, ph);
  const img = t.getImageData(0, 0, pw, ph);
  map(img.data, pw, ph);
  t.putImageData(img, 0, 0);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.beginPath();
  g.rect(x, y, pw, ph);
  g.clip();
  g.globalCompositeOperation = 'copy';
  g.globalAlpha = 1;
  g.imageSmoothingEnabled = false;
  g.drawImage(s.print, x, y, pw, ph);
  g.restore();
}

/**
 * A grade's curve tables, one per channel, and its tints' offsets by
 * luminance: a shadow tint weighs amount x (1 - L)^2 and a highlight tint
 * amount x L^2 at luminance L in [0, 1], and each moves a pixel by its tint's
 * difference from its own luminance, so the tint changes the hue and not the
 * lightness. Every value is in levels of 255. `light` is the white balance of
 * linear light, or null when it is off, and `vibrance` its amount, 0 when undeclared.
 */
function tables(d) {
  const tint = (k, weigh) => {
    const c = d[k] ? rgb(d[k].tint).map((v) => 255 * v) : [0, 0, 0];
    const Y = (54 * c[0] + 183 * c[1] + 19 * c[2]) / 256;
    const amount = d[k] ? d[k].amount : 0;
    return (l, q) => amount * weigh(l / 255) * (c[q] - Y);
  };
  const shadow = tint('shadows', (L) => (1 - L) * (1 - L));
  const highlight = tint('highlights', (L) => L * L);
  const rawCurves = CHANNELS.map((k) => curve(d[k]));
  const rawOffsets = [0, 1, 2].map((q) => Float64Array.from({ length: 256 }, (_, l) => shadow(l, q) + highlight(l, q)));
  const flat = curve();
  // Whole levels, so the pass over every pixel is integer arithmetic.
  return {
    curves: rawCurves.map((c) => Uint8ClampedArray.from(c)),
    offsets: rawOffsets.map((o) => Int16Array.from(o, Math.round)),
    rawCurves,
    rawOffsets,
    light: balances(d) ? kelvinLinear(d.kelvin.tempK, d.kelvin.mix) : null,
    vibrance: d.vibrance || 0,
    // Straight curves and no tints: the balanced pass can skip both and give the same bytes.
    plain: rawCurves.every((c) => c.every((v, i) => v === flat[i])) && rawOffsets.every((o) => o.every((v) => v === 0)),
  };
}

/** The curve `c`, 256 levels, read at `v` in [0, 255] between its levels. */
function curveAt(c, v) {
  const at = Math.floor(v);
  return at < 255 ? c[at] + (v - at) * (c[at + 1] - c[at]) : c[255];
}

/**
 * The curve through (0, 0), (0.5, mid) and (1, 1), as 256 outputs in levels
 * of 255: two cubic Hermite spans, whose slope at black is the first span's
 * mean slope times (1 - toe), at white the second's times (1 - shoulder), and
 * at the middle the harmonic mean of the two. Each span's end slopes are at
 * most twice its mean, so the curve never turns back (a monotone cubic).
 * At its defaults, toe 0, mid 0.5, shoulder 0, it is the straight line.
 */
function curve({ toe = 0, mid = 0.5, shoulder = 0 } = {}) {
  const s0 = 2 * mid, s1 = 2 * (1 - mid), sm = s0 * s1;
  const span = (t, y0, y1, d0, d1) => {
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * y0 + 0.5 * (t3 - 2 * t2 + t) * d0 + (3 * t2 - 2 * t3) * y1 + 0.5 * (t3 - t2) * d1;
  };
  return Float64Array.from({ length: 256 }, (_, v) => 255 * (v <= 127.5
    ? span((2 * v) / 255, 0, mid, s0 * (1 - toe), sm)
    : span((2 * v) / 255 - 1, mid, 1, sm, s1 * (1 - shoulder))));
}

/** The RGBA `px` through the grade's `tables`, in place: each channel through its curve, then the tints at the result's luminance. */
function graded(px, { curves: [R, G, B], offsets: [or, og, ob] }) {
  for (let i = 0; i < px.length; i += 4) {
    const r = R[px[i]], gr = G[px[i + 1]], b = B[px[i + 2]];
    const l = (54 * r + 183 * gr + 19 * b + 128) >> 8;
    px[i] = r + or[l];
    px[i + 1] = gr + og[l];
    px[i + 2] = b + ob[l];
  }
}

/**
 * The one pass a declared `dither` runs in, so it is added exactly once: 'end'
 * after the vignette when there is one (its gradient comes last), else 'grade'
 * in the grade's pass over the frame's pixels, else 'glow' in linear bloom or
 * halation, else 'end'; null without a dither.
 */
function ditherAt(f) {
  if (!f.dither) return null;
  if (f.vignette) return 'end';
  if (prints(f.grade)) return 'grade';
  if (f.linear && (f.bloom || f.halation)) return 'glow';
  return 'end';
}

function blueAt(s, frame) {
  if (!s.blue) s.blue = blueTile(s.R, 'finish dither');
  return {
    tile: s.blue,
    ox: Math.floor(s.R('finish dither', 'x', frame) * 64),
    oy: Math.floor(s.R('finish dither', 'y', frame) * 64),
  };
}

function gradedDither(px, pw, ph, { rawCurves: [R, G, B], rawOffsets: [or, og, ob] }, { tile, ox, oy }, amount) {
  for (let y = 0, i = 0; y < ph; y++) {
    const row = ((y + oy) & 63) << 6;
    for (let x = 0; x < pw; x++, i += 4) {
      const r = R[px[i]], gr = G[px[i + 1]], b = B[px[i + 2]];
      const l = Math.min(255, Math.max(0, Math.round((54 * r + 183 * gr + 19 * b) / 256)));
      const n = amount * (tile[row | ((x + ox) & 63)] - 0.5);
      px[i] = Math.min(255, Math.max(0, Math.round(r + or[l] + n)));
      px[i + 1] = Math.min(255, Math.max(0, Math.round(gr + og[l] + n)));
      px[i + 2] = Math.min(255, Math.max(0, Math.round(b + ob[l] + n)));
    }
  }
}

/**
 * The RGBA `px` through a grade that balances or moves saturation, in place and
 * in fractions of a level until the one rounding at the end: the white balance
 * in linear light, the vibrance, the curves, then the tints at the result's
 * luminance, with the dither of `blue`, or none when it is null.
 *
 * The vibrance scales a pixel's distance from the grey of its own luma by
 * 1 + vibrance x (1 - saturation), with saturation (max - min) / max, and never
 * so far that a channel passes black or white: so the luma stays.
 */
function balanced(px, pw, ph, { rawCurves, rawOffsets: [or, og, ob], light, vibrance, plain }, blue, amount) {
  if (!decoded) linearTables();
  if (plain && !blue) return straightPass(px, light, vibrance);
  const c = [0, 0, 0];
  const through = (curve, v) => {
    const at = Math.floor(v);
    return at < 255 ? curve[at] + (v - at) * (curve[at + 1] - curve[at]) : curve[255];
  };
  for (let y = 0, i = 0; y < ph; y++) {
    const row = blue ? ((y + blue.oy) & 63) << 6 : 0;
    for (let x = 0; x < pw; x++, i += 4) {
      if (light) {
        light(decoded[px[i]], decoded[px[i + 1]], decoded[px[i + 2]], c);
        for (let q = 0; q < 3; q++) c[q] = display[Math.min(FINE, Math.max(0, Math.round(c[q] * FINE)))];
      } else {
        for (let q = 0; q < 3; q++) c[q] = px[i + q];
      }
      const max = Math.max(c[0], c[1], c[2]), min = Math.min(c[0], c[1], c[2]);
      if (vibrance && max > min) {
        const l = (54 * c[0] + 183 * c[1] + 19 * c[2]) / 256, s = (max - min) / max;
        const k = Math.min(1 + vibrance * (1 - s), Math.max(1, Math.min((255 - l) / (max - l), l / (l - min))));
        for (let q = 0; q < 3; q++) c[q] = Math.min(255, Math.max(0, l + k * (c[q] - l)));
      }
      const r = through(rawCurves[0], c[0]), gr = through(rawCurves[1], c[1]), b = through(rawCurves[2], c[2]);
      const l = Math.min(255, Math.max(0, Math.round((54 * r + 183 * gr + 19 * b) / 256)));
      const n = blue ? amount * (blue.tile[row | ((x + blue.ox) & 63)] - 0.5) : 0;
      px[i] = Math.min(255, Math.max(0, Math.round(r + or[l] + n)));
      px[i + 1] = Math.min(255, Math.max(0, Math.round(gr + og[l] + n)));
      px[i + 2] = Math.min(255, Math.max(0, Math.round(b + ob[l] + n)));
    }
  }
}

/**
 * `balanced` for a grade whose curves are straight, with no tints and no
 * dither: the same bytes, without the work those leave undone.
 */
function straightPass(px, light, vibrance) {
  const c = [0, 0, 0];
  const fine = (v) => (v <= 0 ? 0 : v >= 1 ? FINE : Math.round(v * FINE));
  if (!vibrance) {
    for (let i = 0; i < px.length; i += 4) {
      light(decoded[px[i]], decoded[px[i + 1]], decoded[px[i + 2]], c);
      px[i] = levelStraight[fine(c[0])];
      px[i + 1] = levelStraight[fine(c[1])];
      px[i + 2] = levelStraight[fine(c[2])];
    }
    return;
  }
  for (let i = 0; i < px.length; i += 4) {
    let r = px[i], gr = px[i + 1], b = px[i + 2];
    if (light) {
      light(decoded[r], decoded[gr], decoded[b], c);
      r = display[fine(c[0])];
      gr = display[fine(c[1])];
      b = display[fine(c[2])];
    }
    const max = r > gr ? (r > b ? r : b) : (gr > b ? gr : b), min = r < gr ? (r < b ? r : b) : (gr < b ? gr : b);
    // A grey keeps its bytes: the straight curve rounds every whole level back to itself.
    if (max === min && !light) continue;
    if (max > min) {
      const l = (54 * r + 183 * gr + 19 * b) / 256, s = (max - min) / max;
      const up = (255 - l) / (max - l), down = l / (l - min), most = up < down ? up : down;
      const want = 1 + vibrance * (1 - s), k = most > 1 ? (want < most ? want : most) : (want < 1 ? want : 1);
      r = l + k * (r - l);
      gr = l + k * (gr - l);
      b = l + k * (b - l);
      r = r < 0 ? 0 : r > 255 ? 255 : r;
      gr = gr < 0 ? 0 : gr > 255 ? 255 : gr;
      b = b < 0 ? 0 : b > 255 ? 255 : b;
    }
    px[i] = Math.round(curveAt(straight, r));
    px[i + 1] = Math.round(curveAt(straight, gr));
    px[i + 2] = Math.round(curveAt(straight, b));
  }
}

/**
 * The RGBA `px` as a lens with lateral colour draws it, in place: red larger by
 * the share `k` of its distance from the frame's middle and blue smaller by it,
 * green and alpha as they were. So a point's red and blue part by nothing at
 * the middle and by 2 k of its distance elsewhere. Each is read between pixels
 * in linear light, weighted by alpha so a transparent pixel's stored colour
 * never shows, and past the frame's edge, which only blue passes, at the edge.
 */
function disperse(px, w, h, k) {
  if (!decoded) linearTables();
  const src = px.slice();
  let opaque = true;
  for (let i = 3; i < src.length && opaque; i += 4) opaque = src[i] === 255;
  const axis = (n, factor) => {
    const at = new Int32Array(n), part = new Float64Array(n), c = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const v = Math.min(n - 1, Math.max(0, c + (i - c) * factor));
      at[i] = Math.floor(v);
      part[i] = v - at[i];
    }
    return [at, part];
  };
  for (const [q, factor] of [[0, 1 - k], [2, 1 + k]]) {
    const [X, FX] = axis(w, factor), [Y, FY] = axis(h, factor);
    // Each column's left and right sample, as byte offsets into a row.
    const L = new Int32Array(w), R = new Int32Array(w), FL = new Float64Array(w);
    for (let x = 0; x < w; x++) {
      L[x] = 4 * X[x];
      R[x] = X[x] < w - 1 ? L[x] + 4 : L[x];
      FL[x] = 1 - FX[x];
    }
    for (let y = 0, i = 0; y < h; y++) {
      const top = 4 * w * Y[y], low = Y[y] < h - 1 ? top + 4 * w : top, fy = FY[y], gy = 1 - fy;
      if (opaque) {
        // Every alpha is 255: the same weights, without reading them.
        for (let x = 0; x < w; x++, i += 4) {
          const a = top + L[x] + q, b = top + R[x] + q, c = low + L[x] + q, d = low + R[x] + q;
          const sa = src[a], sb = src[b], sc = src[c], sd = src[d];
          if (sa === sb && sa === sc && sa === sd) {
            px[i + q] = sa;
            continue;
          }
          const fx = FX[x], gx = FL[x];
          const wa = gx * gy * 255, wb = fx * gy * 255, wc = gx * fy * 255, wd = fx * fy * 255;
          px[i + q] = level[Math.round(((wa * decoded[sa] + wb * decoded[sb] + wc * decoded[sc] + wd * decoded[sd]) / (wa + wb + wc + wd)) * FINE)];
        }
        continue;
      }
      for (let x = 0; x < w; x++, i += 4) {
        if (src[i + 3] === 0) continue;
        const a = top + L[x], b = top + R[x], c = low + L[x], d = low + R[x];
        const sa = src[a + q], sb = src[b + q], sc = src[c + q], sd = src[d + q];
        const fx = FX[x];
        const wa = (1 - fx) * (1 - fy) * src[a + 3], wb = fx * (1 - fy) * src[b + 3];
        const wc = (1 - fx) * fy * src[c + 3], wd = fx * fy * src[d + 3];
        const sum = wa + wb + wc + wd;
        if (sum === 0) continue;
        // Four equal samples read back as their own byte: every level survives the round trip through light.
        px[i + q] = sa === sb && sa === sc && sa === sd ? sa : level[Math.round(((wa * decoded[sa] + wb * decoded[sb] + wc * decoded[sc] + wd * decoded[sd]) / sum) * FINE)];
      }
    }
  }
}

function ditherBytes(px, pw, ph, { tile, ox, oy }, amount) {
  for (let y = 0, i = 0; y < ph; y++) {
    const r0 = ((y + oy) & 63) << 6, r1 = ((y + oy + 23) & 63) << 6;
    for (let x = 0; x < pw; x++, i += 4) {
      if (px[i + 3] === 0) continue;
      const tri = amount * (tile[r0 | ((x + ox) & 63)] + tile[r1 | ((x + ox + 37) & 63)] - 1);
      for (let q = 0; q < 3; q++) {
        const v = px[i + q];
        if (v > 0 && v < 255) px[i + q] = Math.min(255, Math.max(0, Math.round(v + tri)));
      }
    }
  }
}

/**
 * The frame's light above KNEE spread around it: read at half size, kept where
 * it passes the knee, averaged into a small copy, and blurred into a glow that
 * is added back over the frame at alpha `f.bloom`, or into a fringe past its
 * edges added at alpha `f.halation`. Both come from the one read.
 */
function bloom(g, f, s, w, h) {
  const m = g.getTransform();
  const hw = Math.max(1, Math.round((w * m.a) / 2));
  const hh = Math.max(1, Math.round((h * m.d) / 2));
  const k = GLOW / Math.min(w, h);
  const cw = Math.max(1, Math.round(w * k));
  const ch = Math.max(1, Math.round(h * k));
  let b = s.bloom;
  if (!b || b.half.width !== hw || b.half.height !== hh || b.copy.width !== cw || b.copy.height !== ch) {
    const half = sibling(g.canvas, hw, hh);
    const copy = sibling(g.canvas, cw, ch);
    if (!half || !copy) throw new Error(`finish: this surface has a canvas but no way to make another, so its ${f.bloom ? 'bloom' : 'halation'} cannot be drawn`);
    s.bloom = b = { half, copy, fringe: sibling(g.canvas, cw, ch) };
  }
  // Halving with bilinear smoothing averages each 2 x 2 block, so a point of
  // light keeps its brightness for the knee instead of being averaged away.
  // On a GPU-backed page canvas Edge promotes this HTMLCanvasElement to the GPU
  // on drawImage(g.canvas), whereas an OffscreenCanvas in a frame worker stays
  // in memory and downscales differently unless asked for willReadFrequently: false.
  const t = b.half.getContext('2d', { willReadFrequently: globalThis.__artifexFrameWorkerGpu !== true });
  t.globalCompositeOperation = 'copy';
  t.imageSmoothingEnabled = true;
  t.imageSmoothingQuality = 'low';
  t.drawImage(g.canvas, m.e, m.f, w * m.a, h * m.d, 0, 0, hw, hh);
  if (f.linear && !decoded) linearTables();
  const lit = light(t.getImageData(0, 0, hw, hh).data, hw, hh, cw, ch, f.linear ? decoded : LEVELS);
  if (f.linear) return addLinear(g, f, s, w, h, lit, cw, ch);
  const add = (canvas, amount, into) => {
    const c = canvas.getContext('2d');
    const img = c.createImageData(cw, ch);
    into(lit, cw, ch, img.data);
    c.putImageData(img, 0, 0);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = amount;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'low';
    g.drawImage(canvas, 0, 0, w, h);
  };
  if (f.bloom) add(b.copy, f.bloom, spread);
  if (f.halation) add(b.fringe, f.halation, fringe);
}

/**
 * The glow and fringe of `lit`, already linear, added to the frame's whole
 * device pixels in linear light. Each channel takes the light through a
 * shoulder that has slope 1 at no light and never passes white, so a pixel no
 * light reaches keeps its exact bytes.
 */
function addLinear(g, f, s, w, h, lit, cw, ch) {
  const gain = LINEAR_GAIN;
  const light = new Float64Array(lit.length);
  if (f.bloom) {
    const d = blur(blur(lit, cw, ch, true), cw, ch, false), total = SPREAD.reduce((a, v) => a + v) ** 2;
    for (let i = 0; i < d.length; i++) light[i] = (gain * f.bloom * d[i]) / total;
  }
  if (f.halation) {
    const d = blur(blur(lit, cw, ch, true, HALO), cw, ch, false, HALO), total = HALO.reduce((a, v) => a + v) ** 2;
    const Y = (a, i, k) => (54 * a[i] + 183 * a[i + 1] + 19 * a[i + 2]) / k;
    const tint = HALATION.map(toLinear);
    for (let i = 0; i < cw * ch; i++) {
      const rise = Math.max(0, Y(d, 3 * i, 256 * total) - Y(lit, 3 * i, 256));
      for (let q = 0; q < 3; q++) light[3 * i + q] += gain * f.halation * rise * tint[q];
    }
  }
  const blue = s.ditherAt === 'glow' ? blueAt(s, s.frame || 0) : null;
  const cell = (at, n, of) => Math.min(of - 1, Math.max(0, ((at + 0.5) * of) / n - 0.5));
  print(g, null, s, w, h, f.bloom ? 'bloom' : 'halation', (px, pw, ph) => {
    const X = new Int32Array(pw), F = new Float64Array(pw);
    for (let i = 0; i < pw; i++) {
      const u = cell(i, pw, cw);
      X[i] = Math.floor(u);
      F[i] = u - X[i];
    }
    // One row of the light across the frame's width, reused by every pixel row between the same two.
    const across = (y, into) => {
      for (let ix = 0, o = 0; ix < pw; ix++) {
        const a = 3 * (y * cw + X[ix]), b = X[ix] < cw - 1 ? a + 3 : a, fx = F[ix];
        for (let q = 0; q < 3; q++) into[o++] = light[a + q] + fx * (light[b + q] - light[a + q]);
      }
    };
    let top = new Float64Array(3 * pw), low = new Float64Array(3 * pw), at = -1;
    for (let py = 0, i = 0; py < ph; py++) {
      const v = cell(py, ph, ch), y0 = Math.floor(v), y1 = Math.min(ch - 1, y0 + 1), fy = v - y0;
      if (y0 !== at) {
        if (y0 === at + 1 && at >= 0) [top, low] = [low, top];
        else across(y0, top);
        across(y1, low);
        at = y0;
      }
      const row = blue ? ((py + blue.oy) & 63) << 6 : 0;
      for (let ix = 0, o = 0; ix < pw; ix++, i += 4, o += 3) {
        const k = px[i + 3] / 255;
        const n = blue ? f.dither * (blue.tile[row | ((ix + blue.ox) & 63)] - 0.5) : 0;
        for (let q = 0; q < 3; q++) {
          const add = (top[o + q] + fy * (low[o + q] - top[o + q])) * k;
          if (add <= 0) continue;
          if (blue) {
            const base = decoded[px[i + q]], room = 1 - base;
            const out = room > 0 ? 255 * toSRGB(base + room * (1 - Math.exp(-Math.min(4, add) / room))) : px[i + q];
            px[i + q] = Math.min(255, Math.max(0, Math.round(out + n)));
          } else {
            const r = (Math.sqrt(add) * ROOT + 0.5) | 0;
            px[i + q] = shoulder[(px[i + q] << 10) | (r < ROOTS ? r : ROOTS - 1)];
          }
        }
      }
    }
  });
}

/**
 * The share of a pixel's colour that blooms, from its alpha `a` in [0, 1] and
 * its weighted colour sum `S`, 54 R + 183 G + 19 B: none at or below KNEE, and
 * more the further its light passes it. The bytes are unpremultiplied: a faint
 * pixel's light is its colour times its alpha.
 */
function knee(a, S) {
  const L = (a * S) / 256;
  if (L <= KNEE) return 0;
  return (a * (L - KNEE)) / (255 - KNEE);
}
let opaque = null;

/** Into `out`, the cw x ch RGBA glow of the sw x sh RGBA `src`: its light above KNEE, averaged, then blurred across and down. */
const glow = (src, sw, sh, out, cw, ch) => spread(light(src, sw, sh, cw, ch), cw, ch, out);

/** Into `out`, the cw x ch RGBA halation of the sw x sh RGBA `src`: the fringe its light above KNEE casts past its edges. */
const halo = (src, sw, sh, out, cw, ch) => fringe(light(src, sw, sh, cw, ch), cw, ch, out);

/** The cw x ch three-channel light above KNEE of the sw x sh RGBA `src`, each sample the mean of its block, its levels read through `D`. */
function light(src, sw, sh, cw, ch, D = LEVELS) {
  // Most pixels are opaque, so their shares are looked up by colour sum, computed once.
  if (!opaque) opaque = Float64Array.from({ length: 255 * 256 + 1 }, (_, S) => knee(1, S));
  const block = (i, n, of) => [Math.floor((i * n) / of), Math.max(Math.floor((i * n) / of) + 1, Math.floor(((i + 1) * n) / of))];
  const lit = new Float64Array(3 * cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    const [y0, y1] = block(cy, sh, ch);
    for (let cx = 0; cx < cw; cx++) {
      const [x0, x1] = block(cx, sw, cw);
      let r = 0, gr = 0, b = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0, i = 4 * (y * sw + x0); x < x1; x++, i += 4) {
          const A = src[i + 3], S = 54 * src[i] + 183 * src[i + 1] + 19 * src[i + 2];
          const k = A === 255 ? opaque[S] : knee(A / 255, S);
          if (!k) continue;
          r += D[src[i]] * k;
          gr += D[src[i + 1]] * k;
          b += D[src[i + 2]] * k;
        }
      }
      const o = 3 * (cy * cw + cx), n = (y1 - y0) * (x1 - x0);
      lit[o] = r / n;
      lit[o + 1] = gr / n;
      lit[o + 2] = b / n;
    }
  }
  return lit;
}

/** Into `out`, the glow of `lit`: blurred across and down with SPREAD. */
function spread(lit, cw, ch, out) {
  const across = blur(lit, cw, ch, true);
  const down = blur(across, cw, ch, false);
  const total = SPREAD.reduce((a, v) => a + v) ** 2;
  for (let i = 0; i < cw * ch; i++) {
    for (let q = 0; q < 3; q++) out[4 * i + q] = Math.round(down[3 * i + q] / total);
    out[4 * i + 3] = 255;
  }
}

/**
 * Into `out`, the halation of `lit`: where blurring it with HALO raises a
 * sample's luminance, the rise, in HALATION's colour. Inside an even light and
 * in the dark away from it the blur changes nothing, so the fringe lies just
 * past the light's edges.
 */
function fringe(lit, cw, ch, out) {
  const down = blur(blur(lit, cw, ch, true, HALO), cw, ch, false, HALO);
  const total = HALO.reduce((a, v) => a + v) ** 2;
  const Y = (a, i, k) => (54 * a[i] + 183 * a[i + 1] + 19 * a[i + 2]) / k;
  for (let i = 0; i < cw * ch; i++) {
    const rise = Math.max(0, Y(down, 3 * i, 256 * total) - Y(lit, 3 * i, 256));
    for (let q = 0; q < 3; q++) out[4 * i + q] = Math.round(rise * HALATION[q]);
    out[4 * i + 3] = 255;
  }
}

/** One pass of the kernel K over three-channel samples, across the rows or down the columns, holding the edge sample past each end. */
function blur(a, cw, ch, across, K = SPREAD) {
  const r = (K.length - 1) / 2;
  const [len, lines, step, stride] = across ? [cw, ch, 3, 3 * cw] : [ch, cw, 3 * cw, 3];
  const b = new Float64Array(a.length);
  for (let line = 0; line < lines; line++) {
    const o = line * stride;
    for (let i = 0; i < len; i++) {
      let x = 0, y = 0, z = 0;
      for (let j = -r; j <= r; j++) {
        const q = o + step * Math.min(len - 1, Math.max(0, i + j));
        const k = K[j + r];
        x += k * a[q];
        y += k * a[q + 1];
        z += k * a[q + 2];
      }
      const p = o + step * i;
      b[p] = x;
      b[p + 1] = y;
      b[p + 2] = z;
    }
  }
  return b;
}

/** The seed's grain: TILE x TILE grey texels about mid-grey, the neutral of soft light. */
function tile(g, R) {
  const c = sibling(g.canvas, TILE, TILE);
  if (!c) throw new Error('finish: this surface has a canvas but no way to make another, so its grain cannot be drawn');
  const t = c.getContext('2d');
  const img = t.createImageData(TILE, TILE);
  for (let i = 0; i < TILE * TILE; i++) {
    // Two uniforms summed: most texels near the middle, a few far out.
    const v = 128 + Math.round(127 * (R('finish grain', 'a', i) + R('finish grain', 'b', i) - 1));
    img.data[4 * i] = img.data[4 * i + 1] = img.data[4 * i + 2] = v;
    img.data[4 * i + 3] = 255;
  }
  t.putImageData(img, 0, 0);
  return c;
}

/**
 * Quantise a float [0, 1] buffer `src` (1, 3 or 4 channels) or de-band an RGBA
 * byte buffer into `Uint8ClampedArray` using the 64 x 64 Void-and-Cluster
 * blue-noise tile of `R`, offset per `opt.frame` (default 0).
 */
function dither(src, w, h, R, opt = {}) {
  if (!(Number.isInteger(w) && w >= 1 && Number.isInteger(h) && h >= 1)) {
    throw new RangeError(`dither: w and h must be whole numbers of pixels, 1 or more, got ${w} x ${h}`);
  }
  if (typeof R !== 'function') throw new TypeError('dither: takes an addressed source R from rng(seed)');
  const { amount = 1, frame = 0, linear = false, name = 'finish dither', out } = opt;
  if (!unit(amount)) throw new RangeError(`dither: amount must be a number in [0, 1], got ${amount}`);
  if (!Number.isInteger(frame)) throw new RangeError(`dither: frame must be an integer, got ${frame}`);
  if (typeof linear !== 'boolean') throw new TypeError('dither: linear must be true or false');
  if (typeof name !== 'string') throw new TypeError(`dither: name must be a string, got ${typeof name}`);
  if (!(src instanceof Uint8Array || src instanceof Uint8ClampedArray || src instanceof Float32Array || src instanceof Float64Array)) {
    throw new TypeError('dither: src must be a Float32Array, Float64Array, Uint8Array or Uint8ClampedArray');
  }
  if (out !== undefined) outBuffer('dither', out, src.length);
  const blue = blueTile(R, name);
  const ox = Math.floor(R(name, 'x', frame) * 64), oy = Math.floor(R(name, 'y', frame) * 64);
  if (src instanceof Uint8Array || src instanceof Uint8ClampedArray) {
    if (src.length !== w * h * 4) throw new RangeError(`dither: RGBA byte src must have length ${w * h * 4}, got ${src.length}`);
    const dst = out || new Uint8ClampedArray(src.length);
    dst.set(src);
    if (amount > 0) ditherBytes(dst, w, h, { tile: blue, ox, oy }, amount);
    return dst;
  }
  if (!(src instanceof Float32Array || src instanceof Float64Array)) {
    throw new TypeError('dither: src must be a Float32Array, Float64Array, Uint8Array or Uint8ClampedArray');
  }
  const ch = src.length / (w * h);
  if (![1, 3, 4].includes(ch)) throw new RangeError(`dither: float src length must be 1, 3 or 4 channels per pixel, got ${src.length} for ${w} x ${h}`);
  const dst = out || new Uint8ClampedArray(src.length);
  const colorCh = ch === 4 ? 3 : ch;
  for (let y = 0, i = 0; y < h; y++) {
    const row = ((y + oy) & 63) << 6;
    for (let x = 0; x < w; x++, i += ch) {
      const n = amount * (blue[row | ((x + ox) & 63)] - 0.5);
      for (let q = 0; q < colorCh; q++) {
        const raw = Math.min(1, Math.max(0, src[i + q]));
        const srgb = linear ? toSRGB(raw) : raw;
        dst[i + q] = Math.min(255, Math.max(0, Math.round(255 * srgb + n)));
      }
      if (ch === 4) dst[i + 3] = Math.min(255, Math.max(0, Math.round(255 * Math.min(1, Math.max(0, src[i + 3])))));
    }
  }
  return dst;
}

/**
 * Variable-radius depth-of-field blur of RGBA `src` (w x h) in linear light via
 * Float64Array summed-area tables and thin-lens CoC(z) = min(max, aperture * |z - focus| / z).
 * Optional `opt.R` blue-noise dithers the sRGB writeback at `opt.dither` (default 1).
 */
function dof(src, w, h, depth, opt = {}) {
  if (!(Number.isInteger(w) && w >= 1 && Number.isInteger(h) && h >= 1)) {
    throw new RangeError(`dof: w and h must be whole numbers of pixels, 1 or more, got ${w} x ${h}`);
  }
  if (!(src instanceof Uint8Array || src instanceof Uint8ClampedArray) || src.length !== w * h * 4) {
    throw new TypeError(`dof: src must be a w x h RGBA byte buffer of length ${w * h * 4}`);
  }
  const zMap = depth && depth.data instanceof Float32Array && depth.w === w && depth.h === h
    ? depth
    : (depth && typeof depth.length === 'number' && depth.length === w * h ? { w, h, data: Float32Array.from(depth) } : null);
  if (!zMap) throw new TypeError(`dof: depth must be a ${w} x ${h} map or numeric buffer of length ${w * h}`);
  const { focus = 1, aperture = 8, max = 64, passes = 2, R = null, dither: ditherAmt = 1, frame = 0, out } = opt;
  if (!unit(ditherAmt)) throw new RangeError(`dof: dither must be a number in [0, 1], got ${ditherAmt}`);
  if (R !== null && typeof R !== 'function') throw new TypeError('dof: R must be null or an addressed source from rng(seed)');
  if (!Number.isInteger(frame)) throw new RangeError(`dof: frame must be an integer, got ${frame}`);
  if (out !== undefined) outBuffer('dof', out, w * h * 4);
  let radii;
  try {
    radii = coc(zMap, { focus, aperture, max });
  } catch (e) {
    throw new RangeError(e.message.replace(/^coc:/, 'dof:'));
  }
  if (!decoded) linearTables();
  const n = w * h;
  const chans = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = src[i + 3] / 255;
    chans[0][p] = decoded[src[i]] * a;
    chans[1][p] = decoded[src[i + 1]] * a;
    chans[2][p] = decoded[src[i + 2]] * a;
    chans[3][p] = a;
  }
  let blurred;
  try {
    blurred = chans.map((data) => variableBlur({ w, h, data }, radii, { passes }).data);
  } catch (e) {
    throw new RangeError(e.message.replace(/^variableBlur:/, 'dof:'));
  }
  const dst = out || new Uint8ClampedArray(n * 4);
  const blue = R && ditherAmt > 0 ? blueTile(R, 'finish dof') : null;
  const ox = blue ? Math.floor(R('finish dof', 'x', frame) * 64) : 0;
  const oy = blue ? Math.floor(R('finish dof', 'y', frame) * 64) : 0;
  for (let y = 0, p = 0, i = 0; y < h; y++) {
    const row = blue ? ((y + oy) & 63) << 6 : 0;
    for (let x = 0; x < w; x++, p++, i += 4) {
      if (radii.data[p] === 0 && !blue) {
        dst[i] = src[i]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i + 2]; dst[i + 3] = src[i + 3];
        continue;
      }
      const a = blurred[3][p];
      if (a <= 0) { dst[i] = dst[i + 1] = dst[i + 2] = dst[i + 3] = 0; continue; }
      const noise = blue ? ditherAmt * (blue[row | ((x + ox) & 63)] - 0.5) : 0;
      for (let q = 0; q < 3; q++) {
        dst[i + q] = Math.min(255, Math.max(0, Math.round(255 * toSRGB(Math.min(1, Math.max(0, blurred[q][p] / a))) + noise)));
      }
      dst[i + 3] = Math.min(255, Math.max(0, Math.round(255 * Math.min(1, a))));
    }
  }
  return dst;
}

/** Refuse an `opt.out` that is not a Uint8ClampedArray of `length` bytes, by `tool` name. */
function outBuffer(tool, out, length) {
  if (!(out instanceof Uint8ClampedArray) || out.length !== length) {
    const got = out instanceof Uint8ClampedArray ? `one of length ${out.length}` : out === null ? 'null' : (out && out.constructor && out.constructor.name) || typeof out;
    throw new TypeError(`${tool}: out must be a Uint8ClampedArray of length ${length}, got ${got}`);
  }
}

/** Why `v`, declared at `where`, is not a valid shutter spec, or null. */
function checkShutter(v, where = 'finish.shutter', allowOne = false) {
  const min = allowOne ? 1 : 2;
  if (typeof v === 'number' || v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) {
    return Number.isInteger(v) && v >= min && v <= 16
      ? null
      : `${where} must be a whole number of sub-frames from ${min} to 16, or { samples, angle, jitter }, got ${v}`;
  }
  const why = shape(v, SHUTTER_KEYS, where);
  if (why) return why;
  if (!(Number.isInteger(v.samples) && v.samples >= min && v.samples <= 16)) {
    return `${where}.samples must be a whole number of sub-frames from ${min} to 16, got ${v.samples}`;
  }
  if ('angle' in v && !(Number.isFinite(v.angle) && v.angle >= 0 && v.angle <= 360)) {
    return `${where}.angle must be a shutter angle in degrees from 0 to 360, got ${v.angle}`;
  }
  if ('jitter' in v && typeof v.jitter !== 'boolean' && !unit(v.jitter)) {
    return `${where}.jitter must be true, false or a number in [0, 1], got ${v.jitter}`;
  }
  return null;
}

/**
 * Normalise a shutter to `{ samples, angle, jitter, legacy }`, or `null` at S=1.
 * A bare count `n` is the 0.1.0 shutter, `legacy`: n instants at `k / n` of a
 * half-frame, no sub-pixel jitter. Only `{ samples, angle, jitter }` takes the
 * centred strata, the angle and the Halton jitter.
 */
function shutterSpec(v, where = 'shutter', allowOne = false) {
  const why = checkShutter(v, where, allowOne);
  if (why) throw new Error(why);
  if (typeof v === 'number') return v === 1 ? null : { samples: v, angle: 180, jitter: 0, legacy: true };
  if (v.samples === 1) return null;
  const angle = 'angle' in v ? v.angle : 180;
  const jitter = !('jitter' in v) ? 1 : typeof v.jitter === 'boolean' ? Number(v.jitter) : v.jitter;
  return { samples: v.samples, angle, jitter, legacy: false };
}

/** Manifest encoding of a normalised shutter spec: the bare count for the legacy shutter, the object form otherwise; undefined at S=1. */
function shutterValue(spec) {
  if (!spec) return undefined;
  if (spec.legacy) return spec.samples;
  return spec.jitter === 1
    ? { samples: spec.samples, angle: spec.angle }
    : { samples: spec.samples, angle: spec.angle, jitter: spec.jitter };
}

/**
 * Develop an unclipped linear-light float RGBA buffer (`Float32Array` or `Float64Array`,
 * length `w * h * 4`, where HDR highlights may exceed `1.0`) through `finish` (`dispersion`,
 * `bloom`, `halation`, `grade`, `grain`, `flicker`, `vignette`, `dither`) in one fused
 * linear-to-sRGB pipeline without intermediate 8-bit clipping.
 */
function developLinear(src, w, h, f, solved, frame = 0, opt = {}) {
  if (!(Number.isInteger(w) && w >= 1 && Number.isInteger(h) && h >= 1)) {
    throw new RangeError(`developLinear: w and h must be whole numbers of pixels, 1 or more, got ${w} x ${h}`);
  }
  if (!(src instanceof Float32Array || src instanceof Float64Array) || src.length !== w * h * 4) {
    throw new TypeError(`developLinear: src must be a Float32Array or Float64Array of length ${w * h * 4}`);
  }
  if (!Number.isInteger(frame)) throw new RangeError(`developLinear: frame must be an integer, got ${frame}`);
  const why = check(f);
  if (why) throw new RangeError(`developLinear: finish ${why}`);
  const { out } = opt;
  if (out !== undefined) outBuffer('developLinear', out, w * h * 4);
  const dst = out || new Uint8ClampedArray(w * h * 4);
  const n = w * h;
  const seed = solved && Number.isInteger(solved.seed) ? solved.seed : 0;
  const R = rng(seed);
  if (!f) {
    for (let i = 0; i < n * 4; i += 4) {
      dst[i] = Math.round(255 * toSRGB(Math.min(1, Math.max(0, src[i]))));
      dst[i + 1] = Math.round(255 * toSRGB(Math.min(1, Math.max(0, src[i + 1]))));
      dst[i + 2] = Math.round(255 * toSRGB(Math.min(1, Math.max(0, src[i + 2]))));
      dst[i + 3] = Math.round(255 * Math.min(1, Math.max(0, src[i + 3])));
    }
    return dst;
  }

  // Copy linear RGB + alpha working plane (keeping HDR values > 1.0 unclipped!)
  let buf = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    buf[i] = Math.max(0, src[i]);
    buf[i + 1] = Math.max(0, src[i + 1]);
    buf[i + 2] = Math.max(0, src[i + 2]);
    buf[i + 3] = Math.min(1, Math.max(0, src[i + 3]));
  }

  // 1. Chromatic lateral dispersion directly in linear float space
  if (f.dispersion > 0) {
    const next = new Float32Array(buf);
    const cx = (w - 1) * 0.5, cy = (h - 1) * 0.5;
    for (const [ch, factor] of [[0, 1 - f.dispersion], [2, 1 + f.dispersion]]) {
      for (let y = 0; y < h; y++) {
        const sy = Math.min(h - 1, Math.max(0, cy + (y - cy) * factor));
        const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
        for (let x = 0; x < w; x++) {
          const sx = Math.min(w - 1, Math.max(0, cx + (x - cx) * factor));
          const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
          const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4;
          const top = buf[a + ch] * (1 - fx) + buf[b + ch] * fx;
          const bot = buf[c + ch] * (1 - fx) + buf[d + ch] * fx;
          next[(y * w + x) * 4 + ch] = top * (1 - fy) + bot * fy;
        }
      }
    }
    buf = next;
  }

  // 2. Unclipped HDR linear bloom & halation (preserving highlights > 1.0 above knee)
  if (f.bloom > 0 || f.halation > 0) {
    const k = Math.min(1, GLOW / Math.min(w, h));
    const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
    const lit = new Float64Array(cw * ch * 3);
    const kneeLin = toLinear(KNEE / 255);
    for (let cy = 0; cy < ch; cy++) {
      const y0 = Math.floor((cy * h) / ch), y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * h) / ch));
      for (let cx = 0; cx < cw; cx++) {
        const x0 = Math.floor((cx * w) / cw), x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * w) / cw));
        let sr = 0, sg = 0, sb = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const o = (yy * w + xx) * 4;
            const lum = 0.2126 * buf[o] + 0.7152 * buf[o + 1] + 0.0722 * buf[o + 2];
            if (lum > kneeLin) {
              const wgt = (lum - kneeLin) / (lum + 0.25);
              sr += buf[o] * wgt; sg += buf[o + 1] * wgt; sb += buf[o + 2] * wgt;
            }
          }
        }
        const cnt = (y1 - y0) * (x1 - x0), p = (cy * cw + cx) * 3;
        lit[p] = sr / cnt; lit[p + 1] = sg / cnt; lit[p + 2] = sb / cnt;
      }
    }
    const spreadTot = SPREAD.reduce((a, v) => a + v) ** 2;
    const haloTot = HALO.reduce((a, v) => a + v) ** 2;
    const glowMap = f.bloom > 0 ? blur(blur(lit, cw, ch, true, SPREAD), cw, ch, false, SPREAD) : null;
    const haloBlur = f.halation > 0 ? blur(blur(lit, cw, ch, true, HALO), cw, ch, false, HALO) : null;
    const bGain = (f.bloom || 0) * LINEAR_GAIN;
    const hGain = (f.halation || 0) * LINEAR_GAIN;
    const haloTint = HALATION.map(toLinear);

    const sampleGrid = (grid, norm, u, v, cIdx) => {
      const gx = Math.min(cw - 1, Math.max(0, u * cw - 0.5));
      const gy = Math.min(ch - 1, Math.max(0, v * ch - 0.5));
      const x0 = Math.floor(gx), x1 = Math.min(cw - 1, x0 + 1), fx = gx - x0;
      const y0 = Math.floor(gy), y1 = Math.min(ch - 1, y0 + 1), fy = gy - y0;
      const v00 = grid[(y0 * cw + x0) * 3 + cIdx], v10 = grid[(y0 * cw + x1) * 3 + cIdx];
      const v01 = grid[(y1 * cw + x0) * 3 + cIdx], v11 = grid[(y1 * cw + x1) * 3 + cIdx];
      return ((v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy) / norm;
    };

    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h;
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5) / w, o = (y * w + x) * 4;
        let ar = 0, ag = 0, ab = 0;
        if (glowMap) {
          ar += bGain * sampleGrid(glowMap, spreadTot, u, v, 0);
          ag += bGain * sampleGrid(glowMap, spreadTot, u, v, 1);
          ab += bGain * sampleGrid(glowMap, spreadTot, u, v, 2);
        }
        if (haloBlur) {
          const bY = 0.2126 * sampleGrid(haloBlur, haloTot, u, v, 0) + 0.7152 * sampleGrid(haloBlur, haloTot, u, v, 1) + 0.0722 * sampleGrid(haloBlur, haloTot, u, v, 2);
          const lY = 0.2126 * sampleGrid(lit, 1, u, v, 0) + 0.7152 * sampleGrid(lit, 1, u, v, 1) + 0.0722 * sampleGrid(lit, 1, u, v, 2);
          const rise = Math.max(0, bY - lY) * hGain;
          ar += rise * haloTint[0]; ag += rise * haloTint[1]; ab += rise * haloTint[2];
        }
        buf[o] += ar; buf[o + 1] += ag; buf[o + 2] += ab;
      }
    }
  }

  // 3. White balance, soft HDR shoulder compression (> 1.0 -> [0, 1]), flicker, vignette, grade, grain & dither
  const tbl = f.grade ? tables(f.grade) : null;
  const blk = f.grade && f.grade.black !== undefined ? f.grade.black : 0;
  const wht = f.grade && f.grade.white !== undefined ? f.grade.white : 1;
  const flick = f.flicker ? 1 - f.flicker * FLICKER * R('finish flicker', 'dip', frame) : 1;
  const vig = f.vignette || 0;
  const grAmt = f.grain || 0;
  const grScale = (Math.min(w, h) / STOCK) * (f.grainSize || 1);
  const grOx = Math.floor(R('finish grain', 'x', frame) * TILE);
  const grOy = Math.floor(R('finish grain', 'y', frame) * TILE);
  const ditAmt = f.dither || 0;
  const blue = ditAmt > 0 ? blueTile(R, 'finish dither') : null;
  const dox = blue ? Math.floor(R('finish dither', 'x', frame) * 64) : 0;
  const doy = blue ? Math.floor(R('finish dither', 'y', frame) * 64) : 0;
  const tmpC = [0, 0, 0];

  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / (h * 0.5) - 1;
    const dRow = blue ? ((y + doy) & 63) << 6 : 0;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / (w * 0.5) - 1;
      const o = (y * w + x) * 4;
      let lr = buf[o], lg = buf[o + 1], lb = buf[o + 2];
      if (tbl && tbl.light) {
        tbl.light(lr, lg, lb, tmpC);
        [lr, lg, lb] = tmpC;
      }
      // Smooth filmic shoulder rolloff above 0.85 so HDR values > 1.0 compress smoothly without flat clipping
      const shoulder1 = (v) => (v <= 0.85 ? Math.max(0, v) : 0.85 + 0.15 * (1 - Math.exp(-(v - 0.85) / 0.15)));
      let vigMul = flick;
      if (vig > 0) {
        const rad = Math.hypot(nx, ny);
        const tV = Math.min(1, Math.max(0, (rad - 0.5) / (Math.SQRT2 - 0.5)));
        vigMul *= 1 - vig * tV;
      }
      let sr = 255 * toSRGB(shoulder1(lr * vigMul));
      let sg = 255 * toSRGB(shoulder1(lg * vigMul));
      let sb = 255 * toSRGB(shoulder1(lb * vigMul));

      if (tbl) {
        if (tbl.vibrance) {
          const mx = Math.max(sr, sg, sb), mn = Math.min(sr, sg, sb);
          if (mx > mn) {
            const l = (54 * sr + 183 * sg + 19 * sb) / 256, sat = (mx - mn) / mx;
            const k = Math.min(1 + tbl.vibrance * (1 - sat), Math.max(1, Math.min((255 - l) / (mx - l), l / (l - mn))));
            sr = Math.min(255, Math.max(0, l + k * (sr - l)));
            sg = Math.min(255, Math.max(0, l + k * (sg - l)));
            sb = Math.min(255, Math.max(0, l + k * (sb - l)));
          }
        }
        sr = curveAt(tbl.rawCurves[0], sr);
        sg = curveAt(tbl.rawCurves[1], sg);
        sb = curveAt(tbl.rawCurves[2], sb);
        const lIdx = Math.min(255, Math.max(0, Math.round((54 * sr + 183 * sg + 19 * sb) / 256)));
        sr += tbl.rawOffsets[0][lIdx];
        sg += tbl.rawOffsets[1][lIdx];
        sb += tbl.rawOffsets[2][lIdx];
        if (blk !== 0 || wht !== 1) {
          const span = wht - blk;
          sr = 255 * (blk + (sr / 255) * span);
          sg = 255 * (blk + (sg / 255) * span);
          sb = 255 * (blk + (sb / 255) * span);
        }
      }

      if (grAmt > 0) {
        const gx = (Math.floor(x / Math.max(0.25, grScale)) + grOx) & (TILE - 1);
        const gy = (Math.floor(y / Math.max(0.25, grScale)) + grOy) & (TILE - 1);
        const gi = gy * TILE + gx;
        const gVal = 0.5 + 0.498 * (R('finish grain', 'a', gi) + R('finish grain', 'b', gi) - 1);
        const soft = (base255) => {
          const b = Math.min(1, Math.max(0, base255 / 255));
          const sl = gVal <= 0.5
            ? b - (1 - 2 * gVal) * b * (1 - b)
            : b + (2 * gVal - 1) * (Math.sqrt(b) - b);
          return 255 * (b + grAmt * (sl - b));
        };
        sr = soft(sr); sg = soft(sg); sb = soft(sb);
      }

      const noise = blue ? ditAmt * (blue[dRow | ((x + dox) & 63)] - 0.5) : 0;
      dst[o] = Math.min(255, Math.max(0, Math.round(sr + noise)));
      dst[o + 1] = Math.min(255, Math.max(0, Math.round(sg + noise)));
      dst[o + 2] = Math.min(255, Math.max(0, Math.round(sb + noise)));
      dst[o + 3] = Math.min(255, Math.max(0, Math.round(255 * buf[o + 3])));
    }
  }
  return dst;
}

module.exports = { check, weave, develop, developLinear, gate, glow, halo, curve, dither, dof, shutterSpec, shutterValue, FLICKER };
