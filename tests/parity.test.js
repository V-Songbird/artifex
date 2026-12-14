'use strict';

// tools/parity.js: the distance between two raster backends, and the Canvas2D
// call corpus it measures them over. No browser: the backends here are modules.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const parity = require('../tools/parity.js');
const { uncomment } = require('../tools/js-comments.js');
const { loadExternal, installPath2D } = require('../tools/piece-input.js');
const { validate } = require('../core/piece.js');

const ROOT = path.join(__dirname, '..');
const BACKENDS = path.join(__dirname, 'fixtures', 'parity', 'backends');
const backend = (name) => path.join(BACKENDS, name + '.cjs');

/** Run main with --json and return its record; prose lines go to stderr. */
async function record(args) {
  const printed = [];
  const error = console.error;
  console.error = () => {};
  try { await parity.main([...args, '--json'], { cwd: ROOT, print: (line) => printed.push(line) }); }
  finally { console.error = error; }
  assert.equal(printed.length, 1, printed.join('\n'));
  return JSON.parse(printed[0]);
}

test('distance: a hand-measured pair, with a pixel exactly 2 levels apart not over 2', () => {
  const a = Uint8Array.from([0, 0, 0, 255, 10, 10, 10, 255]);
  const b = Uint8Array.from([2, 0, 0, 255, 10, 19, 10, 255]);
  const d = parity.distance(a, b, 2, 1);
  assert.equal(d.max, 9);
  assert.equal(d.mean, 1.375);
  assert.deepEqual(d.over, { 2: 0.5, 8: 0.5, 32: 0 });
  assert.equal(d.psnr.toFixed(4), '37.8675');
  const same = parity.distance(a, a, 2, 1);
  assert.deepEqual([same.max, same.mean, same.psnr], [0, 0, Infinity]);
  // Alpha counts as a channel: a pixel that differs only in alpha is 40 levels apart.
  assert.equal(parity.distance(Uint8Array.from([5, 5, 5, 255]), Uint8Array.from([5, 5, 5, 215]), 1, 1).over[32], 1);
  assert.throws(() => parity.distance(a, b.subarray(4), 2, 1), /a 2 x 1 frame has 8 bytes, got 8 and 4/);
  assert.throws(() => parity.distance(new Uint8Array(0), new Uint8Array(0), 0, 0), /at least 1 each, not 0 x 0/);
});

test('two copies of one module backend are 0 apart, with every frame compared', async () => {
  const r = await record(['--a', backend('flat'), '--b', backend('flat'), '--pieces', 'paths,clip,drift']);
  assert.deepEqual(r.pieces.map((p) => [p.name, p.frames.map((f) => f.at)]), [['paths', [1]], ['clip', [1]], ['drift', [0, 0.5, 1]]]);
  assert.deepEqual(r.totals, { frames: 5, compared: 5, max: 0, mean: 0, over: { 2: 0, 8: 0, 32: 0 }, psnr: null, unsupported: { a: {}, b: {} } });
});

test('a backend one pixel off is a non-zero distance', async () => {
  const r = await record(['--a', backend('flat'), '--b', backend('shifted'), '--pieces', 'paths']);
  const [f] = r.pieces[0].frames;
  assert.ok(f.max > 32 && f.mean > 0 && f.over[2] > 0.5 && f.psnr > 0 && f.psnr < 30, JSON.stringify(f));
  assert.equal(r.totals.compared, 1);
});

test('a frame a backend cannot draw keeps its place, names its call, and is counted', async () => {
  const r = await record(['--a', backend('flat'), '--b', backend('unsupported'), '--pieces', 'gradients,paths']);
  assert.deepEqual(r.pieces[0].frames, [{ at: 1, max: null, mean: null, over: null, psnr: null, unsupported: { a: [], b: ['createConicGradient'] } }]);
  assert.equal(r.pieces[1].frames[0].max, 0);
  assert.deepEqual([r.totals.frames, r.totals.compared, r.totals.unsupported], [2, 1, { a: {}, b: { createConicGradient: 1 } }]);
});

test('with no frame compared the totals say so, never identical', () => {
  const result = { a: 'a', b: 'b', ms: 0, pieces: [], totals: { frames: 1, compared: 0, max: null, mean: null, over: { 2: null, 8: null, 32: null }, psnr: null, unsupported: { a: {}, b: { fillText: 1 } } } };
  const [line] = parity.lines(result);
  assert.match(line, /0 of 1 frames compared, max -, mean -, over 2 -, over 8 -, over 32 -, lowest PSNR -; unsupported calls 0 from a, 1 from b/);
});

test('refusals: frames of different sizes, a throw other than unsupported, a missing backend, an unknown piece', async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-parity-'));
  try {
    const small = path.join(dir, 'small.cjs');
    fs.writeFileSync(small, `const { pattern } = require(${JSON.stringify(backend('flat'))});\nmodule.exports = { draw: async (p, o) => pattern(p, { ...o, scale: 0.5 }) };\n`);
    const broken = path.join(dir, 'broken.cjs');
    fs.writeFileSync(broken, 'module.exports = { draw: async () => { throw new Error("out of memory"); } };\n');
    await assert.rejects(parity.main(['--a', backend('flat'), '--b', small, '--pieces', 'paths'], { cwd: ROOT, print() {} }),
      /^Error: parity: paths at 1 is 160 x 120 from .*flat\.cjs and 80 x 60 from .*small\.cjs; frames of different sizes are not compared/);
    await assert.rejects(parity.main(['--a', backend('flat'), '--b', broken, '--pieces', 'paths'], { cwd: ROOT, print() {} }),
      /parity: backend .*broken\.cjs threw drawing paths at 1: out of memory/);
    const empty = path.join(dir, 'empty.cjs');
    fs.writeFileSync(empty, 'module.exports = { draw: async () => ({ width: 0, height: 0, rgba: new Uint8Array(0) }) };\n');
    await assert.rejects(parity.main(['--a', backend('flat'), '--b', empty, '--pieces', 'paths'], { cwd: ROOT, print() {} }),
      /drew paths at 1 as no \{ width, height, rgba \}.*width and height at least 1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => parity.backend('nowhere.cjs', ROOT), /^Error: parity: backend "nowhere\.cjs" is not edge, edge:<arg>,<arg> or a module that exists/);
  assert.throws(() => parity.backend('edge:', ROOT), /edge: names no Edge argument/);
  assert.throws(() => parity.piecesOf(['nothing-here'], ROOT), /no example or corpus piece called "nothing-here"/);
  assert.throws(() => parity.parseArgs(['--a', 'edge']), /^Error: parity: missing --b\nusage: node tools\/parity\.js /);
  assert.throws(() => parity.parseArgs(['--a', 'edge', '--b', 'edge', '--timeout-ms', '0']), /--timeout-ms takes a whole number/);
  assert.throws(() => parity.parseArgs(['--a', 'edge', '--b', 'edge', '--frames']), /unknown option --frames/);
});

test('an edge backend with arguments launches Edge with them', () => {
  assert.equal(parity.backend('edge', ROOT).label, 'edge');
  assert.equal(parity.backend('edge:--disable-gpu,--force-color-profile=srgb', ROOT).label, 'edge:--disable-gpu,--force-color-profile=srgb');
});

// ---------------------------------------------------------------------------
// The corpus covers every Canvas2D call core/ and examples/ make
// ---------------------------------------------------------------------------

// Every CanvasRenderingContext2D method, but the two that ask about the context
// itself and draw nothing.
const METHODS = ['arc', 'arcTo', 'beginPath', 'bezierCurveTo', 'clearRect', 'clip', 'closePath', 'createConicGradient', 'createImageData',
  'createLinearGradient', 'createPattern', 'createRadialGradient', 'drawFocusIfNeeded', 'drawImage', 'ellipse', 'fill', 'fillRect', 'fillText',
  'getImageData', 'getLineDash', 'getTransform', 'isPointInPath', 'isPointInStroke', 'lineTo', 'measureText', 'moveTo', 'putImageData',
  'quadraticCurveTo', 'rect', 'reset', 'resetTransform', 'restore', 'rotate', 'roundRect', 'save', 'scale', 'setLineDash', 'setTransform',
  'stroke', 'strokeRect', 'strokeText', 'transform', 'translate'];
const OPS = ['source-over', 'source-in', 'source-out', 'source-atop', 'destination-over', 'destination-in', 'destination-out', 'destination-atop',
  'lighter', 'copy', 'xor', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];

/**
 * What a source calls, read from its text with comments removed: each method
 * called as `.name(`, each compositing mode named as a string in a file that
 * sets globalCompositeOperation, a filter or shadow set, and `new Path2D`.
 * Array's fill and other same-named methods read as calls too, which only asks
 * the corpus for more.
 */
function callsIn(source, into = new Set()) {
  const s = uncomment(source);
  for (const m of METHODS) if (new RegExp('\\.' + m + '\\s*\\(').test(s)) into.add(m);
  if (/\.globalCompositeOperation\s*=(?!=)/.test(s)) for (const op of OPS) if (s.includes(`'${op}'`) || s.includes(`"${op}"`)) into.add('globalCompositeOperation=' + op);
  if (/\.filter\s*=(?!=)\s*['"`](?!none)/.test(s)) into.add('filter');
  if (/\.shadow(?:Blur|OffsetX|OffsetY)\s*=(?!=)/.test(s)) into.add('shadow');
  if (/\bnew Path2D\b/.test(s)) into.add('Path2D');
  return into;
}

/** Every call core/ and examples/ make. The vector surface writes SVG, not a canvas, so its file is left out. */
function used() {
  const calls = new Set();
  for (const dir of ['core', 'examples']) {
    for (const file of fs.readdirSync(path.join(ROOT, dir))) {
      if (!/\.c?js$/.test(file) || (dir === 'core' && file === 'surface-vector.js')) continue;
      callsIn(fs.readFileSync(path.join(ROOT, dir, file), 'utf8'), calls);
    }
  }
  return calls;
}

/**
 * A Canvas2D stand-in that records what a piece draws with: each method it
 * calls, each compositing mode, filter and shadow it sets, and each Path2D it
 * passes. Canvases the piece makes record into the same set.
 */
function recorder(w, h, calls) {
  const state = { globalCompositeOperation: 'source-over', filter: 'none', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0 };
  const results = {
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), createConicGradient: () => ({ addColorStop() {} }),
    createPattern: () => ({}), measureText: () => ({ width: 10 }), getLineDash: () => [], getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    createImageData: (iw, ih) => ({ width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }),
    getImageData: (x, y, iw, ih) => ({ width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }),
  };
  const document = { createElement: () => ({ width: 0, height: 0, getContext() { return recorder(this.width, this.height, calls); } }) };
  const canvas = { width: w, height: h, ownerDocument: document };
  return new Proxy({}, {
    get(_, key) {
      if (key === 'canvas') return canvas;
      if (Object.hasOwn(state, key)) return state[key];
      if (!METHODS.includes(key)) return undefined;
      return (...args) => {
        calls.add(key);
        if (args.some((a) => a instanceof globalThis.Path2D)) calls.add('Path2D');
        return results[key] ? results[key](...args) : undefined;
      };
    },
    set(_, key, value) {
      if (key === 'globalCompositeOperation') calls.add('globalCompositeOperation=' + value);
      if (key === 'filter' && value !== 'none') calls.add('filter');
      if (/^shadow(?:Blur|OffsetX|OffsetY)$/.test(key) && value) calls.add('shadow');
      state[key] = value;
      return true;
    },
  });
}

/** What the corpus pieces draw with, drawing each in Node; `leave` names pieces to leave out. */
function covered(leave = []) {
  installPath2D();
  const calls = new Set();
  for (const file of parity.corpus()) {
    if (leave.includes(path.basename(file, '.cjs'))) continue;
    const piece = validate(loadExternal(file, ROOT).piece);
    piece.draw(recorder(piece.size.w, piece.size.h, calls), {}, 1, { frame: 0, seconds: 0 });
  }
  return calls;
}

test('every corpus piece is a valid raster piece, named after its file', () => {
  const files = parity.corpus();
  assert.ok(files.length >= 11, files.join(', '));
  for (const file of files) {
    const piece = validate(loadExternal(file, ROOT).piece);
    assert.equal(piece.name, path.basename(file, '.cjs'), file);
    assert.deepEqual(piece.outputs, ['raster'], file);
  }
});

test('THE CORPUS DRAWS EVERY CANVAS2D CALL core/ AND examples/ MAKE, so a backend is measured on all of them', () => {
  const have = covered();
  const missing = [...used()].filter((call) => !have.has(call)).sort();
  assert.deepEqual(missing, [], `core/ or examples/ call ${missing.join(', ')}, which no piece in tests/fixtures/parity/ draws: add it to a corpus piece, or a piece of its own`);
  // And the families the corpus exists for, whether or not anything calls them yet.
  for (const call of ['arc', 'setLineDash', 'createLinearGradient', 'createRadialGradient', 'createConicGradient', 'clip', 'shadow', 'filter',
    'fillText', 'strokeText', 'drawImage', 'getImageData', 'putImageData', 'Path2D']) assert.ok(have.has(call), call);
});

test('the coverage check goes red when a corpus piece that alone draws a used call is left out', () => {
  const calls = used();
  const without = covered(['composite']);
  const missing = [...calls].filter((call) => !without.has(call));
  assert.ok(missing.includes('globalCompositeOperation=soft-light'), missing.join(', '));
  // A source that starts using a call nothing draws is read as using it.
  assert.ok(callsIn('g.isPointInStroke(1, 2); // g.isPointInPath(1, 2)').has('isPointInStroke'));
  assert.ok(!callsIn('// g.isPointInPath(1, 2)').has('isPointInPath'));
  assert.ok(callsIn("g.globalCompositeOperation = 'xor';").has('globalCompositeOperation=xor'));
  assert.ok(!callsIn("const mode = 'xor';").has('globalCompositeOperation=xor'));
  assert.ok(callsIn("g.filter = 'blur(2px)';").has('filter') && !callsIn("if (tex.filter === 'nearest') g.filter = 'none';").has('filter'));
});

test('parity CLI parser hardens values, bounds, duplicates, positional args and --json errors', async () => {
  const { spawnSync } = require('node:child_process');
  const tool = path.join(__dirname, '..', 'tools', 'parity.js');
  for (const [args, pattern] of [
    [['--a', '--b', 'edge'], /parity: --a needs a value/],
    [['--a', '', '--b', 'edge'], /parity: --a needs a value/],
    [['--a', 'edge', '--a', 'edge', '--b', 'edge'], /parity: give --a only once/],
    [['--a', 'edge', '--b', 'edge', '--b', 'edge'], /parity: give --b only once/],
    [['--a', 'edge', '--b', 'edge', '--pieces', 'a', '--pieces', 'b'], /parity: give --pieces only once/],
    [['--a', 'edge', '--b', 'edge', '--timeout-ms', '100', '--timeout-ms', '200'], /parity: give --timeout-ms only once/],
    [['--a', 'edge', '--b', 'edge', '--timeout-ms', '1e5'], /parity: --timeout-ms takes a whole number/],
    [['--a', 'edge', '--b', 'edge', '--timeout-ms', '2147483648'], /parity: --timeout-ms takes a whole number/],
    [['--a', 'edge', '--b', 'edge', 'extra'], /parity: unexpected argument "extra"/],
  ]) assert.throws(() => parity.parseArgs(args), pattern, args.join(' '));

  const bad = spawnSync(process.execPath, [tool, '--a', 'edge', '--b', 'edge', '--piec', 'paths', '--json'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  const rec = JSON.parse(bad.stdout.trim());
  assert.deepEqual(rec, { ok: false, error: { code: 'unknown-option', message: 'parity: unknown option --piec', got: '--piec', hint: '--pieces' } });
});
