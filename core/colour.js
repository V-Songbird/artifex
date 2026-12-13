// Colour, in the light it is actually mixed in.
//
// A midpoint mixed in display space is darker than the light between the two
// colours actually is. That is not a preference, it is the difference between
// averaging numbers and averaging photons, and it shows most on the mixes
// people reach for first: a ramp between two saturated hues, a wash over a
// ground, a value scale.
//
// Nothing here knows what kind of art a piece makes. There is no palette, no
// harmony rule and no "good" colour in this file, because those are art
// direction and belong in a preset a piece opts into.

'use strict';

const { clamp01, lerp, turn } = require('./num.js');

/** sRGB display value in [0,1] to linear light. */
function toLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Linear light to an sRGB display value in [0,1]. */
function toSRGB(c) {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

/** "#rgb", "#rrggbb" or "#rrggbbaa" to [r, g, b, a], each in [0,1]. */
function rgb(hex) {
  const s = String(hex).trim().replace(/^#/, '');
  if (!/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) {
    throw new Error(`colour: expected #rgb, #rrggbb or #rrggbbaa, got ${JSON.stringify(hex)}`);
  }
  const wide = s.length > 4;
  const step = wide ? 2 : 1;
  const out = [];
  for (let i = 0; i < s.length; i += step) {
    const part = wide ? s.slice(i, i + 2) : s[i] + s[i];
    out.push(parseInt(part, 16) / 255);
  }
  if (out.length === 3) out.push(1);
  return out;
}

/** [r, g, b] or [r, g, b, a] in [0,1] back to a hex string. */
function hex(c) {
  if (!Array.isArray(c) || c.length < 3 || !Number.isFinite(c[0] + c[1] + c[2]) || (c.length > 3 && !Number.isFinite(c[3]))) {
    throw new TypeError('colour.hex: channels must be finite numbers');
  }
  const byte = (v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');
  const a = c.length > 3 && c[3] < 1 ? byte(c[3]) : '';
  return `#${byte(c[0])}${byte(c[1])}${byte(c[2])}${a}`;
}

/**
 * Mix two colours IN LINEAR LIGHT and hand back a display value.
 *
 * `mix('#000', '#fff', 0.5)` is `#bcbcbc`, not `#808080`. The second is the
 * average of two numbers; the first is the colour of half the light.
 */
function mix(a, b, u) {
  const x = rgb(a);
  const y = rgb(b);
  const k = clamp01(u);
  return hex([
    toSRGB(lerp(toLinear(x[0]), toLinear(y[0]), k)),
    toSRGB(lerp(toLinear(x[1]), toLinear(y[1]), k)),
    toSRGB(lerp(toLinear(x[2]), toLinear(y[2]), k)),
    lerp(x[3], y[3], k),
  ]);
}

// OKLab, with its published matrices.

/** A colour to OKLCh: [lightness 0..1, chroma, hue in radians from atan2]. */
function oklch(colour) {
  return oklchOfLinear(rgb(colour).slice(0, 3).map(toLinear));
}

function oklchOfLinear(c) {
  const [L, A, B] = oklabOfLinear(c);
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

/** Linear-light [r, g, b] to OKLab [L, a, b]. */
function oklabOfLinear([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/** OKLCh back to linear light [r, g, b], which may lie outside [0,1]. */
function linearOf(L, C, h) {
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

// A colour inside sRGB comes back from the round trip less than 2e-7 outside it.
const inGamut = (lin) => lin.every((v) => v > -1e-6 && v < 1 + 1e-6);

/**
 * Mix two colours along OKLCh, so a dissolve KEEPS ITS COLOUR on the way.
 *
 * `mix` travels a straight line through the light, and between complementary
 * colours that line crosses grey: yellow to blue passes through a flat khaki.
 * Here lightness and chroma move evenly and the hue turns the short way round,
 * so yellow to blue passes through green instead. That is a colour neither end
 * has, which is the price, and why this is a choice and `mix` stays the default.
 *
 * A grey has no hue and takes the other colour's, so it fades straight in. Where
 * the turn leaves what sRGB can show, chroma gives way, never lightness or hue.
 */
function mixOklch(a, b, u) {
  const x = rgb(a);
  const y = rgb(b);
  const k = clamp01(u);
  const p = oklch(a);
  const q = oklch(b);
  // Rounding leaves an sRGB grey under 1e-7 of chroma and a random hue; one
  // 8-bit step off grey already has 1e-3.
  if (p[1] < 1e-4) p[2] = q[2];
  if (q[1] < 1e-4) q[2] = p[2];
  const L = lerp(p[0], q[0], k);
  const h = p[2] + turn(p[2], q[2]) * k;
  let C = lerp(p[1], q[1], k);
  if (!inGamut(linearOf(L, C, h))) {
    let lo = 0;
    for (let i = 0; i < 24; i++) {
      const c = (lo + C) / 2;
      if (inGamut(linearOf(L, c, h))) lo = c; else C = c;
    }
    C = lo;
  }
  return hex([...linearOf(L, C, h).map(toSRGB), lerp(x[3], y[3], k)]);
}

/**
 * Mix two colours AS PAINTS: each pigment absorbs light, so the mix keeps
 * what both reflect. A weighted geometric mean of each linear channel, so
 * yellow and blue make green and red and blue a dull purple, darker than
 * either light mix. No real pigment reflects nothing, so a channel is held
 * at 0.001 before mixing; without it, any share of a pure primary is black.
 */
function mixPigment(a, b, u) {
  const x = rgb(a);
  const y = rgb(b);
  const k = clamp01(u);
  if (k === 0) return hex(x);
  if (k === 1) return hex(y);
  const ch = (p, q) => (p === q ? p : Math.exp(lerp(Math.log(Math.max(1e-3, p)), Math.log(Math.max(1e-3, q)), k)));
  return hex([0, 1, 2].map((i) => toSRGB(ch(toLinear(x[i]), toLinear(y[i])))).concat(lerp(x[3], y[3], k)));
}

const BLENDS = { oklch: mixOklch, pigment: mixPigment };
// How far, in 8-bit levels, a straight run between two added stops may miss the
// blend before it is halved, and the most times one is halved. A blend bends
// sharply where it leaves the edge of sRGB, so the runs there must get short.
const STOP_TOLERANCE = 1.5;
const STOP_HALVINGS = 10;
// The stops of the last ramps asked for, since a film asks for each one again
// on every frame.
const RAMPS_KEPT = 64;
const ramps = new Map();

/**
 * Lay `stops`, [[offset, colour], ...] in hex, on a canvas or vector gradient so
 * it blends along OKLCh (`'oklch'`, as `mixOklch`) or as paint (`'pigment'`, as
 * `mixPigment`). A gradient itself only runs straight through sRGB between its
 * stops, so more are added between yours until each straight run stays close to
 * the blend, within a few 8-bit levels over most of a ramp; in the first few
 * thousandths beside a pure primary, where the blend itself turns that fast, it
 * can miss by more. Returns the gradient.
 */
function gradientStops(gradient, stops, space) {
  if (!gradient || typeof gradient.addColorStop !== 'function') throw new TypeError('gradientStops: takes a gradient, such as g.createLinearGradient(0, 0, w, 0)');
  if (!Object.hasOwn(BLENDS, space)) throw new RangeError(`gradientStops: space must be 'oklch' or 'pigment', got ${JSON.stringify(space)}`);
  if (!(Array.isArray(stops) && stops.length && stops.every((s) => Array.isArray(s) && s.length === 2 && Number.isFinite(s[0]) && s[0] >= 0 && s[0] <= 1))) {
    throw new RangeError(`gradientStops: stops must be a list of [offset, colour] with each offset from 0 to 1, got ${JSON.stringify(stops)}`);
  }
  const blend = BLENDS[space];
  // Every colour is read before any stop is added, so a refusal leaves the
  // gradient as it was. The sort keeps equal offsets in order, a hard edge.
  const sorted = stops.map(([offset, colour]) => [offset, hex(rgb(colour))]).sort((p, q) => p[0] - q[0]);
  const key = space + JSON.stringify(sorted);
  let laid = ramps.get(key);
  if (!laid) {
    laid = [];
    sorted.forEach(([end, to], i) => {
      const [start, from] = i ? sorted[i - 1] : [end, to];
      const split = (u0, c0, u1, c1, halvings) => {
        if (halvings === STOP_HALVINGS) return;
        const a = rgb(c0);
        const b = rgb(c1);
        const misses = [0.25, 0.5, 0.75].some((t) => rgb(blend(from, to, lerp(u0, u1, t)))
          .some((v, k) => Math.abs(v - lerp(a[k], b[k], t)) * 255 > STOP_TOLERANCE));
        if (!misses) return;
        const um = (u0 + u1) / 2;
        const cm = blend(from, to, um);
        split(u0, c0, um, cm, halvings + 1);
        laid.push([lerp(start, end, um), cm]);
        split(um, cm, u1, c1, halvings + 1);
      };
      if (end > start && from !== to) split(0, from, 1, to, 0);
      laid.push([end, to]);
    });
    if (ramps.size >= RAMPS_KEPT) ramps.delete(ramps.keys().next().value);
    ramps.set(key, laid);
  }
  for (const [offset, colour] of laid) gradient.addColorStop(offset, colour);
  return gradient;
}

// The tables of mixSpectral, sampled every 10 nm from 380 to 730 nm and written
// by tests/fixtures/spectral-tables.js, which derives them from published
// methods and which tests/colour-spectral.test.js holds them to.
//
// OBSERVER[c][i]: how much linear sRGB channel c a surface reflecting only
// wavelength i sends back under daylight (the CIE 1931 observer, D65). Each row
// sums to 1, so a surface that reflects everything is white.
const OBSERVER = [
  [
    -0.000147, -0.000267, 0.000405, 0.004581, 0.010821, 0.014619, 0.026632, 0.019332, -0.000917, -0.017675, -0.031991, -0.046962,
    -0.065315, -0.080865, -0.0894, -0.085457, -0.055279, -0.012437, 0.040621, 0.095151, 0.148824, 0.179265, 0.208375, 0.209597,
    0.181958, 0.13583, 0.095522, 0.057013, 0.031817, 0.016182, 0.006767, 0.002329, 0.000799, 0.00023, 0.000039, 0.000003,
  ],
  [
    0.000026, 0.000008, -0.000493, -0.002944, -0.008765, -0.015401, -0.023809, -0.021787, -0.01097, 0.003925, 0.021581, 0.039842,
    0.064463, 0.094644, 0.124997, 0.15039, 0.149739, 0.142241, 0.120612, 0.094182, 0.067452, 0.037039, 0.014196, -0.002579,
    -0.010471, -0.011167, -0.008862, -0.005232, -0.002518, -0.000849, -0.000037, 0.000175, 0.000176, 0.000119, 0.000052, 0.000027,
  ],
  [
    0.000335, 0.001124, 0.005063, 0.018872, 0.061558, 0.121288, 0.183528, 0.209925, 0.19749, 0.148004, 0.091474, 0.046489,
    0.022798, 0.006567, -0.004959, -0.012492, -0.015553, -0.01668, -0.015607, -0.013627, -0.011448, -0.008282, -0.006017, -0.00394,
    -0.002388, -0.001362, -0.000831, -0.000503, -0.000331, -0.000223, -0.000133, -0.000069, -0.000038, -0.00002, -0.000007, -0.000003,
  ],
];
// PRIMARY[c][i]: the share of wavelength i that sRGB red and green reflect, as
// the smoothest curves that stay in [0,1], come back through OBSERVER as the
// primary itself, and with blue's sum to 1. Blue is therefore what they leave.
const PRIMARY = [
  [
    0.038653, 0.038859, 0.039508, 0.040538, 0.039624, 0.035157, 0.029576, 0.02035, 0.015943, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0.003564, 0.206169, 0.498739, 0.743906, 0.929405,
    0.994362, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  ],
  [
    0, 0, 0, 0, 0, 0, 0, 0, 0.01402, 0.129234, 0.298011, 0.492033,
    0.680158, 0.839091, 0.95002, 1, 1, 1, 1, 0.996436, 0.793831, 0.501261, 0.189643, 0.011315,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
];
// The CIE D65 illuminant at the same wavelengths, the light OBSERVER is under.
const D65 = [
  49.98, 54.65, 82.75, 91.49, 93.43, 86.68, 104.86, 117.01, 117.81, 114.86, 115.92, 108.81,
  109.35, 107.8, 104.79, 107.69, 104.41, 104.05, 100, 96.33, 95.79, 88.69, 90.01, 89.6,
  87.7, 83.29, 83.7, 80.03, 80.21, 82.28, 78.28, 69.72, 71.61, 74.35, 61.6, 69.89,
];
// The temperatures kelvin takes, and the one that changes nothing.
const KELVIN = [2000, 25000];
const NEUTRAL = 6500;
// No paint reflects nothing: every curve is lifted to this floor before mixing
// and lowered again after, so a colour mixed with itself is still itself.
const PAINT_FLOOR = 0.003;
// A dark paint is strong. Each paint's share is squared and weighted by its
// luminance, held at this floor, so the half-and-half sits near the visual
// middle instead of at the darker paint.
const STRENGTH_FLOOR = 0.013;

/**
 * Mix two colours AS PAINTS ACROSS THE SPECTRUM, by Kubelka and Munk's
 * single-constant theory: each colour becomes a reflectance curve, the curves'
 * absorption-to-scattering ratios `(1 - R)² / 2R` are averaged, and the mix's
 * curve is read back as a colour under daylight.
 *
 * Blue `#002185` and yellow `#fcd200` make green `#5c9440`, where `mixPigment`
 * gives a darker `#315921`, and a red let down with white stays a clean pink
 * instead of greying. It reads 36 samples a call, two to four times the cost
 * of `mixPigment`: build a ramp once rather than mixing per pixel.
 *
 * Where the mix leaves sRGB, chroma gives way, never lightness or hue.
 */
function mixSpectral(a, b, u) {
  const x = rgb(a);
  const y = rgb(b);
  const k = clamp01(u);
  if (k === 0) return hex(x);
  if (k === 1) return hex(y);
  const p = x.slice(0, 3).map(toLinear);
  const q = y.slice(0, 3).map(toLinear);
  const wa = (1 - k) ** 2 * Math.max(STRENGTH_FLOOR, luma(a));
  const wb = k ** 2 * Math.max(STRENGTH_FLOOR, luma(b));
  const lift = (v) => PAINT_FLOOR + (1 - PAINT_FLOOR) * v;
  const ks = (r) => (1 - r) ** 2 / (2 * r);
  let lin = [0, 0, 0];
  for (let i = 0; i < 36; i++) {
    const red = PRIMARY[0][i];
    const green = PRIMARY[1][i];
    const blue = 1 - red - green;
    const m = (wa * ks(lift(p[0] * red + p[1] * green + p[2] * blue)) + wb * ks(lift(q[0] * red + q[1] * green + q[2] * blue))) / (wa + wb);
    const r = (1 + m - Math.sqrt(m * m + 2 * m) - PAINT_FLOOR) / (1 - PAINT_FLOOR);
    for (let c = 0; c < 3; c++) lin[c] += OBSERVER[c][i] * r;
  }
  if (!inGamut(lin)) {
    const [L, C, h] = oklchOfLinear(lin);
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 24; i++) {
      const c = (lo + hi) / 2;
      if (inGamut(linearOf(L, c, h))) lo = c; else hi = c;
    }
    lin = linearOf(L, lo, h);
  }
  return hex([...lin.map(toSRGB), lerp(x[3], y[3], k)]);
}

/**
 * A black body at T kelvins in linear sRGB, by Planck's law. OBSERVER holds the
 * observer under D65, so each sample is divided by D65 first; each channel
 * keeps its row's own scale, which cancels against another temperature's.
 */
function planckian(T) {
  return OBSERVER.map((row) => row.reduce((sum, v, i) => {
    const l = 380 + 10 * i;
    return sum + (v / D65[i]) * l ** -5 / (Math.exp(1.4387769e7 / (l * T)) - 1);
  }, 0));
}

/**
 * The white balance of `kelvin` for linear light, for a pass over many
 * colours: returns `(r, g, b, out = [0, 0, 0]) => out`, which takes channels in
 * [0, 1], writes the balanced ones into `out` and returns it.
 */
function kelvinLinear(tempK, mix = 1) {
  if (!(Number.isFinite(tempK) && tempK >= KELVIN[0] && tempK <= KELVIN[1])) {
    throw new RangeError(`kelvin: tempK must be a number of kelvins from ${KELVIN[0]} to ${KELVIN[1]}, got ${tempK}`);
  }
  if (!(Number.isFinite(mix) && mix >= 0 && mix <= 1)) throw new RangeError(`kelvin: mix must be a number in [0, 1], got ${mix}`);
  const neutral = planckian(NEUTRAL);
  const [gr, gg, gb] = planckian(tempK).map((v, i) => v / neutral[i]);
  return (r, g, b, out = [0, 0, 0]) => {
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (Y === 0) {
      out[0] = r; out[1] = g; out[2] = b;
      return out;
    }
    const k = Y / (0.2126 * (r * gr) + 0.7152 * (g * gg) + 0.0722 * (b * gb));
    const x = r * gr * k, y = g * gg * k, z = b * gb * k;
    // Stop on the line from the colour to its balance where the first channel reaches white:
    // the line keeps the luminance and never turns red against blue the wrong way.
    let t = 1;
    if (x > 1) t = Math.min(t, (1 - r) / (x - r));
    if (y > 1) t = Math.min(t, (1 - g) / (y - g));
    if (z > 1) t = Math.min(t, (1 - b) / (z - b));
    const u = mix * t;
    out[0] = r + u * (x - r);
    out[1] = g + u * (y - g);
    out[2] = b + u * (z - b);
    return out;
  };
}

/**
 * White balance: returns `(colour) => hex`, the colour under a black body's
 * light (the Planckian locus) of `tempK` kelvins, 2000 to 25000, instead of
 * 6500, and `mix` in [0, 1] of the way there in linear light. Below 6500 K it
 * warms and above it cools; red never moves against blue the other way. A
 * camera's setting, which corrects for the light, runs the other way. Alpha is
 * kept. Call it once and reuse what it returns.
 *
 * Every colour keeps its relative luminance, and so its CIE lightness L*, at
 * any `mix`; its OKLab lightness can move. Where the full balance leaves sRGB,
 * the colour stops on the line toward it where its first channel reaches full,
 * before `mix` scales the change. So black, white and the pure sRGB primaries
 * do not change, a grey near white takes little tint, and a colour whose
 * channel the balance raises is already full does not change at all: warm
 * `#ffe0b0` and `#ffff00` below 6500 K, cool `#b0e0ff` above it, and also
 * `#00ffff` below it, whose green rises. At 6500 K, or `mix` 0, nothing changes.
 */
function kelvin(tempK, mix = 1) {
  const balance = kelvinLinear(tempK, mix);
  return (colour) => {
    const c = rgb(colour);
    return hex([...balance(toLinear(c[0]), toLinear(c[1]), toLinear(c[2])).map(toSRGB), c[3]]);
  };
}

/** Relative luminance, as WCAG defines it: linear light, weighted. */
function luma(colour) {
  const c = rgb(colour);
  return 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);
}

/** WCAG contrast ratio between two colours, 1 to 21. Order does not matter. */
function contrast(a, b) {
  const x = luma(a);
  const y = luma(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * Whichever of `options` stands out most against `ground`.
 *
 * A measurement, not a guess. A piece that puts a mark on a generated field
 * cannot know in advance which way the field went.
 */
function readableOn(ground, options) {
  if (!Array.isArray(options) || options.length === 0) throw new RangeError('colour.readableOn: options must be a non-empty array');
  let best = options[0];
  let score = -1;
  for (const o of options) {
    const c = contrast(ground, o);
    if (c > score) { score = c; best = o; }
  }
  return best;
}

/**
 * Extended Reinhard: `x (1 + x / white²) / (1 + x)`. It keeps the low end
 * nearly linear, rolls the top off, and lands `white` exactly on 1; above it,
 * the result passes 1 and clips. `white` of Infinity is plain `x / (1 + x)`.
 */
function reinhard(x, white) {
  return x * (1 + x / (white * white)) / (1 + x);
}

/**
 * A tone curve for a high-range field -- counts, energies, summed light --
 * returning `(v) => [0,1]`.
 *
 * Exposure comes from the field's average: `v` is scaled by
 * `exposure * key / average`, so a value at the average lands near `key`
 * before the roll-off, then `reinhard` maps it. The average skips zeros,
 * because in an accumulated field a zero is a cell nothing reached, not a dark
 * one. `white` is in field units and defaults to the field's peak, so nothing
 * clips; a lower `white` clips everything above it to 1.
 *
 * The result is linear light. Pass it through `toSRGB` before using it as a
 * position on a ramp authored by eye, or the low end sinks into the ground.
 */
function toneMap(values, { key = 0.5, exposure = 1, white } = {}) {
  for (const [name, v] of [['key', key], ['exposure', exposure], ['white', white === undefined ? 1 : white]]) {
    if (!(v > 0) || !Number.isFinite(v)) throw new Error(`toneMap: ${name} must be a positive finite number, got ${v}`);
  }
  let sum = 0;
  let lit = 0;
  let peak = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!(v > 0)) continue;
    sum += v;
    lit++;
    if (v > peak) peak = v;
  }
  const scale = lit ? exposure * key * lit / sum : 1;
  const top = (white === undefined ? peak : white) * scale || 1;
  // Reinhard's denominator turns negative below -1, so a value at or under 0
  // (or NaN) is dark rather than folded round to white.
  return (v) => (v > 0 ? clamp01(reinhard(v * scale, top)) : 0);
}

module.exports = { rgb, hex, mix, mixOklch, mixPigment, mixSpectral, kelvin, kelvinLinear, gradientStops, oklch, oklabOfLinear, luma, contrast, readableOn, toLinear, toSRGB, reinhard, toneMap };
