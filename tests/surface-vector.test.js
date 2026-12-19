'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { VectorSurface, RASTER_ONLY, plotSVG } = require('../core/surface-vector.js');
const { renderVector } = require('../core/render.js');
const registered = require('../examples/index.js');
const { nullSurface } = require('../tools/bench.js');
const { fakeCanvas } = require('./fake-media.js');
const { hatchField } = require('../core/field.js');
const { stroke } = require('../core/path.js');
const maps = require('../core/maps.js');

// ---- helpers: read the emitted path back, so geometry claims are measured ----

function parsePath(d) {
  const out = [];
  const re = /([MLCAZ])([^MLCAZ]*)/g;
  let m;
  while ((m = re.exec(d))) {
    const nums = m[2].trim() === '' ? [] : m[2].trim().split(/[\s,]+/).map(Number);
    out.push({ cmd: m[1], nums });
  }
  return out;
}

/** Sample every segment of a path, returning points in device space. */
function samplePoints(d, per = 24) {
  const segs = parsePath(d);
  const pts = [];
  let cur = null, start = null;
  for (const s of segs) {
    if (s.cmd === 'M') { cur = [s.nums[0], s.nums[1]]; start = cur; pts.push(cur); }
    else if (s.cmd === 'L') { cur = [s.nums[0], s.nums[1]]; pts.push(cur); }
    else if (s.cmd === 'C') {
      const [x1, y1, x2, y2, x, y] = s.nums;
      const p0 = cur;
      for (let i = 1; i <= per; i++) {
        const t = i / per, u = 1 - t;
        pts.push([
          u * u * u * p0[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
          u * u * u * p0[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
        ]);
      }
      cur = [x, y];
    } else if (s.cmd === 'A') {
      // Read SVG endpoint form independently of the renderer's centre form.
      let [rx, ry, degrees, large, sweep, x, y] = s.nums;
      const phi = degrees * Math.PI / 180, c = Math.cos(phi), sn = Math.sin(phi);
      const dx = (cur[0] - x) / 2, dy = (cur[1] - y) / 2;
      const px = c * dx + sn * dy, py = -sn * dx + c * dy;
      const correction = Math.sqrt(px * px / (rx * rx) + py * py / (ry * ry));
      if (correction > 1) { rx *= correction; ry *= correction; }
      const ratio = Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px)
        / (rx * rx * py * py + ry * ry * px * px))) * (large === sweep ? -1 : 1);
      const ox = ratio * rx * py / ry, oy = -ratio * ry * px / rx;
      const cx = c * ox - sn * oy + (cur[0] + x) / 2;
      const cy = sn * ox + c * oy + (cur[1] + y) / 2;
      const a = Math.atan2((py - oy) / ry, (px - ox) / rx);
      const end = Math.atan2((-py - oy) / ry, (-px - ox) / rx);
      let delta = end - a;
      if (sweep && delta < 0) delta += Math.PI * 2;
      if (!sweep && delta > 0) delta -= Math.PI * 2;
      for (let i = 1; i <= per; i++) {
        const angle = a + delta * i / per;
        const xx = rx * Math.cos(angle), yy = ry * Math.sin(angle);
        pts.push([cx + c * xx - sn * yy, cy + sn * xx + c * yy]);
      }
      cur = [x, y];
    } else if (s.cmd === 'Z') { cur = start; }
  }
  return pts;
}

function bbox(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

function firstPathD(svg) {
  const m = /<path [^>]*d="([^"]*)"/.exec(svg);
  return m ? m[1] : null;
}

/** assert.throws() returns undefined, so catch the error to read its text. */
function grab(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected a throw, and none happened');
}

const S = (o) => new VectorSurface({ w: 100, h: 100 }, o);

// ---- refusals ---------------------------------------------------------------

test('every raster operation refuses BY NAME and says what to do instead', () => {
  const g = S();
  for (const op of Object.keys(RASTER_ONLY)) {
    const e = grab(() => g[op]());
    assert.match(e.message, new RegExp(`\\b${op}\\(\\)`), `${op} must name itself`);
    assert.match(e.message, /vector surface:/);
  }
});

test('clearRect refuses, because SVG has no eraser and a plotter would still draw', () => {
  const e = grab(() => S().clearRect(0, 0, 10, 10));
  assert.match(e.message, /clearRect\(\) cannot erase/);
  assert.match(e.message, /plotter/);
});

// A composite mode, a filter or a shadow that the paths cannot carry would
// leave an SVG that differs from its raster, so each refuses by name. The
// value that draws nothing different is still taken and read back.
function refusesState(key, refused, taken) {
  const g = S();
  for (const v of refused) {
    const e = grab(() => { g[key] = v; });
    assert.ok(e, `${key} = ${String(v)} must throw`);
    assert.match(e.message, new RegExp(`^vector surface: ${key} = `), `${key} must name itself`);
    assert.match(e.message, /declare outputs: \["raster"\]/, `${key} must say what to do instead`);
    assert.equal(g[key], taken, `a refused ${key} leaves the state as it was`);
  }
  g[key] = taken;
  assert.equal(g[key], taken);
}

test('a composite or blend mode refuses BY NAME, and source-over is taken', () => {
  refusesState('globalCompositeOperation', ['multiply', 'screen', 'lighter', 'destination-out'], 'source-over');
});

test('a filter refuses BY NAME, and none is taken', () => {
  refusesState('filter', ['blur(4px)', 'grayscale(1)', ''], 'none');
});

test('a shadow blur refuses BY NAME, and zero is taken', () => {
  refusesState('shadowBlur', [4, 0.5, '2'], 0);
});

test('a horizontal shadow offset refuses BY NAME, and zero is taken', () => {
  refusesState('shadowOffsetX', [3, -0.25], 0);
});

test('a vertical shadow offset refuses BY NAME, and zero is taken', () => {
  refusesState('shadowOffsetY', [3, -0.25], 0);
});

test('values Canvas2D ignores are ignored, and a shadow colour alone is kept', () => {
  const g = S();
  g.shadowBlur = -1;
  g.shadowBlur = NaN;
  g.shadowBlur = Infinity;
  g.shadowOffsetX = Infinity;
  g.shadowOffsetY = NaN;
  assert.deepEqual([g.shadowBlur, g.shadowOffsetX, g.shadowOffsetY], [0, 0, 0]);
  // With no blur and no offset Canvas2D draws no shadow, whatever its colour.
  g.shadowColor = 'rgba(0, 0, 0, 0.5)';
  assert.equal(g.shadowColor, 'rgba(0, 0, 0, 0.5)');
  g.beginPath(); g.rect(0, 0, 5, 5); g.fill();
  assert.doesNotMatch(g.toSVG(), /filter|shadow|mix-blend|opacity/);
});

test('a refusal still names its property for a value with no string form', () => {
  const e = grab(() => { S().filter = Object.create(null); });
  assert.match(e.message, /^vector surface: filter = \[object Object\] is a raster operation/);
});

test('a refusal inside save and restore leaves every level as it was', () => {
  const g = S();
  g.shadowColor = '#111111';
  g.save();
  g.shadowColor = '#222222';
  assert.throws(() => { g.globalCompositeOperation = 'multiply'; }, /globalCompositeOperation/);
  assert.throws(() => { g.shadowBlur = 6; }, /shadowBlur/);
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.restore();
  assert.deepEqual(
    [g.globalCompositeOperation, g.filter, g.shadowBlur, g.shadowOffsetX, g.shadowOffsetY, g.shadowColor],
    ['source-over', 'none', 0, 0, 0, '#111111'],
  );
});

test('a non-finite coordinate throws rather than reaching the file', () => {
  const g = S();
  g.beginPath();
  assert.throws(() => g.moveTo(NaN, 0), /non-finite coordinate/);
  assert.throws(() => g.lineTo(0, Infinity), /non-finite coordinate/);
});

// ---- geometry ---------------------------------------------------------------

test('the transform is baked into coordinates', () => {
  const g = S();
  g.translate(10, 20);
  g.scale(2, 3);
  g.beginPath(); g.moveTo(1, 1); g.lineTo(2, 2); g.fill();
  assert.equal(firstPathD(g.toSVG()), 'M12 23L14 26');
});

test('quadraticCurveTo is degree-elevated exactly, not approximated', () => {
  const g = S();
  g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(3, 3, 6, 0); g.stroke();
  // control points of the exact cubic equivalent: P0 + 2/3(C-P0), P3 + 2/3(C-P3)
  assert.equal(firstPathD(g.toSVG()), 'M0 0C2 2 4 2 6 0');
});

test('a full arc is an exact circle serialized as two SVG arcs', () => {
  const g = S();
  g.beginPath(); g.arc(50, 50, 40, 0, Math.PI * 2); g.stroke();
  const d = firstPathD(g.toSVG());
  assert.equal(parsePath(d).filter((part) => part.cmd === 'A').length, 2);
  assert.ok(!d.includes('C'));
  const pts = samplePoints(d, 64);
  let worst = 0;
  for (const [x, y] of pts) worst = Math.max(worst, Math.abs(Math.hypot(x - 50, y - 50) - 40) / 40);
  assert.ok(worst < 1e-12, `worst radial error ${worst}`);
  assert.equal(pts.length, 129);
});

test('vector and null surfaces report independently specified affine transform order', () => {
  for (const g of [S(), nullSurface({ w: 100, h: 100 })]) {
    assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    g.translate(7, 11);
    g.transform(2, 3, 4, 5, 6, 8);
    assert.deepEqual(g.getTransform(), { a: 2, b: 3, c: 4, d: 5, e: 13, f: 19 });
    g.translate(10, -2);
    g.scale(-2, 0.5);
    assert.deepEqual(g.getTransform(), { a: -4, b: -6, c: 2, d: 2.5, e: 25, f: 39 });
    g.setTransform(1, 2, 3, 4, 5, 6);
    g.rotate(Math.PI / 2);
    const got = Object.values(g.getTransform());
    for (const [i, expected] of [3, 4, -1, -2, 5, 6].entries()) assert.ok(Math.abs(got[i] - expected) < 1e-12);
  }
});

test('transform snapshots are detached numeric objects and survive later surface changes', () => {
  for (const g of [S(), nullSurface({ w: 100, h: 100 })]) {
    g.setTransform(2, 3, 4, 5, 6, 7);
    const first = g.getTransform(), second = g.getTransform();
    assert.notStrictEqual(first, second);
    assert.deepEqual(Object.keys(first), ['a', 'b', 'c', 'd', 'e', 'f']);
    assert.ok(Object.values(first).every((value) => typeof value === 'number'));
    first.a = 900; first.e = -20;
    assert.deepEqual(g.getTransform(), { a: 2, b: 3, c: 4, d: 5, e: 6, f: 7 });
    g.resetTransform();
    assert.deepEqual(second, { a: 2, b: 3, c: 4, d: 5, e: 6, f: 7 });
    assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  }
});

test('vector and null transform stacks restore nested snapshots after replacement and reset', () => {
  for (const g of [S(), nullSurface({ w: 100, h: 100 })]) {
    g.translate(9, 12);
    g.save(); g.scale(2, 3); g.save();
    g.setTransform(4, 5, 6, 7, 8, 9); g.resetTransform();
    g.restore();
    assert.deepEqual(g.getTransform(), { a: 2, b: 0, c: 0, d: 3, e: 9, f: 12 });
    g.restore();
    assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 9, f: 12 });
    g.restore();
    assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 9, f: 12 }, 'an empty restore does not change the matrix');
  }
});

test('a null surface takes reset(): identity matrix, empty save stack', () => {
  const g = nullSurface({ w: 100, h: 100 });
  g.translate(9, 12); g.save(); g.scale(2, 3);
  g.reset();
  assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  g.translate(5, 5);
  g.restore();
  assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 5, f: 5 }, 'a restore after reset() has no save to pop');
});

// A style set before reset() reads back as its default, and the save stack
// and transform start over, on each surface on its own.
function resetsState(g) {
  const defaults = { fillStyle: g.fillStyle, lineWidth: g.lineWidth, globalAlpha: g.globalAlpha };
  g.save(); g.translate(4, 4);
  g.fillStyle = '#ff0000'; g.lineWidth = 7; g.globalAlpha = 0.5;
  g.reset();
  assert.deepEqual({ fillStyle: g.fillStyle, lineWidth: g.lineWidth, globalAlpha: g.globalAlpha }, defaults);
  assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
}

test('a vector surface takes reset(): styles read back their defaults, the save stack empties', () => {
  resetsState(S());
});

test('a null surface reset() returns its style slots to their defaults', () => {
  resetsState(nullSurface({ w: 100, h: 100 }));
});

test('a fake canvas reset() empties its own stack, so a later restore() brings back no stale style', () => {
  const g = fakeCanvas({ width: 4, height: 4 }, nullSurface).getContext('2d');
  const read = () => ({ fillStyle: g.fillStyle, globalAlpha: g.globalAlpha, globalCompositeOperation: g.globalCompositeOperation, imageSmoothingEnabled: g.imageSmoothingEnabled });
  g.reset();
  const defaults = read();
  g.fillStyle = '#123456'; g.globalAlpha = 0.5; g.globalCompositeOperation = 'multiply'; g.imageSmoothingEnabled = false;
  g.save();
  g.fillStyle = '#ff0000'; g.globalAlpha = 0.25; g.globalCompositeOperation = 'screen'; g.imageSmoothingEnabled = true;
  g.reset();
  assert.deepEqual(read(), defaults, 'reset() reads back the defaults');
  g.restore();
  assert.deepEqual(read(), defaults, 'a restore after reset() has no save to pop');
});

// A piece that sets a style inside save() and reads it after restore() sees the
// outer value on both surfaces, and a line dash reads back what was set.
function readsStyles(g) {
  const read = () => ({ fillStyle: g.fillStyle, lineWidth: g.lineWidth, globalAlpha: g.globalAlpha, lineDashOffset: g.lineDashOffset, dash: g.getLineDash() });
  const seen = [];
  g.fillStyle = '#112233'; g.lineWidth = 3; g.setLineDash([4, 2]);
  seen.push(read());
  g.save();
  g.fillStyle = '#ffeedd'; g.lineWidth = 9; g.globalAlpha = 0.25; g.lineDashOffset = 5; g.setLineDash([1]);
  seen.push(read());
  g.restore();
  seen.push(read());
  g.save(); g.fillStyle = '#000001'; g.setLineDash([7, 7]);
  g.reset();
  seen.push(read());
  g.restore();
  seen.push(read());
  return seen;
}

test('null surface styles and line dash follow save, restore and reset as on a vector surface', () => {
  const vector = readsStyles(S());
  assert.equal(vector[2].fillStyle, '#112233');
  assert.deepEqual(vector[2].dash, [4, 2]);
  assert.deepEqual(readsStyles(nullSurface({ w: 100, h: 100 })), vector);
});

test('a null surface scopes the styles a vector surface refuses with save and restore', () => {
  const g = nullSurface({ w: 100, h: 100 });
  assert.equal('markCount' in g, false, 'a getter alone is not a style slot');
  g.save();
  g.globalCompositeOperation = 'multiply'; g.shadowBlur = 4;
  g.restore();
  assert.deepEqual([g.globalCompositeOperation, g.shadowBlur], ['source-over', 0]);
  g.globalCompositeOperation = 'screen'; g.save(); g.reset();
  assert.equal(g.globalCompositeOperation, 'source-over');
  g.restore();
  assert.equal(g.globalCompositeOperation, 'source-over', 'a restore after reset() has no save to pop');
});

test('reset() on a vector surface discards the marks before it, as a canvas reset() clears the bitmap', () => {
  const drawB = (g) => {
    g.fillStyle = g.createLinearGradient(0, 0, 10, 0);
    g.fillStyle.addColorStop(0, '#000000'); g.fillStyle.addColorStop(1, '#ffffff');
    g.fillRect(2, 2, 3, 3);
  };
  const alone = S({ background: '#eeeeee' });
  drawB(alone);
  const g = S({ background: '#eeeeee' });
  g.fillRect(0, 0, 10, 10);
  g.save(); g.beginPath(); g.rect(0, 0, 50, 50); g.clip();
  g.fillStyle = g.createRadialGradient(5, 5, 0, 5, 5, 5); g.fillStyle.addColorStop(0, '#ff0000');
  g.fillRect(1, 1, 5, 5);
  g.reset();
  drawB(g);
  assert.equal(g.toSVG(), alone.toSVG());
});

test('bench.measure completes on a vector piece whose draw calls reset()', () => {
  const { measure } = require('../tools/bench.js');
  const r = measure('reset', {
    name: 'reset', size: { w: 20, h: 20 }, outputs: ['raster', 'vector'],
    draw(g) { g.fillStyle = '#333333'; g.reset(); g.fillRect(0, 0, 5, 5); },
  });
  assert.equal(r.marks, 1);
});

test('an arc under a NON-UNIFORM scale becomes a real ellipse', () => {
  // General affine ellipses retain the established cubic approximation.
  const g = S();
  g.scale(2, 1);
  g.beginPath(); g.arc(10, 10, 1, 0, Math.PI * 2); g.stroke();
  const d = firstPathD(g.toSVG());
  assert.ok(d.includes('C') && !d.includes('A'));
  const points = samplePoints(d, 64);
  const b = bbox(points);
  assert.ok(Math.abs((b.x1 - b.x0) - 4) < 2e-3, `width ${b.x1 - b.x0}`);
  assert.ok(Math.abs((b.y1 - b.y0) - 2) < 2e-3, `height ${b.y1 - b.y0}`);
  for (const [x, y] of points) {
    assert.ok(Math.abs(Math.hypot((x - 20) / 2, y - 10) - 1) < 3e-4, 'affine fallback retains its radial accuracy');
  }
});

test('similarity arcs transform both ellipse axes and reverse reflected sweeps', () => {
  for (const reflect of [false, true]) {
    const g = S();
    const angle = 0.41, c = Math.cos(angle) * 2, s = Math.sin(angle) * 2;
    const matrix = [c, s, reflect ? s : -s, reflect ? -c : c, 30, 40];
    g.setTransform(...matrix);
    g.beginPath(); g.ellipse(0, 0, 12, 4, 0.27, -0.3, 4.1); g.stroke();
    const d = firstPathD(g.toSVG());
    const arcs = parsePath(d).filter((part) => part.cmd === 'A');
    assert.equal(arcs.length, 1);
    assert.deepEqual(arcs[0].nums.slice(0, 2), [24, 8]);
    assert.equal(arcs[0].nums[3], 1, 'a sweep longer than pi uses the large arc');
    assert.equal(arcs[0].nums[4], reflect ? 0 : 1);
    const det = matrix[0] * matrix[3] - matrix[1] * matrix[2];
    for (const [x, y] of samplePoints(d, 60)) {
      const u = (matrix[3] * (x - 30) - matrix[2] * (y - 40)) / det;
      const v = (-matrix[1] * (x - 30) + matrix[0] * (y - 40)) / det;
      const ex = Math.cos(0.27) * u + Math.sin(0.27) * v;
      const ey = -Math.sin(0.27) * u + Math.cos(0.27) * v;
      assert.ok(Math.abs(Math.hypot(ex / 12, ey / 4) - 1) < 2e-5, 'emitted points stay on the transformed ellipse');
    }
  }
});

test('arc serialization preserves zero, full, multiple and nearly full turns', () => {
  const tau = Math.PI * 2;
  for (const [end, ccw, count, sweep] of [[0, false, 0, 1], [tau, false, 2, 1],
    [-tau, true, 2, 0], [3 * tau, false, 2, 1], [-3 * tau, true, 2, 0],
    [2 * tau, true, 2, 0], [-2 * tau, false, 2, 1], [tau - 1e-8, false, 2, 1]]) {
    const g = S();
    g.beginPath(); g.arc(20, 30, 10, 0, end, ccw); g.stroke();
    const parts = parsePath(firstPathD(g.toSVG()));
    const arcs = parts.filter((part) => part.cmd === 'A');
    assert.equal(arcs.length, count, `${end}, ${ccw}`);
    assert.ok(arcs.every((part) => part.nums[4] === sweep));
    if (count === 2) assert.deepEqual(arcs.at(-1).nums.slice(-2), parts[0].nums, 'the serialized loop returns to its start');
  }
});

test('shear and singular transforms retain cubic arcs while roundoff rotations use SVG arcs', () => {
  for (const matrix of [[1, 0, 0.2, 1, 0, 0], [1, 0, 0, 1.000001, 0, 0], [0, 0, 0, 0, 0, 0]]) {
    const g = S(); g.setTransform(...matrix);
    g.beginPath(); g.ellipse(0, 0, 10, 5, 0.2, 0, Math.PI); g.stroke();
    const d = firstPathD(g.toSVG());
    assert.ok(d.includes('C') && !d.includes('A'));
  }
  const g = S();
  g.rotate(0.3); g.scale(2); g.rotate(-0.7);
  g.beginPath(); g.arc(0, 0, 10, 0, Math.PI); g.stroke();
  assert.ok(firstPathD(g.toSVG()).includes('A'));
});

test('an SVG arc updates the current point for the following quadratic and closes its subpath', () => {
  const g = S();
  g.beginPath(); g.moveTo(5, 5); g.arc(20, 20, 10, 0, Math.PI / 2);
  g.quadraticCurveTo(20, 33, 26, 30); g.closePath(); g.stroke();
  assert.equal(firstPathD(g.toSVG()), 'M5 5L30 20A10 10 0 0 1 20 30C20 32 22 32 26 30Z');
});

test('ellipses retain visible geometry when serialized radii round to zero', () => {
  for (const [rx, ry, scale, start, end, expected] of [
    [80, 0.000001, 1, Math.PI / 2, Math.PI * 1.5, { x0: 20, x1: 100, y0: 100, y1: 100 }],
    [0.000001, 80, 1, 0, Math.PI, { x0: 100, x1: 100, y0: 100, y1: 180 }],
    [0.001, 8000, 0.01, 0, Math.PI, { x0: 100, x1: 100, y0: 100, y1: 180 }],
  ]) {
    const g = new VectorSurface({ w: 200, h: 200 });
    g.translate(100, 100); g.scale(scale);
    g.beginPath(); g.ellipse(0, 0, rx, ry, 0, start, end); g.stroke();
    const d = firstPathD(g.toSVG());
    assert.ok(d.includes('C') && !d.includes('A'), 'an unrepresentable SVG radius keeps the cubic fallback');
    const bounds = bbox(samplePoints(d, 32));
    for (const key of Object.keys(expected)) assert.ok(Math.abs(bounds[key] - expected[key]) < 1e-9, key);
  }
  const g = S();
  g.beginPath(); g.ellipse(0, 0, 10, 0.0001, 0, 0, Math.PI); g.stroke();
  assert.ok(firstPathD(g.toSVG()).includes('A'), 'a representable positive radius still uses SVG arcs');
});

test('a counter-clockwise arc sweeps the other way', () => {
  const cw = S(); cw.beginPath(); cw.arc(0, 0, 10, 0, Math.PI / 2, false); cw.stroke();
  const ccw = S(); ccw.beginPath(); ccw.arc(0, 0, 10, 0, Math.PI / 2, true); ccw.stroke();
  const a = bbox(samplePoints(firstPathD(cw.toSVG()), 32));
  const b = bbox(samplePoints(firstPathD(ccw.toSVG()), 32));
  assert.ok(a.y0 >= -1e-9, 'the short way stays in the positive quadrant');
  assert.ok(b.y0 < -9, 'the long way sweeps through the rest of the circle');
});

test('roundRect closes, and clamps a radius that is too large for the box', () => {
  const g = S();
  g.beginPath(); g.roundRect(0, 0, 20, 10, 999); g.fill();
  const d = firstPathD(g.toSVG());
  assert.ok(d.endsWith('Z'));
  const b = bbox(samplePoints(d, 16));
  assert.ok(b.x0 >= -1e-9 && b.x1 <= 20 + 1e-9, 'stays inside the box');
  assert.ok(b.y0 >= -1e-9 && b.y1 <= 10 + 1e-9);
});

test('arcTo falls back to a corner when the points are collinear', () => {
  const g = S();
  g.beginPath(); g.moveTo(0, 0); g.arcTo(10, 0, 20, 0, 5); g.stroke();
  assert.equal(firstPathD(g.toSVG()), 'M0 0L10 0');
});

// ---- style ------------------------------------------------------------------

test('stroke width scales by sqrt(|det|) of the transform', () => {
  const g = S();
  g.scale(4, 9);           // det 36 -> factor 6
  g.lineWidth = 2;
  g.setLineDash([3, 1]);
  g.beginPath(); g.moveTo(0, 0); g.lineTo(1, 0); g.stroke();
  const svg = g.toSVG();
  assert.match(svg, /stroke-width="12"/);
  assert.match(svg, /stroke-dasharray="18 6"/);
});

test('globalAlpha becomes fill-opacity and stroke-opacity, and 1 is omitted', () => {
  const a = S();
  a.globalAlpha = 0.25;
  a.beginPath(); a.rect(0, 0, 1, 1); a.fill(); a.stroke();
  assert.match(a.toSVG(), /fill-opacity="0\.25"/);
  assert.match(a.toSVG(), /stroke-opacity="0\.25"/);

  const b = S();
  b.beginPath(); b.rect(0, 0, 1, 1); b.fill();
  assert.ok(!/fill-opacity/.test(b.toSVG()), 'a fully opaque fill carries no opacity attribute');
});

test('the even-odd fill rule reaches the file', () => {
  const g = S();
  g.beginPath(); g.rect(0, 0, 10, 10); g.rect(2, 2, 6, 6); g.fill('evenodd');
  assert.match(g.toSVG(), /fill-rule="evenodd"/);
});

test('save and restore restore transform and style', () => {
  const g = S();
  g.fillStyle = '#111111';
  g.save();
  g.translate(50, 50);
  g.fillStyle = '#222222';
  g.restore();
  g.beginPath(); g.moveTo(0, 0); g.lineTo(1, 1); g.fill();
  const svg = g.toSVG();
  assert.equal(firstPathD(svg), 'M0 0L1 1', 'transform restored');
  assert.match(svg, /fill="#111111"/, 'style restored');
});

test('clip opens a group and restore closes it', () => {
  const g = S();
  g.save();
  g.beginPath(); g.rect(0, 0, 10, 10); g.clip();
  g.beginPath(); g.rect(0, 0, 5, 5); g.fill();
  g.restore();
  g.beginPath(); g.rect(0, 0, 1, 1); g.fill();
  const svg = g.toSVG();
  assert.match(svg, /<clipPath id="c0"><path d="M0 0L10 0L10 10L0 10Z"\/><\/clipPath>/);
  const open = (svg.match(/<g /g) || []).length;
  const close = (svg.match(/<\/g>/g) || []).length;
  assert.equal(open, close, 'every opened group is closed');
  assert.ok(svg.indexOf('</g>') < svg.lastIndexOf('<path'), 'the last fill is outside the clip');
});

test('an unclosed clip is still closed by toSVG', () => {
  const g = S();
  g.beginPath(); g.rect(0, 0, 10, 10); g.clip();
  g.beginPath(); g.rect(0, 0, 5, 5); g.fill();
  const svg = g.toSVG();
  assert.equal((svg.match(/<g /g) || []).length, (svg.match(/<\/g>/g) || []).length);
});

test('a gradient reaches defs with its stops sorted and the CTM on the gradient', () => {
  const g = S();
  g.translate(7, 0);
  const grad = g.createLinearGradient(0, 0, 10, 0);
  grad.addColorStop(1, '#ffffff');
  grad.addColorStop(0, '#000000');
  g.fillStyle = grad;
  g.beginPath(); g.rect(0, 0, 10, 10); g.fill();
  const svg = g.toSVG();
  assert.match(svg, /<linearGradient id="g0" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="10" y2="0" gradientTransform="matrix\(1 0 0 1 7 0\)">/);
  assert.match(svg, /<stop offset="0" stop-color="#000000"\/><stop offset="1" stop-color="#ffffff"\/>/);
  assert.match(svg, /fill="url\(#g0\)"/);
});

test('a radial gradient reaches defs', () => {
  const g = S();
  const grad = g.createRadialGradient(1, 2, 0, 1, 2, 5);
  grad.addColorStop(0, 'red');
  g.fillStyle = grad;
  g.beginPath(); g.rect(0, 0, 10, 10); g.fill();
  assert.match(g.toSVG(), /<radialGradient id="g0"[^>]*cx="1" cy="2" r="5"/);
});

test('a colour or a stop is escaped, so a string cannot close an attribute', () => {
  const g = S();
  g.fillStyle = '"><script>x</script>';
  g.beginPath(); g.rect(0, 0, 1, 1); g.fill();
  const svg = g.toSVG();
  assert.ok(!svg.includes('<script>'), 'markup in a style must not reach the document');
  assert.match(svg, /&quot;&gt;&lt;script&gt;/);
});

// ---- document ---------------------------------------------------------------

test('the document carries the design box as both size and viewBox', () => {
  const g = new VectorSurface({ w: 210, h: 297 });
  assert.match(g.toSVG(), /width="210" height="297" viewBox="0 0 210 297"/);
});

test('a background is optional and is laid under everything', () => {
  const g = new VectorSurface({ w: 10, h: 10 }, { background: '#eeeeee' });
  g.beginPath(); g.rect(0, 0, 1, 1); g.fill();
  const svg = g.toSVG();
  assert.ok(svg.indexOf('#eeeeee') < svg.indexOf('M0 0'), 'the ground comes first');
  assert.ok(!new VectorSurface({ w: 10, h: 10 }).toSVG().includes('<rect'), 'and is absent by default');
});

test('markCount counts painted elements, as a liveness floor for checks', () => {
  const g = S();
  assert.equal(g.markCount, 0);
  g.beginPath(); g.rect(0, 0, 1, 1); g.fill(); g.stroke();
  assert.equal(g.markCount, 2);
  g.beginPath(); g.rect(0, 0, 1, 1); g.clip();
  assert.equal(g.markCount, 2, 'a clip is not a mark');
});

test('painting an empty path emits nothing', () => {
  const g = S();
  g.beginPath(); g.fill(); g.stroke();
  assert.equal(g.markCount, 0);
});

test('the same drawing twice produces byte-identical documents', () => {
  const draw = (g) => {
    g.save();
    g.translate(3, 4); g.rotate(0.3); g.globalAlpha = 0.6;
    g.fillStyle = '#123456';
    g.beginPath(); g.arc(0, 0, 5, 0, Math.PI); g.closePath(); g.fill();
    g.restore();
  };
  const a = S(); draw(a);
  const b = S(); draw(b);
  assert.equal(a.toSVG(), b.toSVG());
});

test('toSVG is safe to call more than once', () => {
  const g = S();
  g.beginPath(); g.rect(0, 0, 1, 1); g.fill();
  assert.equal(g.toSVG(), g.toSVG());
});

// ---- the five accessors that existed without ever being exercised ----------
//
// Found by scanning every declared name for a reader: implemented, wired to
// real emission, and never once run. Unproven code is a liability whatever it
// looks like, and the answer for a Canvas2D-shaped surface is not to delete the
// shape -- a method that works on a canvas and throws on export is a divergence
// between two outputs the whole design exists to keep identical.

test('strokeRect is a rect and a stroke, so the live path and the vector path agree', () => {
  const a = S();
  a.strokeStyle = '#111';
  a.lineWidth = 3;
  a.strokeRect(10, 20, 30, 40);

  const b = S();
  b.strokeStyle = '#111';
  b.lineWidth = 3;
  b.beginPath(); b.rect(10, 20, 30, 40); b.stroke();

  assert.equal(a.toSVG(), b.toSVG());
  assert.match(a.toSVG(), /stroke="#111"/);
  assert.equal(a.markCount, 1);
});

test('resetTransform drops the whole transform stack back to identity', () => {
  const g = S();
  g.translate(40, 40);
  g.scale(3, 3);
  g.rotate(1);
  g.resetTransform();
  g.beginPath(); g.moveTo(7, 9); g.lineTo(11, 13); g.stroke();
  assert.equal(firstPathD(g.toSVG()), 'M7 9L11 13');
});

test('resetTransform does not survive a restore', () => {
  // It sets the CTM; it does not pop the stack. A caller that saved a transform
  // must still get it back, or save/restore means two different things.
  const g = S();
  g.save();
  g.translate(10, 10);
  g.resetTransform();
  g.restore();
  g.beginPath(); g.moveTo(0, 0); g.lineTo(1, 1); g.stroke();
  assert.equal(firstPathD(g.toSVG()), 'M0 0L1 1');
});

test('miterLimit reaches the document, and only where it can matter', () => {
  const on = S();
  on.lineJoin = 'miter';
  on.miterLimit = 2;
  on.beginPath(); on.moveTo(0, 0); on.lineTo(5, 0); on.lineTo(5, 5); on.stroke();
  assert.match(on.toSVG(), /stroke-miterlimit="2"/);
  assert.equal(on.miterLimit, 2, 'and it reads back');

  const dflt = S();
  dflt.beginPath(); dflt.moveTo(0, 0); dflt.lineTo(5, 0); dflt.stroke();
  assert.doesNotMatch(dflt.toSVG(), /stroke-miterlimit/, 'the default 10 is not written out');

  const round = S();
  round.lineJoin = 'round';
  round.miterLimit = 2;
  round.beginPath(); round.moveTo(0, 0); round.lineTo(5, 0); round.stroke();
  assert.doesNotMatch(round.toSVG(), /stroke-miterlimit/, 'nor is it written for a join that has no mitre');
});

test('a dash offset is written, and scales with the transform like the dashes do', () => {
  // A dash pattern is a LENGTH, so it must scale with the CTM or a dashed line
  // exported at print scale comes back with screen-sized dashes.
  const g = S();
  g.scale(4, 4);
  g.setLineDash([6, 2]);
  g.lineDashOffset = 3;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(10, 0); g.stroke();
  const svg = g.toSVG();
  assert.match(svg, /stroke-dasharray="24 8"/);
  assert.match(svg, /stroke-dashoffset="12"/);
});

test('an offset with no dash pattern writes nothing', () => {
  const g = S();
  g.lineDashOffset = 3;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(10, 0); g.stroke();
  assert.doesNotMatch(g.toSVG(), /stroke-dashoffset/);
});

test('getLineDash hands back a copy, so a caller cannot reach in and change it', () => {
  const g = S();
  g.setLineDash([4, 1]);
  const got = g.getLineDash();
  assert.deepEqual(got, [4, 1]);
  got[0] = 999;
  assert.deepEqual(g.getLineDash(), [4, 1]);

  const given = [7, 2];
  g.setLineDash(given);
  given[0] = 999;
  assert.deepEqual(g.getLineDash(), [7, 2], 'and it took a copy on the way in too');
});

test('getLineDash reads back as on a canvas: an odd list doubled, a bad list ignored', () => {
  const g = S();
  g.setLineDash([5, 1, 2]);
  assert.deepEqual(g.getLineDash(), [5, 1, 2, 5, 1, 2]);
  g.setLineDash([4, -1]);
  assert.deepEqual(g.getLineDash(), [5, 1, 2, 5, 1, 2], 'a negative entry leaves the dash as it was');
  g.setLineDash([4, NaN]);
  g.setLineDash([Infinity, 2]);
  assert.deepEqual(g.getLineDash(), [5, 1, 2, 5, 1, 2], 'so does a non-finite one');
  g.setLineDash([]);
  assert.deepEqual(g.getLineDash(), []);
});

test('setTransform REPLACES the transform where transform() multiplies it', () => {
  // Found by the unread-name lint after the other five: the page calls it on a
  // real canvas, so a piece may too, and a surface that lacks it would throw on
  // export from a piece that worked live.
  const replaced = S();
  replaced.scale(5, 5);
  replaced.setTransform(2, 0, 0, 2, 10, 10);
  replaced.beginPath(); replaced.moveTo(1, 1); replaced.lineTo(2, 2); replaced.stroke();
  assert.equal(firstPathD(replaced.toSVG()), 'M12 12L14 14');

  const multiplied = S();
  multiplied.scale(5, 5);
  multiplied.transform(2, 0, 0, 2, 10, 10);
  multiplied.beginPath(); multiplied.moveTo(1, 1); multiplied.lineTo(2, 2); multiplied.stroke();
  assert.equal(firstPathD(multiplied.toSVG()), 'M60 60L70 70', 'transform() composes with what was there');
});

// ---- plotter pass -----------------------------------------------------------

const pathTags = (svg) => svg.match(/<path [^>]*\/>/g) || [];
const strokeTags = (svg) => pathTags(svg).filter((s) => s.includes('fill="none"'));
const dOf = (tag) => /d="([^"]*)"/.exec(tag)[1];

function line(g, x0, y0, x1, y1, colour = '#000000', width = 1) {
  g.strokeStyle = colour; g.lineWidth = width;
  g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
}

function box(g, x, y, w, h, colour = '#ffffff') { g.fillStyle = colour; g.fillRect(x, y, w, h); }

/** Points at most one unit apart along every subpath of a path. */
function strokeSamples(d) {
  const out = [];
  for (const part of d.split(/(?=M)/)) {
    const pts = samplePoints(part);
    if (part.endsWith('Z')) pts.push(pts[0]);
    out.push(pts[0]);
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const count = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
      for (let k = 1; k <= count; k++) out.push([ax + (bx - ax) * k / count, ay + (by - ay) * k / count]);
    }
  }
  return out;
}

function insidePath(tag, x, y) {
  let winding = 0, crossings = 0;
  for (const part of dOf(tag).split(/(?=M)/)) {
    const ring = samplePoints(part);
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j], [bx, by] = ring[i];
      if ((ay > y) === (by > y) || x >= ax + (y - ay) * (bx - ax) / (by - ay)) continue;
      crossings++; winding += by > ay ? 1 : -1;
    }
  }
  return tag.includes('fill-rule="evenodd"') ? crossings % 2 === 1 : winding !== 0;
}

test('physical pen layers skip empty moves and butt-capped points before ordering pens and measuring travel', () => {
  const g = S();
  g.lineCap = 'round';
  g.strokeStyle = '#aaa';
  g.beginPath(); g.moveTo(90, 90); g.stroke();
  g.lineCap = 'butt';
  line(g, 80, 80, 80, 80, '#123');
  g.strokeStyle = '#456';
  g.beginPath();
  g.moveTo(70, 70);
  g.moveTo(3, 4); g.lineTo(6, 4);
  g.moveTo(60, 60); g.closePath();
  g.moveTo(50, 50); g.bezierCurveTo(50, 50, 50, 50, 50, 50);
  g.stroke();
  line(g, 0, 2, 0, 6, '#123');
  const source = g.toSVG();
  assert.equal(plotSVG(source).before.strokes, 7);
  const { svg, before, after } = plotSVG(source, { width: 21, unit: 'cm' });
  assert.deepStrictEqual(before, { strokes: 2, penUp: 7, length: 7 });
  assert.deepStrictEqual(after, before);
  assert.deepStrictEqual([...svg.matchAll(/inkscape:label="([^"]+)"/g)].map(m => m[1]), ['#456', '#123']);
  assert.deepStrictEqual(strokeTags(svg).map(dOf), ['M3 4L6 4', 'M0 2L0 6']);
});

test('physical sheets keep open and closed SVG dots only with round or square caps', () => {
  const paper = { width: 5, unit: 'in' };
  for (const cap of ['butt', 'round', 'square']) {
    const g = S();
    g.lineCap = cap;
    g.beginPath();
    g.moveTo(90, 90);
    g.moveTo(1, 0); g.lineTo(1, 0);
    g.moveTo(2, 0); g.closePath();
    g.moveTo(3, 0); g.lineTo(3, 0); g.closePath();
    g.moveTo(4, 0); g.bezierCurveTo(4, 0, 4, 0, 4, 0);
    g.stroke();
    g.beginPath(); g.arc(0, 0, 5, 0, 1e-7); g.stroke(); // Endpoints coincide at SVG precision.
    if (cap === 'butt') {
      assert.throws(() => plotSVG(g.toSVG(), paper), /no drawable/);
      continue;
    }
    const { svg, before, after } = plotSVG(g.toSVG(), paper);
    assert.deepStrictEqual(before, { strokes: 5, penUp: 5, length: 0 });
    assert.deepStrictEqual(after, before);
    const tags = strokeTags(svg);
    assert.match(dOf(tags[4]), /^M5 0A5 5 0 0 [01] 5 0$/);
    assert.deepStrictEqual(tags.slice(0, 4).map(dOf), ['M1 0L1 0', 'M2 0Z', 'M3 0L3 0Z', 'M4 0C4 0 4 0 4 0']);
    assert.ok(tags.every(tag => tag.includes(`stroke-linecap="${cap}"`)));
  }
});

test('physical sheets keep a cubic loop smaller than the length sampling tolerance', () => {
  const g = S();
  g.beginPath(); g.moveTo(2, 3); g.bezierCurveTo(2, 3.001, 2.001, 3, 2, 3); g.closePath(); g.stroke();
  const source = g.toSVG();
  const { svg, after } = plotSVG(source, { width: 21, unit: 'cm' });
  assert.equal(after.strokes, 1);
  assert.deepStrictEqual(strokeTags(svg), strokeTags(source));
});

test('plotSVG removes a stroke a later opaque fill covers, and keeps one drawn over it', () => {
  const g = S();
  line(g, 20, 50, 80, 50);
  box(g, 10, 10, 80, 80);
  line(g, 20, 30, 80, 30, '#ff0000');
  const { svg, before, after } = plotSVG(g.toSVG());
  assert.equal(before.strokes, 2);
  assert.equal(after.strokes, 1);
  assert.match(strokeTags(svg)[0], /stroke="#ff0000"/);
  assert.equal(pathTags(svg).length, 2, 'the fill stays in the file');
});

test('plotSVG cuts a stroke at the fill and leaves the part past its edge', () => {
  const g = S();
  line(g, 0, 50, 100, 50);
  box(g, 30, 20, 40, 60);
  const { svg, after } = plotSVG(g.toSVG());
  assert.equal(after.strokes, 2);
  const xs = strokeTags(svg).flatMap((t) => strokeSamples(dOf(t)).map((p) => p[0]));
  assert.ok(Math.min(...xs) <= 0.01 && Math.max(...xs) >= 99.99, 'both outer ends survive');
  assert.ok(!xs.some((x) => x > 32 && x < 68), 'the middle under the fill is gone');
});

test('a clipped outline keeps its corner when either cut run comes back reversed', (t) => {
  const { Clipper64, ClipType } = require('../core/clipper2.js');
  const execute = Clipper64.prototype.execute;
  let start = false, pairs = 0;
  t.mock.method(Clipper64.prototype, 'execute', function (...args) {
    const ok = execute.apply(this, args);
    const open = args[3];
    if (args[0] === ClipType.Difference && open?.length === 2) {
      pairs++;
      for (const run of open) {
        const atSeam = run[0].x === 10000 && run[0].y === 50000;
        if (atSeam !== start) run.reverse();
      }
    }
    return ok;
  });
  const g = S();
  g.beginPath();
  g.moveTo(10, 10);
  g.lineTo(10, 90);
  g.lineTo(90, 90);
  g.lineTo(90, 10);
  g.closePath();
  g.stroke();
  box(g, 60, 0, 40, 100);
  for (start of [false, true]) {
    const { svg, after } = plotSVG(g.toSVG());
    assert.equal(after.strokes, 1, 'one continuous visible outline');
    const pts = samplePoints(dOf(strokeTags(svg)[0]));
    assert.ok(pts.some(([x, y]) => x === 10 && y === 10));
    assert.ok(pts.some(([x, y]) => x === 10 && y === 90));
    assert.ok(pts[0][0] >= 60 && pts.at(-1)[0] >= 60);
    assert.ok(after.length > 180 && after.length < 190);
  }
  assert.equal(pairs, 2, 'both orientations exercised two real cut runs');
  const clockwise = S();
  clockwise.strokeRect(10, 10, 80, 80);
  box(clockwise, 60, 0, 40, 100);
  const result = plotSVG(clockwise.toSVG());
  assert.equal(result.after.strokes, 1);
  assert.deepEqual(samplePoints(dOf(strokeTags(result.svg)[0])).map(([x, y]) => [Math.round(x), y]),
    [[61, 10], [10, 10], [10, 90], [61, 90]]);
});

test('a vector page only bundles plotter clipping when its piece reaches it', () => {
  const { pageModules } = require('../tools/build-page.js');
  const ids = (...library) => pageModules({ piece: { outputs: ['raster', 'vector'] }, library });
  assert.ok(ids().includes('core/surface-vector.js'));
  assert.ok(!ids().includes('core/clipper2.js'));
  assert.ok(ids('core/surface-vector.js').includes('core/clipper2.js'));
  assert.ok(ids('core/clip.js').includes('core/clipper2.js'));
});

test('plotSVG keeps a stroke outside the exact clipping grid', () => {
  const g = S();
  // Grid range depends on coordinates, independently of stroke length.
  line(g, 99990, 50, 100000, 50);
  box(g, 99980, 0, 40, 100);
  const { before, after } = plotSVG(g.toSVG());
  assert.equal(before.length, 10);
  assert.deepEqual(after, before);
});

test('plotSVG clips at fractional edges without subdividing straight spans and preserves raster ink', () => {
  const g = S();
  for (const y of [10, 19.75, 21.5, 50, 79.25, 95]) line(g, 0, y, 100, y, '#000000', 2);
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.rect(10.125, 20, 80, 60);
  g.rect(39.875, 35, 20, 30);
  g.fill('evenodd');
  const source = g.toSVG(), { svg } = plotSVG(source);
  const spans = strokeTags(svg).map(t => parsePath(dOf(t)));
  assert.equal(spans.length, 9, 'one ordinary cut and two around the hole');
  assert.ok(spans.every(p => p.length === 2), 'one line per surviving span');
  const cut = spans.flatMap(p => p.map(cmd => cmd.nums)).find(([x, y]) => y === 50 && x > 0 && x < 20);
  assert.ok(Math.abs(cut[0] - 11.125) < 0.05, 'cut at the edge plus stroke radius');
  // Independent 2x pixel-centre raster of these butt-capped horizontal strokes.
  function raster(text) {
    const ink = new Uint8Array(200 * 200);
    for (const t of pathTags(text)) {
      const stroke = t.includes('fill="none"');
      const [[a, y], [b]] = parsePath(dOf(t)).map(cmd => cmd.nums);
      for (let i = 0; i < ink.length; i++) {
        const x = (i % 200 + 0.5) / 2, v = (Math.floor(i / 200) + 0.5) / 2;
        if (stroke) {
          if (x >= Math.min(a, b) && x < Math.max(a, b) && v >= y - 1 && v < y + 1) ink[i] = 1;
        } else if (insidePath(t, x, v)) ink[i] = 0;
      }
    }
    return ink;
  }
  const original = raster(source), plotted = raster(svg);
  assert.equal(original.findIndex((bit, i) => bit !== plotted[i]), -1, 'no lost or invented ink');
});

test('plotSVG improves a nearest-endpoint detour by reversing a pair of closed strokes', () => {
  const g = S();
  for (const [x, y] of [[0, 4], [4, 3], [0, 10]]) g.strokeRect(x, y, 1, 1);
  const { after } = plotSVG(g.toSVG());
  assert.ok(Math.abs(after.penUp - (5 + Math.sqrt(17) + 6)) < 1e-8);
});

test('plotSVG keeps a stroke whose half width pokes past the fill edge', () => {
  const g = S();
  line(g, 20, 21, 80, 21, '#000000', 6);          // centre inside, 2 units past the top edge
  box(g, 10, 20, 80, 60);
  const { after } = plotSVG(g.toSVG());
  assert.equal(after.strokes, 1);
  assert.ok(after.length > 59, 'the whole stroke stays');
});

test('plotSVG does not treat a translucent or gradient fill as covering', () => {
  for (const paint of ['rgba(255, 255, 255, 0.5)', '#ffffff80', 'transparent']) {
    const g = S();
    line(g, 20, 50, 80, 50);
    box(g, 10, 10, 80, 80, paint);
    assert.equal(plotSVG(g.toSVG()).after.strokes, 1, paint);
  }
  const alpha = S();
  line(alpha, 20, 50, 80, 50);
  alpha.globalAlpha = 0.5;
  box(alpha, 10, 10, 80, 80);
  assert.equal(plotSVG(alpha.toSVG()).after.strokes, 1, 'globalAlpha');
  const fade = S();
  line(fade, 20, 50, 80, 50);
  const gradient = fade.createLinearGradient(0, 0, 100, 0);
  gradient.addColorStop(0, '#000000'); gradient.addColorStop(1, '#ffffff');
  box(fade, 10, 10, 80, 80, gradient);
  assert.equal(plotSVG(fade.toSVG()).after.strokes, 1, 'gradient');
});

test('plotSVG honours a hole in an even-odd fill', () => {
  const g = S();
  line(g, 45, 50, 55, 50);
  g.fillStyle = '#ffffff';
  g.beginPath(); g.rect(10, 10, 80, 80); g.rect(30, 30, 40, 40); g.fill('evenodd');
  assert.equal(plotSVG(g.toSVG()).after.strokes, 1);
});

test('plotSVG never moves a stroke across a fill or a clip group', () => {
  const g = S();
  line(g, 90, 90, 80, 80);
  box(g, 0, 0, 5, 5);
  line(g, 1, 90, 2, 90);
  g.save();
  g.beginPath(); g.rect(0, 0, 100, 100); g.clip();
  line(g, 70, 70, 60, 60);
  g.restore();
  const body = plotSVG(g.toSVG()).svg.split('</defs>')[1];
  const order = body.match(/<path [^>]*\/>|<g clip-path|<\/g>/g)
    .map((t) => (t.startsWith('<path') ? dOf(t).slice(0, 6) : t));
  // Each stroke may enter from its nearer end, but stays in its own run.
  assert.deepEqual(order, ['M80 80', 'M0 0L5', 'M2 90L', '<g clip-path', 'M60 60', '</g>']);
});

test('plotSVG orders by nearest endpoint and reverses lines, curves and arcs exactly', () => {
  const g = S();
  line(g, 90, 90, 80, 90);
  line(g, 10, 0, 0, 0);
  g.beginPath(); g.moveTo(40, 0); g.bezierCurveTo(35, 5, 25, 5, 20, 0); g.stroke();
  g.beginPath(); g.arc(60, 0, 10, 0, Math.PI); g.stroke();
  const source = g.toSVG();
  const { svg, before, after } = plotSVG(source);
  assert.ok(after.penUp < before.penUp);
  assert.equal(after.strokes, 4);
  assert.ok(Math.abs(after.length - before.length) < 1e-6, 'reversal keeps every length');
  const tags = strokeTags(svg);
  assert.ok(dOf(tags[0]).startsWith('M0 0L10 0'), 'the line nearest the origin, reversed');
  assert.ok(dOf(tags[1]).startsWith('M20 0C25 5 35 5 40 0'), 'the curve, control points swapped');
  const near = (a, b) => a.some(([x, y]) => Math.hypot(x - b[0], y - b[1]) < 0.3);
  const arcOld = strokeSamples(dOf(strokeTags(source)[3]));
  const arcNew = strokeSamples(dOf(tags[2]));
  assert.ok(arcOld.every((p) => near(arcNew, p)), 'the reversed arc traces the same arc');
});

test('plotSVG leaves dashed and translucent strokes whole and in place', () => {
  const g = S();
  g.setLineDash([3, 2]);
  line(g, 80, 50, 20, 50);
  g.setLineDash([]);
  g.globalAlpha = 0.5;
  line(g, 80, 60, 20, 60);
  g.globalAlpha = 1;
  box(g, 10, 10, 80, 80);
  const source = g.toSVG();
  assert.equal(plotSVG(source).svg, source);
});

test('plotSVG keeps a closed outline closed and refuses text that is no surface SVG', () => {
  const g = S();
  g.lineWidth = 1;
  g.strokeRect(10, 10, 20, 20);
  assert.match(strokeTags(plotSVG(g.toSVG()).svg)[0], /Z"/);
  assert.throws(() => plotSVG('<svg></svg>'), /plotSVG: this is not an SVG/);
  const empty = S().toSVG();
  assert.equal(plotSVG(empty).svg, empty);
});

test('a shade map compiled by hatchField reaches the pen plotter stroke for stroke', () => {
  const height = maps.fill(48, 48, (x, y) => Math.max(0, 18 - Math.hypot(x - 24, y - 24)));
  const lines = hatchField([[5, 5], [95, 5], [95, 95], [5, 95]], maps.shade(height, { scale: 0.5 }), 0.7, { spacing: 3, rect: [0, 0, 100, 100] });
  assert.ok(lines.length > 5, `${lines.length} lines`);
  const g = S();
  for (const pts of lines) stroke(g, pts);
  const { before, after } = plotSVG(g.toSVG());
  assert.equal(before.strokes, lines.length);
  assert.equal(after.strokes, lines.length);
  assert.ok(Math.abs(after.length - before.length) < 0.01, `${before.length} drawn, ${after.length} plotted`);
});

test('plotSVG loses no visible stroke and invents none on registered pieces', () => {
  for (const name of ['contours', 'inversion', 'packing']) {
    const source = renderVector(registered[name], { seed: 1 }).svg;
    const { svg, before, after } = plotSVG(source);
    assert.ok(after.penUp < before.penUp * 0.7, `${name}: pen-up travel falls by 30% or more`);

    const grid = (tags) => {
      const cells = new Map();
      for (const t of tags) {
        for (const [x, y] of strokeSamples(dOf(t))) {
          const key = `${Math.floor(x / 2)},${Math.floor(y / 2)}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push([x, y]);
        }
      }
      return (x, y) => {
        const cx = Math.floor(x / 2), cy = Math.floor(y / 2);
        for (let i = cx - 1; i <= cx + 1; i++) {
          for (let k = cy - 1; k <= cy + 1; k++) {
            for (const p of cells.get(`${i},${k}`) || []) if (Math.hypot(p[0] - x, p[1] - y) <= 1) return true;
          }
        }
        return false;
      };
    };
    const original = pathTags(source), kept = grid(strokeTags(svg)), drawn = grid(strokeTags(source));
    let lost = 0, invented = 0;
    original.forEach((tag, index) => {
      if (!tag.includes('fill="none"')) return;
      for (const [x, y] of strokeSamples(dOf(tag))) {
        if (kept(x, y)) continue;
        const hidden = original.slice(index + 1).some((f) => !f.includes('fill="none"') && insidePath(f, x, y));
        if (!hidden) lost++;
      }
    });
    for (const tag of strokeTags(svg)) {
      for (const [x, y] of strokeSamples(dOf(tag))) if (!drawn(x, y)) invented++;
    }
    assert.equal(lost, 0, `${name}: visible samples lost`);
    assert.equal(invented, 0, `${name}: samples off every original stroke`);
  }
});

test('VectorSurface enforces positive dimensions, ignores out-of-range style or non-finite arc values, and refuses negative ellipse radii', () => {
  assert.throws(() => new VectorSurface({ w: 0, h: 100 }), /VectorSurface: size must be \{ w, h \}/);
  assert.throws(() => new VectorSurface({ w: 100, h: -10 }), /VectorSurface: size must be \{ w, h \}/);
  const vs = new VectorSurface({ w: 100, h: 100 });
  vs.globalAlpha = 0.5;
  vs.globalAlpha = NaN;
  vs.globalAlpha = -0.5;
  assert.equal(vs.globalAlpha, 0.5);
  vs.lineWidth = 2;
  vs.lineWidth = -5;
  vs.lineWidth = 0;
  assert.equal(vs.lineWidth, 2);
  vs.beginPath();
  vs.arc(50, 50, 10, 0, Infinity);
  vs.stroke();
  assert.equal(vs.markCount, 0, 'non-finite arc sweep is ignored like Canvas2D');
  assert.throws(() => vs.ellipse(50, 50, -10, 10, 0, 0, Math.PI), /ellipse: radii must be non-negative/);
});

test('VectorSurface formats large finite coordinates without 32-bit overflow, NaN, or stripped integer zeros', () => {
  const cases = [
    [2147483648.5, '2147483648.5'],
    [-2147483648.5, '-2147483648.5'],
    [3000000000.25, '3000000000.25'],
    [1e12 + 0.25, '1000000000000.25'],
    [-1e12 - 0.5, '-1000000000000.5'],
    [1e15 + 0.5, '1000000000000000.5'],
    [1e16, '10000000000000000'],
    [1e20, '100000000000000000000'],
    [1e21, '1e+21'],
    [1e305, '1e+305'],
    [-1e305, '-1e+305'],
  ];
  for (const [value, expected] of cases) {
    const g = S();
    g.beginPath(); g.moveTo(value, 0); g.lineTo(0, value); g.stroke();
    const d = firstPathD(g.toSVG());
    assert.equal(d, `M${expected} 0L0 ${expected}`, `coordinate ${value}`);
    assert.ok(!d.includes('NaN') && !d.includes('--'), `valid SVG number for ${value}`);
  }
});

test('VectorSurface roundRect supports elliptical radii, proportional scaling, negative dimensions and Canvas2D validation', () => {
  // Elliptical corner radius object ({ x, y }) and mixed arrays.
  const ell = S();
  ell.beginPath(); ell.roundRect(0, 0, 40, 20, [{ x: 12, y: 6 }, 0, 0, 0]); ell.fill();
  assert.equal(firstPathD(ell.toSVG()), 'M12 0L40 0L40 20L0 20L0 6A12 6 0 0 1 12 0Z');

  // Asymmetric radii keep full size when adjacent corners are zero, and scale proportionally when they collide.
  const asym = S();
  asym.beginPath(); asym.roundRect(0, 0, 100, 40, [40, 0, 0, 0]); asym.fill();
  const asymArcs = parsePath(firstPathD(asym.toSVG())).filter((part) => part.cmd === 'A');
  assert.equal(asymArcs.length, 1);
  assert.deepEqual(asymArcs[0].nums, [40, 40, 0, 0, 1, 40, 0], 'single corner keeps full radius 40 instead of clamping to min(w,h)/2');
  const scaled = S();
  scaled.beginPath(); scaled.roundRect(0, 0, 100, 40, [30, 90, 0, 0]); scaled.fill();
  const scaledArcs = parsePath(firstPathD(scaled.toSVG())).filter((part) => part.cmd === 'A');
  assert.equal(scaledArcs.length, 2);
  assert.ok(Math.abs(scaledArcs[0].nums[0] - 40) < 1e-4, 'top-right radius scales by 4/9 to 40');
  assert.ok(Math.abs(scaledArcs[1].nums[0] - 40 / 3) < 1e-3, 'top-left radius scales by 4/9 to 13.3333');

  // Negative width and/or height keep geometry inside the box, round the visual upper-left corner, and flip winding on single reflection.
  const signedArea = (pts) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
      a += x0 * y1 - x1 * y0;
    }
    return a / 2;
  };
  for (const [x, y, w, h, sign] of [
    [0, 0, 40, 20, 1],
    [40, 0, -40, 20, -1],
    [0, 20, 40, -20, -1],
    [40, 20, -40, -20, 1],
  ]) {
    const g = S();
    g.beginPath(); g.roundRect(x, y, w, h, [10, 0, 0, 0]); g.fill();
    const d = firstPathD(g.toSVG());
    const pts = samplePoints(d, 24);
    const b = bbox(pts);
    assert.ok(b.x0 >= -1e-6 && b.x1 <= 40 + 1e-6 && b.y0 >= -1e-6 && b.y1 <= 20 + 1e-6, `inside [0,40]x[0,20] for (${x},${y},${w},${h})`);
    assert.equal(Math.sign(signedArea(pts)), sign, `winding sign for (${x},${y},${w},${h})`);
    assert.ok(pts.every(([px, py]) => px > 1 || py > 1), `visual upper-left (0,0) is rounded for (${x},${y},${w},${h})`);
  }

  // Iterable radii, non-finite no-ops, and RangeError refusals.
  const iter = S();
  iter.beginPath(); iter.roundRect(0, 0, 20, 10, new Float64Array([4, 2])); iter.stroke();
  assert.equal(parsePath(firstPathD(iter.toSVG())).filter((part) => part.cmd === 'A').length, 4);

  const ignored = S();
  ignored.beginPath();
  ignored.roundRect(NaN, 0, 20, 10, 4);
  ignored.roundRect(0, 0, 20, 10, Infinity);
  ignored.roundRect(0, 0, 20, 10, [{ x: NaN, y: 2 }]);
  ignored.fill();
  assert.equal(ignored.markCount, 0);

  const bad = S();
  assert.throws(() => bad.roundRect(0, 0, 20, 10, -1), RangeError);
  assert.throws(() => bad.roundRect(0, 0, 20, 10, [{ x: 2, y: -1 }]), RangeError);
  assert.throws(() => bad.roundRect(0, 0, 20, 10, []), RangeError);
  assert.throws(() => bad.roundRect(0, 0, 20, 10, [1, 2, 3, 4, 5]), RangeError);
});

test('VectorSurface supports recorded Path2D in fill, stroke and clip with CTM, addPath, active-path isolation and opaque refusal', () => {
  const { installPath2D } = require('../tools/piece-input.js');
  const P2D = installPath2D();
  const rounded = new P2D();
  rounded.roundRect(0, 0, 20, 10, [4, { x: 6, y: 3 }]);
  const composed = new P2D('M 0 0 L 10 0 L 10 10 Z');
  composed.addPath(rounded, { a: 2, d: 2, e: 10, f: 5 });

  const g = S();
  g.beginPath(); g.moveTo(1, 2); g.lineTo(9, 2);
  g.save();
  g.translate(3, 4);
  g.clip(new P2D('M 0 0 L 60 0 L 60 40 L 0 40 Z'), 'evenodd');
  g.fillStyle = '#224466';
  g.fill(composed, 'evenodd');
  g.strokeStyle = '#aa3311';
  g.lineWidth = 2;
  g.stroke(rounded);
  g.fill(new P2D());
  g.stroke(new P2D());
  g.clip(new P2D());
  g.restore();

  // Active default path survives Path2D fill/stroke/clip untouched.
  g.lineTo(9, 12);
  g.fillStyle = '#008800';
  g.fill();

  const svg = g.toSVG();
  assert.equal(g.markCount, 3, 'empty Path2D emits nothing; composed fill, rounded stroke, and active path fill emit 3 marks');
  assert.match(svg, /<clipPath id="c0" clip-rule="evenodd"><path d="M3 4L63 4L63 44L3 44Z"\/><\/clipPath>/);
  assert.match(svg, /fill="#224466" fill-rule="evenodd"/);
  assert.match(svg, /A12 6 0 0 1 53 15/, 'addPath matrix scales elliptical roundRect radii inside Path2D');
  assert.match(svg, /stroke="#aa3311"/);
  assert.match(svg, /<path d="M1 2L9 2L9 12" fill="#008800"\/>/);

  // Opaque Path2D without recorded operations refuses by name; invalid arguments throw TypeError.
  const opaque = { [Symbol.toStringTag]: 'Path2D' };
  for (const method of ['fill', 'stroke', 'clip']) {
    assert.throws(() => S()[method](opaque), new RegExp(`vector surface: ${method}\\(Path2D\\) cannot inspect an opaque Path2D`));
    assert.throws(() => S()[method]({}), TypeError);
  }
  assert.throws(() => S().fill('bad-rule'), TypeError);
  assert.throws(() => S().fill(rounded, 'bad-rule'), TypeError);
  assert.throws(() => S().clip('bad-rule'), TypeError);
});

test('VectorSurface and nullSurface setTransform accept matrix objects, DOMMatrix2DInit fields and identity defaults', () => {
  for (const g of [S(), nullSurface({ w: 100, h: 100 })]) {
    g.translate(7, 11);
    g.scale(2, 3);
    const saved = g.getTransform();
    g.translate(50, -30);
    g.setTransform(saved);
    assert.deepEqual(g.getTransform(), saved);

    // Partial 2D dictionary defaults missing entries to identity.
    g.setTransform({ a: 2, d: 4, e: 10, f: 20 });
    assert.deepEqual(g.getTransform(), { a: 2, b: 0, c: 0, d: 4, e: 10, f: 20 });

    // DOMMatrix 4x4 field names and agreeing pairs.
    g.setTransform({ m11: 3, m12: 1, m21: -1, m22: 2, m41: 5, m42: 6 });
    assert.deepEqual(g.getTransform(), { a: 3, b: 1, c: -1, d: 2, e: 5, f: 6 });
    g.setTransform({ a: 2, m11: 2, b: 0, m12: -0, d: 5, m22: 5 });
    assert.deepEqual(g.getTransform(), { a: 2, b: 0, c: 0, d: 5, e: 0, f: 0 });

    // 0 args, undefined, null and {} reset to identity.
    for (const call of [() => g.setTransform(), () => g.setTransform(undefined), () => g.setTransform(null), () => g.setTransform({})]) {
      g.setTransform(4, 0, 0, 4, 8, 9);
      call();
      assert.deepEqual(g.getTransform(), { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    }

    // Non-finite entries are ignored like Canvas2D, leaving the current transform untouched.
    g.setTransform(2, 0, 0, 2, 5, 6);
    g.setTransform({ a: NaN, d: 1 });
    g.setTransform({ m41: Infinity });
    g.setTransform(1, 0, 0, Infinity, 0, 0);
    assert.deepEqual(g.getTransform(), { a: 2, b: 0, c: 0, d: 2, e: 5, f: 6 });

    // Conflicting 2D/4D fields and invalid argument shapes throw TypeError.
    assert.throws(() => g.setTransform({ a: 2, m11: 3 }), TypeError);
    assert.throws(() => g.setTransform({ f: 1, m42: 2 }), TypeError);
    assert.throws(() => g.setTransform(1), TypeError);
    assert.throws(() => g.setTransform('identity'), TypeError);
    assert.throws(() => g.setTransform([1, 0, 0, 1, 0, 0]), TypeError);
    assert.throws(() => g.setTransform(1, 0, 0, 1), TypeError);
  }

  // Baked SVG coordinates reflect the matrix object set via setTransform.
  const svg = S();
  svg.setTransform({ a: 2, d: 3, e: 10, f: 20 });
  svg.beginPath(); svg.moveTo(1, 1); svg.lineTo(2, 2); svg.stroke();
  assert.equal(firstPathD(svg.toSVG()), 'M12 23L14 26');
});
