'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { solve, validate } = require('../core/piece.js');
const { drawFrame } = require('../core/render.js');
const { nullSurface } = require('../tools/lib/null-surface.js');
const { fakeCanvas } = require('./fake-media.js');
const drift = validate(require('../examples/drift.js'));

// fakeCanvas handles opacity and copies but does not rasterize paths. Carry the
// ordered marks through each copy so an empty or frozen frame cannot pass.
function recorder(size) {
  const g = nullSurface(size);
  g.clearRect = () => { g.marks = []; g.images = []; };
  g.clearRect();
  for (const op of ['arc', 'fill', 'fillRect']) {
    g[op] = (...args) => g.marks.push([op, g.fillStyle, g.globalAlpha, ...args].join(':'));
  }
  g.drawImage = (src) => {
    g.images.push(src);
    // Both copies (opaque ground and finished frame) cover this whole surface.
    g.marks = src.getContext('2d').marks.slice();
  };
  return g;
}

test('drift keeps the same washes on a reused page canvas and a worker starting mid-film', (t) => {
  const old = globalThis.OffscreenCanvas;
  t.after(() => {
    if (old) globalThis.OffscreenCanvas = old;
    else delete globalThis.OffscreenCanvas;
    delete globalThis.__artifexFrameWorker;
  });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { fakeCanvas(Object.assign(this, { width, height }), recorder); }
  };
  const solved = solve(drift, 9, { strokes: 20 });
  const page = fakeCanvas({ width: 100, height: 70 }, recorder).getContext('2d');
  const frame = (g, at, scale) => {
    g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    drawFrame(g, drift, solved, at, { scale });
    assert.equal(g.images.length, 1);
    const [paper] = g.images;
    assert.deepEqual([paper.width, paper.height], [g.canvas.width, g.canvas.height]);
    const ink = paper.getContext('2d');
    assert.equal(ink.getContextAttributes().willReadFrequently, true);
    assert.deepEqual(ink.getTransform(), { a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 });
    const direct = recorder(drift.size);
    drawFrame(direct, drift, solved, at, { scale });
    assert.ok(g.marks.join('|') === direct.marks.join('|'), 'marks differ from a direct draw at ' + at);
    return paper;
  };
  const paper = frame(page, 0, 0.1);
  assert.ok(frame(page, 0.1, 0.1) === paper);
  assert.ok(frame(page, 0.6, 0.1) === paper);
  assert.equal(paper.getContext('2d').images.length, 1, 'the static ground was copied');
  page.canvas.width = 200;
  page.canvas.height = 140;
  frame(page, 1, 0.2);

  const measured = new Proxy(page, {});
  measured.clearRect(0, 0, 200, 140);
  drawFrame(measured, drift, solved, 1, { scale: 0.2 });
  assert.equal(measured.images.length, 0, 'a measurement proxy still sees individual marks');
  assert.ok(measured.marks.length > 0);

  globalThis.__artifexFrameWorker = true;
  const worker = new OffscreenCanvas(100, 70).getContext('2d');
  frame(worker, 0.6, 0.1);
  frame(worker, 0.25, 0.1);
});
