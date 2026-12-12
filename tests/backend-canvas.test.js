'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const canvas = require('../tools/backends/canvas.js');

// A stand-in skia-canvas in a temporary node_modules: a 2D context that fills
// rectangles in one flat colour, keeps no plus-lighter, keeps a blur filter in
// its own spelling and drops any other to 'none', has no shadowBlur and no
// roundRect, and throws from explode(). The package exports no Path2D.
const STUB = `'use strict';
class Context {
  constructor(canvas) { this.canvas = canvas; this.fillStyle = '#000000'; this.lineWidth = 1; this.op = 'source-over'; }
  get globalCompositeOperation() { return this.op; }
  set globalCompositeOperation(v) { if (v !== 'plus-lighter') this.op = v; }
  get filter() { return this.f || 'none'; }
  set filter(v) { this.f = v.startsWith('blur(') ? v.replace(/\s+/g, '') : 'none'; }
  save() {} restore() {} scale() {}
  fillRect(x, y, w, h) {
    const c = this.canvas, n = parseInt(this.fillStyle.slice(1), 16);
    for (let py = y; py < y + h; py++) for (let px = x; px < x + w; px++) {
      const i = (py * c.width + px) * 4;
      c.data.set([n >> 16, (n >> 8) & 255, n & 255, 255], i);
    }
  }
  getImageData(x, y, w, h) { return { width: w, height: h, data: this.canvas.data }; }
  explode() { throw new Error('boom'); }
}
class Canvas {
  constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); this.ctx = new Context(this); }
  getContext(type) { return type === '2d' ? this.ctx : null; }
}
module.exports = { Canvas, Context };
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-backend-canvas-'));
const pkgDir = path.join(dir, 'node_modules', 'skia-canvas');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'skia-canvas', version: '0.0.1-stub', main: 'index.js' }));
fs.writeFileSync(path.join(pkgDir, 'index.js'), STUB);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Each test that draws opens the stand-in itself, so it passes run alone with --test-name-pattern.
const stub = () => canvas.open(canvas.find([dir]));
const piece = (draw, extra = {}) => ({ name: 'probe', size: { w: 4, h: 2 }, seed: 1, outputs: ['raster'], draw, ...extra });

test('canvas: with no package installed, the backend refuses with no-node-raster and the install command', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-backend-none-'));
  try {
    assert.equal(canvas.find([empty]), null);
    await assert.rejects(canvas.open(null), (error) => {
      assert.equal(error.code, 'no-node-raster');
      assert.match(error.message, /^canvas: no Node raster package is installed, looked for skia-canvas, @napi-rs\/canvas, canvaskit-wasm; run npm install skia-canvas in .+; nothing was drawn$/);
      return true;
    });
  } finally { fs.rmSync(empty, { recursive: true, force: true }); }
});

test('canvas: find names the first package that resolves from the directories given, with its version, loading nothing', () => {
  const found = canvas.find([dir]);
  assert.equal(found.name, 'skia-canvas');
  assert.equal(found.version, '0.0.1-stub');
  assert.equal(found.file, path.join(pkgDir, 'index.js'));
  assert.equal(require.cache[found.file], undefined, 'find only resolves');
});

test('canvas: draw hands the piece the package\'s own 2D context and returns its pixels row by row', async () => {
  const pkg = await stub();
  const { Context } = require(pkg.file);
  let seen;
  const frame = await canvas.draw(piece((g) => {
    seen = { own: g instanceof Context, doc: typeof g.canvas.ownerDocument.createElement };
    g.fillStyle = '#102030';
    g.fillRect(0, 0, 4, 2);
    g.fillStyle = '#ff8000';
    g.fillRect(1, 1, 1, 1);
  }), { seed: 1, at: 1, scale: 1 });
  assert.deepEqual(seen, { own: true, doc: 'function' });
  assert.equal(frame.width, 4);
  assert.equal(frame.height, 2);
  assert.ok(frame.rgba instanceof Uint8Array);
  assert.deepEqual([...frame.rgba.subarray(0, 4)], [0x10, 0x20, 0x30, 255]);
  assert.deepEqual([...frame.rgba.subarray(20, 24)], [255, 128, 0, 255], 'the pixel at (1, 1) is the fifth of eight');
});

test('canvas: what the package cannot draw throws unsupported with the call, never a silent drop', async (t) => {
  await stub();
  const unsupported = (call) => (error) => {
    assert.equal(error.code, 'unsupported');
    assert.equal(error.call, call);
    return true;
  };
  await t.test('a method the package lacks', () => assert.rejects(canvas.draw(piece((g) => g.roundRect(0, 0, 1, 1, 1)), { seed: 1, at: 1 }), unsupported('roundRect')));
  await t.test('a property the package lacks, set', () => assert.rejects(canvas.draw(piece((g) => { g.shadowBlur = 4; }), { seed: 1, at: 1 }), unsupported('shadowBlur')));
  await t.test('a property the package lacks, read', () => assert.rejects(canvas.draw(piece((g) => g.letterSpacing), { seed: 1, at: 1 }), unsupported('letterSpacing')));
  await t.test('an enumerated value the package does not keep', () => assert.rejects(canvas.draw(piece((g) => { g.globalCompositeOperation = 'plus-lighter'; }), { seed: 1, at: 1 }),
    unsupported('globalCompositeOperation = plus-lighter')));
  await t.test('a method that throws inside the package', () => assert.rejects(canvas.draw(piece((g) => g.explode()), { seed: 1, at: 1 }), unsupported('explode')));
  await t.test('a class the package lacks', () => assert.rejects(canvas.draw(piece(() => new Path2D()), { seed: 1, at: 1 }), unsupported('new Path2D')));
  await t.test('a canvas made through ownerDocument is guarded too', () => assert.rejects(canvas.draw(piece((g) => {
    const c = g.canvas.ownerDocument.createElement('canvas');
    c.width = 2;
    c.height = 2;
    c.getContext('2d').roundRect(0, 0, 1, 1, 1);
  }), { seed: 1, at: 1 }), unsupported('roundRect')));
  await t.test('a filter the package reads back as none', () => assert.rejects(canvas.draw(piece((g) => { g.filter = 'drop-shadow(1px 2px 3px #000)'; }), { seed: 1, at: 1 }),
    unsupported('filter = drop-shadow(1px 2px 3px #000)')));
  await t.test('a filter the package keeps in its own spelling passes', async () => assert.equal((await canvas.draw(piece((g) => { g.filter = 'blur( 1px )'; }), { seed: 1, at: 1 })).width, 4));
  await t.test('a value it keeps passes', async () => {
    const frame = await canvas.draw(piece((g) => { g.globalCompositeOperation = 'multiply'; g.fillRect(0, 0, 1, 1); }), { seed: 1, at: 1 });
    assert.equal(frame.width, 4);
  });
});

test('canvas: the globals a frame lends are taken back, even when the frame throws', async () => {
  await stub();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'Path2D');
  await assert.rejects(canvas.draw(piece(() => new ImageData(1, 1)), { seed: 1, at: 1 }), { code: 'unsupported', call: 'new ImageData' });
  assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'Path2D'), before);
});

test('canvas: parity reads the backend as a module backend, counting each unsupported call', async () => {
  await stub();
  const { backend } = require('../tools/parity.js');
  const side = backend(require.resolve('../tools/backends/canvas.js'), process.cwd());
  const frames = await side.frames({ name: 'probe', piece: piece((g) => g.roundRect(0, 0, 1, 1, 1)) }, [1], 1, 1);
  assert.deepEqual(frames, [{ unsupported: 'roundRect' }]);
});
