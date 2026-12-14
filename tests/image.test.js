'use strict';

// core/image.js: the decoded bytes a solve hands out, the readers sample, tone,
// toneField and fit, and show, which puts the pixels on a raster surface once
// per solve and canvas, refuses on a vector surface and skips a stand-in. Also
// sharpen, and inkRegions, which cuts the ink map of a line drawing into areas.

const test = require('node:test');
const assert = require('node:assert/strict');
const { check, inflateRaw, solved, describe, sample, tone, toneField, fit, show, drawMesh, sharpen, inpaintMask, inkRegions } = require('../core/image.js');
const { shapeMesh, deformer, drawMesh: deformDrawMesh } = require('../core/deform.js');
const { fill, distance } = require('../core/maps.js');
const { VectorSurface } = require('../core/surface-vector.js');

/** A declared image whose bytes are `bytes`, row by row. */
const declared = (w, h, channels, bytes) => ({ w, h, channels, pixels: Buffer.from(bytes).toString('base64'), source: 'made from code', rights: 'the tests\'' });
/** That image as a solve hands it out. */
const solvedOf = (w, h, channels, bytes) => solved({ img: declared(w, h, channels, bytes) }).img;

test('the bytes a solve hands out are the base64 text decoded, as Buffer decodes it', () => {
  // Every byte value, in a length whose text needs padding, and a large image.
  for (const length of [256 * 3 + 1, 300 * 200 * 3]) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 131 + (i >> 8)) % 256);
    const w = length % 3 ? length : length / 3, channels = length % 3 ? 1 : 3;
    const img = declared(w, length / channels / w, channels, bytes);
    const data = solved({ img }).img.data;
    const want = Buffer.from(img.pixels, 'base64');
    assert.equal(data.length, want.length);
    let at = -1;
    for (let i = 0; i < want.length && at < 0; i++) if (data[i] !== want[i]) at = i;
    assert.equal(at, -1, `the first differing byte of ${length}`);
  }
  // describe reads the same bytes: its digest changes with one of them.
  const a = describe({ img: declared(2, 1, 1, [1, 2]) }).img.digest;
  assert.notEqual(describe({ img: declared(2, 1, 1, [1, 3]) }).img.digest, a);
  assert.equal(describe({ img: declared(2, 1, 1, [1, 2]) }).img.digest, a);
});

test('sample reads bilinearly between pixel centres, in R, G, B, A order, and holds the edge outside', () => {
  // Two by two RGBA: each pixel's channels apart, so an order swap shows.
  const img = solvedOf(2, 2, 4, [
    10, 20, 30, 255, 50, 60, 70, 255,
    90, 100, 110, 255, 130, 140, 150, 155,
  ]);
  assert.deepEqual(sample(img, 0.25, 0.25), [10, 20, 30, 255], 'a pixel centre is the pixel');
  assert.deepEqual(sample(img, 0.75, 0.75), [130, 140, 150, 155]);
  assert.deepEqual(sample(img, 0, 0), [10, 20, 30, 255], 'a corner holds its pixel');
  assert.deepEqual(sample(img, -3, 9), [90, 100, 110, 255], 'outside is clamped to the edge');
  assert.deepEqual(sample(img, 0.5, 0.5), [70, 80, 90, 230], 'the centre averages the four');
  assert.deepEqual(sample(img, 0.5, 0.25), [30, 40, 50, 255], 'halfway along the top row');
  const rgb = solvedOf(2, 1, 3, [200, 100, 0, 0, 100, 200]);
  assert.deepEqual(sample(rgb, 0.25, 0.5), [200, 100, 0, 255], 'no alpha channel reads opaque');
  const grey = solvedOf(1, 1, 1, [77]);
  assert.deepEqual(sample(grey, 0.5, 0.5), [77, 77, 77, 255], 'grey reads as three equal channels');
  assert.throws(() => sample(img, NaN, 0), /^RangeError: sample: u and v must be finite numbers, got NaN, 0$/);
  assert.throws(() => sample(declared(1, 1, 1, [0]), 0, 0), /^TypeError: sample: takes an image of the solved state, such as state\.images\.photo$/);
});

test('tone is Rec. 709 luma in [0, 1], and toneField lays it on a rectangle in design units', () => {
  const near = (got, want, why) => assert.ok(Math.abs(got - want) < 1e-9, `${why || ''}: ${got}, not ${want}`);
  const img = solvedOf(3, 1, 3, [255, 0, 0, 0, 255, 0, 255, 255, 255]);
  near(tone(img, 1 / 6, 0.5), 0.2126, 'red');
  near(tone(img, 0.5, 0.5), 0.7152, 'green');
  near(tone(img, 5 / 6, 0.5), 1, 'white');
  assert.ok(tone(img, 5 / 6, 0.5) <= 1, 'white is never a hair above 1');
  assert.equal(tone(solvedOf(1, 1, 1, [51]), 0.5, 0.5), 0.2);
  const field = toneField(img, [100, 0, 300, 10]);
  near(field(150, 5), 0.2126, 'design x 150 is a sixth of the way across a rectangle from 100 to 400');
  near(field(250, 5), 0.7152, 'the middle');
  near(field(0, 5), 0.2126, 'left of the rectangle holds its edge');
  near(toneField(img)(0.5, 0.5), 0.7152, 'by default the rectangle is the unit square');
});

test('fit covers a box, cut on one axis, or sits whole inside it, centred', () => {
  const img = { w: 200, h: 100 };
  assert.deepEqual(fit(img, [0, 0, 100, 100]), [-50, 0, 200, 100], 'cover is the default');
  assert.deepEqual(fit(img, [0, 0, 100, 100], 'contain'), [0, 25, 100, 50]);
  assert.deepEqual(fit(img, [10, 20, 400, 200], 'cover'), [10, 20, 400, 200], 'the same aspect fills the box either way');
  assert.throws(() => fit(img, [0, 0, 1, 1], 'stretch'), /^TypeError: fit: mode must be 'cover' or 'contain', got "stretch"$/);
  assert.throws(() => fit(img, [0, 0, 0, 1]), /^RangeError: fit: box must be \[x, y, w, h\] with a positive size$/);
  // A misspelt name, such as state.images.phot0, is refused, not placed at NaN.
  for (const bad of [undefined, {}, { w: 0, h: 1 }]) {
    assert.throws(() => fit(bad, [0, 0, 1, 1]), /^TypeError: fit: takes an image of the solved state, such as state\.images\.photo, or a declared one$/);
  }
});

/** A raster stand-in: a context whose canvas makes canvases through its document, counting what each is given. */
function raster() {
  const log = { made: 0, puts: [], draws: [], smoothing: [] };
  const context = () => ({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (data) => log.puts.push(Array.from(data.data)),
  });
  const document = { createElement: () => { log.made++; const c = { width: 0, height: 0, getContext: context }; return c; } };
  const g = {
    canvas: { width: 10, height: 10, ownerDocument: document },
    imageSmoothingEnabled: false, imageSmoothingQuality: 'low', saved: [],
    save() { this.saved.push([this.imageSmoothingEnabled, this.imageSmoothingQuality]); },
    restore() { [this.imageSmoothingEnabled, this.imageSmoothingQuality] = this.saved.pop(); },
    drawImage(c, ...at) { log.draws.push([c, ...at]); log.smoothing.push([this.imageSmoothingEnabled, this.imageSmoothingQuality]); },
  };
  return { g, log };
}

test('show puts the pixels once per solve and canvas, as RGBA, and draws them smoothed where asked', () => {
  const { g, log } = raster();
  const img = solvedOf(2, 1, 1, [5, 250]);
  show(g, img, 1, 2, 30, 40);
  show(g, img, 0, 0, 10, 10);
  assert.equal(log.made, 1, 'one canvas for the image on this canvas');
  assert.deepEqual(log.puts, [[5, 5, 5, 255, 250, 250, 250, 255]], 'grey widened to opaque RGBA, put once');
  assert.deepEqual(log.draws.map((d) => d.slice(1)), [[1, 2, 30, 40], [0, 0, 10, 10]]);
  assert.equal(log.draws[0][0], log.draws[1][0], 'both draws use the one copy');
  assert.deepEqual(log.smoothing, [[true, 'high'], [true, 'high']]);
  assert.deepEqual([g.imageSmoothingEnabled, g.imageSmoothingQuality], [false, 'low'], 'the caller\'s smoothing comes back');
  // A build that changed its copy of the bytes shows them changed, and another solve is put anew.
  const edited = solvedOf(2, 1, 1, [5, 250]);
  edited.data[1] = 0;
  show(g, edited, 0, 0, 1, 1);
  assert.deepEqual(log.puts[1], [5, 5, 5, 255, 0, 0, 0, 255]);
  // Another canvas gets its own copy.
  const other = raster();
  show(other.g, img, 0, 0, 1, 1);
  assert.equal(other.log.made, 1);
  const rgba = raster();
  show(rgba.g, solvedOf(1, 1, 4, [1, 2, 3, 4]), 0, 0, 1, 1);
  assert.deepEqual(rgba.log.puts, [[1, 2, 3, 4]]);
});

test('show refuses on a vector surface by name, and draws nothing on a stand-in without a canvas', () => {
  const img = solvedOf(1, 1, 3, [1, 2, 3]);
  assert.throws(() => show(new VectorSurface({ w: 10, h: 10 }), img, 0, 0, 10, 10),
    /^Error: show: a vector surface has no pixels, so it cannot show an image\. Call show under if \(g\.canvas\) so the SVG keeps the marks alone, or declare outputs: \["raster"\]$/);
  const calls = [];
  show({ fillRect: () => calls.push('fillRect') }, img, 0, 0, 10, 10);
  assert.deepEqual(calls, []);
  assert.throws(() => show(raster().g, img, 0, 0, Infinity, 1), /^RangeError: show: x, y, w and h must be finite numbers, got 0, 0, Infinity, 1$/);
});

test('show is one drawImage mark on the surface layerSwaps records, so a raster-only piece can be checked', () => {
  const { recordMarks } = require('../tools/contact-sheet.js');
  const img = solvedOf(4, 2, 1, [0, 1, 2, 3, 4, 5, 6, 7]);
  const marks = recordMarks({ w: 100, h: 100 }, (g) => {
    show(g, img, 10, 20, 40, 20);
    g.fillRect(15, 25, 5, 5);
  });
  assert.deepEqual(marks.map((m) => [m.op, m.box]), [['drawImage', [10, 20, 50, 40]], ['fillRect', [15, 25, 20, 30]]]);
});

test('npm run image writes a file name with a line break in it escaped, so the header comment runs no code', () => {
  const vm = require('node:vm');
  const { imageModule } = require('../tools/image.js');
  const options = { width: null, channels: null, source: 's', rights: 'r' };
  for (const end of ['\n', '\r', String.fromCharCode(0x2028), String.fromCharCode(0x2029)]) {
    const { text } = imageModule({ w: 1, h: 1, rgba: Uint8Array.of(1, 2, 3, 255) }, options, 'a' + end + 'globalThis.INJECTED = 1;//.png');
    const context = vm.createContext({ module: { exports: {} } });
    vm.runInContext(text, context);
    assert.equal(context.INJECTED, undefined, JSON.stringify(end));
    assert.equal(context.module.exports.w, 1);
    assert.match(text.split('\n')[0], /^\/\/ a\\u000[ad]|^\/\/ a\\u202[89]/);
  }
});

/** How many colour bytes of `out` lie outside the range of their 3 x 3 visible pixels in `img`. */
function outside(img, out) {
  const { w, h, channels: n, data } = img, colours = n === 4 ? 3 : n;
  let count = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let q = 0; q < colours; q++) {
        let lo = 255, hi = 0;
        for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
          for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
            const o = (v * w + u) * n;
            if (n === 4 && data[o + 3] === 0) continue;
            lo = Math.min(lo, data[o + q]);
            hi = Math.max(hi, data[o + q]);
          }
        }
        const got = out.data[(y * w + x) * n + q];
        if (!(n === 4 && data[(y * w + x) * n + 3] === 0) && (got < lo || got > hi)) count++;
      }
    }
  }
  return count;
}

test('sharpen steepens a soft edge and never passes its 3 x 3 minimum or maximum', () => {
  const columns = (levels) => solvedOf(levels.length, 5, 1, Array.from({ length: 5 }, () => levels).flat());
  const middle = (img, amount) => [...sharpen(img, amount).data.slice(2 * img.w, 3 * img.w)];
  const soft = middle(columns([90, 100, 125, 150, 160]), 1);
  assert.ok(soft[1] < 96 && soft[3] > 154, `the edge steepens: ${soft}`);
  const half = middle(columns([90, 100, 125, 150, 160]));
  assert.ok(half[1] > soft[1] && half[1] < 100, `the default amount, one half, sharpens less: ${half}`);
  const dark = middle(columns([10, 20, 45, 70, 80]), 1);
  assert.ok(20 - dark[1] < 100 - soft[1] && dark[1] < 20, `the same step near black changes less: ${dark}`);
  const light = middle(columns([175, 185, 210, 235, 245]), 1);
  assert.ok(185 - light[1] < 100 - soft[1] && light[1] < 185, `the same step near white changes less: ${light}`);
  assert.deepEqual(middle(columns([100, 100, 100, 160, 160, 160]), 1), [100, 100, 100, 160, 160, 160], 'a hard step has no halo to take');
  for (const n of [1, 3, 4]) {
    // Busy bytes whose alpha, with four channels, runs from 0 up.
    const img = solvedOf(23, 17, n, Array.from({ length: 23 * 17 * n }, (_, i) => ((i * i * 31 + i * 7) >> 2) % 256));
    if (n === 4) for (let p = 0; p < 23 * 17; p += 5) img.data[4 * p + 3] = 0;
    const before = img.data.slice(), out = sharpen(img, 1);
    assert.deepEqual([out.w, out.h, out.channels, out.data.length], [23, 17, n, before.length]);
    assert.equal(outside(img, out), 0, `${n} channels: values past the range around them`);
    assert.ok(out.data.filter((v, i) => v !== before[i]).length > 100, `${n} channels: the image changes`);
    assert.equal(img.data.filter((v, i) => v !== before[i]).length, 0, `${n} channels: bytes of the input that changed`);
    const same = sharpen(img, 0);
    assert.notEqual(same.data, img.data, 'a copy of its own');
    assert.equal(same.data.filter((v, i) => v !== before[i]).length, 0, `${n} channels: bytes amount 0 changed`);
  }
  assert.deepEqual(sharpen(solvedOf(1, 1, 3, [9, 90, 250]), 1), { w: 1, h: 1, channels: 3, data: Uint8Array.of(9, 90, 250) });
  for (const bad of [-0.1, 1.1, NaN, '1']) {
    assert.throws(() => sharpen(columns([1, 2]), bad), { name: 'RangeError', message: `sharpen: amount must be a number in [0, 1], got ${bad}` });
  }
  assert.throws(() => sharpen(declared(1, 1, 1, [0])), /^TypeError: sharpen: takes an image of the solved state, such as state\.images\.photo$/);
});

test('sharpen keeps alpha and never reads the colour of a transparent pixel', () => {
  // Every third pixel is transparent and holds `hidden`.
  const holed = (hidden) => solvedOf(12, 9, 4, Array.from({ length: 108 }, (_, p) => (p % 3 ? [(p * 37) % 256, (p * 91) % 256, 120, 40 + p] : [hidden, 255 - hidden, hidden, 0])).flat());
  const a = holed(0), b = holed(255), [x, y] = [sharpen(a, 1), sharpen(b, 1)];
  let leaked = 0, alpha = 0, hidden = 0;
  for (let i = 0; i < a.data.length; i++) {
    const seen = a.data[i | 3] !== 0;
    if (seen && x.data[i] !== y.data[i]) leaked++;
    if (i % 4 === 3 && x.data[i] !== a.data[i]) alpha++;
    if (!seen && (x.data[i] !== a.data[i] || y.data[i] !== b.data[i])) hidden++;
  }
  assert.deepEqual([leaked, alpha, hidden], [0, 0, 0], 'visible bytes a hidden colour changed, alphas changed and transparent bytes changed');
  // A neighbour of 125 beside 110, at two alphas, with the corners wide enough that nothing is held.
  const beside = (alphaOf) => sharpen(solvedOf(3, 3, 4, [60, 110, 200, 110, 110, 125, 60, 110, 200]
    .flatMap((v, p) => [v, v, v, p === 5 ? alphaOf : 255])), 1).data[16];
  assert.ok(beside(255) < beside(128) && beside(128) < 110 && beside(255) > 60, `the neighbour counts by its alpha: ${beside(255)} opaque, ${beside(128)} at half`);
});

test('sharpen takes its range by alpha, so a nearly invisible neighbour changes almost nothing', () => {
  const middle = (levels, faint, alpha) => sharpen(solvedOf(3, 3, 4, levels
    .flatMap((v, p) => [v, v, v, faint.includes(p) ? alpha : 255])), 1).data[16];
  // The hold: the faint column is the darkest, and would let the middle go as low as itself.
  const held = (alpha) => middle([100, 110, 125, 100, 110, 125, 100, 110, 125], [0, 3, 6], alpha);
  // The weight: a faint corner of black or white would turn the middle's sharpening off.
  const weighed = (hidden, alpha) => middle([60, 110, 200, 110, 110, 125, 60, 110, hidden], [8], alpha);
  assert.ok(weighed(0, 0) <= 107, `the middle has something to sharpen: ${weighed(0, 0)}`);
  for (const [what, of] of [['darkest', held], ['black', (a) => weighed(0, a)], ['white', (a) => weighed(255, a)]]) {
    assert.ok(Math.abs(of(1) - of(0)) <= 1, `a ${what} neighbour: ${of(1)} at alpha 1, ${of(0)} at alpha 0`);
  }
});

/** Ink a line of cells joined by their sides, one cell thick, on the part of it that lies on the map. */
function wall(m, x0, y0, x1, y1) {
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = Math.sign(x1 - x0), sy = Math.sign(y1 - y0);
  for (let i = 0, j = 0; ;) {
    const x = x0 + sx * i, y = y0 + sy * j;
    if (x >= 0 && y >= 0 && x < m.w && y < m.h) m.data[y * m.w + x] = 1;
    if (i === dx && j === dy) return;
    if ((1 + 2 * i) * dy < (1 + 2 * j) * dx) i++; else j++;
  }
}

/** The pieces, joined by cells' sides, of the cells with one value of `of(p)`: each cell's piece, or -1 where `of` gives null, and how many there are. */
function pieces(w, h, of) {
  const piece = new Int32Array(w * h).fill(-1);
  let count = 0;
  for (let first = 0; first < w * h; first++) {
    if (piece[first] !== -1 || of(first) === null) continue;
    const open = [first];
    piece[first] = count;
    while (open.length) {
      const p = open.pop(), x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w < w * h ? p + w : -1]) {
        if (q >= 0 && piece[q] === -1 && of(q) === of(p)) { piece[q] = count; open.push(q); }
      }
    }
    count++;
  }
  return { piece, count };
}

test('inkRegions closes every opening up to gap and leaves one of gap + 2 open, whichever way it faces', () => {
  const N = 91, mid = 45, tried = { closed: 0, open: 0 };
  let wrong = 0, first = '';
  for (const gap of [3, 4, 7]) {
    for (let a = 0; a <= gap + 4; a++) {
      for (let b = 0; b <= gap + 4; b++) {
        // A wall along (a, b) across the whole map, missing between two ends that far apart.
        const long = Math.hypot(a, b);
        if (long < gap || long >= gap + 4) continue;
        const m = fill(N, N, 0), ax = mid - (a >> 1), ay = mid - (b >> 1), k = Math.ceil(70 / long);
        wall(m, ax - a * k, ay - b * k, ax, ay);
        wall(m, ax + a, ay + b, ax + a * (k + 1), ay + b * (k + 1));
        // The opening is what the nearest ink of the two ends leaves, whatever the steps of a slanted wall do.
        const ends = [[], []];
        for (let y = mid - 15; y <= mid + 15; y++) {
          for (let x = mid - 15; x <= mid + 15; x++) if (m.data[y * N + x]) ends[(x - ax - a / 2) * a + (y - ay - b / 2) * b < 0 ? 0 : 1].push([x, y]);
        }
        const opening = Math.min(...ends[0].map(([x, y]) => Math.min(...ends[1].map(([u, v]) => Math.hypot(x - u, y - v))))) - 1;
        if (opening > gap && opening < gap + 2) continue;
        const closed = opening <= gap, found = inkRegions(m, { gap, pyramid: 1 });
        const side = (s) => found.label[Math.round(mid + s * 20 * a / long) * N + Math.round(mid - s * 20 * b / long)];
        tried[closed ? 'closed' : 'open']++;
        if ((side(1) !== side(-1)) !== closed) { wrong++; first = first || `gap ${gap}, ends (${a}, ${b}) apart, opening ${opening}`; }
      }
    }
  }
  assert.ok(tried.closed >= 20 && tried.open >= 20, JSON.stringify(tried));
  assert.equal(wrong, 0, `${wrong} openings were wrong, first: ${first}`);
});

test('inkRegions fills every cell under a tapered, open line, each region in one piece, meeting on its spine', () => {
  // A line about row 30 that tapers from nine cells to one, an opening of four, then a stub, inside a frame.
  const w = 140, h = 61, spine = 30, gap = 4;
  const m = fill(w, h, (x, y) => {
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return 1;
    if (x < 110) return Math.abs(y - spine) <= 4.4 * (1 - x / 110) ? 1 : 0;
    return x >= 110 + gap && y === spine ? 1 : 0;
  });
  const { cols, rows, label, regions } = inkRegions(m, { gap });
  assert.deepEqual([cols, rows, regions.length], [w, h, 2], 'the line parts the frame in two across its opening');
  assert.equal(label.filter((k) => k === -1).length, 0, 'cells with no region under the line');
  assert.equal(pieces(w, h, (p) => label[p]).count, 2, 'each region is one piece');
  let strayed = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 1; x < w - 1; x++) if (Math.abs(y - spine) > 1 && label[y * w + x] !== (y < spine ? 0 : 1)) strayed++;
  }
  assert.equal(strayed, 0, 'cells more than a row past the spine, or past the line across the opening, with the other side\'s region');
  const bare = inkRegions(m, { gap, expandToSpine: false });
  let differ = 0;
  for (let p = 0; p < label.length; p++) if (bare.label[p] !== (m.data[p] >= 0.5 ? -1 : label[p])) differ++;
  assert.equal(differ, 0, 'without expandToSpine only the ink cells change, to -1');
});

test('inkRegions parts two rooms at the narrowest place of an opening with a wider passage on one side', () => {
  // An opening of two cells, then a passage four cells wide on one side of it only, between two rooms.
  const w = 61, h = 31, far = w - 1;
  const uneven = (x, y) => {
    if (x === 0 || y === 0 || x === far || y === h - 1) return 1;
    if (x < 20 || x > 40) return 0;
    return (x === 20 ? y === 15 || y === 16 : y >= 14 && y <= 17) ? 0 : 1;
  };
  for (const flip of [false, true]) {
    const { label, regions } = inkRegions(fill(w, h, (x, y) => uneven(flip ? far - x : x, y)), { gap: 4, pyramid: 1 });
    assert.equal(regions.length, 2);
    for (const y of [15, 16]) {
      // The opening's own cell may go to either room, so the seam is on one side of it or the other.
      const at = (x) => label[y * w + (flip ? far - x : x)];
      let strayed = 0;
      for (let x = 1; x < far; x++) if (x !== 20 && at(x) !== at(x < 20 ? 1 : far - 1)) strayed++;
      assert.equal(strayed, 0, `cells of row ${y} past the opening with the other room's region, ${flip ? 'flipped' : 'as drawn'}`);
      assert.notEqual(at(1), at(far - 1));
    }
  }
});

test('inkRegions meets on the spine of a thick line with one wavy side', () => {
  // Ink from a wavy row down to a straight one: its spine is as far from the paper above as from the paper below.
  const n = 140, side = (x) => 50 + 8 * Math.sin(x / 9);
  const m = fill(n, n, (x, y) => (y >= side(x) && y <= 80 ? 1 : 0));
  const up = distance(fill(n, n, (x, y) => (y < side(x) ? 1 : 0))).data, down = distance(fill(n, n, (x, y) => (y > 80 ? 1 : 0))).data;
  const { label, regions } = inkRegions(m);
  assert.equal(regions.length, 2);
  let strayed = 0;
  for (let p = 0; p < label.length; p++) {
    if (m.data[p] && Math.abs(up[p] - down[p]) > 1 && label[p] !== (up[p] < down[p] ? 0 : 1)) strayed++;
  }
  assert.equal(strayed, 0, 'cells over half a cell past the spine with the other side\'s region');
});

test('inkRegions never leaks across a closed line, even into a long acute wedge', () => {
  const w = 180, h = 60, m = fill(w, h, 0);
  wall(m, 5, 20, 170, 30);
  wall(m, 5, 40, 170, 30);
  wall(m, 5, 20, 5, 40);
  // A corner cut off by a line of cells that touch only at their corners.
  for (let i = 0; i < 15; i++) m.data[i * w + 14 - i] = 1;
  const paper = pieces(w, h, (p) => (m.data[p] ? null : 0));
  assert.equal(paper.count, 3);
  for (const gap of [0, 4]) {
    for (const pyramid of [1, 4]) {
      const { label, regions } = inkRegions(m, { gap, pyramid }), owner = [];
      let leaked = 0;
      for (let p = 0; p < label.length; p++) {
        if (paper.piece[p] === -1) continue;
        if (owner[label[p]] === undefined) owner[label[p]] = paper.piece[p];
        else if (owner[label[p]] !== paper.piece[p]) leaked++;
      }
      assert.equal(leaked, 0, `paper cells with another area's region, gap ${gap}, pyramid ${pyramid}`);
      assert.equal(pieces(w, h, (p) => label[p]).count, regions.length, 'each region is one piece');
      if (gap === 0) assert.equal(regions.length, 3, 'with no gap each area of paper is one region');
    }
  }
});

test('inkRegions keeps a band whose width wavers round the ball in one piece, and pyramid closes the opening of a small pocket', () => {
  const band = fill(130, 20, (x, y) => (x >= 5 && x < 125 && y >= 5 && y < (Math.floor((x - 5) / 15) % 2 ? 11 : 9) ? 0 : 1));
  assert.equal(inkRegions(band).regions.length, 1, 'a band four and six cells wide in turn');
  // Bands and rings of one width, whose distance wavers on the grid where they slant.
  let cut = 0;
  for (const wide of [3, 5]) {
    for (let turn = 5; turn < 90; turn += 10) {
      const c = Math.cos(turn * Math.PI / 180), s = Math.sin(turn * Math.PI / 180);
      const slant = fill(90, 90, (x, y) => (Math.abs((x - 45) * c + (y - 45) * s) < 38 && Math.abs((y - 45) * c - (x - 45) * s) < wide / 2 ? 0 : 1));
      for (const gap of [4, 6]) if (inkRegions(slant, { gap }).regions.length !== 1) cut++;
    }
  }
  const ring = fill(60, 60, (x, y) => (Math.abs(Math.hypot(x - 30, y - 30) - 22) < 1.5 ? 0 : 1));
  if (inkRegions(ring).regions.length !== inkRegions(ring, { gap: 0 }).regions.length) cut++;
  assert.equal(cut, 0, 'bands and rings of one width cut across');
  for (const size of [5, 6]) {
    // A frame round a room, with a pocket `size` cells across that opens into it by two cells.
    const m = fill(60, 40, (x, y) => (x === 0 || y === 0 || x === 59 || y === 39 ? 1 : 0)), far = 11 + size;
    wall(m, 10, 14, far, 14);
    wall(m, 10, 15 + size, far, 15 + size);
    wall(m, 10, 14, 10, 15 + size);
    wall(m, far, 14, far, 15 + size);
    m.data[16 * 60 + far] = m.data[17 * 60 + far] = 0;
    assert.equal(inkRegions(m, { gap: 4, pyramid: 4 }).regions.length, 2, `a smaller ball parts the pocket ${size} across`);
    const first = inkRegions(m, { gap: 4, pyramid: 1 });
    assert.equal(first.regions.length, 1, `the first ball alone does not, ${size} across`);
    assert.equal(first.label.filter((k) => k === -1).length, 0, `cells with no region, the pocket ${size} across filled through its narrower opening`);
  }
});

test('inkRegions handles empty, full and one-row maps, is deterministic, and refuses bad options by name', async (t) => {
  const none = inkRegions(fill(4, 3, 0.49));
  assert.deepEqual(none.regions, [{ share: 1, centre: [0.5, 0.5], box: [0, 0, 1, 1] }]);
  assert.deepEqual([...new Set(none.label)], [0]);
  const full = inkRegions(fill(4, 3, 0.5));
  assert.deepEqual([full.regions, [...new Set(full.label)], full.at(0.5, 0.5)], [[], [-1], -1]);
  const row = fill(9, 1, (x) => (x === 2 || x === 6 ? 1 : 0)), bare = inkRegions(row, { expandToSpine: false });
  assert.deepEqual([...bare.label], [0, 0, -1, 1, 1, 1, -1, 2, 2], 'numbered by first cell, though the middle is widest');
  assert.deepEqual(bare.regions[1], { share: 3 / 9, centre: [0.5, 0.5], box: [3 / 9, 0, 6 / 9, 1] });
  for (const gap of [0, 1e300]) assert.equal(inkRegions(row, { gap }).regions.length, 3, `gap ${gap}`);
  // The numbers follow the first cells on a whole map too, and at and the shares agree with the labels.
  const m = fill(50, 40, 0);
  wall(m, 0, 30, 49, 5);
  wall(m, 10, 0, 30, 39);
  const before = m.data.slice(), got = inkRegions(m), again = inkRegions(m);
  const firsts = [...new Set(got.label)];
  assert.ok(got.regions.length >= 4);
  assert.deepEqual(firsts, firsts.map((_, k) => k));
  assert.ok(Math.abs(got.regions.reduce((sum, r) => sum + r.share, 0) - 1) < 1e-9, 'the shares add up to 1');
  let off = 0, changed = 0;
  for (let p = 0; p < got.label.length; p++) {
    if (got.at((p % 50 + 0.5) / 50, (Math.floor(p / 50) + 0.5) / 40) !== got.label[p]) off++;
    if (again.label[p] !== got.label[p] || m.data[p] !== before[p]) changed++;
  }
  assert.deepEqual([off, changed], [0, 0], 'cells where at differs from label, and cells another run or the input changed');
  assert.equal(got.at(-1, 9), got.label[39 * 50], 'at is held at the edges');
  const refusals = [
    ['a map of plain numbers', [{ w: 2, h: 1, data: [0, 0] }], /^TypeError: inkRegions: inkMap must be a map/],
    ['no map', [], /^TypeError: inkRegions: inkMap must be a map/],
    ['a map of the wrong size', [{ w: 3, h: 1, data: new Float32Array(2) }], /^TypeError: inkRegions: inkMap must be a map/],
    ['gap NaN', [row, { gap: NaN }], /^RangeError: inkRegions: gap must be a finite number of cells, 0 or more, got NaN$/],
    ['gap -1', [row, { gap: -1 }], /^RangeError: inkRegions: gap must be a finite number of cells, 0 or more, got -1$/],
    ['expandToSpine 1', [row, { expandToSpine: 1 }], /^TypeError: inkRegions: expandToSpine must be true or false, got number$/],
    ['pyramid 0', [row, { pyramid: 0 }], /^RangeError: inkRegions: pyramid must be a whole number from 1 to 8, got 0$/],
    ['pyramid 9', [row, { pyramid: 9 }], /^RangeError: inkRegions: pyramid must be a whole number from 1 to 8, got 9$/],
    ['pyramid 1.5', [row, { pyramid: 1.5 }], /^RangeError: inkRegions: pyramid must be a whole number from 1 to 8, got 1\.5$/],
    ['a NaN cell', [fill(3, 2, (x, y) => (x === 1 && y === 1 ? NaN : 0))], /^RangeError: inkRegions: cell \(1, 1\) must be finite, got NaN$/],
  ];
  for (const [name, args, message] of refusals) await t.test(name, () => assert.throws(() => inkRegions(...args), message));
});

test('inkRegions takes time in step with the cells', () => {
  // The same drawing at two sizes. The fastest of up to seven alternating runs, so
  // warm-up and load even out; a run over two seconds already shows the cost.
  const maps = [256, 512].map((n) => fill(n, n, (x, y) => ((x * 256 / n) % 37 < 2 || (y * 256 / n) % 53 < 2 ? 1 : 0)));
  const best = [Infinity, Infinity];
  for (let round = 0; round < 7 && (!round || Math.max(...best) < 2e9); round++) {
    for (const k of [0, 1]) {
      const start = process.hrtime.bigint();
      assert.equal(inkRegions(maps[k]).regions.length, 35);
      best[k] = Math.min(best[k], Number(process.hrtime.bigint() - start));
    }
  }
  const ratio = best[1] / best[0];
  assert.ok(ratio < 8, `four times the cells took ${ratio.toFixed(2)} times as long`);
});

test('inflateRaw decodes stored, fixed-Huffman and dynamic-Huffman RFC 1951 streams synchronously and refuses corrupt inputs', () => {
  const zlib = require('node:zlib');
  const payloads = [
    new Uint8Array(0),
    Uint8Array.from({ length: 37 }, (_, i) => (i * 73) & 255),
    Uint8Array.from({ length: 4096 }, (_, i) => ((i & 15) * 17) ^ ((i >> 6) & 3)),
    Uint8Array.from({ length: 12000 }, (_, i) => (Math.imul(i, 2654435761) >>> 24) & (i % 7 === 0 ? 255 : 31)),
  ];
  for (const [idx, src] of payloads.entries()) {
    for (const level of [0, 1, 9]) {
      const raw = zlib.deflateRawSync(src, { level });
      const got = inflateRaw(raw, src.length);
      assert.equal(got.length, src.length, `payload ${idx} level ${level} length`);
      let diff = -1;
      for (let i = 0; i < src.length; i++) if (got[i] !== src[i]) { diff = i; break; }
      assert.equal(diff, -1, `payload ${idx} level ${level} first differing byte`);
    }
  }
  const sampleRaw = zlib.deflateRawSync(Buffer.from('artifex synchronous inflate check'));
  assert.throws(() => inflateRaw('not bytes'), /TypeError: inflateRaw: expected a Uint8Array/);
  assert.throws(() => inflateRaw(sampleRaw, 5), /RangeError: inflateRaw: output exceeds expected 5 bytes/);
  assert.throws(() => inflateRaw(sampleRaw, 999), /RangeError: inflateRaw: decoded \d+ bytes, expected 999 bytes/);
  assert.throws(() => inflateRaw(sampleRaw.subarray(0, 2)), /RangeError: inflateRaw:/);
  // Stored block with broken NLEN complement.
  assert.throws(() => inflateRaw(Uint8Array.of(0x01, 0x02, 0x00, 0x00, 0x00, 1, 2)), /stored block length complement mismatch/);
});

test('tools/image.js trims transparent RGBA margins and deflates losslessly while keeping solved bytes and digest bit-identical', () => {
  const vm = require('node:vm');
  const { imageModule } = require('../tools/image.js');
  const w = 32, h = 24, rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (x >= 8 && x < 20 && y >= 6 && y < 16) {
        rgba[o] = 40 + x * 5;
        rgba[o + 1] = 80 + y * 4;
        rgba[o + 2] = 180;
        rgba[o + 3] = (x === 8 || y === 6) ? 128 : 255;
      } else {
        // Hidden RGB noise at alpha === 0 must zero out cleanly without changing visible pixels.
        rgba[o] = (x * 97) & 255;
        rgba[o + 1] = (y * 53) & 255;
        rgba[o + 2] = 211;
        rgba[o + 3] = 0;
      }
    }
  }
  const loadMod = (opts) => {
    const { text } = imageModule({ w, h, rgba }, { width: null, channels: null, source: 'test', rights: 'test', ...opts }, 'cutout.png');
    const ctx = vm.createContext({ module: { exports: {} } });
    vm.runInContext(text, ctx);
    return { mod: ctx.module.exports, bytes: Buffer.byteLength(text) };
  };
  const compact = loadMod({});
  const rawUntrimmed = loadMod({ raw: true, noTrim: true });
  assert.deepEqual([...compact.mod.trim], [8, 6, 12, 10]);
  assert.equal(compact.mod.encoding, 'deflate');
  assert.ok(compact.bytes < rawUntrimmed.bytes * 0.45, `trimmed+deflated (${compact.bytes} B) < 45% of raw (${rawUntrimmed.bytes} B)`);
  assert.equal(rawUntrimmed.mod.trim, undefined);
  assert.equal(rawUntrimmed.mod.encoding, undefined);

  const sCompact = solved({ cutout: compact.mod }).cutout;
  const sRaw = solved({ cutout: rawUntrimmed.mod }).cutout;
  assert.deepEqual([sCompact.w, sCompact.h, sCompact.channels], [w, h, 4]);
  let firstDiff = -1;
  for (let i = 0; i < sCompact.data.length; i++) {
    // Compare all visible pixels, and alpha === 0 where compact zeroed RGB on transparent margins.
    const p = i >> 2;
    if (sRaw.data[p * 4 + 3] === 0) {
      if (sCompact.data[i] !== 0) { firstDiff = i; break; }
    } else if (sCompact.data[i] !== sRaw.data[i]) {
      firstDiff = i;
      break;
    }
  }
  assert.equal(firstDiff, -1, 'every visible byte matches and transparent margins expand to 0');
  // Once hidden alpha=0 RGB is zeroed on raw too, digests match identically.
  const cleanRgba = rgba.slice();
  for (let p = 0; p < w * h; p++) if (cleanRgba[p * 4 + 3] === 0) cleanRgba[p * 4] = cleanRgba[p * 4 + 1] = cleanRgba[p * 4 + 2] = 0;
  const rawClean = loadMod.call(null, { raw: true, noTrim: true });
  const cleanCtx = vm.createContext({ module: { exports: {} } });
  vm.runInContext(imageModule({ w, h, rgba: cleanRgba }, { width: null, channels: null, source: 'test', rights: 'test', raw: true, noTrim: true }, 'cutout.png').text, cleanCtx);
  assert.equal(describe({ cutout: compact.mod }).cutout.digest, describe({ cutout: cleanCtx.module.exports }).cutout.digest);
  assert.ok(rawClean.mod.w === w);

  assert.match(String(check({ cutout: { ...compact.mod, encoding: 'brotli' } })), /encoding must be 'raw' or 'deflate'/);
  assert.match(String(check({ cutout: { ...compact.mod, trim: [20, 6, 16, 10] } })), /must lie inside 32 x 24/);
});

test('drawMesh warps solved images and sprite canvases across ARAP triangles without interior seams and guards straight alpha', () => {
  assert.equal(drawMesh, deformDrawMesh, 'core/deform.js re-exports drawMesh');
  const W = 48, H = 48;
  const makeTarget = (tw, th) => {
    const buf = new Uint8ClampedArray(tw * th * 4);
    const makeCtx = (cw, ch, targetBuf) => ({
      createImageData: (iw, ih) => ({ width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }),
      putImageData(imgData, dx, dy) {
        for (let y = 0; y < imgData.height; y++) {
          for (let x = 0; x < imgData.width; x++) {
            const si = (y * imgData.width + x) * 4;
            const tx = dx + x, ty = dy + y;
            if (tx < 0 || ty < 0 || tx >= cw || ty >= ch) continue;
            const di = (ty * cw + tx) * 4;
            targetBuf.set(imgData.data.subarray(si, si + 4), di);
          }
        }
      },
      getImageData: (sx, sy, sw, sh) => ({ width: sw, height: sh, data: targetBuf.slice() }),
    });
    const doc = {
      createElement: () => {
        const c = { width: 0, height: 0, get pixels() { return this._b; }, getContext() { this._b ||= new Uint8ClampedArray(this.width * this.height * 4); return makeCtx(this.width, this.height, this._b); } };
        return c;
      },
    };
    const g = {
      canvas: { width: tw, height: th, ownerDocument: doc },
      globalAlpha: 1, imageSmoothingEnabled: false, imageSmoothingQuality: 'low', _stack: [],
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setTransform() {},
      save() { this._stack.push([this.imageSmoothingEnabled, this.imageSmoothingQuality]); },
      restore() { [this.imageSmoothingEnabled, this.imageSmoothingQuality] = this._stack.pop(); },
      drawImage(patch, dx, dy) {
        const pb = patch.pixels;
        for (let y = 0; y < patch.height; y++) {
          for (let x = 0; x < patch.width; x++) {
            const tx = Math.round(dx) + x, ty = Math.round(dy) + y;
            if (tx < 0 || ty < 0 || tx >= tw || ty >= th) continue;
            const si = (y * patch.width + x) * 4, di = (ty * tw + tx) * 4;
            const sa = (pb[si + 3] / 255) * this.globalAlpha;
            if (sa <= 0) continue;
            for (let c = 0; c < 3; c++) buf[di + c] = Math.round(pb[si + c] * sa + buf[di + c] * (1 - sa));
            buf[di + 3] = Math.round(255 * (sa + (buf[di + 3] / 255) * (1 - sa)));
          }
        }
      },
    };
    return { g, buf };
  };

  // Opaque teal interior [8..40, 8..40] with hidden magenta RGB [255, 0, 255] at alpha-0 border pixels (< 8 or >= 40),
  // while mesh ring [[6, 6], [42, 6], [42, 42], [6, 42]] straddles the alpha-0 border so bilinear sampling crosses it.
  const srcData = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      if (x >= 8 && x < W - 8 && y >= 8 && y < H - 8) {
        srcData[o] = 20;
        srcData[o + 1] = Math.round(90 + (y / H) * 120);
        srcData[o + 2] = 140;
        srcData[o + 3] = 255;
      } else {
        srcData[o] = 255; srcData[o + 1] = 0; srcData[o + 2] = 255; srcData[o + 3] = 0;
      }
    }
  }
  const img = { w: W, h: H, channels: 4, data: srcData };
  const ring = [[6, 6], [42, 6], [42, 42], [6, 42]];
  const mesh = shapeMesh(ring, 9);
  const bend = deformer(mesh);
  const bent = bend([[0, [8, 8]], [1, [44, 10]], [6, [40, 44]]], { rounds: 12 });

  const { g, buf } = makeTarget(60, 60);
  drawMesh(g, img, mesh, bent, { box: [0, 0, W, H] });
  // Check interior region well inside bent polygon: zero unlit seam gaps and zero magenta straight-alpha leak (red stays <= 24).
  let seamHoles = 0, magentaLeak = 0;
  for (let y = 18; y <= 32; y++) {
    for (let x = 18; x <= 32; x++) {
      const o = (y * 60 + x) * 4;
      if (buf[o + 3] !== 255) seamHoles++;
    }
  }
  for (let p = 0; p < 60 * 60; p++) {
    if (buf[p * 4 + 3] > 0 && buf[p * 4] > 28) magentaLeak++;
  }
  assert.equal(seamHoles, 0, 'shared interior triangle edges leave zero seam holes');
  assert.equal(magentaLeak, 0, 'alpha-0 texels never bleed hidden magenta RGB');

  // Canvas / sprite stand-in source works identically.
  const spriteCanvas = {
    width: W, height: H,
    getContext: () => ({ getImageData: () => ({ width: W, height: H, data: new Uint8ClampedArray(srcData) }) }),
  };
  const second = makeTarget(60, 60);
  drawMesh(second.g, spriteCanvas, mesh, bent);
  let canvasDiff = -1;
  for (let i = 0; i < buf.length; i++) if (second.buf[i] !== buf[i]) { canvasDiff = i; break; }
  assert.equal(canvasDiff, -1, 'canvas/sprite source warps identically to solved image');

  // VectorSurface refusal and recordMarks integration.
  assert.throws(() => drawMesh(new VectorSurface({ w: 60, h: 60 }), img, mesh, bent), /drawMesh: a vector surface has no pixels/);
  const { recordMarks } = require('../tools/contact-sheet.js');
  const marks = recordMarks({ w: 60, h: 60 }, (rg) => drawMesh(rg, img, mesh, mesh.points));
  assert.equal(marks.length, 1);
  assert.equal(marks[0].op, 'drawImage');
  assert.deepEqual(marks[0].box, [6, 6, 42, 42]);
  assert.throws(() => drawMesh(g, img, mesh, bent.slice(1)), /TypeError: drawMesh: points must have one finite/);
  assert.throws(() => drawMesh(g, img, { points: mesh.points, triangles: [[0, 1, 999]] }, bent), /TypeError: drawMesh: each triangle must be three valid indices/);
});

test('inpaintMask fills occluded pixels smoothly across multi-scale holes while keeping unmasked pixels bit-identical', () => {
  const w = 40, h = 32;
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      data[o] = Math.round(30 + (x / (w - 1)) * 180);
      data[o + 1] = Math.round(50 + (y / (h - 1)) * 150);
      data[o + 2] = 120;
    }
  }
  const hole = (x, y) => x >= 12 && x < 28 && y >= 9 && y < 23;
  const damaged = data.slice();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (hole(x, y)) { const o = (y * w + x) * 3; damaged[o] = 0; damaged[o + 1] = 255; damaged[o + 2] = 0; }
    }
  }
  const healed = inpaintMask({ w, h, channels: 3, data: damaged }, hole, { passes: 28 });
  let unmaskedChanged = 0, maxErr = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      if (!hole(x, y)) {
        if (healed.data[o] !== damaged[o] || healed.data[o + 1] !== damaged[o + 1] || healed.data[o + 2] !== damaged[o + 2]) unmaskedChanged++;
      } else {
        for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(healed.data[o + c] - data[o + c]));
      }
    }
  }
  assert.equal(unmaskedChanged, 0, 'unmasked pixels stay bit-identical');
  assert.ok(maxErr <= 6, `inpainted 16x14 hole converges to smooth harmonic ramp (maxErr=${maxErr})`);
  const byteMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (hole(x, y)) byteMask[y * w + x] = 1;
  assert.deepEqual(inpaintMask({ w, h, channels: 3, data: damaged }, { w, h, data: byteMask }, { passes: 28 }).data, healed.data);
  assert.throws(() => inpaintMask({ w, h, channels: 3, data: damaged }, new Uint8Array(5)), /RangeError: inpaintMask: mask length must be/);
  assert.throws(() => inpaintMask({ w, h, channels: 3, data: damaged }, hole, { passes: 0 }), /RangeError: inpaintMask: passes/);
});

test('tools/image.js CLI refuses single-hyphen unknown options, empty values and duplicate flags, and supports --help --json', async (t) => {
  const { parseArgs, main, USAGE } = require('../tools/image.js');
  const given = ['a.png', '--source', 's', '--rights', 'r'];
  for (const [args, pattern] of [
    [[...given, '-x'], /image: unknown option -x/],
    [['-p', '--source', 's', '--rights', 'r'], /image: unknown option -p/],
    [[...given, '-'], /image: unknown option -/],
    [['a.png', '--source', '', '--rights', 'r'], /image: --source needs a value/],
    [[...given, '--out', 'a.image.js', '--out', 'b.image.js'], /image: give --out only once/],
    [[...given, '--source', 'other'], /image: give --source only once/],
    [[...given, '--rights', 'other'], /image: give --rights only once/],
    [[...given, '--width', '10', '--width', '20'], /image: give --width only once/],
    [[...given, '--channels', '1', '--channels', '3'], /image: give --channels only once/],
    [[...given, '--edge', 'a', '--edge', 'b'], /image: give --edge only once/],
    [[...given, '--timeout-ms', '100', '--timeout-ms', '200'], /image: give --timeout-ms only once/],
  ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));

  const out = [];
  t.mock.method(console, 'log', (line) => out.push(String(line)));
  try { await main(['--help', '--json']); } finally { t.mock.restoreAll(); }
  assert.deepEqual(JSON.parse(out[0]), { ok: true, tool: 'image', usage: USAGE });
});
