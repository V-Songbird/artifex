// mixSpectral: a Kubelka-Munk mix across the spectrum, and the tables it reads.
// kelvin and kelvinLinear: a white balance that reads one of them.

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { mix, mixOklch, mixPigment, mixSpectral, kelvin, kelvinLinear, oklch, luma } = require('../core/colour.js');
const { derive, source } = require('./fixtures/spectral-tables.js');

const deg = (c) => ((oklch(c)[2] * 180) / Math.PI + 360) % 360;

test('the tables in core/colour.js are the ones the published methods derive', () => {
  const d = derive();
  // The Gaussian observer under the tabulated D65 lands on the D65 white point.
  for (const [got, want] of [[d.white[0], 0.9505], [d.white[1], 1], [d.white[2], 1.089]]) {
    assert.ok(Math.abs(got - want) < 1e-3, `white ${d.white.map((v) => v.toFixed(4))}`);
  }
  for (const s of d.sums) assert.ok(Math.abs(s - 1) < 1e-3, `a row sums to ${s} before scaling`);
  const text = fs.readFileSync(path.join(__dirname, '../core/colour.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const table of source(d)) {
    assert.ok(text.includes(table), `core/colour.js no longer holds ${table.slice(0, 20)}...; run node tests/fixtures/spectral-tables.js`);
  }
});

test('each primary curve stays in [0,1], the three sum to 1, and each comes back as its primary', () => {
  const { observer, primaries } = derive();
  for (let i = 0; i < 36; i++) {
    for (const p of primaries) assert.ok(p[i] >= 0 && p[i] <= 1 + 1e-9, `sample ${i}: ${p[i]}`);
    assert.ok(Math.abs(primaries[0][i] + primaries[1][i] + primaries[2][i] - 1) < 1e-9, `sample ${i} sums to 1`);
  }
  for (let p = 0; p < 3; p++) {
    for (let c = 0; c < 3; c++) {
      const back = observer[c].reduce((s, v, i) => s + v * primaries[p][i], 0);
      assert.ok(Math.abs(back - (p === c ? 1 : 0)) < 1e-9, `primary ${p}, channel ${c}: ${back}`);
    }
  }
});

test('MIXSPECTRAL MIXES AS PAINT ACROSS THE SPECTRUM: blue and yellow make a clear green', () => {
  assert.equal(mixSpectral('#002185', '#fcd200', 0.5), '#5c9440');
  assert.equal(mixSpectral('#f2c200', '#1f4fb8', 0.5), '#66983a');
  for (const [a, b] of [['#002185', '#fcd200'], ['#f2c200', '#1f4fb8'], ['#e9c46a', '#3d5a80']]) {
    const s = mixSpectral(a, b, 0.5);
    assert.ok(deg(s) > 120 && deg(s) < 150, `${a}..${b}: ${s} is green, hue ${deg(s).toFixed(0)}`);
    assert.ok(oklch(s)[1] > oklch(mixPigment(a, b, 0.5))[1], `${a}..${b}: ${s} keeps more chroma than mixPigment`);
    assert.ok(oklch(s)[0] > oklch(mixPigment(a, b, 0.5))[0], `${a}..${b}: ${s} is lighter than mixPigment`);
  }
  // Pure primaries still meet in a green, where a per-channel mix has only its floor left.
  assert.equal(mixSpectral('#ffff00', '#0000ff', 0.5), '#41795b');
  assert.equal(mixSpectral('#d8262e', '#1f4fb8', 0.5), '#593445', 'red and blue: a dull maroon');
});

test('a colour let down with white keeps its chroma, and black to white is a mid grey', () => {
  assert.equal(mixSpectral('#e02020', '#ffffff', 0.5), '#fe5f68');
  assert.ok(oklch(mixSpectral('#e02020', '#ffffff', 0.5))[1] > 3 * oklch(mix('#e02020', '#ffffff', 0.5))[1]);
  assert.equal(mixSpectral('#000000', '#ffffff', 0.5), '#707070');
  let last = -1;
  for (let i = 0; i <= 50; i++) {
    const grey = mixSpectral('#000000', '#ffffff', i / 50);
    assert.ok(oklch(grey)[1] < 1e-3, `${grey} is grey`);
    assert.ok(luma(grey) >= last, `step ${i} does not darken`);
    last = luma(grey);
  }
});

test('mixSpectral ends are exact, it clamps, a colour mixed with itself is itself, and alpha is mixed', () => {
  for (const [a, b] of [['#123456', '#abcdef'], ['#ffff00', '#0000ff'], ['#000000', '#ffffff']]) {
    assert.equal(mixSpectral(a, b, 0), a);
    assert.equal(mixSpectral(a, b, 1), b);
    assert.equal(mixSpectral(a, b, -3), a, 'and it clamps');
    assert.equal(mixSpectral(a, b, 4), b);
  }
  let off = 0;
  for (let i = 0; i < 1 << 24; i += 4099) {
    const c = `#${i.toString(16).padStart(6, '0')}`;
    if (mixSpectral(c, c, 0.37) !== c) off++;
  }
  assert.equal(off, 0, 'colours that did not come back from a mix with themselves');
  assert.equal(mixSpectral('#12345680', '#12345680', 0.37), '#12345680');
  assert.equal(mixSpectral('#ff000080', '#0000ff', 0.5).slice(7), 'c0', 'alpha mixes as mix does');
});

test('where mixSpectral leaves sRGB, chroma gives way, never the hue', () => {
  // A saturated red in white reflects more red than sRGB can show at that lightness.
  const tint = mixSpectral('#ff0000', '#ffffff', 0.5);
  assert.equal(tint, '#ff505b');
  assert.ok(Math.abs(deg(tint) - deg('#ff0000')) < 12, `hue ${deg(tint).toFixed(1)} against ${deg('#ff0000').toFixed(1)}`);
  assert.notEqual(tint, mixOklch('#ff0000', '#ffffff', 0.5));
});

const weigh = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test('kelvin keeps the luminance of every colour, warms it below 6500 K and cools it above', () => {
  const steps = [0, 0.0005, 0.01, 0.1, 0.35, 0.7, 0.97, 1];
  const grid = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => [r, g, b])));
  for (const tempK of [2000, 3000, 9000, 25000]) {
    for (const mix of [0.35, 1]) {
      const balance = kelvinLinear(tempK, mix);
      let moved = 0, left = 0;
      for (const c of grid) {
        const out = balance(...c);
        if (Math.abs(weigh(out) - weigh(c)) > 1e-9) moved++;
        if (out.some((v) => !(v >= -1e-9 && v <= 1 + 1e-9))) left++;
      }
      assert.deepEqual([moved, left], [0, 0], `${tempK} K, mix ${mix}: colours whose luminance moved, and colours outside sRGB`);
    }
  }
  const warm = kelvinLinear(3000)(0.2, 0.2, 0.2), cool = kelvinLinear(12000)(0.2, 0.2, 0.2), half = kelvinLinear(3000, 0.5)(0.2, 0.2, 0.2);
  assert.ok(warm[0] > warm[1] && warm[1] > warm[2], `3000 K: ${warm}`);
  assert.ok(cool[2] > cool[1] && cool[1] > cool[0], `12000 K: ${cool}`);
  assert.ok(Math.abs(half[0] - (0.2 + warm[0]) / 2) < 1e-12 && half[0] > 0.2, `half way is half way in linear light: ${half}`);
  const same = (fn, c) => fn(...c).every((v, q) => Math.abs(v - c[q]) < 1e-12);
  for (const c of grid) assert.ok(same(kelvinLinear(6500), c) && same(kelvinLinear(3000, 0), c), `6500 K or mix 0 moved ${c}`);
  for (const c of [[0, 0, 0], [1, 1, 1], [1, 0, 0], [0, 1, 0], [0, 0, 1]]) assert.ok(same(kelvinLinear(3000), c), `3000 K moved ${c}`);
  const out = [9, 9, 9];
  assert.equal(kelvinLinear(3000)(0.2, 0.2, 0.2, out), out);
  assert.deepEqual(out, warm);

  assert.equal(kelvin(6500)('#3d5a80'), '#3d5a80');
  assert.equal(kelvin(3000)('#80808040').slice(7), '40', 'alpha is kept');
  const lit = kelvin(3000)('#808080');
  assert.match(lit, /^#[0-9a-f]{6}$/);
  assert.ok(Math.abs(luma(lit) - luma('#808080')) < 0.003 && lit !== '#808080', lit);
});

test('where kelvin leaves sRGB it never turns red against blue the wrong way, and a light colour keeps its own', () => {
  // The grey limit 1476 shipped added blue to warm light colours: #ffff00 at 2700 K became #fff5ed.
  const steps = Array.from({ length: 20 }, (_, i) => i / 19);
  const grid = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => [r, g, b])));
  for (const tempK of [2000, 2700, 3200, 5000, 9000]) {
    for (const mix of [0.4, 1]) {
      const balance = kelvinLinear(tempK, mix);
      let wrong = 0;
      for (const c of grid) {
        const out = balance(...c), cross = out[0] * c[2] - out[2] * c[0];
        if (tempK < 6500 ? cross < -1e-12 : cross > 1e-12) wrong++;
      }
      assert.equal(wrong, 0, `${tempK} K, mix ${mix}: of ${grid.length} colours, those whose red over blue moved against the light`);
    }
  }
  const at = (tempK, mix, colours) => colours.map((c) => kelvin(tempK, mix)(c));
  assert.deepEqual(at(2700, 1, ['#ffff00', '#ffe0b0']), ['#ffff00', '#ffe0b0'], 'warm light colours with red at full, at 2700 K');
  assert.deepEqual(at(4200, 0.4, ['#ffe0b0']), ['#ffe0b0']);
  assert.deepEqual(at(9000, 1, ['#b0e0ff', '#00ffff']), ['#b0e0ff', '#00ffff'], 'cool light colours with blue at full, at 9000 K');
  // A channel the balance raises that is already full holds the colour where it is, even an opposite one.
  assert.deepEqual(at(2700, 1, ['#00ffff']), ['#00ffff']);
  // Below full, the colour moves along the line toward its balance until that channel is full.
  assert.deepEqual(at(2700, 1, ['#f5d8a0']), ['#ffd598']);
  assert.deepEqual(at(9000, 1, ['#a0d8f5']), ['#9cd8ff']);
});

test('kelvin follows the Planckian locus, and refuses a temperature or a mix out of range by name', () => {
  // Published chromaticities: CIE standard illuminant A, 2856 K (CIE 15), and the
  // 6500 K point of the Planckian locus, through the XYZ to linear sRGB matrix of
  // IEC 61966-2-1. Their ratio, channel by channel, is what a grey should take.
  const light = (x, y) => [[3.2404542, -1.5371385, -0.4985314], [-0.969266, 1.8760108, 0.041556], [0.0556434, -0.2040259, 1.0572252]]
    .map((row) => (row[0] * x + row[1] * y + row[2] * (1 - x - y)) / y);
  const a = light(0.44757, 0.40745), neutral = light(0.3135, 0.3236);
  const want = a.map((v, q) => v / neutral[q]);
  const got = kelvinLinear(2856)(0.1, 0.1, 0.1);
  for (const q of [0, 2]) {
    const [have, should] = [got[q] / got[1], want[q] / want[1]];
    assert.ok(Math.abs(have / should - 1) < 0.05, `channel ${q} over green is ${have.toFixed(4)}, published ${should.toFixed(4)}`);
  }
  for (const fn of [kelvin, kelvinLinear]) {
    for (const bad of [1999, 25001, NaN, '3000', undefined]) {
      assert.throws(() => fn(bad), { name: 'RangeError', message: `kelvin: tempK must be a number of kelvins from 2000 to 25000, got ${bad}` });
    }
    for (const bad of [-0.1, 1.1, NaN, '1', null]) {
      assert.throws(() => fn(3000, bad), { name: 'RangeError', message: `kelvin: mix must be a number in [0, 1], got ${bad}` });
    }
    for (const end of [2000, 25000]) assert.equal(typeof fn(end), 'function');
  }
});
