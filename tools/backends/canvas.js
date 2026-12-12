'use strict';

// A parity backend that draws a piece in Node through a Canvas2D package the
// caller has installed: skia-canvas, @napi-rs/canvas or canvaskit-wasm, the
// first found in that order. Artifex depends on none of them. The package is
// looked for from the caller's directory first, then from the library's own.
//
//   node "<library root>/tools/parity.js" --a edge --b "<library root>/tools/backends/canvas.js"
//
// draw(piece, { seed, at, scale }) draws one frame as the page's still export
// does: the piece is validated and solved with its seed, and drawn at playhead
// `at` (0 to 1 across a timed piece, not seconds) with { scale, export: true }.
// It resolves to { width, height, rgba }, rgba unpremultiplied as getImageData
// hands it over.
//
// NOTHING IS DROPPED SILENTLY. The piece draws on the package's own 2D context
// through a guard that throws { code: 'unsupported', call } when the piece
// reads a Canvas2D member the package lacks, sets one it does not have, sets an
// enumerated value it does not keep (plus-lighter, say), or calls a method that
// throws inside the package. Path2D, ImageData and DOMMatrix are the package's
// own while a frame is drawn; one the package lacks throws { code: 'unsupported' }
// when made. A canvas the piece or core makes through
// g.canvas.ownerDocument.createElement('canvas') is the package's and guarded
// the same way.

const path = require('node:path');
const { createRequire } = require('node:module');
const { validate, solve } = require('../../core/piece.js');
const { drawFrame } = require('../../core/render.js');
const { callerDirectory } = require('../piece-input.js');

const PACKAGES = ['skia-canvas', '@napi-rs/canvas', 'canvaskit-wasm'];

// Members that only describe the context (getContextAttributes, isContextLost) are left out:
// core reads them with typeof and its fallback draws the same pixels.
const METHODS = new Set(['save', 'restore', 'reset', 'scale', 'rotate', 'translate', 'transform', 'getTransform', 'setTransform', 'resetTransform',
  'createLinearGradient', 'createRadialGradient', 'createConicGradient', 'createPattern', 'clearRect', 'fillRect', 'strokeRect', 'beginPath', 'fill', 'stroke', 'clip',
  'isPointInPath', 'isPointInStroke', 'drawFocusIfNeeded', 'fillText', 'strokeText', 'measureText', 'drawImage', 'createImageData', 'getImageData', 'putImageData',
  'setLineDash', 'getLineDash', 'closePath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'bezierCurveTo', 'arcTo', 'rect', 'roundRect', 'arc', 'ellipse']);
const PROPERTIES = new Set(['globalAlpha', 'globalCompositeOperation', 'imageSmoothingEnabled', 'imageSmoothingQuality', 'strokeStyle', 'fillStyle',
  'shadowOffsetX', 'shadowOffsetY', 'shadowBlur', 'shadowColor', 'filter', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashOffset',
  'font', 'textAlign', 'textBaseline', 'direction', 'letterSpacing', 'fontKerning', 'fontStretch', 'fontVariantCaps', 'textRendering', 'wordSpacing']);
// Keywords a browser keeps as given; a package that reads back something else dropped them.
// A filter is a CSS expression a package may write back in another form, so only 'none' read back for one that is not counts as dropped.
const KEPT = new Set(['globalCompositeOperation', 'lineCap', 'lineJoin', 'textAlign', 'textBaseline', 'direction', 'imageSmoothingQuality',
  'fontKerning', 'fontStretch', 'fontVariantCaps', 'textRendering']);
const GLOBALS = ['Path2D', 'ImageData', 'DOMMatrix'];

const unsupported = (call, why) => Object.assign(new Error(`canvas: the installed package cannot draw ${call}${why ? ' (' + why + ')' : ''}`), { code: 'unsupported', call });

/** The first package of PACKAGES that resolves from `dirs`: { name, version, file } or null. Loads nothing. */
function find(dirs = [callerDirectory(), path.join(__dirname, '..', '..')]) {
  for (const name of PACKAGES) {
    for (const dir of dirs) {
      let file;
      try { file = createRequire(path.join(dir, 'noop.js')).resolve(name); } catch { continue; }
      return { name, version: versionOf(name, file), file };
    }
  }
  return null;
}

/** The version in the package.json of `name` that holds `file`, or null. */
function versionOf(name, file) {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    try {
      const pj = require(path.join(dir, 'package.json'));
      if (pj.name === name) return pj.version ?? null;
    } catch { /* no package.json at this level */ }
  }
  return null;
}

/** The refusal when no package is found. */
function missing(dir = callerDirectory()) {
  return Object.assign(new Error(`canvas: no Node raster package is installed, looked for ${PACKAGES.join(', ')}; `
    + `run npm install skia-canvas in ${dir}, or draw with Edge; nothing was drawn`), { code: 'no-node-raster' });
}

let opened = null;

/** The found package as { name, version, create(w, h), classes }, loaded once. */
async function open(found = find()) {
  if (!found) throw missing();
  if (opened && opened.file === found.file) return opened;
  const mod = require(found.file);
  let create, classes;
  if (found.name === 'canvaskit-wasm') {
    const ck = await mod();
    create = (w, h) => ck.MakeCanvas(w, h);
    classes = { ImageData: ck.ImageData };
  } else if (found.name === '@napi-rs/canvas') {
    create = (w, h) => mod.createCanvas(w, h);
    classes = mod;
  } else {
    create = (w, h) => new mod.Canvas(w, h);
    classes = mod;
  }
  opened = { ...found, create, classes };
  return opened;
}

/** A canvas of the package whose ownerDocument makes more of them and whose 2D context is guarded. */
function guardedCanvas(pkg, w, h) {
  const canvas = pkg.create(w, h);
  const document = { createElement: (tag) => { if (String(tag).toLowerCase() !== 'canvas') throw unsupported(`createElement('${tag}')`); return guardedCanvas(pkg, 300, 150); } };
  const contexts = new WeakMap();
  const getContext = canvas.getContext;
  Object.defineProperty(canvas, 'ownerDocument', { value: document, configurable: true });
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value(type, ...rest) {
      if (type !== '2d') throw unsupported(`getContext('${type}')`);
      const raw = getContext.call(canvas, type, ...rest);
      if (!raw) return raw;
      if (!contexts.has(raw)) contexts.set(raw, guard(raw, canvas, pkg.name));
      return contexts.get(raw);
    },
  });
  return canvas;
}

/** The package's context `target` behind a Proxy that throws unsupported instead of dropping a call. */
function guard(target, canvas, name) {
  const bound = new Map();
  // An empty shell stands behind the Proxy, so a read-only own `canvas` on target cannot bind what get returns.
  return new Proxy({}, {
    has: (shell, prop) => prop === 'canvas' || prop in target,
    getPrototypeOf: () => Object.getPrototypeOf(target),
    get(shell, prop) {
      if (prop === 'canvas') return canvas;
      if (typeof prop === 'string' && (METHODS.has(prop) || PROPERTIES.has(prop)) && !(prop in target)) throw unsupported(prop);
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (!bound.has(prop)) {
        bound.set(prop, function (...args) {
          try { return value.apply(target, args); } catch (error) {
            if (error && error.code === 'unsupported') throw error;
            throw unsupported(String(prop), `${name} threw: ${error && error.message || error}`);
          }
        });
      }
      return bound.get(prop);
    },
    set(shell, prop, value) {
      if (typeof prop === 'string' && PROPERTIES.has(prop)) {
        if (!(prop in target)) throw unsupported(prop);
        Reflect.set(target, prop, value, target);
        const kept = target[prop];
        if (typeof value === 'string' && (KEPT.has(prop) ? kept !== value : prop === 'filter' && kept === 'none' && value.trim() !== 'none')) throw unsupported(`${prop} = ${value}`, `${name} kept ${kept}`);
        return true;
      }
      return Reflect.set(target, prop, value, target);
    },
  });
}

/** Run `fn`, synchronous so no other frame can start before the restore, with the package's Path2D, ImageData and DOMMatrix as globals, restoring the ones there were. */
function withGlobals(pkg, fn) {
  const before = GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const key of GLOBALS) {
    const own = pkg.classes && pkg.classes[key];
    const value = typeof own === 'function' ? own : function () { throw unsupported(`new ${key}`); };
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  try { return fn(); } finally {
    for (const [key, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

/** One frame of `piece`, as the parity module backend shape describes, through the package already opened or the one found now. */
async function draw(piece, { seed, at, scale = 1 } = {}) {
  const pkg = opened ?? await open();
  const p = validate(piece);
  const solved = solve(p, seed, {});
  if (solved.stages.error) throw new Error(`canvas: build stage ${solved.stages.error.stage} threw: ${solved.stages.error.message}`);
  const width = Math.round(p.size.w * scale), height = Math.round(p.size.h * scale);
  const canvas = guardedCanvas(pkg, width, height);
  const g = canvas.getContext('2d');
  return withGlobals(pkg, () => {
    drawFrame(g, p, solved, at, { scale, export: true, createCanvas: (w, h) => guardedCanvas(pkg, w, h) });
    const { data } = g.getImageData(0, 0, width, height);
    return { width, height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.length) };
  });
}

module.exports = { draw, find, open, missing, versionOf, PACKAGES };
