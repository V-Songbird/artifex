'use strict';

// core/finish.js: a declared film finish, applied by drawFrame. Node has no
// canvas, so these checks run on a stand-in context that applies transforms for
// real and records every fill and image drawn with its composite operation,
// alpha and paint, and on stand-in canvases that keep the bytes put on them and
// average the bytes of a frame drawn into them. How the passes look, and what
// they cost, is checked in a browser.

const test = require('node:test');
const assert = require('node:assert');
const { validate, solve } = require('../core/piece.js');
const { drawFrame, renderVector } = require('../core/render.js');
const { check: finishCheck, developLinear, gate, glow, halo, curve, dither, dof, shutterSpec, shutterValue, FLICKER } = require('../core/finish.js');
const { rgb, toLinear, toSRGB, kelvinLinear } = require('../core/colour.js');
const { digest } = require('../core/image.js');

// Each block of a w x h grid over n samples: its first and one past its last.
const block = (i, n, of) => [Math.floor((i * n) / of), Math.max(Math.floor((i * n) / of) + 1, Math.floor(((i + 1) * n) / of))];

const DOCUMENT = {
  made: [],
  createElement() {
    const c = { width: 0, height: 0 };
    const ctx = {
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData(img) { c.bytes = img.data; },
      getImageData: (x, y, w, h) => ({ width: w, height: h, data: c.bytes || new Uint8ClampedArray(w * h * 4) }),
      // The mean of each source block: halving a frame averages 2 x 2 blocks.
      drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh) {
        c.bytes = new Uint8ClampedArray(c.width * c.height * 4);
        c.from = [sx, sy, sw, sh, dx, dy, dw, dh];
        DOCUMENT.read = c;
        if (!src.bytes) return;
        for (let y = 0; y < dh; y++) {
          const [y0, y1] = block(y, sh, dh);
          for (let x = 0; x < dw; x++) {
            const [x0, x1] = block(x, sw, dw);
            for (let q = 0; q < 4; q++) {
              let v = 0;
              for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) v += src.bytes[4 * ((sy + yy) * src.width + sx + xx) + q];
              c.bytes[4 * (y * c.width + x) + q] = v / ((y1 - y0) * (x1 - x0));
            }
          }
        }
      },
    };
    c.getContext = (type, opt) => { c.opt = opt; return ctx; };
    this.made.push(c);
    return c;
  },
};

/** A context stand-in with a canvas: real transforms, and a record of every fill. */
class Surface {
  constructor(w, h) {
    this.canvas = { width: w, height: h, ownerDocument: DOCUMENT };
    this.m = [1, 0, 0, 1, 0, 0];
    this.stack = [];
    this.fills = [];
    this.seen = [];
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.fillStyle = '#000000';
    this.imageSmoothingEnabled = true;
    this.imageSmoothingQuality = 'low';
  }

  get state() { return [this.m, this.globalAlpha, this.globalCompositeOperation, this.fillStyle, this.imageSmoothingEnabled, this.imageSmoothingQuality]; }

  set state(s) { [this.m, this.globalAlpha, this.globalCompositeOperation, this.fillStyle, this.imageSmoothingEnabled, this.imageSmoothingQuality] = s; }

  save() { this.stack.push(this.state); }

  restore() {
    const s = this.stack.pop();
    if (s) this.state = s;
  }

  getTransform() { const [a, b, c, d, e, f] = this.m; return { a, b, c, d, e, f }; }

  setTransform(...m) { this.m = m; }

  translate(x, y) { this.mul([1, 0, 0, 1, x, y]); }

  scale(x, y) { this.mul([x, 0, 0, y, 0, 0]); }

  mul(n) {
    const o = this.m;
    this.m = [
      o[0] * n[0] + o[2] * n[1], o[1] * n[0] + o[3] * n[1],
      o[0] * n[2] + o[2] * n[3], o[1] * n[2] + o[3] * n[3],
      o[0] * n[4] + o[2] * n[5] + o[4], o[1] * n[4] + o[3] * n[5] + o[5],
    ];
  }

  fillRect(x, y, w, h) {
    this.fills.push({ op: this.globalCompositeOperation, alpha: this.globalAlpha, paint: this.fillStyle, m: this.getTransform(), rect: [x, y, w, h] });
  }

  drawImage(image, x, y, w, h) {
    this.fills.push({ op: this.globalCompositeOperation, alpha: this.globalAlpha, image, bytes: Buffer.from(image.bytes), m: this.getTransform(), rect: [x, y, w, h] });
  }

  beginPath() {}

  rect(x, y, w, h) { this.path = { m: this.getTransform(), rect: [x, y, w, h] }; }

  clip() { this.clipped = this.path; }

  createPattern(image, repetition) { return { image, repetition }; }

  createRadialGradient(...circles) {
    return { circles, stops: [], addColorStop(at, colour) { this.stops.push([at, colour]); } };
  }
}

const W = 160;
const H = 90;
const FULL = { grain: 0.4, weave: 2, flicker: 0.025, vignette: 0.5, grade: { black: '#201810', white: '#f0e8d8', tone: '#8a6a45', toning: 0.3 } };

function piece(finish, extra = {}) {
  return validate({
    name: 'plate',
    size: { w: W, h: H },
    time: { duration: 2, hz: 12 },
    outputs: ['raster', 'vector'],
    draw(g) {
      if (g.seen) g.seen.push(g.getTransform());
      g.fillStyle = '#808080';
      g.fillRect(0, 0, W, H);
    },
    ...(finish === undefined ? {} : { finish }),
    ...extra,
  });
}

/** The fills one frame makes on a fresh surface, at a scale. */
function frame(p, solved, f, scale = 1, g = new Surface(W * scale, H * scale)) {
  const from = g.fills.length;
  drawFrame(g, p, solved, f / 23, { scale });
  return g.fills.slice(from);
}

const grainOf = (fills) => fills.find((x) => x.op === 'soft-light');

test('a finish is validated by name', () => {
  assert.equal(validate(piece(undefined)).finish, null, 'a piece has no finish unless it declares one');
  assert.deepEqual(validate(piece(FULL)).finish, FULL);
  const bad = [
    [[], /finish: must be null or/],
    [{ grain: 0.2, dust: 1 }, /unknown key\(s\) in finish: dust/],
    [{ grain: 1.5 }, /finish\.grain must be a number in \[0, 1\]/],
    [{ grain: 0.2, grainSize: 0.2 }, /finish\.grainSize must be a number in \[0\.5, 6\]/],
    [{ grain: 0.2, grainSize: '2' }, /finish\.grainSize must be a number in \[0\.5, 6\]/],
    [{ flicker: '0.1' }, /finish\.flicker must be a number in \[0, 0\.025\]/],
    [{ vignette: -0.1 }, /finish\.vignette must be a number in \[0, 1\]/],
    [{ bloom: 1.2 }, /finish\.bloom must be a number in \[0, 1\]/],
    [{ bloom: true }, /finish\.bloom must be a number in \[0, 1\]/],
    [{ weave: -1 }, /finish\.weave must be a non-negative number of design units/],
    [{ halation: 2 }, /finish\.halation must be a number in \[0, 1\]/],
    [{ grade: '#fff' }, /finish\.grade must be \{ black, white, tone, toning, red, green, blue, shadows, highlights, kelvin, vibrance \}/],
    ...[-0.01, 0.06, true].map((v) => [{ dispersion: v }, /finish\.dispersion must be a number in \[0, 0\.05\]: the share of its distance from the middle of the frame that red and blue each move/]),
    [{ grade: { kelvin: 3000 } }, /finish\.grade\.kelvin must be \{ tempK, mix \}/],
    [{ grade: { kelvin: {} } }, /finish\.grade\.kelvin\.tempK must be a number of kelvins from 2000 to 25000, got undefined/],
    ...[1500, 30000, '3000'].map((v) => [{ grade: { kelvin: { tempK: v } } }, new RegExp(`finish\\.grade\\.kelvin\\.tempK must be a number of kelvins from 2000 to 25000, got ${v}`)]),
    [{ grade: { kelvin: { tempK: 3000, mix: 2 } } }, /finish\.grade\.kelvin\.mix must be a number in \[0, 1\], got 2/],
    [{ grade: { kelvin: { tempK: 3000, tint: 1 } } }, /unknown key\(s\) in finish\.grade\.kelvin: tint; known: tempK, mix/],
    ...[-1.5, 1.5, '0.5'].map((v) => [{ grade: { vibrance: v } }, /finish\.grade\.vibrance must be a number in \[-1, 1\]/]),
    [{ grade: { red: 0.5 } }, /finish\.grade\.red must be \{ toe, mid, shoulder \}/],
    [{ grade: { green: { knee: 0.5 } } }, /unknown key\(s\) in finish\.grade\.green: knee; known: toe, mid, shoulder/],
    [{ grade: { blue: { toe: 1.5 } } }, /finish\.grade\.blue\.toe must be a number in \[0, 1\]/],
    [{ grade: { red: { shoulder: -0.1 } } }, /finish\.grade\.red\.shoulder must be a number in \[0, 1\]/],
    [{ grade: { red: { mid: 0 } } }, /finish\.grade\.red\.mid must be a number between 0 and 1, not either end/],
    [{ grade: { red: { mid: 1 } } }, /finish\.grade\.red\.mid must be a number between 0 and 1, not either end/],
    [{ grade: { shadows: '#203040' } }, /finish\.grade\.shadows must be \{ tint, amount \}/],
    [{ grade: { shadows: { tint: '#203040', amount: 0.2, at: 0.3 } } }, /unknown key\(s\) in finish\.grade\.shadows: at; known: tint, amount/],
    [{ grade: { highlights: { amount: 0.2 } } }, /finish\.grade\.highlights\.tint must be a #rrggbb colour/],
    [{ grade: { highlights: { tint: '#ffa040', amount: 2 } } }, /finish\.grade\.highlights\.amount must be a number in \[0, 1\]/],
    [{ grade: { lift: '#000000' } }, /unknown key\(s\) in finish\.grade: lift/],
    [{ grade: { black: '#000' } }, /finish\.grade\.black must be a #rrggbb colour/],
    [{ grade: { tone: '#8a6a45' } }, /tone and toning come together/],
    [{ grade: { tone: '#8a6a45', toning: 2 } }, /finish\.grade\.toning must be a number in \[0, 1\]/],
    [{ grade: { black: '#808080', white: '#f0f07f' } }, /white must be lighter than finish\.grade\.black in every channel/],
  ];
  for (const [finish, why] of bad) assert.throws(() => piece(finish), why, JSON.stringify(finish));
});

test('a still refuses a finish', () => {
  assert.throws(() => piece({ grain: 0.3 }, { time: null }), /finish: a film finish needs a timeline/);
});

test('a finish is drawn only where there are pixels', () => {
  const plain = piece(undefined);
  const film = piece(FULL);
  assert.equal(renderVector(film, { t: 0.5 }).svg, renderVector(plain, { t: 0.5 }).svg, 'an SVG keeps the marks');
  const g = new Surface(W, H);
  delete g.canvas;
  assert.deepEqual(frame(film, solve(film, 1), 5, 1, g).map((x) => x.op), ['source-over'], 'no canvas, no finish');
  assert.ok(frame(film, solve(film, 1), 5).length > 1, 'a canvas gets the finish');
  const bloom = piece({ bloom: 0.5 });
  assert.equal(renderVector(bloom, { t: 0.5 }).svg, renderVector(plain, { t: 0.5 }).svg, 'an SVG keeps the marks without a bloom');
  const bare = new Surface(W, H);
  delete bare.canvas;
  assert.deepEqual(frame(bloom, solve(bloom, 1), 5, 1, bare).map((x) => x.op), ['source-over'], 'no canvas, no bloom');
});

test('the passes run in print order: grain, grade, flicker, vignette', () => {
  const p = piece(FULL);
  const fills = frame(p, solve(p, 1), 4);
  assert.deepEqual(fills.map((x) => x.op), ['source-over', 'soft-light', 'color', 'multiply', 'screen', 'source-over', 'source-over']);
  const [, grain, tone, , , , vignette] = fills;
  assert.equal(grain.alpha, 0.4);
  assert.equal(grain.paint.repetition, 'repeat');
  assert.deepEqual([tone.alpha, tone.paint], [0.3, '#8a6a45']);
  assert.equal(vignette.alpha, 0.5);
  assert.deepEqual(vignette.paint.stops, [[0, 'rgba(0,0,0,0)'], [1, '#000000']], 'clear in the middle, darkest in the corners');
  const { m, rect } = vignette;
  const corner = [m.a * rect[0] + m.e, m.d * rect[1] + m.f];
  assert.deepEqual(corner, [0, 0], 'the vignette covers the frame');
});

test('the grade maps black and white where the print holds them', () => {
  const p = piece({ grade: { black: '#201810', white: '#f0e8d8' } });
  const fills = frame(p, solve(p, 1), 0);
  const M = rgb(fills.find((x) => x.op === 'multiply').paint);
  const B = rgb(fills.find((x) => x.op === 'screen').paint);
  const print = (c, i) => 1 - (1 - c * M[i]) * (1 - B[i]);
  const [black, white] = [rgb('#201810'), rgb('#f0e8d8')];
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(print(0, i) - black[i]) < 1e-9, `channel ${i}: black lands on black`);
    assert.ok(Math.abs(print(1, i) - white[i]) <= 1 / 255, `channel ${i}: white lands on white`);
  }
  assert.ok(!fills.some((x) => x.op === 'color'), 'no tone unless declared');
});

test('grain is a function of the seed and the frame', () => {
  const p = piece({ grain: 0.3 });
  const tileOf = (seed) => grainOf(frame(p, solve(p, seed), 0)).paint.image.bytes;
  assert.ok(Buffer.from(tileOf(5)).equals(Buffer.from(tileOf(5))), 'one seed, one grain');
  assert.ok(!Buffer.from(tileOf(5)).equals(Buffer.from(tileOf(6))), 'another seed, other grain');
  const bytes = tileOf(5);
  let lo = 255, hi = 0;
  for (let i = 0; i < bytes.length; i += 4) { lo = Math.min(lo, bytes[i]); hi = Math.max(hi, bytes[i]); }
  assert.ok(lo < 40 && hi > 215, `grain spreads about mid-grey, got ${lo} to ${hi}`);

  // Drawn out of order on one surface, each frame is the frame drawn fresh.
  const solved = solve(p, 5);
  const g = new Surface(W, H);
  const at = (f) => JSON.stringify(grainOf(frame(p, solved, f, 1, g)).m);
  const fresh = (f) => JSON.stringify(grainOf(frame(p, solve(p, 5), f)).m);
  assert.deepEqual([7, 0, 7, 3].map(at), [7, 0, 7, 3].map(fresh));
});

test('the grain boils: a new offset on every frame', () => {
  const p = piece({ grain: 0.3 });
  const solved = solve(p, 2);
  const offsets = new Set();
  for (let f = 0; f < 24; f++) offsets.add(JSON.stringify(grainOf(frame(p, solved, f)).m));
  assert.ok(offsets.size >= 20, `${offsets.size} distinct offsets in 24 frames`);
});

test('a declared grain size scales the grain and nothing else; size 1 is the grain as it was', () => {
  const m = (finish) => { const p = piece(finish); return grainOf(frame(p, solve(p, 5), 3)).m; };
  const plain = m({ grain: 0.3 });
  assert.deepEqual(m({ grain: 0.3, grainSize: 1 }), plain, 'size 1 draws the same grain');
  const coarse = m({ grain: 0.3, grainSize: 3 });
  assert.ok(Math.abs(coarse.a / plain.a - 3) < 1e-9 && Math.abs(coarse.d / plain.d - 3) < 1e-9, 'three times the grain');
});

test('the weave never uncovers an edge', () => {
  for (const [w, h, a] of [[160, 90, 2], [90, 160, 2], [160, 90, 12]]) {
    const p = validate({ ...piece({ weave: a }), size: { w, h } });
    const solved = solve(p, 3);
    let reach = 0;
    for (let f = 0; f < 24; f++) {
      const g = new Surface(w * 2, h * 2);
      drawFrame(g, p, solved, f / 23, { scale: 2 });
      const { a: k, d, e, f: y } = g.seen[0];
      assert.ok(e <= 0 && y <= 0 && k * w + e >= w * 2 && d * h + y >= h * 2, `${w} x ${h}, weave ${a}, frame ${f}: an edge shows`);
      reach = Math.max(reach, Math.abs(e + (k - 2) * w / 2) / 2);
    }
    assert.ok(reach > 0.3 * a, `${w} x ${h}: the gate moved at most ${reach} of ${a}`);
  }
  const R = require('../core/rand.js').rng(9);
  for (let f = 0; f < 500; f++) {
    const [dx, dy] = gate(R, 3, f);
    assert.ok(Math.abs(dx) <= 3 && Math.abs(dy) <= 1.5, `frame ${f}: the weave passed its amplitude`);
  }
});

test('flicker dims a frame by at most its amount', () => {
  const p = piece({ flicker: FLICKER });
  const dips = [];
  for (let seed = 1; seed <= 8; seed++) {
    const solved = solve(p, seed);
    for (let f = 0; f < 24; f++) dips.push(frame(p, solved, f).find((x) => x.paint === '#000000').alpha);
  }
  assert.ok(dips.every((x) => x >= 0 && x <= FLICKER), 'a dip within its amount, so neighbouring frames differ by at most FLICKER');
  assert.ok(Math.max(...dips) > FLICKER / 2 && new Set(dips).size > 180, 'the exposure changes from frame to frame');
});

test('the deepest flicker cannot flash any picture', () => {
  const lin = (level) => toLinear(level / 255);
  // Black at alpha FLICKER over every level, rounded and then one level darker
  // still. A pixel's luminance is a weighted mean of its channels and an area's
  // is the mean of its pixels, so no area can dip by the 0.1 a general flash
  // needs. A red's (R - G - B) x 320 falls by at most its R channel's fall
  // x 320, so it stays within the 20 of WCAG 2.0's red flash; the dip keeps
  // a colour's chromaticity almost exactly, so it makes none by WCAG 2.2's.
  for (let v = 0; v < 256; v++) {
    const dipped = Math.max(0, Math.round(v * (1 - FLICKER)) - 1);
    assert.ok(lin(v) - lin(dipped) < 0.1, `level ${v} dips to ${dipped}: a general flash`);
    assert.ok(320 * (lin(v) - lin(dipped)) <= 20, `level ${v} dips to ${dipped}: a red flash`);
  }
  assert.equal(piece({ flicker: FLICKER }).finish.flicker, FLICKER);
  assert.throws(() => piece({ flicker: FLICKER + 0.001 }), /finish\.flicker must be a number in \[0, 0\.025\]: a deeper dip can flash the whole frame/);
});

test('the finish leaves the surface as it found it', () => {
  const graded = { ...FULL, bloom: 0.5, halation: 0.4, grade: { ...FULL.grade, red: { mid: 0.6 }, shadows: { tint: '#405070', amount: 0.3 } } };
  const optical = { ...graded, dispersion: 0.01, grade: { ...graded.grade, kelvin: { tempK: 3000 }, vibrance: 0.5 } };
  for (const finish of [FULL, { ...FULL, bloom: 0.5 }, graded, optical]) {
    const p = piece(finish);
    const g = new Surface(W * 3, H * 3);
    g.canvas.bytes = pixels(W * 3, H * 3, () => [20, 20, 30]);
    drawFrame(g, p, solve(p, 1), 0.5, { scale: 3 });
    assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    assert.deepEqual([g.globalAlpha, g.globalCompositeOperation, g.imageSmoothingQuality, g.stack.length], [1, 'source-over', 'low', 0]);
  }
});

/** A w x h RGBA frame: `at(x, y)` gives each pixel's [r, g, b]. */
function pixels(w, h, at) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      d.set([...at(x, y), 255], 4 * (y * w + x));
    }
  }
  return d;
}

/** The cw x ch glow of a sw x sh frame, as rows of [r, g, b]. */
function glowOf(src, sw, sh, cw, ch) {
  const out = new Uint8ClampedArray(cw * ch * 4);
  glow(src, sw, sh, out, cw, ch);
  return Array.from({ length: ch }, (_, y) => Array.from({ length: cw }, (_, x) => [...out.slice(4 * (y * cw + x), 4 * (y * cw + x) + 3)]));
}

const DARK = [20, 20, 30];
const glowsOf = (fills) => fills.filter((x) => x.image);

test('a finish without bloom reads no pixels', () => {
  const off = [{ tempK: 3000, mix: 0 }, { tempK: 6500 }].map((kelvin) => ({ ...FULL, dispersion: 0, grade: { ...FULL.grade, vibrance: 0, kelvin } }));
  for (const finish of [FULL, { ...FULL, bloom: 0, halation: 0 }, ...off]) {
    const p = piece(finish);
    const g = new Surface(W, H);
    g.canvas.bytes = pixels(W, H, () => [255, 255, 255]);
    const made = DOCUMENT.made.length;
    frame(p, solve(p, 1), 3, 1, g);
    assert.deepEqual(glowsOf(g.fills), [], JSON.stringify(finish.bloom));
    assert.ok(DOCUMENT.made.slice(made).every((c) => c.width === 512), 'only the grain tile is made');
  }
});

test('the bloom comes first: its glow added over the whole frame before the grain', () => {
  const p = piece({ ...FULL, bloom: 0.4 });
  const g = new Surface(W * 2, H * 2);
  g.canvas.bytes = pixels(W * 2, H * 2, (x, y) => (Math.hypot(x - W, y - H) < 12 ? [255, 250, 240] : DARK));
  const fills = frame(p, solve(p, 1), 4, 2, g);
  assert.deepEqual(fills.map((x) => x.op), ['source-over', 'lighter', 'soft-light', 'color', 'multiply', 'screen', 'source-over', 'source-over']);
  const [, bloom] = fills;
  assert.equal(bloom.alpha, 0.4);
  const { m, rect } = bloom;
  assert.deepEqual([m.a * rect[0] + m.e, m.d * rect[1] + m.f, m.a * rect[2], m.d * rect[3]], [0, 0, W * 2, H * 2], 'the glow covers the frame');
  const half = DOCUMENT.made.find((c) => c.width === W && c.height === H && c.opt && c.opt.willReadFrequently);
  assert.ok(half, 'the frame is read at half size from a canvas kept for reading');
  const { width: cw, height: ch } = bloom.image;
  const lit = (x, y) => bloom.bytes[4 * (y * cw + x)];
  assert.ok(lit(cw / 2, ch / 2) > 40 && lit(0, 0) === 0, `the glow sits on the light: ${lit(cw / 2, ch / 2)} there, ${lit(0, 0)} in a corner`);
});

test('the bloom keeps only the light above its knee, growing from nothing at the knee', () => {
  const level = (v) => glowOf(pixels(8, 8, () => [v, v, v]), 8, 8, 4, 4)[2][2][0];
  assert.deepEqual([0, 100, 127, 128].map(level), [0, 0, 0, 0], 'light at or below the knee does not bloom');
  assert.ok(level(129) <= 2, `just past the knee the glow is ${level(129)}: a light brightening past it must not pop on`);
  const up = [140, 180, 220, 255].map(level);
  assert.ok(up.every((v, i) => i === 0 || v > up[i - 1]) && up[3] === 255, `brighter light, more glow: ${up}`);
  // A light on a ground just under the knee glows as it does on black: the
  // ground neither blooms nor takes glow away.
  const spot = (ground) => glowOf(pixels(40, 40, (x, y) => (x === 20 && y === 20 ? [255, 255, 255] : ground)), 40, 40, 20, 20);
  assert.deepEqual(spot([120, 120, 120]), spot([0, 0, 0]));
  // Its bytes are unpremultiplied: white at alpha 0.05 is faint light, not white.
  const faint = pixels(8, 8, () => [255, 255, 255]);
  for (let i = 3; i < faint.length; i += 4) faint[i] = 13;
  assert.equal(glowOf(faint, 8, 8, 4, 4)[2][2][0], 0, 'a faint pixel is as dark as its light');
  // Opaque pixels take a quicker path: a light just short of opaque glows as it nearly does.
  for (const v of [140, 200, 255]) {
    const near = pixels(8, 8, () => [v, v, v]);
    for (let i = 3; i < near.length; i += 4) near[i] = 254;
    const [a, b] = [level(v), glowOf(near, 8, 8, 4, 4)[2][2][0]];
    assert.ok(b <= a && a - b <= 4, `at ${v}, opaque glows ${a} and alpha 254 glows ${b}`);
  }
});

test('the bloom spreads light evenly: round, and out to the frame\'s edges', () => {
  const rows = glowOf(pixels(42, 42, (x, y) => (x >= 20 && x < 22 && y >= 20 && y < 22 ? [255, 255, 255] : [0, 0, 0])), 42, 42, 21, 21);
  const at = (x, y) => rows[y][x][0];
  assert.ok(at(10, 10) > 0, 'the light glows where it is');
  for (let d = 1; d <= 3; d++) {
    assert.ok(at(10 + d, 10) > 0 && at(10 + d, 10) === at(10, 10 + d) && at(10 - d, 10) === at(10, 10 - d), `as far across as down at ${d}`);
    assert.ok(at(10 + d, 10) <= at(10 + d - 1, 10), `falling off with distance at ${d}`);
  }
  assert.equal(at(0, 0), 0, 'the glow ends');
  const full = glowOf(pixels(16, 10, () => [255, 255, 255]), 16, 10, 8, 5).flat();
  assert.ok(full.every(([r, g, b]) => r === 255 && g === 255 && b === 255), 'a frame lit all over glows all over, to its edges and corners');
});

test('the bloom is the same share of the frame at any scale', () => {
  const p = piece({ bloom: 0.5 });
  const solved = solve(p, 1);
  const sizes = [];
  for (const k of [1, 3, 2]) {
    const g = new Surface(W * k, H * k);
    g.canvas.bytes = pixels(W * k, H * k, (x, y) => (Math.abs(x / k - W / 2) < 6 && Math.abs(y / k - H / 2) < 6 ? [255, 255, 255] : DARK));
    const [bloom] = glowsOf(frame(p, solved, 0, k, g));
    sizes.push([bloom.image.width, bloom.image.height]);
    assert.deepEqual([DOCUMENT.read.width, DOCUMENT.read.height], [W * k / 2, H * k / 2], `scale ${k}: the frame is read at half its ${W * k} x ${H * k}`);
    const { width: cw, height: ch } = bloom.image;
    assert.ok(bloom.bytes[4 * ((ch / 2) * cw + cw / 2)] > 0, `scale ${k}: the light blooms, read from ${W * k / 2} x ${H * k / 2} into ${cw} x ${ch}`);
  }
  assert.deepEqual(sizes, [sizes[0], sizes[0], sizes[0]], 'one copy size whatever the scale');
});

test('the bloom is a function of the frame\'s pixels alone', () => {
  const p = piece({ bloom: 0.5 });
  const bytes = pixels(W, H, (x, y) => ((x * 7 + y * 3) % 23 < 4 ? [255, 230, 200] : DARK));
  const glowAt = (seed, f, g = new Surface(W, H)) => {
    g.canvas.bytes = bytes;
    return glowsOf(frame(p, solve(p, seed), f, 1, g))[0].bytes;
  };
  const g = new Surface(W, H);
  const fresh = glowAt(5, 7);
  for (const [seed, f] of [[5, 7], [5, 0], [6, 7], [5, 3]]) assert.ok(glowAt(seed, f, g).equals(fresh), `seed ${seed}, frame ${f}`);
});

test('a surface that cannot make a canvas refuses the bloom by name', () => {
  const p = piece({ bloom: 0.5 });
  const g = new Surface(W, H);
  delete g.canvas.ownerDocument;
  assert.throws(() => frame(p, solve(p, 1), 0, 1, g), /finish: this surface has a canvas but no way to make another, so its bloom cannot be drawn/);
  for (const [finish, part] of [
    [{ halation: 0.5 }, 'halation'], [{ dispersion: 0.01 }, 'dispersion'],
    ...[{ red: { mid: 0.6 } }, { vibrance: 0.5 }, { kelvin: { tempK: 3000 } }].map((grade) => [{ grade }, 'grade']),
  ]) {
    const q = piece(finish);
    const bare = new Surface(W, H);
    delete bare.canvas.ownerDocument;
    assert.throws(() => frame(q, solve(q, 1), 0, 1, bare), new RegExp(`no way to make another, so its ${part} cannot be drawn`));
  }
});

const Y = ([r, g, b]) => (54 * r + 183 * g + 19 * b) / 256;

test('a tone curve is straight at its defaults, never turns back, and lands its ends', () => {
  for (const c of [curve(), curve({})]) assert.ok(c.every((v, i) => Math.round(v) === i), 'the defaults are the straight line');
  for (const toe of [0, 0.5, 1]) {
    for (const mid of [0.05, 0.2, 0.5, 0.8, 0.95]) {
      for (const shoulder of [0, 0.5, 1]) {
        const c = curve({ toe, mid, shoulder });
        const turn = c.findIndex((v, i) => i > 0 && v < c[i - 1]);
        assert.equal(turn, -1, `toe ${toe}, mid ${mid}, shoulder ${shoulder}: falls at level ${turn}`);
        assert.ok(c[0] === 0 && Math.abs(c[255] - 255) < 1e-9, `toe ${toe}, mid ${mid}, shoulder ${shoulder}: black and white stay put`);
      }
    }
  }
  const middle = (c) => (c[127] + c[128]) / 2;
  assert.ok(Math.abs(middle(curve({ mid: 0.7 })) - 0.7 * 255) < 2, `mid lands the middle input: ${middle(curve({ mid: 0.7 }))}`);
  assert.ok(curve({ toe: 1 })[40] < 36, `a toe presses the shadows down: level 40 to ${curve({ toe: 1 })[40]}`);
  assert.ok(curve({ shoulder: 1 })[215] > 219, `a shoulder rolls the highlights up into white: level 215 to ${curve({ shoulder: 1 })[215]}`);
});

/** The frame the grade draws back, from a W x H frame `at(x, y)` gives the pixels of, as rows of [r, g, b]. */
function graded(grade, at, scale = 1, seed = 1, f = 0) {
  const p = piece({ grade });
  const g = new Surface(W * scale, H * scale);
  g.canvas.bytes = pixels(W * scale, H * scale, at);
  const fills = frame(p, solve(p, seed), f, scale, g);
  const back = fills.find((x) => x.op === 'copy');
  return { fills, back, at: (x, y) => [...back.bytes.slice(4 * (y * W * scale + x), 4 * (y * W * scale + x) + 3)] };
}

test('the grade curves and tints the frame read 1:1, between its tone and its ends', () => {
  const grade = { tone: '#8a6a45', toning: 0.2, black: '#101010', red: { mid: 0.7 }, shadows: { tint: '#4060a0', amount: 0.5 } };
  const { fills, back, at } = graded(grade, () => [128, 128, 128], 2);
  assert.deepEqual(fills.map((x) => x.op), ['source-over', 'color', 'copy', 'multiply', 'screen']);
  assert.deepEqual([DOCUMENT.read.width, DOCUMENT.read.height, DOCUMENT.read.opt.willReadFrequently], [W * 2, H * 2, true], 'read at the frame\'s own size, from a canvas kept for reading');
  const { m, rect } = back;
  assert.deepEqual([m.a * rect[0] + m.e, m.d * rect[1] + m.f, m.a * rect[2], m.d * rect[3]], [0, 0, W * 2, H * 2], 'drawn back over the frame');
  assert.equal(back.alpha, 1);
  assert.ok(at(W, H)[2] > at(W, H)[1], `the shadow tint is laid: ${at(W, H)}`);
  const [r, g, b] = graded({ red: { mid: 0.7 } }, () => [128, 128, 128]).at(W / 2, H / 2);
  assert.ok(Math.abs(r - 178) <= 2 && g === 128 && b === 128, `the red curve moves red alone: ${[r, g, b]}`);
  const again = (seed, f) => graded(grade, () => [128, 128, 128], 2, seed, f).back.bytes;
  assert.ok([[1, 5], [7, 0]].every(([seed, f]) => again(seed, f).equals(back.bytes)), 'the same pixels on every seed and frame');
});

test('the grade reads and draws back whole pixels at a scale that does not divide the frame', () => {
  for (const scale of [1.37, 1.63]) {
    const [pw, ph] = [Math.round(W * scale), Math.round(H * scale)];
    const p = piece({ grade: { red: {} } });
    const g = new Surface(pw, ph);
    g.canvas.bytes = pixels(pw, ph, (x, y) => [x % 256, y % 256, (x + y) % 256]);
    const back = frame(p, solve(p, 1), 0, scale, g).find((x) => x.op === 'copy');
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    assert.deepEqual(DOCUMENT.read.from, [0, 0, pw, ph, 0, 0, pw, ph], `scale ${scale}: the ${pw} x ${ph} canvas read 1:1`);
    assert.deepEqual([back.m, back.rect], [identity, [0, 0, pw, ph]], `scale ${scale}: drawn back on the same pixels`);
    assert.deepEqual([g.clipped.m, g.clipped.rect], [identity, [0, 0, pw, ph]], `scale ${scale}: clipped to whole pixels, so 'copy' clears no edge`);
    const moved = back.bytes.findIndex((v, i) => v !== g.canvas.bytes[i]);
    assert.equal(moved, -1, `scale ${scale}: an identity grade gives back the frame's pixels, first change at byte ${moved}`);
  }
});

test('split tints change the hue of shadows and highlights, not their lightness', () => {
  const grade = { shadows: { tint: '#4060a0', amount: 0.5 }, highlights: { tint: '#ffa040', amount: 0.5 } };
  const { at } = graded(grade, (x) => {
    const v = Math.round((255 * x) / (W - 1));
    return [v, v, v];
  });
  const [black, white] = [at(0, 0), at(W - 1, 0)];
  assert.ok(black[2] > black[0] && black[0] === 0, `the shadows take the cool tint: black to ${black}`);
  assert.ok(white[0] >= white[1] && white[1] > white[2], `the highlights take the warm tint: white to ${white}`);
  for (let x = 40; x < 120; x++) {
    const v = Math.round((255 * x) / (W - 1));
    const out = at(x, 0);
    assert.ok(Math.abs(Y(out) - v) <= 1, `level ${v} keeps its lightness: ${out}`);
  }
  const [mid] = [at(40, 0)];
  assert.ok(mid[2] > mid[0], `a dark middle tone leans to the shadow tint: ${mid}`);
});

/** A chart of every mix of nine levels a channel, one pixel each, and black after them. */
const LEVELS = [0, 6, 30, 70, 110, 160, 210, 245, 255];
const chart = (x, y) => {
  const i = y * W + x;
  return i < 729 ? [LEVELS[i % 9], LEVELS[Math.floor(i / 9) % 9], LEVELS[Math.floor(i / 81)]] : [0, 0, 0];
};
const chartAt = (grade) => {
  const { at } = graded(grade, chart);
  return Array.from({ length: 729 }, (_, i) => [chart(i % W, Math.floor(i / W)), at(i % W, Math.floor(i / W))]);
};

test('the white balance keeps each pixel\'s lightness and leaves 6500 K as it was', () => {
  const lightness = (c) => {
    const [r, g, b] = c.map((v) => toLinear(v / 255));
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
  };
  const changed = (pairs) => pairs.filter(([a, b]) => a.some((v, q) => v !== b[q])).length;
  for (const tempK of [2700, 9000]) {
    const pairs = chartAt({ kelvin: { tempK } });
    assert.equal(pairs.filter(([a, b]) => Math.abs(lightness(a) - lightness(b)) > 0.5).length, 0, `${tempK} K: colours whose L* moved by over 0.5`);
    // About 590: a colour whose channel the balance raises is already at 255 stays as it was.
    assert.ok(changed(pairs) > 550, `${tempK} K changes ${changed(pairs)} of the 729 colours`);
    for (const v of [0, 255]) assert.deepEqual(pairs.find(([a]) => a.every((c) => c === v))[1], [v, v, v], `${tempK} K: level ${v} stays`);
    const [r, g, b] = pairs.find(([a]) => a.every((c) => c === 110))[1];
    assert.ok(tempK < 6500 ? r > g && g > b : b > g && g > r, `${tempK} K turns a mid grey to ${[r, g, b]}`);
  }
  // 6500 K alone is off and draws nothing; with a vibrance it must add nothing to it.
  const alone = chartAt({ vibrance: 0.4 }), beside = chartAt({ vibrance: 0.4, kelvin: { tempK: 6500 } });
  assert.equal(alone.filter(([, a], i) => a.some((v, q) => v !== beside[i][1][q])).length, 0, 'colours 6500 K changed');
});

test('a balance or vibrance with straight curves and no tints takes a shorter pass that gives the same bytes', () => {
  const at = (x, y) => [(x * 37 + y * 11) & 255, (x * 13 + y * 29) & 255, (x * 7 + y * 53) & 255];
  const drawn = (finish) => {
    const p = piece(finish);
    const g = new Surface(W, H);
    g.canvas.bytes = pixels(W, H, at);
    return frame(p, solve(p, 1), 0, 1, g).find((x) => x.op === 'copy').bytes;
  };
  const count = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
  const src = pixels(W, H, at);
  // The full pass, one pixel at a time: vibrance, then the straight curve, then one rounding.
  const straight = curve();
  const vivid = (vibrance) => {
    const out = Buffer.from(src);
    for (let i = 0; i < out.length; i += 4) {
      const c = [...src.slice(i, i + 3)], max = Math.max(...c), min = Math.min(...c), l = Y(c);
      const k = max > min ? Math.min(1 + vibrance * (1 - (max - min) / max), Math.max(1, Math.min((255 - l) / (max - l), l / (l - min)))) : 1;
      for (let q = 0; q < 3; q++) {
        const v = Math.min(255, Math.max(0, l + k * (c[q] - l))), at = Math.floor(v);
        out[i + q] = Math.round(at < 255 ? straight[at] + (v - at) * (straight[at + 1] - straight[at]) : straight[255]);
      }
    }
    return out;
  };
  for (const grade of [{ kelvin: { tempK: 2000 } }, { kelvin: { tempK: 9000, mix: 0.6 } }, { vibrance: 0.6 }, { vibrance: -0.8 }, { kelvin: { tempK: 2700, mix: 0.7 }, vibrance: 0.5 }]) {
    const short = drawn({ grade }), name = JSON.stringify(grade);
    // A dither too small to move a level sends a balance through the full pass, as a curve, a tint or any dither
    // does. A vibrance alone lands on exact halves, which any dither moves, so it is held to the steps above.
    const full = grade.kelvin ? drawn({ grade, dither: 1e-9 }) : vivid(grade.vibrance);
    assert.equal(count(short, full), 0, `${name}: bytes the shorter pass changed`);
    assert.ok(count(short, src) > 5000, `${name} changes ${count(short, src)} bytes`);
    assert.ok(count(drawn({ grade: { ...grade, shadows: { tint: '#4060a0', amount: 0.5 } } }), short) > 5000, `${name}: a tint is still laid`);
    assert.ok(count(drawn({ grade: { ...grade, red: { mid: 0.7 } } }), short) > 5000, `${name}: a curve is still drawn`);
  }
  // Where the balance raises a channel already full, the frame keeps the colour, as kelvinLinear does.
  for (const [colour, tempK] of [[[255, 224, 176], 2700], [[176, 224, 255], 9000], [[0, 255, 255], 2700]]) {
    assert.deepEqual(graded({ kelvin: { tempK } }, () => colour).at(3, 3), colour, `${tempK} K`);
  }
});

test('a white balance\'s mix is its share of the way in linear light', () => {
  const grey = [128, 128, 128], at = (mix) => graded({ kelvin: { tempK: 3000, mix } }, () => grey).at(3, 3);
  const [half, full] = [at(0.5), at(1)];
  const want = full.map((v, q) => 255 * toSRGB((toLinear(v / 255) + toLinear(grey[q] / 255)) / 2));
  assert.ok(Math.max(...want.map((v, q) => Math.abs(v - full[q]))) > 10, `half the way is well short of ${full}: ${want}`);
  assert.ok(half.every((v, q) => Math.abs(v - want[q]) <= 1), `mix 0.5 gives ${half}, the middle in linear light ${want}`);
});

test('a grade with every part balances, moves saturation, curves and then tints', () => {
  const grade = {
    kelvin: { tempK: 3200, mix: 0.6 }, vibrance: 0.8,
    red: { mid: 0.35 }, green: { mid: 0.6, toe: 0.5 }, blue: { mid: 0.7, shoulder: 0.5 },
    shadows: { tint: '#4060a0', amount: 0.6 }, highlights: { tint: '#ffa040', amount: 0.5 },
  };
  const balance = kelvinLinear(3200, 0.6);
  const curves = [grade.red, grade.green, grade.blue].map(curve);
  const tinted = (c, { tint, amount }, weight) => {
    const t = rgb(tint).map((v) => 255 * v);
    return c.map((v, q) => v + amount * weight * (t[q] - Y(t)));
  };
  const order = [
    function kelvin(c) { return balance(...c.map((v) => toLinear(v / 255))).map((v) => 255 * toSRGB(v)); },
    function vibrance(c) {
      const l = Y(c), s = (Math.max(...c) - Math.min(...c)) / Math.max(...c);
      return c.map((v) => l + (1 + 0.8 * (1 - s)) * (v - l));
    },
    function curved(c) { return c.map((v, q) => curves[q][Math.floor(v)] + (v % 1) * (curves[q][Math.floor(v) + 1] - curves[q][Math.floor(v)])); },
    function tints(c) {
      const L = Y(c) / 255;
      return tinted(tinted(c, grade.shadows, (1 - L) ** 2), grade.highlights, L * L);
    },
  ];
  // Colours dull enough that no step, in any order below, reaches black or white.
  const colours = [[130, 120, 110], [90, 110, 120], [150, 140, 165]];
  const through = (steps) => colours.map((c) => steps.reduce((v, step) => step(v), c));
  const want = through(order), got = colours.map((c) => graded(grade, () => c).at(3, 3));
  const apart = (a) => Math.max(...a.flat().map((v, i) => Math.abs(v - want.flat()[i])));
  assert.ok(apart(got) <= 1, `the finish gives ${JSON.stringify(got)}, the steps in order ${JSON.stringify(want)}`);
  // Dropping a step, or swapping two that follow each other, gives other pixels.
  const wrong = [
    ...order.map((step) => order.filter((s) => s !== step)),
    ...[0, 1, 2].map((i) => [...order.slice(0, i), order[i + 1], order[i], ...order.slice(i + 2)]),
  ];
  for (const steps of wrong) assert.ok(apart(through(steps)) > 2.5, `${steps.map((s) => s.name).join(', ')}: only ${apart(through(steps))} levels from the right order`);
});

test('vibrance changes dull colours more than saturated ones and keeps their luma', () => {
  const spread = (c) => Math.max(...c) - Math.min(...c);
  const ratio = (colour, vibrance) => spread(graded({ vibrance }, () => colour).at(3, 3)) / spread(colour);
  const dull = [140, 120, 110], strong = [200, 60, 40];
  assert.ok(ratio(dull, 1) > ratio(strong, 1) + 0.3 && ratio(strong, 1) > 1.1, `at 1 the dull colour spreads ${ratio(dull, 1)} times, the saturated one ${ratio(strong, 1)}`);
  assert.ok(ratio(dull, -1) < ratio(strong, -1) - 0.3 && ratio(strong, -1) < 1, `at -1 the dull colour keeps ${ratio(dull, -1)}, the saturated one ${ratio(strong, -1)}`);
  for (const vibrance of [1, -1]) {
    for (const still of [[128, 128, 128], [0, 0, 0], [255, 255, 255], [255, 0, 0]]) assert.deepEqual(graded({ vibrance }, () => still).at(3, 3), still);
    const pairs = [...chartAt({ vibrance }), [[250, 240, 255], graded({ vibrance }, () => [250, 240, 255]).at(3, 3)]];
    assert.equal(pairs.filter(([a, b]) => Math.abs(Y(a) - Y(b)) > 1).length, 0, `at ${vibrance}, colours whose luma moved by over a level`);
  }
});

test('a grade without the new parts gives the bytes it gave before them', () => {
  const grade = { red: { toe: 0.3, mid: 0.6 }, blue: { shoulder: 0.5 }, shadows: { tint: '#4060a0', amount: 0.5 }, highlights: { tint: '#ffa040', amount: 0.4 } };
  const at = (x, y) => [x % 256, (3 * y) % 256, (x + y) % 256];
  const drawn = (finish) => {
    const p = piece(finish);
    const g = new Surface(W, H);
    g.canvas.bytes = pixels(W, H, at);
    return frame(p, solve(p, 1), 0, 1, g);
  };
  const before = drawn({ grade });
  const off = [{ tempK: 3000, mix: 0 }, { tempK: 6500 }].map((kelvin) => drawn({ dispersion: 0, grade: { ...grade, vibrance: 0, kelvin } }));
  // The digest core/finish.js gave at 0282221, before it had these parts.
  for (const fills of [before, ...off]) {
    assert.deepEqual(fills.map((x) => x.op), ['source-over', 'copy']);
    assert.equal(digest(fills[1].bytes), 'fnv1a32:255d0a9d');
  }
});

test('the dispersion is nothing on the axis and grows to the corners, red out and blue in', () => {
  const k = 0.02, w = 161, h = 91;
  const dispersed = (bytes, scale = 1, finish = {}) => {
    const p = validate({ ...piece({ dispersion: k, ...finish }), size: { w, h } });
    const g = new Surface(w * scale, h * scale);
    g.canvas.bytes = bytes;
    return frame(p, solve(p, 1), 0, scale, g);
  };
  const copyOf = (fills) => fills.find((x) => x.op === 'copy').bytes;
  const DOTS = [[80, 45], [110, 45], [150, 45], [150, 85], [50, 45]];
  /** Each dot's red and blue distance from the middle of the frame, by the centroid of their light, in pixels. */
  const measure = (scale) => {
    const sw = w * scale, sh = h * scale, mx = (sw - 1) / 2, my = (sh - 1) / 2;
    const dot = (x, y) => DOTS.some(([dx, dy]) => Math.abs(Math.floor(x / scale) - dx) <= 1 && Math.abs(Math.floor(y / scale) - dy) <= 1);
    const src = pixels(sw, sh, (x, y) => (dot(x, y) ? [255, 255, 255] : [0, 0, 0]));
    const out = copyOf(dispersed(src, scale));
    let kept = 0;
    for (let i = 0; i < src.length; i += 4) if (out[i + 1] !== src[i + 1] || out[i + 3] !== src[i + 3]) kept++;
    assert.equal(kept, 0, 'pixels whose green or alpha changed');
    const dots = DOTS.map(([dx, dy]) => {
      const cx = (dx + 0.5) * scale - 0.5, cy = (dy + 0.5) * scale - 0.5;
      const [red, blue] = [0, 2].map((q) => {
        let sum = 0, X = 0, Yy = 0;
        for (let y = Math.max(0, Math.round(cy - 8 * scale)); y <= Math.min(sh - 1, cy + 8 * scale); y++) {
          for (let x = Math.max(0, Math.round(cx - 8 * scale)); x <= Math.min(sw - 1, cx + 8 * scale); x++) {
            const v = toLinear(out[4 * (y * sw + x) + q] / 255);
            sum += v; X += v * x; Yy += v * y;
          }
        }
        return [X / sum - mx, Yy / sum - my];
      });
      return { from: Math.hypot(cx - mx, cy - my), red, blue, apart: Math.hypot(...red) - Math.hypot(...blue) };
    });
    return { out, dots };
  };
  const { out, dots } = measure(1);
  assert.deepEqual([...out.slice(4 * (45 * w + 80), 4 * (45 * w + 80) + 4)], [255, 255, 255, 255], 'the pixel on the axis keeps its bytes');
  for (const at of [...dots[0].red, ...dots[0].blue]) assert.ok(Math.abs(at) < 1e-6, `the dot on the axis stays centred: ${at}`);
  for (const [i, d] of dots.entries()) {
    if (i) assert.ok(Math.abs(d.apart - 2 * k * d.from) < 0.35, `dot ${i}: red lies ${d.apart} px past blue, ${d.from} px from the middle`);
    for (const [name, at, move] of [['red', d.red, k * d.from], ['blue', d.blue, -k * d.from]]) {
      const moved = Math.hypot(...at) - d.from;
      if (i) assert.ok(Math.abs(moved - move) < 0.3, `dot ${i}: ${name} moved ${moved} px out, not ${move}`);
    }
    if (i > 1 && i < 4) assert.ok(d.apart > dots[i - 1].apart, `dot ${i}: further out, further apart: ${d.apart} after ${dots[i - 1].apart}`);
  }
  assert.ok(dots[4].red[0] < dots[4].blue[0] && dots[1].red[0] > dots[1].blue[0], 'red lies outside blue on both sides');
  const twice = measure(2).dots;
  for (const i of [1, 2, 3, 4]) assert.ok(Math.abs(twice[i].apart - 2 * dots[i].apart) < 0.7, `dot ${i}: ${twice[i].apart} px at scale 2, ${dots[i].apart} at 1`);

  const count = (a, b, of = () => true) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && of(i)) n++; return n; };
  const flat = pixels(w, h, () => [200, 90, 30]);
  assert.equal(count(copyOf(dispersed(flat)), flat), 0, 'bytes of a flat frame that changed');
  // A hole in the frame: the colour it stores shows nowhere.
  const holed = (colour) => {
    const bytes = pixels(w, h, (x, y) => [(x * 5) % 256, 120, (y * 7) % 256]);
    for (let y = 60; y < 80; y++) for (let x = 120; x < 150; x++) bytes.set([...colour, 0], 4 * (y * w + x));
    return bytes;
  };
  const a = holed([255, 0, 255]), b = holed([0, 255, 0]);
  assert.equal(count(copyOf(dispersed(a)), copyOf(dispersed(b)), (i) => a[i | 3] !== 0), 0, 'visible bytes that a transparent pixel\'s colour changed');
  // An opaque frame takes the path that skips alpha; one corner at 254 sends the same frame down the general one.
  const ramp = pixels(w, h, (x, y) => [(x * 5) % 256, 120, (y * 7) % 256]);
  const corner = ramp.slice();
  corner[3] = 254;
  const solid = copyOf(dispersed(ramp));
  assert.equal(count(solid, copyOf(dispersed(corner)), (i) => (i >> 2) % w > 8 || (i >> 2) / w > 8), 0, 'bytes the opaque path draws differently from the general one');
  const edge = 4 * (85 * w + 150);
  assert.deepEqual([solid[edge], solid[edge + 2]], [231, 89], 'red and blue read between pixels near the corner');

  const lit = pixels(w, h, () => [230, 220, 210]);
  const ops = dispersed(lit, 1, { bloom: 0.5, grain: 0.3, grade: { vibrance: 0.5 } }).map((x) => x.op);
  assert.deepEqual(ops, ['source-over', 'copy', 'lighter', 'soft-light', 'copy'], 'the lens, then the glow, the grain and the grade');
});

/** The cw x ch halation of a sw x sh frame, as rows of [r, g, b]. */
function haloOf(src, sw, sh, cw, ch) {
  const out = new Uint8ClampedArray(cw * ch * 4);
  halo(src, sw, sh, out, cw, ch);
  return Array.from({ length: ch }, (_, y) => Array.from({ length: cw }, (_, x) => [...out.slice(4 * (y * cw + x), 4 * (y * cw + x) + 3)]));
}

test('the halation fringes only past the edges of light above the bloom knee', () => {
  const square = (light) => haloOf(pixels(80, 80, (x, y) => (x >= 20 && x < 60 && y >= 20 && y < 60 ? light : DARK)), 80, 80, 40, 40);
  const rows = square([255, 255, 255]);
  const inside = [], outside = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) (x >= 10 && x < 30 && y >= 10 && y < 30 ? inside : outside).push(rows[y][x]);
  assert.ok(inside.every((p) => p.every((v) => v === 0)), 'none on the light itself');
  const [r, g, b] = rows[20][9];
  assert.ok(r > 40 && r > g && g > b, `a red-orange fringe just past the edge: ${[r, g, b]}`);
  assert.ok(rows[20][6].every((v) => v === 0) && rows[2][2].every((v) => v === 0), 'and none further out');
  assert.ok(outside.some((p) => p[0] > 0), 'the fringe is outside the light');
  assert.ok(square([120, 120, 120]).flat().every((p) => p.every((v) => v === 0)), 'light under the knee casts none');
});

const backOf = (finish, bytes, scale = 1, w = W, h = H) => {
  const p = piece({ ...finish, linear: true });
  const g = new Surface(w, h);
  g.canvas.bytes = bytes;
  return frame(p, solve(p, 1), 0, scale, g);
};

test('finish.linear is a boolean that needs a bloom or a halation', () => {
  assert.equal(finishCheck({ bloom: 0.2, linear: true }), null);
  assert.equal(finishCheck({ linear: false }), null);
  assert.match(finishCheck({ bloom: 0.2, linear: 1 }), /finish\.linear must be true or false/);
  assert.match(finishCheck({ linear: true }), /finish\.linear changes how bloom and halation add/);
  assert.match(finishCheck({ bloom: 0, halation: 0, linear: true }), /needs one of them above 0/);
});

test('linear: false draws the bytes of a finish that never named it', () => {
  const bytes = pixels(W, H, (x, y) => (Math.hypot(x - W / 2, y - H / 2) < 10 ? [255, 250, 240] : DARK));
  const drawn = (finish) => {
    const p = piece(finish);
    const g = new Surface(W, H);
    g.canvas.bytes = Buffer.from(bytes);
    return frame(p, solve(p, 1), 0, 1, g).map((x) => x.op + ':' + (x.bytes ? x.bytes.toString('latin1') : ''));
  };
  assert.ok(drawn({ bloom: 0.5, halation: 0.3 }).join() === drawn({ bloom: 0.5, halation: 0.3, linear: false }).join());
});

test('the linear finish leaves a frame with no light above the knee byte for byte', () => {
  const bytes = pixels(W, H, (x, y) => [(x * 3) % 120, (y * 5) % 120, (x + y) % 120]);
  const back = backOf({ bloom: 0.8, halation: 0.6 }, bytes).find((x) => x.op === 'copy');
  assert.equal(back.bytes.findIndex((v, i) => v !== bytes[i]), -1);
});

test('the linear finish spreads a bright spot into its neighbours, more with a stronger bloom, and never passes white', () => {
  const bytes = () => pixels(W, H, (x, y) => (Math.hypot(x - W / 2, y - H / 2) < 10 ? [255, 250, 240] : DARK));
  const near = (amount) => {
    const back = backOf({ bloom: amount }, bytes()).find((x) => x.op === 'copy');
    assert.equal(back.bytes[4 * ((H / 2) * W + W / 2)], 255);
    assert.equal(back.bytes[0], DARK[0], 'light that never arrives changes nothing');
    return back.bytes[4 * ((H / 2) * W + W / 2 + 12)];
  };
  assert.ok(near(0.3) > DARK[0] && near(0.8) > near(0.3), `the neighbour rose to ${near(0.3)}, then ${near(0.8)}`);
});

test('the linear finish writes back before the grain and on whole pixels', () => {
  const bytes = pixels(W, H, () => [230, 230, 230]);
  assert.deepEqual(backOf({ bloom: 0.5, grain: 0.3 }, bytes).map((x) => x.op), ['source-over', 'copy', 'soft-light']);
  const [pw, ph] = [Math.round(W * 1.37), Math.round(H * 1.37)];
  const back = backOf({ halation: 0.4 }, pixels(pw, ph, () => [230, 230, 230]), 1.37, pw, ph).find((x) => x.op === 'copy');
  assert.deepEqual([back.m.a, back.m.e, back.rect], [1, 0, [0, 0, pw, ph]]);
});

test('the halation adds its fringe after the bloom, from the same read, leaving the glow as it was', () => {
  const bytes = pixels(W, H, (x, y) => (Math.abs(x - W / 2) < 20 && Math.abs(y - H / 2) < 12 ? [255, 250, 240] : DARK));
  const drawn = (finish) => {
    const p = piece(finish);
    const g = new Surface(W, H);
    g.canvas.bytes = bytes;
    return frame(p, solve(p, 1), 0, 1, g);
  };
  const plain = drawn({ bloom: 0.5 });
  const both = drawn({ bloom: 0.5, halation: 0.3, grain: 0.2 });
  assert.deepEqual(both.map((x) => x.op), ['source-over', 'lighter', 'lighter', 'soft-light']);
  assert.ok(both[1].bytes.equals(plain[1].bytes), 'the bloom\'s glow is the same with a halation');
  assert.equal(both[2].alpha, 0.3);
  const alone = drawn({ halation: 0.3 });
  assert.deepEqual(alone.map((x) => x.op), ['source-over', 'lighter']);
  assert.ok(alone[1].bytes.equals(both[2].bytes), 'the fringe is the same with or without a bloom');
  assert.ok(alone[1].bytes.some((v, i) => i % 4 === 0 && v > 0), 'the fringe is lit');
});

test('finish.dither validates in [0, 1], boils per frame, keeps unlit pixels clean, and reduces curve/bloom banding', () => {
  assert.equal(finishCheck({ dither: 0 }), null);
  assert.equal(finishCheck({ dither: 1 }), null);
  for (const bad of [-0.1, 1.2, true, '1']) assert.match(finishCheck({ dither: bad }), /finish\.dither must be a number in \[0, 1\]/);

  // Grade curve over a grey ramp: blue-noise dither smooths sub-LSB curve quantization and shifts per frame.
  const rampBytes = () => pixels(W, H, (x) => { const v = 20 + Math.floor((x / (W - 1)) * 20); return [v, v, v]; });
  const runGrade = (ditherAmt, f = 0, seed = 3) => {
    const p = piece({ grade: { red: { mid: 0.56 } }, ...(ditherAmt === null ? {} : { dither: ditherAmt }) });
    const g = new Surface(W, H);
    g.canvas.bytes = rampBytes();
    return frame(p, solve(p, seed), f, 1, g).find((x) => x.op === 'copy').bytes;
  };
  const plain = runGrade(0), d0 = runGrade(1, 0), d1 = runGrade(1, 1), d0Again = runGrade(1, 0);
  assert.equal(d0.findIndex((v, i) => v !== d0Again[i]), -1, 'deterministic for (seed, frame)');
  assert.notEqual(d0.findIndex((v, i) => v !== d1[i]), -1, 'a new dither offset on the next frame');
  const c = curve({ mid: 0.56 });
  let errPlain = 0, errDither = 0;
  for (let x = 0; x < W; x++) {
    const inLevel = 20 + Math.floor((x / (W - 1)) * 20), want = c[inLevel];
    let sp = 0, sd = 0;
    for (let y = 0; y < H; y++) { sp += plain[4 * (y * W + x)]; sd += d0[4 * (y * W + x)]; }
    errPlain += (sp / H - want) ** 2;
    errDither += (sd / H - want) ** 2;
  }
  assert.ok(Math.sqrt(errDither / W) * 3 < Math.sqrt(errPlain / W), 'dithered grade tracks continuous curve >3x closer');

  // Linear bloom with dither leaves unreached dark corners byte-for-byte untouched while dithering the glow.
  const spot = () => pixels(W, H, (x, y) => (Math.hypot(x - W / 2, y - H / 2) < 10 ? [255, 250, 240] : DARK));
  const litPlain = backOf({ bloom: 0.6 }, spot()).find((x) => x.op === 'copy').bytes;
  const litDither = backOf({ bloom: 0.6, dither: 1 }, spot()).find((x) => x.op === 'copy').bytes;
  assert.deepEqual([...litDither.slice(0, 4)], [...DARK, 255], 'unreached dark corner keeps its exact bytes');
  assert.notEqual(litDither.findIndex((v, i) => v !== litPlain[i]), -1, 'glow skirt is blue-noise dithered');

  // Standalone finish.dither runs a de-band pass while keeping pure black and white fixed.
  const bw = pixels(W, H, (x) => (x === 0 ? [0, 0, 0] : x === W - 1 ? [255, 255, 255] : [64, 64, 64]));
  const g = new Surface(W, H);
  g.canvas.bytes = bw;
  const only = frame(piece({ dither: 1 }), solve(piece({ dither: 1 }), 2), 0, 1, g).find((x) => x.op === 'copy').bytes;
  assert.deepEqual([...only.slice(0, 3)], [0, 0, 0], 'pure black stays 0');
  assert.deepEqual([...only.slice(4 * (W - 1), 4 * (W - 1) + 3)], [255, 255, 255], 'pure white stays 255');
  assert.notEqual(only.findIndex((v, i) => v !== bw[i]), -1, 'midtones receive blue-noise debanding');
});

test('finish.dither is added exactly once, after the vignette, when a grade curve or a linear glow comes with it', () => {
  // Each print is a 'copy' of the frame's own pixels; the dither may run in only one of them.
  const ramp = () => pixels(W, H, (x) => { const v = 20 + Math.floor((x / (W - 1)) * 200); return [v, v, v]; });
  const spot = () => pixels(W, H, (x, y) => (Math.hypot(x - W / 2, y - H / 2) < 10 ? [255, 250, 240] : DARK));
  const copies = (finish, bytes) => {
    const p = piece(finish);
    const g = new Surface(W, H);
    g.canvas.bytes = bytes;
    return frame(p, solve(p, 3), 0, 1, g).filter((x) => x.op === 'copy').map((x) => x.bytes);
  };
  const tinted = () => pixels(W, H, (x) => { const v = 20 + Math.floor((x / (W - 1)) * 200); return [v + 20, v + 8, v]; });
  const balanced = [['a vibrance', { grade: { vibrance: 0.5 } }], ['a white balance', { grade: { kelvin: { tempK: 4000 } } }]];
  for (const [what, finish, bytes] of [
    ...balanced.map(([what, finish]) => [what, { ...finish, vignette: 0.3 }, tinted]),
    ['a grade curve', { grade: { red: { mid: 0.56 } }, vignette: 0.3 }, ramp],
    ['a linear bloom', { bloom: 0.6, linear: true, vignette: 0.3 }, spot],
  ]) {
    const plain = copies(finish, bytes());
    const once = copies({ ...finish, dither: 1 }, bytes());
    assert.equal(plain.length, 1, `${what}: one print without a dither`);
    assert.equal(once.length, 2, `${what}: the dither adds one print of its own`);
    assert.ok(once[0].equals(plain[0]), `${what}: its own print is not dithered as well`);
    assert.notEqual(once[1].findIndex((v, i) => v !== bytes()[i]), -1, `${what}: the dither print changes the frame`);
  }
  // Without a vignette the grade or the linear glow takes the dither, and no pass after it.
  assert.equal(copies({ grade: { red: { mid: 0.56 } }, dither: 1 }, ramp()).length, 1);
  assert.equal(copies({ bloom: 0.6, linear: true, dither: 1 }, spot()).length, 1);
  for (const [what, finish] of balanced) {
    const [plain] = copies(finish, tinted()), dithered = copies({ ...finish, dither: 1 }, tinted());
    assert.equal(dithered.length, 1, `${what}: it takes the dither`);
    assert.notEqual(dithered[0].findIndex((v, i) => v !== plain[i]), -1, `${what}: its own pass is dithered`);
  }
  // A linear finish always has a bloom or a halation, so its dither always has a pass.
  assert.match(finishCheck({ linear: true, dither: 1 }), /finish\.linear changes how bloom and halation add/);
});

test('dither and dof refuse an out buffer of the wrong kind or length', () => {
  const { rng } = require('../core/rand.js');
  const R = rng(5);
  assert.throws(() => dither(new Float64Array(4), 2, 2, R, { out: new Uint8ClampedArray(3) }), { name: 'TypeError', message: 'dither: out must be a Uint8ClampedArray of length 4, got one of length 3' });
  assert.throws(() => dither(new Uint8Array(16), 2, 2, R, { out: new Uint8Array(16) }), { message: 'dither: out must be a Uint8ClampedArray of length 16, got Uint8Array' });
  const img = new Uint8ClampedArray(16);
  assert.throws(() => dof(img, 2, 2, new Float32Array(4).fill(1), { out: [] }), { message: 'dof: out must be a Uint8ClampedArray of length 16, got Array' });
  const out = new Uint8ClampedArray(16);
  assert.equal(dof(img, 2, 2, new Float32Array(4).fill(1), { out }), out, 'a right out buffer is written and returned');
});

test('dither and dof quantise float ramps and blur RGBA depth-of-field in linear light with CoC(z)', () => {
  const { rng } = require('../core/rand.js');
  const R = rng(5), rw = 128, rh = 64;
  const linRamp = new Float64Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) linRamp[y * rw + x] = x === 0 ? 0 : x === rw - 1 ? 1 : 0.01 + 0.02 * (x / (rw - 1));
  const q = dither(linRamp, rw, rh, R, { linear: true, amount: 1 });
  assert.equal(q[0], 0);
  assert.equal(q[rw - 1], 255);
  let errD = 0, errRound = 0;
  for (let x = 1; x < rw - 1; x++) {
    const ideal = 255 * (linRamp[x] <= 0.0031308 ? 12.92 * linRamp[x] : 1.055 * linRamp[x] ** (1 / 2.4) - 0.055);
    let s = 0;
    for (let y = 0; y < rh; y++) s += q[y * rw + x];
    errD += (s / rh - ideal) ** 2;
    errRound += (Math.round(ideal) - ideal) ** 2;
  }
  assert.ok(Math.sqrt(errD / (rw - 2)) * 4 < Math.sqrt(errRound / (rw - 2)), 'float ramp quantization error drops >4x');
  assert.throws(() => dither(linRamp, rw, rh, null), /dither: takes an addressed source R/);
  assert.throws(() => dither(new Uint8Array(10), 2, 2, R), /dither: RGBA byte src must have length 16/);

  // Depth-of-field: sharp on focal plane, blurred off-plane in linear light, and transparent pixels do not bleed dark RGB.
  const dw = 64, dh = 32;
  const img = pixels(dw, dh, (x) => ((x & 1) ? [255, 255, 255] : [0, 0, 0]));
  const depth = Float32Array.from({ length: dw * dh }, (_, i) => ((i % dw) < 32 ? 2 : 8));
  const out = dof(img, dw, dh, depth, { focus: 2, aperture: 8, max: 16, passes: 2 });
  // Left half (z = 2 = focus) keeps full stripe contrast; right half (z = 8) averages in linear light (~half light = sRGB ~188, not 128!).
  assert.equal(out[4 * (16 * dw + 8)], 0, 'in-focus dark stripe stays 0');
  assert.equal(out[4 * (16 * dw + 9)], 255, 'in-focus bright stripe stays 255');
  const blurredMid = out[4 * (16 * dw + 48)];
  assert.ok(blurredMid > 175 && blurredMid < 200, `out-of-focus stripes average in linear light (~188), got ${blurredMid}`);

  // Premultiplied alpha: transparent black next to opaque red does not darken the red's hue when blurred.
  const cutout = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) if ((i % 16) >= 8) cutout.set([220, 40, 30, 255], i * 4);
  const softCut = dof(cutout, 16, 16, new Float32Array(256).fill(5), { focus: 1, aperture: 4, passes: 1 });
  const edge = 4 * (8 * 16 + 7);
  assert.ok(softCut[edge + 3] > 0 && softCut[edge + 3] < 255 && Math.abs(softCut[edge] - 220) <= 2, `alpha blurs cleanly without black fringe: ${[...softCut.slice(edge, edge + 4)]}`);
  assert.throws(() => dof(img, dw, dh, new Float32Array(dw * dh), { focus: 2 }), /dof: depth must be positive/);
  assert.throws(() => dof(img, dw, dh, depth, { focus: -1 }), /dof: focus must be a positive/);
});

test('finish.shutter validates sample counts, shutter angles and sub-pixel jitter, and normalises compact manifest values', () => {
  const timed = { name: 'shuttered', size: { w: 100, h: 60 }, time: { duration: 1, hz: 24 }, draw() {} };
  assert.equal(validate({ ...timed, finish: { shutter: 8 } }).finish.shutter, 8);
  assert.deepEqual(validate({ ...timed, finish: { shutter: { samples: 8, angle: 270, jitter: 0.5 } } }).finish.shutter, { samples: 8, angle: 270, jitter: 0.5 });
  // A bare count is the 0.1.0 shutter: half a frame, no sub-pixel jitter.
  assert.deepEqual(shutterSpec(4), { samples: 4, angle: 180, jitter: 0, legacy: true });
  assert.equal(shutterSpec(1, 'shutter', true), null);
  assert.equal(shutterSpec({ samples: 1, angle: 90 }, 'shutter', true), null);
  assert.deepEqual(shutterSpec({ samples: 6, angle: 0, jitter: false }), { samples: 6, angle: 0, jitter: 0, legacy: false });
  assert.equal(shutterValue(shutterSpec(6)), 6);
  // The object form is recorded as an object, even at its defaults, so a manifest says which sampling drew it.
  assert.deepEqual(shutterValue(shutterSpec({ samples: 6 })), { samples: 6, angle: 180 });
  assert.deepEqual(shutterValue(shutterSpec({ samples: 6, angle: 270 })), { samples: 6, angle: 270 });
  assert.throws(() => shutterSpec(0, 'film: shutter', true), { message: 'film: shutter must be a whole number of sub-frames from 1 to 16, or { samples, angle, jitter }, got 0' });
  assert.throws(() => shutterSpec(1), { message: 'shutter must be a whole number of sub-frames from 2 to 16, or { samples, angle, jitter }, got 1' });
  assert.deepEqual(shutterValue(shutterSpec({ samples: 6, angle: 180, jitter: 0 })), { samples: 6, angle: 180, jitter: 0 });

  for (const bad of [1, 0, 17, 2.5, null, [], '8', {}, { samples: 1 }, { samples: 17 }, { samples: 4, angle: -1 }, { samples: 4, angle: 361 }, { samples: 4, jitter: 2 }, { samples: 4, extra: 1 }]) {
    assert.throws(() => validate({ ...timed, finish: { shutter: bad } }), /shutter/);
  }
  assert.equal(finishCheck({ shutter: { samples: 4, angle: 0, jitter: true } }), null);
});

test('bloom asks for a GPU-backed half-size canvas in a GPU-backed frame worker, and keeps willReadFrequently: true everywhere else', (t) => {
  t.after(() => { delete globalThis.__artifexFrameWorkerGpu; });
  const halfOpt = (p, bytes) => {
    const seen = [];
    const origCreate = DOCUMENT.createElement;
    DOCUMENT.createElement = () => {
      const c = origCreate.call(DOCUMENT);
      const origCtx = c.getContext.bind(c);
      c.getContext = (kind, opt) => { seen.push({ w: c.width, h: c.height, opt }); return origCtx(kind, opt); };
      return c;
    };
    try {
      const g = new Surface(W, H); g.canvas.bytes = bytes;
      const out = frame(p, solve(p, 1), 0, 1, g);
      return { out, opt: seen.find((x) => x.w === W / 2 && x.h === H / 2)?.opt };
    } finally {
      DOCUMENT.createElement = origCreate;
    }
  };
  for (const finish of [{ bloom: 0.5 }, { halation: 0.5 }, { bloom: 0.5, linear: true }]) {
    const p = piece(finish);
    const bytes = pixels(W, H, (x, y) => (Math.abs(x - W / 2) < 6 && Math.abs(y - H / 2) < 6 ? [255, 255, 255] : DARK));
    delete globalThis.__artifexFrameWorkerGpu;
    const one = halfOpt(p, bytes);
    assert.equal(one.opt.willReadFrequently, true, `${JSON.stringify(finish)} one thread`);
    globalThis.__artifexFrameWorkerGpu = false;
    assert.equal(halfOpt(p, bytes).opt.willReadFrequently, true, `${JSON.stringify(finish)} memory worker`);
    globalThis.__artifexFrameWorkerGpu = true;
    const gpu = halfOpt(p, bytes);
    assert.equal(gpu.opt.willReadFrequently, false, `${JSON.stringify(finish)} GPU worker`);
    if (!finish.linear) assert.ok(glowsOf(one.out)[0].bytes.equals(glowsOf(gpu.out)[0].bytes), `${JSON.stringify(finish)} stand-in bytes match`);
  }
});

test('developLinear preserves unclipped HDR highlights into bloom/halation/shoulder without 8-bit pre-clipping and fails closed on invalid inputs', () => {
  const w = 32, h = 24, n = w * h;
  const hdr = new Float32Array(n * 4);
  const clipped = new Float32Array(n * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const center = x >= 14 && x <= 17 && y >= 10 && y <= 13;
      const val = center ? 3.5 : 0.04;
      hdr[o] = val; hdr[o + 1] = val * 0.8; hdr[o + 2] = val * 0.4; hdr[o + 3] = 1;
      clipped[o] = Math.min(1, hdr[o]);
      clipped[o + 1] = Math.min(1, hdr[o + 1]);
      clipped[o + 2] = Math.min(1, hdr[o + 2]);
      clipped[o + 3] = 1;
    }
  }
  const spec = {
    dispersion: 0.01,
    bloom: 0.6,
    halation: 0.4,
    vignette: 0.2,
    flicker: 0.01,
    grain: 0.08,
    dither: 1,
    grade: { kelvin: { tempK: 5200, mix: 0.3 }, vibrance: 0.2, red: { mid: 0.54 } },
  };
  const outHdr = developLinear(hdr, w, h, spec, { seed: 42 }, 3);
  const outClip = developLinear(clipped, w, h, spec, { seed: 42 }, 3);
  const outHdrRepeat = developLinear(hdr, w, h, spec, { seed: 42 }, 3);
  assert.deepEqual(outHdr, outHdrRepeat, 'developLinear is bit-deterministic for seed and frame');

  // Neighboring pixel outside the bright HDR core receives visibly stronger bloom energy from unclipped 3.5 linear light than pre-clipped 1.0
  const haloIdx = (10 * w + 12) * 4;
  assert.ok(outHdr[haloIdx] > outClip[haloIdx] + 4, `expected HDR bloom (${outHdr[haloIdx]}) > pre-clipped bloom (${outClip[haloIdx]})`);

  // Null finish encodes straight linear -> sRGB
  const plain = developLinear(clipped, w, h, null, { seed: 1 }, 0);
  assert.equal(plain[(11 * w + 15) * 4], 255);
  assert.equal(plain[3], 255);

  // Fail-closed refusals
  assert.throws(() => developLinear(new Uint8Array(n * 4), w, h, null, { seed: 1 }), /Float32Array or Float64Array/);
  assert.throws(() => developLinear(hdr, 0, h, null, { seed: 1 }), /whole numbers of pixels/);
  assert.throws(() => developLinear(hdr, w, h, { bloom: 2 }, { seed: 1 }), /bloom/);
  assert.throws(() => developLinear(hdr, w, h, null, { seed: 1 }, 0, { out: new Uint8Array(n * 4) }), /Uint8ClampedArray/);
});
