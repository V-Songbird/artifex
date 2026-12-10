'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { castShadow } = require('../core/cast-shadow.js');

/** A drawing surface that keeps its path points, its fills and a save/restore stack. */
function recorder(globalAlpha = 1) {
  const stack = [];
  const g = {
    globalAlpha, fillStyle: '#000000', points: [], fills: [],
    save() { stack.push([this.globalAlpha, this.fillStyle]); },
    restore() { [this.globalAlpha, this.fillStyle] = stack.pop(); },
    beginPath() { this.points = []; },
    moveTo(x, y) { this.points.push([x, y]); },
    lineTo(x, y) { this.points.push([x, y]); },
    closePath() {},
    fill() { this.fills.push({ alpha: this.globalAlpha, colour: this.fillStyle, points: this.points.length }); },
  };
  return g;
}

const flat = () => 100;
const bar = [[10, 50], [30, 50]];
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('a flat surface takes a band under the outline offset by the light', () => {
  const g = recorder();
  const { from, to, distance } = castShadow(g, flat, bar, { light: [1, 1] });
  assert.ok(near(from, 60) && near(to, 80), `landed at ${from}..${to}`);
  assert.ok(near(distance, 50 * Math.SQRT2), `distance ${distance}`);
  assert.strictEqual(g.fills.length, 1);
  const off = g.points.filter(([x, y]) => x < from - 1e-9 || x > to + 1e-9 || Math.abs(y - 100) > 8 * 2);
  assert.strictEqual(off.length, 0, 'every band point lies on the surface span within the spread');
  assert.ok(g.points.some(([, y]) => y < 100) && g.points.some(([, y]) => y > 100), 'the band straddles the surface');
});

test('only the light direction counts, not its length', () => {
  const a = castShadow(recorder(), flat, bar, { light: [0, 1] });
  const b = castShadow(recorder(), flat, bar, { light: [0, 7] });
  assert.ok(near(a.from, b.from) && near(a.to, b.to) && near(a.distance, b.distance));
  assert.ok(near(a.from, 10) && near(a.to, 30) && near(a.distance, 50));
});

test('a rise between the occluder and the ground catches the shadow first', () => {
  const rise = (x) => (x < 45 ? 100 : 70);
  const flatShadow = castShadow(recorder(), flat, bar, { light: [1, 1] });
  const caught = castShadow(recorder(), rise, bar, { light: [1, 1] });
  assert.ok(near(caught.from, 45, 1e-4) && near(caught.to, 50, 1e-4), `landed at ${caught.from}..${caught.to}`);
  assert.ok(caught.to < flatShadow.from && caught.distance < flatShadow.distance);
});

test('a light that does not travel downward is refused by name', () => {
  for (const light of [[1, 0], [0, -1], [1, -0.5]]) {
    assert.throws(() => castShadow(recorder(), flat, bar, { light }), /^RangeError: castShadow: light must travel downward/);
  }
  assert.throws(() => castShadow(recorder(), flat, bar, { light: [NaN, 1] }), /castShadow: light must be a finite/);
});

test('the shadow fades with distance and is gone at reach', () => {
  const g = recorder(0.5);
  const { distance } = castShadow(g, flat, bar, { reach: 100, alpha: 0.4, colour: '#123456' });
  assert.ok(near(g.fills[0].alpha, 0.5 * 0.4 * (1 - distance / 100)), `alpha ${g.fills[0].alpha}`);
  assert.strictEqual(g.fills[0].colour, '#123456');
  assert.strictEqual(g.globalAlpha, 0.5, 'the caller alpha comes back');
  assert.strictEqual(g.fillStyle, '#000000');

  const atReach = recorder();
  const edge = castShadow(atReach, flat, bar, { reach: 50 });
  assert.ok(near(edge.distance, 50) && atReach.fills.length === 0);

  const far = recorder();
  assert.deepStrictEqual(castShadow(far, flat, bar, { reach: 40 }), { from: null, to: null, distance: null });
  assert.strictEqual(far.fills.length, 0);
});

test('points that do not meet the surface within reach are left out', () => {
  const { from, to, distance } = castShadow(recorder(), flat, [[10, 50], [20, 50], [30, -500]], { reach: 100 });
  assert.ok(near(from, 10) && near(to, 20) && near(distance, 50));
});

test('an outline already on the surface casts at no distance, and a point shadow casts nothing', () => {
  const g = recorder();
  const { distance } = castShadow(g, flat, [[0, 100], [10, 120]]);
  assert.strictEqual(distance, 0);
  assert.strictEqual(g.fills.length, 1);
  assert.deepStrictEqual(castShadow(recorder(), flat, [[5, 50], [5, 20]]), { from: null, to: null, distance: null });
});

test('bad arguments are refused by name', () => {
  const cases = [
    [() => castShadow(recorder(), 100, bar), /castShadow: surface must be a function/],
    [() => castShadow(recorder(), flat, []), /castShadow: outline must be a non-empty list/],
    [() => castShadow(recorder(), flat, [[0, NaN]]), /castShadow: expected a finite \[x, y\] point/],
    [() => castShadow(recorder(), () => NaN, bar), /castShadow: surface\(x\) must return a finite y/],
    [() => castShadow(recorder(), flat, bar, { step: 0 }), /castShadow: step must be a finite number above 0/],
    [() => castShadow(recorder(), flat, bar, { reach: 0 }), /castShadow: reach must be a finite number above 0/],
    [() => castShadow(recorder(), flat, bar, { depth: -1 }), /castShadow: depth must be a finite number of at least 0/],
    [() => castShadow(recorder(), flat, bar, { alpha: Infinity }), /castShadow: alpha must be a finite number/],
    [() => castShadow(recorder(), flat, bar, { reach: 1e7, step: 1 }), /castShadow: reach \/ step must be at most 1000000/],
  ];
  for (const [call, message] of cases) assert.throws(call, message);
});
