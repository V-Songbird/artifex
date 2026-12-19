'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { page, printData } = require('../tools/contact-sheet.js');
const { loadExternal } = require('../tools/piece-input.js');
const { validate } = require('../core/piece.js');
const { nullSurface } = require('../tools/bench.js');

const PRINT_FILE = path.join(__dirname, 'fixtures', 'print-characterization-synthetic.txt');
const PRINT = printData(fs.readFileSync(PRINT_FILE, 'utf8'), PRINT_FILE);

const rgbaImage = (width, height, rgba) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(rgba(x, y), (y * width + x) * 4);
  return { width, height, data };
};
const near = (got, want, what, eps = 1e-9) => assert.ok(Math.abs(got - want) < eps, `${what}: ${got}, not ${want}`);

const pngBytes = ({ width, height, data }) => {
  const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0); out.write(type, 4, 'latin1'); body.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  const rows = Array.from({ length: height }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(data.subarray(y * width * 4, (y + 1) * width * 4))]));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};

const greyImage = (width, height, grey, alpha = 255) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([grey(x, y), grey(x, y), grey(x, y), alpha], (y * width + x) * 4);
  }
  return { width, height, data };
};

const SHADOWED_GLOBALS = [
  'MessageChannel', 'Worker', 'OffscreenCanvas', 'OfflineAudioContext', 'AudioContext',
  'Blob', 'URL', 'Image', 'createImageBitmap', 'setTimeout', 'clearTimeout', 'setImmediate',
  'requestAnimationFrame', 'cancelAnimationFrame', 'fetch', 'process', 'Buffer', 'global',
];

function runSheetInNativeRealm(script, baseEnv, globals) {
  const extraKeys = Object.keys(globals).filter((k) => (
    k !== 'document' && k !== 'window' && k !== 'performance' && k !== 'console' && k !== 'globalThis'
    && k !== 'Math' && k !== 'Float32Array' && k !== 'Float64Array' && k !== 'Uint8ClampedArray' && k !== 'Promise'
    && !SHADOWED_GLOBALS.includes(k) && /^[A-Za-z_$][\w$]*$/.test(k)
  ));
  const envView = {
    document: baseEnv.document,
    window: baseEnv.window,
    performance: Object.prototype.hasOwnProperty.call(globals, 'performance') ? globals.performance : baseEnv.performance,
    console: Object.prototype.hasOwnProperty.call(globals, 'console') ? globals.console : baseEnv.console,
  };
  for (const k of SHADOWED_GLOBALS) {
    envView[k] = Object.prototype.hasOwnProperty.call(globals, k) ? globals[k] : undefined;
  }
  for (const k of extraKeys) envView[k] = globals[k];
  const realGlobal = globalThis;
  const scopedGlobalThis = new Proxy(envView, {
    get(target, prop) {
      return Object.prototype.hasOwnProperty.call(target, prop) ? target[prop] : realGlobal[prop];
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
    deleteProperty(target, prop) {
      delete target[prop];
      return true;
    },
  });
  envView.globalThis = scopedGlobalThis;
  const paramNames = ['globalThis', 'document', 'window', 'performance', 'console', ...SHADOWED_GLOBALS, ...extraKeys];
  const paramValues = paramNames.map((k) => envView[k]);
  const fn = new Function(...paramNames, `${script}\nreturn { __mods: typeof __mods !== 'undefined' ? __mods : undefined, __cache: typeof __cache !== 'undefined' ? __cache : undefined };`);
  return fn(...paramValues);
}

const runStrip = (strip, globals = {}, name = 'readout', paramNames = [], count = 3, external = null, reference = null, box = null, views = null, paint = null, soundReference = null, planned = null, takes = null) => {
  const script = [...page([].concat(name), count, 1, paramNames, external, box, strip, reference, null, views, soundReference, false, planned).matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  const reads = [], cells = [], elements = [], draws = [];
  const element = (tag) => {
    const el = { tag, children: [], style: { setProperty() {} }, setAttribute() {}, appendChild(child) { el.children.push(child); }, decode: async () => {} };
    elements.push(el);
    return el;
  };
  const canvas = () => Object.assign(element('canvas'), {
    width: 300, height: 150,
    getContext(_type, options) {
      const g = Object.assign(nullSurface({ w: this.width, h: this.height }), { canvas: this, drawImage: (...args) => draws.push({ canvas: this, args }), fillText() {} });
      g.fillRect = (...args) => draws.push({ canvas: this, fill: g.fillStyle, args });
      g.getImageData = (x, y, w, h) => {
        reads.push({ canvas: this, options, rect: [x, y, w, h] });
        return { width: w, height: h, data: paint ? paint(w, h, this) : new Uint8ClampedArray(w * h * 4) };
      };
      if (takes) for (const key of ['fillStyle', 'strokeStyle']) {
        let kept = g[key];
        Object.defineProperty(g, key, { get: () => kept, set: (s) => { if (takes(s)) kept = s; }, configurable: true });
      }
      return g;
    },
  });
  const document = {
    getElementById: element, createTextNode: element, querySelectorAll: () => [],
    createElement: (tag) => { const el = tag === 'canvas' ? canvas() : element('div' === tag ? 'div' : tag); if (tag === 'canvas') cells.push(el); return el; },
    currentScript: { textContent: script },
  };
  const window = {};
  // Execute the standalone serialized script in a native V8 lexical closure
  // (20x faster than node:vm Contextify global proxy interceptors) while
  // shadowing non-browser Node globals and exposing __cache on context.
  const exported = runSheetInNativeRealm(script, { document, window, performance, console }, globals);
  const context = Object.assign({ document, window, performance, Uint8ClampedArray, console, ...globals }, exported);
  return { window, reads, cells, elements, draws, context };
};

const TOUCHING = path.join(__dirname, 'fixtures', 'touching-film.cjs');
let cachedTouchingExt = null;
const touchingExternal = () => (cachedTouchingExt ||= loadExternal(TOUCHING));
const touching = () => validate(touchingExternal().piece);

const greys = (levels) => {
  const seen = new Map();
  return (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w < 2) return d;
    if (!seen.has(canvas)) seen.set(canvas, seen.size);
    const v = levels(seen.get(canvas));
    for (let i = 0; i < w * h; i++) d.fill(v, 4 * i, 4 * i + 3), d[4 * i + 3] = 255;
    return d;
  };
};

module.exports = {
  PRINT_FILE, PRINT, rgbaImage, greyImage, pngBytes, near, greys, runStrip,
  TOUCHING, touchingExternal, touching,
};
