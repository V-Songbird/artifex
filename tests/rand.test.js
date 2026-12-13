'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { rng, noise2, gradient2, periodic2, fbm, turbulence, worley2, blueTile, blue2 } = require('../core/rand.js');

function grab(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected a throw, and none happened');
}

/** Pearson correlation of two sampled series. */
function corr(n, f, g) {
  let sa = 0;
  let sb = 0;
  let sab = 0;
  let sa2 = 0;
  let sb2 = 0;
  for (let i = 0; i < n; i++) {
    const a = f(i);
    const b = g(i);
    sa += a; sb += b; sab += a * b; sa2 += a * a; sb2 += b * b;
  }
  return (n * sab - sa * sb) / Math.sqrt((n * sa2 - sa * sa) * (n * sb2 - sb * sb));
}

test('the same seed and address always give the same value', () => {
  assert.equal(rng(7)('stroke', 'length', 12), rng(7)('stroke', 'length', 12));
  assert.notEqual(rng(7)('stroke', 'length', 12), rng(8)('stroke', 'length', 12));
});

// Literal values, so a change to the hash, the memo or any noise is caught:
// every other test here compares one call with another and would still pass.
test('the actual numbers are pinned', () => {
  const R = rng(7);
  assert.equal(R('stroke', 'length', 12), 0.9878954093437642);
  assert.equal(R('stroke', 'length', 0), 0.9400105697568506);
  assert.equal(R('a', 'b', -3), 0.3481779829598963);
  assert.equal(rng(0)('x', 'y'), 0.7387710039038211);
  assert.equal(rng(0xffffffff)('x', 'y', 1), 0.6763514997437596);
  assert.equal(noise2(R, 1.3, 2.7), 0.3378260531832426);
  assert.equal(gradient2(R, 1.3, 2.7), 0.336686431724646);
  assert.equal(periodic2(R, 1.3, 2.7, 4, 4), 0.336686431724646);
  assert.equal(fbm(R, 1.3, 2.7), 0.5332642115894137);
  assert.equal(turbulence(R, 1.3, 2.7), 0.09568797192707593);
  assert.deepEqual(worley2(R, 1.3, 2.7), { f1: 0.7244039082343271, f2: 0.7327817174204247, id: 65538 });
});

test('ONE SOURCE, ASKED TWICE, ANSWERS THE SAME', () => {
  // The test above builds a fresh source each time, so it cannot see a source
  // that remembers an answer and then hands back a different one. A source
  // carries a memo of the (entity, property) hash, and a memo is the classic
  // place for an optimisation to quietly become a change -- so the property it
  // must have is stated here rather than assumed from the fact that the numbers
  // looked right once.
  const R = rng(7);
  assert.equal(R('stroke', 'length', 12), R('stroke', 'length', 12));

  // And asking for OTHER things in between must not disturb it: a memo keyed on
  // the index, or one that overwrites its own entry, survives the two lines
  // above and dies here.
  const first = R('a', 'b');
  R('a', 'c');
  R('z', 'b');
  R('a', 'b', 5);
  assert.equal(R('a', 'b'), first, 'an address changed value after other addresses were read');

  // AND THE ORDER OF THE ASKING CANNOT MATTER, which is the deeper form of the
  // same rule and the one a memo is most likely to break. Two sources on the
  // same seed, asked for the same address after different histories, must agree
  // -- otherwise editing a piece so that one mark is drawn before another
  // changes the picture, which is the exact failure a sequential generator has
  // and the whole reason this source is addressed.
  const A = rng(7);
  const B = rng(7);
  const straight = A('form', 'twist', 0);
  B('form', 'twist', 9);
  B('form', 'other', 3);
  assert.equal(B('form', 'twist', 0), straight,
    'an address answered differently because something else was asked first');
});

test('zero is a seed', () => {
  const a = rng(0)('x', 'y');
  assert.ok(Number.isFinite(a) && a >= 0 && a < 1);
  assert.notEqual(a, rng(1)('x', 'y'));
});

test('a seed outside [0, 2^32-1] is refused by name', () => {
  for (const bad of [-1, 1.5, NaN, 2 ** 32, '3']) {
    assert.match(grab(() => rng(bad)).message, /seed must be an integer in \[0, 2\^32-1\]/);
  }
});

test('an address that is not (string, string, integer) is refused by name', () => {
  const R = rng(1);
  assert.match(grab(() => R(1, 'a')).message, /entity and property must be strings, got R\(1, "a"\); .* such as R\('mark', 'x', i\)$/);
  assert.match(grab(() => R('a', 2)).message, /entity and property must be strings, got R\("a", 2\)/);
  assert.match(grab(() => R(Symbol('s'), Object.create(null))).message, /got R\(Symbol\(s\), object\)/);
  assert.match(grab(() => R('a', 'b', 1.5)).message, /index must be an integer, got 1\.5; .*Math\.floor.*noise2\(R, x, y\) or fbm\(R, x, y\)$/);
  // A value whose text would pass for another kind is shown by its kind.
  assert.match(grab(() => R('a', 'b', 1n)).message, /index must be an integer, got 1n;/);
  assert.match(grab(() => R([1, 2], 'b')).message, /got R\(an array, "b"\);/);
});

test('the two halves of an address do not run together', () => {
  // Without a separator R('ab','c') and R('a','bc') are the same address, and
  // two unrelated quantities in a piece move together for no findable reason.
  const R = rng(3);
  assert.notEqual(R('ab', 'c'), R('a', 'bc'));
  assert.notEqual(R('stroke', 'width'), R('strokewid', 'th'));
});

test('ADDRESSED, NOT SEQUENTIAL: asking for one value does not move another', () => {
  // The property the whole design rests on. On a stream, drawing 0..4 first
  // changes what 5 returns, so inserting an element repaints the picture.
  const a = rng(5)('mark', 'angle', 5);
  const R = rng(5);
  for (let i = 0; i < 5; i++) R('mark', 'angle', i);
  R('something', 'else', 99);
  assert.equal(R('mark', 'angle', 5), a);
});

test('values are spread over [0, 1)', () => {
  const R = rng(9);
  const N = 50000;
  const bins = new Array(10).fill(0);
  let lo = 1;
  let hi = 0;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const v = R('u', 'v', i);
    assert.ok(v >= 0 && v < 1, `out of range: ${v}`);
    bins[Math.floor(v * 10)]++;
    sum += v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  for (const [i, b] of bins.entries()) {
    const pct = (b / N) * 100;
    assert.ok(pct > 9 && pct < 11, `decile ${i} holds ${pct.toFixed(2)}%`);
  }
  assert.ok(Math.abs(sum / N - 0.5) < 0.01, `mean ${(sum / N).toFixed(4)}`);
  // Paired with the spread: a generator that returned 0.5 forever would pass a
  // mean test. The ends have to be reached too.
  assert.ok(lo < 0.001 && hi > 0.999, `range ${lo} .. ${hi}`);
});

test('near addresses do not give near values', () => {
  // Without the finaliser, consecutive indices walk slowly and every "random"
  // sequence in a piece becomes a ramp. Measured as a CORRELATION rather than
  // as a count under a tolerance: the fault's own structure decides the check.
  // A dropped finaliser leaves neighbouring indices strongly correlated; an
  // intact one leaves them at zero, and there is nothing to tune in between.
  const R = rng(4);
  const r = corr(2000, (i) => R('a', 'b', i), (i) => R('a', 'b', i + 1));
  assert.ok(Math.abs(r) < 0.1, `consecutive indices correlate at r = ${r.toFixed(4)}`);
});

test('noise2 is smooth, and in range', () => {
  const R = rng(2);
  for (let i = 0; i < 400; i++) {
    const x = i * 0.37;
    const y = i * 0.11;
    const a = noise2(R, x, y);
    assert.ok(a >= 0 && a < 1, `out of range: ${a}`);
    assert.ok(Math.abs(noise2(R, x + 0.002, y) - a) < 0.02, 'a small step gives a small change');
  }
});

test('noise2 actually varies, so a flat field cannot pass', () => {
  const R = rng(2);
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < 600; i++) {
    const v = noise2(R, i * 0.31, i * 0.79);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  assert.ok(hi - lo > 0.5, `range was only ${(hi - lo).toFixed(3)}`);
});

test('two named fields are independent at the same point', () => {
  // Otherwise every irregularity in a piece has one cause, and the piece reads
  // as one algorithm however many places it is sampled.
  //
  // The check is a correlation, not a tolerance, because the failure has a
  // shape: if the name were ignored the two fields would be the SAME field, so
  // r would be exactly 1. Measured: named fields sit at r = -0.02, and the same
  // name at r = 1.0000. There is no tuning between those two numbers.
  const R = rng(6);
  const r = corr(2000, (i) => noise2(R, i * 0.53, i * 0.29, 'flow'),
    (i) => noise2(R, i * 0.53, i * 0.29, 'grain'));
  assert.ok(Math.abs(r) < 0.1, `two named fields correlate at r = ${r.toFixed(4)}`);
  assert.equal(corr(400, (i) => noise2(R, i * 0.53, i * 0.29, 'flow'),
    (i) => noise2(R, i * 0.53, i * 0.29, 'flow')).toFixed(3), '1.000', 'and the same name is the same field');
});

test('fbm stays in range and is a pure function of its arguments', () => {
  const R = rng(8);
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < 2000; i++) {
    const v = fbm(R, i * 0.013, i * 0.029, 4);
    assert.ok(v >= 0 && v < 1, `out of range: ${v}`);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  assert.ok(hi - lo > 0.4, `range was only ${(hi - lo).toFixed(3)}`);
  assert.equal(fbm(R, 1.5, 2.5, 4), fbm(rng(8), 1.5, 2.5, 4));
});

test('fbm octaves are separate fields, not one field read at two scales', () => {
  // Stated at the octaves themselves. Comparing 1 octave against 4 would NOT
  // test this: the base octave carries over half the sum, so those correlate at
  // about r = 0.86 in a perfectly correct fBm. The property is that octave o
  // and octave o+1 are different fields at the same point -- and if the octave
  // suffix were dropped from the field name they would be identical.
  const R = rng(10);
  const at = (o) => (i) => noise2(R, i * 0.41 * (1 << o), i * 0.17 * (1 << o), `f/${o}`);
  const same = (o) => (i) => noise2(R, i * 0.41, i * 0.17, `f/${o}`);
  const r = corr(2000, same(0), same(1));
  assert.ok(Math.abs(r) < 0.1, `octave 0 and octave 1 correlate at r = ${r.toFixed(4)}`);
  assert.ok(Math.abs(corr(2000, at(0), at(2))) < 0.2, 'and so do octaves two apart');

  // And fbm must actually USE those separate names. One octave of fbm is the
  // field NAMED FOR THAT OCTAVE, never the bare field -- if the suffix were
  // dropped, every octave would be one field read at four scales.
  assert.equal(fbm(R, 1.3, 2.7, 1, 'a'), noise2(R, 1.3, 2.7, 'a/0'));
  assert.notEqual(fbm(R, 1.3, 2.7, 1, 'a'), noise2(R, 1.3, 2.7, 'a'));

  // TWO octaves, because ONE CANNOT SEE THE SECOND NAME AT ALL. This test used
  // to stop at the line above, and a mutation that names every octave `a/0`
  // walked straight through it: octave zero was still right, and octave zero was
  // all the test ever looked at. The fix is not a wider tolerance, it is the
  // octave the fault lives in. Amplitude halves and the frequency ratio is the
  // module's LACUNARITY, written here as the literal 2.17 rather than imported
  // from core/rand.js: a test that reads the constant it is checking cannot
  // notice that constant moving. The octave names and the octave scales stand
  // or fall together.
  const two = fbm(R, 1.3, 2.7, 2, 'a');
  const byHand = (noise2(R, 1.3, 2.7, 'a/0') + 0.5 * noise2(R, 1.3 * 2.17, 2.7 * 2.17, 'a/1')) / 1.5;
  assert.ok(Math.abs(two - byHand) < 1e-12,
    `two octaves gave ${two}, and the two named fields give ${byHand}`);
});

// The median |d/dx| of `f` measured ON integer x, and again a third of the way
// between two of them. Shared by the two lattice tests below, which ask the
// same question of fbm and of gradient2.
//
// The comparison point is x + 0.37 rather than x + 0.5 deliberately: while the
// octaves doubled, every octave after the first put a lattice line on the
// half-integers too, so x + 0.5 was a weaker version of the same special place
// and would have hidden the fault it is here to find. No octave lands on 0.37
// at either ratio.
function latticeSlopes(f, seed) {
  const R = rng(seed);
  const h = 1e-5;
  const d = (x, y) => (f(R, x + h, y) - f(R, x - h, y)) / (2 * h);
  const med = (xs) => { const v = xs.slice().sort((a, b) => a - b); return v[v.length >> 1]; };
  const on = [];
  const off = [];
  for (let i = 0; i < 2000; i++) {
    const y = i * 0.0137 + 0.31;   // a generic row, so this is the x-derivative
    const x = i % 100;
    on.push(Math.abs(d(x, y)));
    off.push(Math.abs(d(x + 0.37, y)));
  }
  return { on: med(on), off: med(off), ratio: med(on) / med(off) };
}

test('fbm has no dead lines: its gradient on the integer lattice is not near zero', () => {
  // With an exact doubling, every octave's lattice lines land on the same
  // integers -- and `noise2` is value noise, whose derivative across its own
  // lattice lines is zero. Four octaves agreeing about where to be flat leave
  // a grid of lines on which the whole field's gradient vanishes. A piece that
  // reads the field's VALUE cannot see this at all; anything that
  // differentiates it -- curl, gradient hatching, a field layer -- sits on it.
  //
  // This compares two measured medians rather than either against a constant.
  // What has to be true is that an integer line is not a special place, and the
  // only honest way to say that is against everywhere else. Measured on this
  // machine: 7.9e-4 of elsewhere while the octaves doubled (1.8e-4 against
  // 2.3e-1), 0.83 once they stopped (2.8e-1 against 3.3e-1). Three orders of
  // magnitude apart, with nothing in between to tune the threshold against.
  const m = latticeSlopes((R, x, y) => fbm(R, x, y, 4), 11);
  assert.ok(m.ratio > 0.25,
    `fbm's gradient on integer lines is ${m.ratio.toExponential(2)} of elsewhere `
    + `(${m.on.toExponential(2)} against ${m.off.toExponential(2)})`);
});

test('gradient2 has no dead lattice lines, which is the whole reason it exists', () => {
  // `noise2` puts the random VALUE at the lattice point, so both sides of a
  // lattice line arrive flat and the derivative there is zero. No fade repairs
  // that; the flatness is the construction. `gradient2` puts a DIRECTION at the
  // lattice point instead and lets the offset act on it, so the field is moving
  // as it crosses. Measured here: noise2 3.8e-5 against 3.6e-1 (ratio 1.1e-4),
  // gradient2 3.3e-1 against 2.0e-1 (ratio 1.66 -- steeper on the line, which is
  // what a gradient sitting at the lattice point should give).
  //
  // noise2 is measured too, and asserted to STILL be flat. That is not a defect
  // being pinned: it is what value noise is, it is why this second function
  // exists, and if it ever stopped being true the reason for gradient2 would
  // have changed without anyone noticing.
  const g = latticeSlopes((R, x, y) => gradient2(R, x, y), 13);
  assert.ok(g.ratio > 0.25,
    `gradient2's slope on lattice lines is ${g.ratio.toExponential(2)} of elsewhere `
    + `(${g.on.toExponential(2)} against ${g.off.toExponential(2)})`);

  const v = latticeSlopes((R, x, y) => noise2(R, x, y), 13);
  assert.ok(v.ratio < 0.01,
    `value noise was expected to stay flat on its lattice lines, and gave ${v.ratio.toExponential(2)}`);
});

test('gradient2 stays in range, varies, and is a pure function of its arguments', () => {
  const R = rng(14);
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < 3000; i++) {
    const v = gradient2(R, i * 0.017, i * 0.041);
    assert.ok(v >= 0 && v < 1, `out of range: ${v}`);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  assert.ok(hi - lo > 0.4, `range was only ${(hi - lo).toFixed(3)}`);
  assert.equal(gradient2(R, 1.5, 2.5), gradient2(rng(14), 1.5, 2.5));

  // And it is SMOOTH: a small step gives a small change. A gradient table read
  // with the wrong index, or a fade applied to the wrong axis, breaks here.
  for (let i = 0; i < 400; i++) {
    const x = i * 0.31;
    const y = i * 0.17;
    assert.ok(Math.abs(gradient2(R, x + 0.002, y) - gradient2(R, x, y)) < 0.02,
      `a small step changed the field by too much at (${x}, ${y})`);
  }
});

test("gradient2's curvature is continuous across a cell boundary, not stepped", () => {
  // The fade is Perlin's quintic rather than the smoothstep noise2 uses, and
  // the reason is exactly this: smoothstep's value and FIRST derivative agree
  // at both ends, but its second does not, so curvature jumps every time a
  // sample crosses into the next cell. A piece reading the field's value never
  // sees it; a curl, a ribbon width or anything else built on the second
  // derivative gets a visible grid of creases.
  //
  // Stated as a jump across a lattice line measured against the jump across an
  // ordinary point half a cell away, because the absolute size of a second
  // derivative means nothing on its own. Measured on this machine: quintic 0.34
  // against 0.22, a ratio of 1.5; smoothstep 1.62 against 0.09, a ratio of 19.
  // An order of magnitude apart, so 5 is a threshold with nothing near it.
  const R = rng(13);
  const h = 1e-3;
  const d2 = (x, y) => (gradient2(R, x + h, y) - 2 * gradient2(R, x, y) + gradient2(R, x - h, y)) / (h * h);
  const med = (xs) => { const v = xs.slice().sort((a, b) => a - b); return v[v.length >> 1]; };
  const across = [];
  const within = [];
  for (let i = 0; i < 600; i++) {
    const y = i * 0.0137 + 0.31;
    const x = (i % 50) + 3;
    across.push(Math.abs(d2(x + 0.02, y) - d2(x - 0.02, y)));
    within.push(Math.abs(d2(x + 0.52, y) - d2(x + 0.48, y)));
  }
  const ratio = med(across) / med(within);
  assert.ok(ratio < 5,
    `curvature jumps ${ratio.toFixed(1)}x harder across a cell boundary than inside one `
    + `(${med(across).toFixed(3)} against ${med(within).toFixed(3)})`);
});

test('two named fields of gradient2 are independent at the same point', () => {
  // The same property noise2 has, and for the same reason: every irregularity
  // in a piece must not have one cause. Checked separately because this address
  // carries more than noise2's -- a gradient index as well as a cell -- and a
  // lookup that dropped the NAME would fuse two fields into one while the range,
  // the smoothness and the lattice check all still passed.
  const R = rng(6);
  const r = corr(2000, (i) => gradient2(R, i * 0.53, i * 0.29, 'flow'),
    (i) => gradient2(R, i * 0.53, i * 0.29, 'grain'));
  assert.ok(Math.abs(r) < 0.1, `two named fields correlate at r = ${r.toFixed(4)}`);
  assert.equal(corr(400, (i) => gradient2(R, i * 0.53, i * 0.29, 'flow'),
    (i) => gradient2(R, i * 0.53, i * 0.29, 'flow')).toFixed(3), '1.000',
  'and the same name is the same field');
});

test('periodic2 repeats exactly over its periods, and is gradient2 inside one tile', () => {
  // The whole promise: a tile placed beside itself shows no seam. Stated at
  // x + px and y + py, over points that cross many tiles, including negative
  // ones, where a remainder taken without folding back would step.
  const R = rng(15);
  for (let i = 0; i < 2000; i++) {
    const x = i * 0.0731 - 70;
    const y = i * 0.0417 - 40;
    const v = periodic2(R, x, y, 5, 3);
    assert.ok(v >= 0 && v < 1, `out of range: ${v}`);
    assert.ok(Math.abs(periodic2(R, x + 5, y, 5, 3) - v) < 1e-12, `a seam across x at (${x}, ${y})`);
    assert.ok(Math.abs(periodic2(R, x, y + 3, 5, 3) - v) < 1e-12, `a seam across y at (${x}, ${y})`);
  }

  // And it is the SAME field as gradient2 wherever a cell does not straddle the
  // wrap, so it keeps gradient2's smoothness and has no character of its own.
  // Only the cells whose right or lower corner wraps differ -- and they must,
  // or the tile would not close.
  for (let i = 0; i < 400; i++) {
    const x = (i * 0.013) % 4;
    const y = (i * 0.029) % 2;
    assert.equal(periodic2(R, x, y, 5, 3), gradient2(R, x, y));
  }
  assert.notEqual(periodic2(R, 4.5, 1.5, 5, 3), gradient2(R, 4.5, 1.5));
});

test('periodic2 closes smoothly across its seam, not just in value', () => {
  // Equal values at x and x + px would still allow a crease at the tile's edge
  // if the last cell's far corner were not the first cell's near corner. A
  // small step across the seam must be a small change, as it is everywhere.
  const R = rng(16);
  for (let i = 0; i < 200; i++) {
    const t = i * 0.037;
    const across = Math.abs(periodic2(R, 7 + 1e-3, t, 7, 4) - periodic2(R, 7 - 1e-3, t, 7, 4));
    assert.ok(across < 0.01, `the field jumps ${across} across the x seam at y = ${t}`);
    const down = Math.abs(periodic2(R, t, 4 + 1e-3, 7, 4) - periodic2(R, t, 4 - 1e-3, 7, 4));
    assert.ok(down < 0.01, `the field jumps ${down} across the y seam at x = ${t}`);
  }
});

test('periodic2 refuses a period that is not a whole number of cells by name', () => {
  const R = rng(1);
  for (const bad of [0, -2, 2.5, NaN, 65537, '4']) {
    assert.match(grab(() => periodic2(R, 0.5, 0.5, bad, 4)).message,
      /periodic2: a period must be an integer in \[1, 65536\]/);
    assert.match(grab(() => periodic2(R, 0.5, 0.5, 4, bad)).message,
      /periodic2: a period must be an integer in \[1, 65536\]/);
  }
});

test('turbulence folds each octave of gradient2 about its middle', () => {
  const R = rng(17);
  let lo = 1;
  let hi = 0;
  for (let i = 0; i < 3000; i++) {
    const v = turbulence(R, i * 0.017, i * 0.041, 4);
    assert.ok(v >= 0 && v <= Math.SQRT1_2, `out of [0, sqrt(1/2)]: ${v}`);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  assert.ok(hi - lo > 0.3, `range was only ${(hi - lo).toFixed(3)}`);
  assert.equal(turbulence(R, 1.5, 2.5), turbulence(rng(17), 1.5, 2.5));

  // One octave is the fold of the field named for that octave, and two are
  // fbm's weights and frequency ratio, written out rather than imported for
  // the reason the fbm test gives.
  const g = (x, y, n) => Math.abs(2 * gradient2(R, x, y, n) - 1);
  assert.equal(turbulence(R, 1.3, 2.7, 1, 'a'), g(1.3, 2.7, 'a/0'));
  const byHand = (g(1.3, 2.7, 'a/0') + 0.5 * g(1.3 * 2.17, 2.7 * 2.17, 'a/1')) / 1.5;
  assert.ok(Math.abs(turbulence(R, 1.3, 2.7, 2, 'a') - byHand) < 1e-12);
});

test('worley2 finds the nearest and second-nearest points exactly', () => {
  // Checked against a search of the whole 7-by-7 block of cells, far wider
  // than any second-nearest point can be. The sample count is what it is
  // because a 3-by-3 search is wrong only about once in ten thousand samples;
  // this seed and count hold several of those.
  const R = rng(3);
  const at = (i, j) => ((i & 0xffff) << 16) | (j & 0xffff);
  let wrong = 0;
  for (let k = 0; k < 60000; k++) {
    const x = R('p', 'x', k) * 200 - 100;
    const y = R('p', 'y', k) * 200 - 100;
    const w = worley2(R, x, y, 'c');
    assert.ok(w.f1 >= 0 && w.f1 <= w.f2, `f1 ${w.f1} is not within [0, f2 = ${w.f2}]`);
    assert.ok(w.f1 < Math.SQRT2 && w.f2 < 1.81, `out of range: ${w.f1}, ${w.f2}`);
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const ds = [];
    for (let dj = -3; dj <= 3; dj++) {
      for (let di = -3; di <= 3; di++) {
        const c = at(xi + di, yi + dj);
        ds.push([Math.hypot(xi + di + R('c', 'point x', c) - x, yi + dj + R('c', 'point y', c) - y), c]);
      }
    }
    ds.sort((a, b) => a[0] - b[0]);
    if (Math.abs(ds[0][0] - w.f1) > 1e-12 || Math.abs(ds[1][0] - w.f2) > 1e-12 || ds[0][1] !== w.id) wrong++;
  }
  assert.equal(wrong, 0, `${wrong} of 60000 samples missed the nearest or second-nearest point`);
});

test('worley2 is a pure function of its arguments, and named fields are independent', () => {
  const R = rng(18);
  assert.deepEqual(worley2(R, 3.2, -7.9), worley2(rng(18), 3.2, -7.9));
  assert.notDeepEqual(worley2(R, 3.2, -7.9), worley2(rng(19), 3.2, -7.9));
  const r = corr(2000, (i) => worley2(R, i * 0.53, i * 0.29, 'flow').f1,
    (i) => worley2(R, i * 0.53, i * 0.29, 'grain').f1);
  assert.ok(Math.abs(r) < 0.1, `two named fields correlate at r = ${r.toFixed(4)}`);
});

test('blueTile is a 64x64 Void-and-Cluster permutation in (0, 1) with suppressed low frequencies and toroidal wrap', () => {
  const R = rng(7);
  const tile = blueTile(R, 'dither');
  assert.ok(tile instanceof Float32Array && tile.length === 4096);
  const ranks = new Set();
  let sum = 0;
  for (let i = 0; i < 4096; i++) {
    assert.ok(tile[i] > 0 && tile[i] < 1, `out of (0, 1): ${tile[i]}`);
    ranks.add(Math.round(tile[i] * 4096 - 0.5));
    sum += tile[i];
  }
  assert.equal(ranks.size, 4096, 'every rank 0..4095 appears once');
  assert.ok(Math.abs(sum / 4096 - 0.5) < 1e-6, `mean ${sum / 4096}`);

  // Returned tile is a copy, so mutating it never spoils the cached tile.
  const first0 = tile[0];
  tile[0] = 99;
  assert.equal(blueTile(R, 'dither')[0], first0);

  const again = blueTile(rng(7), 'dither');
  assert.equal(again.findIndex((v, i) => v !== blueTile(R, 'dither')[i]), -1, 'deterministic for (seed, name)');
  const otherSeed = blueTile(rng(8), 'dither');
  assert.notEqual(otherSeed.findIndex((v, i) => v !== again[i]), -1);
  const otherName = blueTile(R, 'other');
  assert.ok(Math.abs(corr(4096, (i) => again[i], (i) => otherName[i])) < 0.08, 'named tiles are independent');

  // Neighbours are anti-correlated both inside the tile and across the 63 -> 0 seam.
  const horiz = corr(4096, (i) => again[i], (i) => again[(i & ~63) | ((i + 1) & 63)]);
  const seamX = corr(64, (y) => again[y * 64 + 63], (y) => again[y * 64]);
  const seamY = corr(64, (x) => again[63 * 64 + x], (x) => again[x]);
  assert.ok(horiz < -0.15, `horizontal neighbour corr ${horiz.toFixed(4)}`);
  assert.ok(seamX < -0.1 && seamY < -0.1, `toroidal seam corr x=${seamX.toFixed(4)}, y=${seamY.toFixed(4)}`);

  // Low-frequency radial 2D DFT energy is suppressed far below high-frequency energy.
  const tmpRe = new Float64Array(4096), tmpIm = new Float64Array(4096);
  for (let y = 0; y < 64; y++) {
    for (let u = 0; u < 64; u++) {
      let sr = 0, si = 0;
      for (let x = 0; x < 64; x++) {
        const a = -2 * Math.PI * u * x / 64, v = again[y * 64 + x] - 0.5;
        sr += v * Math.cos(a); si += v * Math.sin(a);
      }
      tmpRe[y * 64 + u] = sr; tmpIm[y * 64 + u] = si;
    }
  }
  let low = 0, lowN = 0, high = 0, highN = 0;
  for (let u = 0; u < 64; u++) {
    for (let v = 0; v < 64; v++) {
      const fu = u <= 32 ? u : u - 64, fv = v <= 32 ? v : v - 64, f = Math.hypot(fu, fv);
      if (f === 0 || (f > 6 && f < 16)) continue;
      let sr = 0, si = 0;
      for (let y = 0; y < 64; y++) {
        const a = -2 * Math.PI * v * y / 64, c = Math.cos(a), s = Math.sin(a);
        sr += tmpRe[y * 64 + u] * c - tmpIm[y * 64 + u] * s;
        si += tmpRe[y * 64 + u] * s + tmpIm[y * 64 + u] * c;
      }
      const p = sr * sr + si * si;
      if (f <= 6) { low += p; lowN++; } else { high += p; highN++; }
    }
  }
  const ratio = (low / lowN) / (high / highN);
  assert.ok(ratio < 0.05, `low/high DFT power ratio ${ratio.toFixed(5)} exceeded 0.05`);
});

test('blue2 samples blueTile toroidally across negative and fractional coordinates and refuses bad inputs', () => {
  const R = rng(12);
  const tile = blueTile(R);
  for (const [x, y] of [[0, 0], [63.9, 12.2], [-1, -1], [-65.3, 130.7], [511, -256]]) {
    const ix = ((Math.floor(x) % 64) + 64) % 64, iy = ((Math.floor(y) % 64) + 64) % 64;
    assert.equal(blue2(R, x, y), tile[iy * 64 + ix], `at (${x}, ${y})`);
  }
  assert.match(grab(() => blueTile(null)).message, /blueTile: takes an addressed source R/);
  assert.match(grab(() => blueTile(R, 3)).message, /blueTile: name must be a string/);
  assert.match(grab(() => blue2(R, NaN, 0)).message, /blue2: x and y must be finite numbers/);
  assert.match(grab(() => blue2(R, 0, Infinity)).message, /blue2: x and y must be finite numbers/);
});

test('noise2, gradient2, fbm and turbulence refuse non-finite coordinates and out-of-range octave counts', () => {
  const R = rng(19);
  assert.match(grab(() => noise2(R, NaN, 0)).message, /noise2: coordinates must be finite/);
  assert.match(grab(() => noise2(R, 0, Infinity)).message, /noise2: coordinates must be finite/);
  assert.match(grab(() => gradient2(R, NaN, 0)).message, /gradient2: coordinates must be finite/);
  assert.match(grab(() => gradient2(R, 0, -Infinity)).message, /gradient2: coordinates must be finite/);
  assert.match(grab(() => fbm(R, 0, 0, 0)).message, /fbm: octaves must be an integer in \[1, 32\]/);
  assert.match(grab(() => fbm(R, 0, 0, 33)).message, /fbm: octaves must be an integer in \[1, 32\]/);
  assert.match(grab(() => turbulence(R, 0, 0, 0)).message, /turbulence: octaves must be an integer in \[1, 32\]/);
  assert.match(grab(() => turbulence(R, 0, 0, 1.5)).message, /turbulence: octaves must be an integer in \[1, 32\]/);
});
