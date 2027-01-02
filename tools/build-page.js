#!/usr/bin/env node
'use strict';

// Build one self-contained HTML file: the live backend, the raster backend and
// the transport, around whichever pieces are handed to it.
//
// WHY A BUILD STEP RATHER THAN A DIFFERENT MODULE FORMAT. The single-file
// constraint is a DELIVERY target, not an authoring constraint. The core stays
// plain CommonJS that `node --test` runs directly, and this file pays the one
// cost of making it reachable from a browser.
//
// No dependencies, node: built-ins only.

const fs = require('node:fs');
const path = require('node:path');
const { loadExternal, shown, outputDirectory, errorAt, browserPath2D } = require('./piece-input.js');
const { blank, stripComments } = require('./js-comments.js');
const { saveWhole } = require('./lib/save.js');
require('./record.js').setErrorAt(errorAt);

const ROOT = path.join(__dirname, '..');
const requiresCache = new Map();
const wrapCache = new Map();
/**
 * The modules to bundle, DISCOVERED rather than listed.
 *
 * Deriving the list from the directories includes newly added examples and
 * their helper modules without a second registry to keep in sync.
 */
function modules() {
  const files = (dir) => fs.readdirSync(path.join(ROOT, dir))
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => dir + '/' + f);
  const examples = files('examples').filter((f) => f !== 'examples/index.js');
  // The built-in style modules an example draws with, and the ones they require.
  const styles = new Set();
  const visit = (id) => {
    for (const [, target] of requires(id)) {
      if (target.startsWith('skills/art/styles/') && !styles.has(target)) { styles.add(target); visit(target); }
    }
  };
  examples.forEach(visit);
  // index.js last: it requires the others.
  return [...files('core'), ...[...styles].sort(), ...examples, 'examples/index.js'];
}

const MODULES = modules();

// The core modules the page shell itself requires in html(). An external piece's
// page bundles reach() of these plus the library modules the piece reaches,
// omitting unreached core modules and all registered examples.
const SHELL_MODULES = [
  'core/piece.js',
  'core/render.js',
  'core/surface-vector.js',
  'core/webgpu-preview.js',
  'core/film.js',
  'core/export.js',
  'core/play.js',
  'core/sound.js',
  'core/rand.js',
];

// Library callers that load core/surface-vector.js at top level only for SVG
// exports, so an external page with no vector piece may omit it safely.
const OPTIONAL_CALLERS = {
  'core/surface-vector.js': new Set(['core/render.js', 'core/export.js']),
  'core/clip.js': new Set(['core/surface-vector.js']),
  'core/clipper2.js': new Set(['core/surface-vector.js']),
  'core/stroke-font.js': new Set(['core/captions.js']),
  'core/captions.js': new Set(['core/export.js']),
  'core/film.js': new Set(['core/export.js']),
  'core/flash.js': new Set(['core/export.js']),
  'core/image.js': new Set(['core/piece.js']),
  'core/finish.js': new Set(['core/piece.js', 'core/render.js', 'core/film.js', 'core/webgpu-preview.js']),
  'core/time.js': new Set(['core/piece.js']),
  'core/colour.js': new Set(['core/render.js']),
  'core/layer.js': new Set(['core/render.js']),
};

function externalPieces(external) {
  if (!external) return [];
  if (Array.isArray(external.pieces)) return external.pieces.map((entry) => entry && entry.piece).filter(Boolean);
  return external.piece ? [external.piece] : [];
}

/** Optional shell modules an external piece bundle does not need. */
function omittedOptional(external) {
  const omit = new Set();
  if (!external || !Array.isArray(external.library)) return omit;
  const pieces = externalPieces(external);
  if (!pieces.length) return omit;
  const pieceReached = new Set();
  const visitRequired = (id) => {
    if (pieceReached.has(id)) return;
    pieceReached.add(id);
    if (!MODULES.includes(id)) return;
    for (const [, target] of requires(id)) {
      if (OPTIONAL_CALLERS[target]?.has(id)) continue;
      visitRequired(target);
    }
  };
  external.library.forEach(visitRequired);
  const hasVector = pieces.some((p) => Array.isArray(p.outputs) && p.outputs.includes('vector'));
  const hasDynamic = pieces.some((p) => Boolean(p.time || p.play));
  const hasFinish = pieces.some((p) => Boolean(p.finish));
  if (!pieceReached.has('core/surface-vector.js') && !hasVector) {
    omit.add('core/surface-vector.js');
  }
  // The SVG download never calls plotSVG. Keep clipping for direct library users.
  if (!pieceReached.has('core/surface-vector.js')) {
    for (const id of ['core/clip.js', 'core/clipper2.js']) if (!pieceReached.has(id)) omit.add(id);
  }
  if (!pieceReached.has('core/webgpu-preview.js') && !pieces.some((p) => Boolean(p.preview))) {
    omit.add('core/webgpu-preview.js');
  }
  if (!pieceReached.has('core/stroke-font.js') && !pieceReached.has('core/captions.js')) {
    omit.add('core/stroke-font.js');
  }
  if (!pieceReached.has('core/captions.js') && !pieces.some((p) => Boolean(p.time))) {
    omit.add('core/captions.js');
  }
  if (!hasDynamic) {
    if (!pieceReached.has('core/film.js')) omit.add('core/film.js');
    if (!pieceReached.has('core/flash.js')) omit.add('core/flash.js');
  }
  if (!pieceReached.has('core/image.js') && !pieces.some((p) => Boolean(p.images || p.play))) {
    omit.add('core/image.js');
  }
  if (!pieceReached.has('core/finish.js') && !hasFinish) {
    omit.add('core/finish.js');
  }
  if (!pieceReached.has('core/time.js') && !hasDynamic) {
    omit.add('core/time.js');
  }
  if (!pieceReached.has('core/colour.js') && !hasFinish) {
    omit.add('core/colour.js');
  }
  if (!pieceReached.has('core/layer.js') && !hasFinish) {
    omit.add('core/layer.js');
  }
  if (!pieceReached.has('core/export.js') && !hasDynamic && !hasVector) {
    omit.add('core/export.js');
  }
  const hasPlay = pieces.some((p) => Boolean(p.play));
  let settled = false;
  while (!settled && omit.size) {
    settled = true;
    const roots = SHELL_MODULES.filter((id) => !omit.has(id)
      && (hasPlay || (id !== 'core/play.js' && id !== 'core/sound.js' && id !== 'core/rand.js')));
    for (const id of reach([...roots, ...external.library], omit)) {
      if (!MODULES.includes(id)) continue;
      for (const [, target] of requires(id)) {
        if (omit.has(target) && !OPTIONAL_CALLERS[target]?.has(id)) {
          omit.delete(target);
          settled = false;
        }
      }
    }
  }
  return omit;
}

function pageModules(external = null) {
  if (!external || !Array.isArray(external.library)) return MODULES;
  const omit = omittedOptional(external);
  const pieces = externalPieces(external);
  const hasPlay = !pieces.length || pieces.some((p) => Boolean(p.play));
  const shellRoots = SHELL_MODULES.filter((id) => !omit.has(id)
    && (hasPlay || (id !== 'core/play.js' && id !== 'core/sound.js' && id !== 'core/rand.js')));
  return reach([...shellRoots, ...external.library], omit);
}

/**
 * Resolve every require inside every bundled module exactly as the page's own
 * __resolve does, and refuse to write a bundle with a hole in it.
 *
 * Discovery above removes the fault class; this catches what discovery cannot:
 * a typo, or a module reaching outside the bundled directories. A build that
 * cannot produce a working page must say so instead of exiting 0.
 */
function checkResolvable(ids, omit = null) {
  const have = new Set(ids);
  const bad = [];
  for (const id of ids) {
    if (!MODULES.includes(id)) { bad.push(id + ' is asked for, but it is not a module in core/ or examples/, or a style module an example requires'); continue; }
    for (const [spec, target] of requires(id)) {
      if (omit && omit.has(target) && OPTIONAL_CALLERS[target]?.has(id)) continue;
      if (!have.has(target)) bad.push(id + ' requires ' + spec + ' -> ' + target + ', which is not bundled');
    }
  }
  if (bad.length) {
    throw new Error('build: this page would throw on load and render nothing.\n  ' + bad.join('\n  '));
  }
}

/** Each require in a library module, as [spec, id], resolved as the page's own __resolve does. */
function requires(id) {
  const file = path.join(ROOT, id);
  const stat = fs.statSync(file);
  const cached = requiresCache.get(id);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.deps;
  const resolve = (from, spec) => {
    if (spec[0] !== '.') return spec;
    const base = from.split('/').slice(0, -1);
    for (const part of spec.split('/')) {
      if (part === '.') continue;
      else if (part === '..') base.pop();
      else base.push(part);
    }
    return base.join('/');
  };
  const deps = extractRequires(fs.readFileSync(file, 'utf8')).map((spec) => [spec, resolve(id, spec)]);
  requiresCache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, deps });
  return deps;
}

/**
 * The module paths of the literal require('…') and require("…") calls in `src`,
 * node: built-ins left out. It matches over the source with its comments and
 * the text of its strings, templates and regular expressions blanked, so a
 * require written in any of those, or a member .require(), is not read as one.
 */
function extractRequires(src) {
  return [...blank(src).matchAll(/(?<![\w$.])require\s*\(\s*(['"])[^'"]*\1\s*\)/g)]
    .map((m) => { const at = m.index + m[0].indexOf(m[1]) + 1; return src.slice(at, m.index + m[0].lastIndexOf(m[1])); })
    .filter((spec) => !spec.startsWith('node:'));
}

/**
 * The library modules `ids` reach, themselves included, in bundle order: what
 * a bundle needs for a caller that requires only those. An id outside the
 * library is left in, so checkResolvable names it rather than this dropping it.
 */
function reach(ids, omit = null) {
  const found = new Set();
  const visit = (id) => {
    if (found.has(id) || (omit && omit.has(id))) return;
    found.add(id);
    if (MODULES.includes(id)) for (const [, target] of requires(id)) visit(target);
  };
  ids.forEach(visit);
  return MODULES.filter((id) => found.has(id)).concat([...found].filter((id) => !MODULES.includes(id)));
}

function licencePath(rel) {
  return path.join(ROOT, rel.replace(/\.[cm]?js$/, '.LICENSE'));
}

function wrap(rel, options = {}) {
  const file = path.join(ROOT, rel);
  const strip = Boolean(options.strip);
  const stat = fs.statSync(file);
  const licStat = fs.statSync(licencePath(rel), { throwIfNoEntry: false });
  const licMtimeMs = licStat ? licStat.mtimeMs : -1;
  const licSize = licStat ? licStat.size : -1;
  const key = `${rel}\0${strip ? 1 : 0}`;
  const cached = wrapCache.get(key);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size
    && cached.licMtimeMs === licMtimeMs && cached.licSize === licSize) {
    return cached.out;
  }
  const raw = fs.readFileSync(file, 'utf8');
  // A module containing a literal </script or HTML5 script opener (<!-- or <script)
  // would terminate or double-escape the enclosing script tag. Refuse rather than ship broken HTML.
  if (/<\/script/i.test(raw)) throw new Error(`build: ${rel} contains a literal </script`);
  if (/<!--|<script/i.test(raw)) throw new Error(`build: ${rel} contains a literal <!-- or <script`);
  const src = strip ? stripComments(raw, { trimIndent: true }) : raw;
  // A module with a licence beside it carries that notice in every copy it is bundled into.
  const notice = licence(rel);
  const out = `__def(${JSON.stringify(rel)}, function (module, exports, require) {\n${notice ? `/* ${rel}: ${notice.trim()}\n*/\n` : ''}${src}\n});`;
  wrapCache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, licMtimeMs, licSize, out });
  return out;
}

/** The licence a module keeps beside it, `<name>.LICENSE`, or null; one that would end a block comment is refused. */
function licence(rel) {
  const file = licencePath(rel);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('*/')) throw new Error(`build: ${rel.replace(/\.[cm]?js$/, '.LICENSE')} contains */, which would end its comment in the bundle`);
  return text;
}

const RUNTIME = `
var __mods = {}, __cache = {};
function __def(id, fn) { __mods[id] = fn; }
function __resolve(from, spec) {
  if (spec[0] !== '.') return spec;
  var base = from.split('/').slice(0, -1);
  for (var i = 0, p = spec.split('/'); i < p.length; i++) {
    if (p[i] === '.') continue;
    else if (p[i] === '..') base.pop();
    else base.push(p[i]);
  }
  return base.join('/');
}
function __require(from) {
  return function (spec) {
    var id = __resolve(from, spec);
    if (__cache[id]) return __cache[id].exports;
    var fn = __mods[id];
    if (!fn) {
      var unbundled = function () { var err = new Error('module not bundled: ' + id + ' (from ' + from + ')'); err.code = 'ART_UNBUNDLED'; throw err; };
      if (id === 'core/surface-vector.js' && (from === 'core/render.js' || from === 'core/export.js')) {
        return { VectorSurface: unbundled };
      }
      if (id === 'core/webgpu-preview.js' && (from === 'core/render.js' || from === 'core/film.js' || from === 'core/medium.js')) {
        return { createHeadlessGpu: unbundled };
      }
      if (id === 'core/time.js' && from === 'core/piece.js') {
        return { ease: { smooth: function (t) { return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t); } } };
      }
      if (id === 'core/colour.js' && from === 'core/render.js') {
        return { toLinear: function (c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); } };
      }
      if (id === 'core/layer.js' && from === 'core/render.js') {
        return {
          sibling: function (canvas, w, h) {
            if (canvas && canvas.ownerDocument && typeof canvas.ownerDocument.createElement === 'function') {
              var el = canvas.ownerDocument.createElement('canvas'); el.width = w; el.height = h; return el;
            }
            return typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : null;
          },
        };
      }
      if (id === 'core/stroke-font.js' && from === 'core/captions.js') {
        return { metrics: unbundled, width: unbundled };
      }
      if (id === 'core/captions.js' && from === 'core/export.js') {
        return { toVtt: unbundled, toSrt: unbundled };
      }
      if (id === 'core/film.js' && from === 'core/export.js') {
        var stillRefusal = function (p) {
          var svg = !!p && Array.isArray(p.outputs) && p.outputs.includes('vector');
          return 'this piece is a still: it declares no timeline, so it has no film. Export PNG' + (svg ? ' or SVG' : '') + ', or give the piece a time field to make it a film.';
        };
        return { stillFilmRefusal: stillRefusal, exportFilm: unbundled, filmConfig: unbundled, filmScale: unbundled, soundConfig: unbundled };
      }
      if (id === 'core/flash.js' && from === 'core/export.js') {
        return { flashReader: unbundled, flashNote: function () { return ''; } };
      }
      if (id === 'core/image.js' && from === 'core/piece.js') {
        return { check: function (v) { return v === null ? null : unbundled(); }, solved: unbundled, describe: unbundled };
      }
      if (id === 'core/finish.js' && (from === 'core/piece.js' || from === 'core/render.js' || from === 'core/film.js' || from === 'core/webgpu-preview.js')) {
        var checkSh = function (v, where, allowOne) {
          var min = allowOne ? 1 : 2, w = where === undefined ? 'finish.shutter' : where;
          if (typeof v === 'number' || v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) {
            return Number.isInteger(v) && v >= min && v <= 16 ? null : w + ' must be a whole number of sub-frames from ' + min + ' to 16, or { samples, angle, jitter }, got ' + v;
          }
          var extra = Object.keys(v).filter(function (k) { return k !== 'samples' && k !== 'angle' && k !== 'jitter'; });
          if (extra.length) return 'unknown key(s) in ' + w + ': ' + extra.join(', ');
          if (!(Number.isInteger(v.samples) && v.samples >= min && v.samples <= 16)) return w + '.samples must be a whole number of sub-frames from ' + min + ' to 16, got ' + v.samples;
          if ('angle' in v && !(Number.isFinite(v.angle) && v.angle >= 0 && v.angle <= 360)) return w + '.angle must be a shutter angle in degrees from 0 to 360, got ' + v.angle;
          if ('jitter' in v && typeof v.jitter !== 'boolean' && !(Number.isFinite(v.jitter) && v.jitter >= 0 && v.jitter <= 1)) return w + '.jitter must be true, false or a number in [0, 1], got ' + v.jitter;
          return null;
        };
        var shSpec = function (v, where, allowOne) {
          var why = checkSh(v, where === undefined ? 'shutter' : where, allowOne);
          if (why) throw new Error(why);
          if (typeof v === 'number') return v === 1 ? null : { samples: v, angle: 180, jitter: 0, legacy: true };
          if (v.samples === 1) return null;
          return { samples: v.samples, angle: 'angle' in v ? v.angle : 180, jitter: !('jitter' in v) ? 1 : typeof v.jitter === 'boolean' ? Number(v.jitter) : v.jitter, legacy: false };
        };
        var shVal = function (spec) {
          if (!spec) return undefined;
          if (spec.legacy) return spec.samples;
          return spec.jitter === 1 ? { samples: spec.samples, angle: spec.angle } : { samples: spec.samples, angle: spec.angle, jitter: spec.jitter };
        };
        return { check: function (v) { return v === null ? null : unbundled(); }, weave: unbundled, develop: unbundled, developLinear: unbundled, shutterSpec: shSpec, shutterValue: shVal };
      }
      if (id === 'core/export.js') {
        var savedUrl = null;
        var revokeUrl = function () { if (savedUrl) URL.revokeObjectURL(savedUrl); savedUrl = null; };
        var crc = function (b) {
          var c = ~0;
          for (var i = 0; i < b.length; i++) { c ^= b[i]; for (var k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
          return ~c >>> 0;
        };
        var pngWithManifest = function (bytes, manifest) {
          var asc = function (s) { return Array.from(s, function (ch) { return ch.charCodeAt(0); }); };
          var json = JSON.stringify(manifest).replace(/[^\\x00-\\x7f]/g, function (ch) { return '\\\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'); });
          var body = Uint8Array.from(asc('iTXtart-manifest').concat([0, 0, 0, 0, 0], asc(json)));
          var chunk = new Uint8Array(body.length + 8), vw = new DataView(chunk.buffer);
          vw.setUint32(0, body.length - 4); chunk.set(body, 4); vw.setUint32(chunk.length - 4, crc(body));
          var u32 = function (at) { return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0; };
          for (var p = 8; p + 12 <= bytes.length; p += 12 + u32(p)) {
            if (String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]) !== 'IEND') continue;
            var out = new Uint8Array(bytes.length + chunk.length);
            out.set(bytes.subarray(0, p)); out.set(chunk, p); out.set(bytes.subarray(p), p + chunk.length);
            return out;
          }
          throw new Error('the PNG has no IEND chunk, so its recipe has nowhere to go');
        };
        var recipeFn = function (p, s, at) {
          var pc = __require('')('core/piece.js');
          return s ? Object.assign({}, s.manifest, { t: pc.frameT(p, at) }) : null;
        };
        var fileNameFn = function (kind, nm, sd, ex) {
          var st = nm + '-' + sd;
          return kind === 'png' ? st + '@' + ex + 'x.png' : kind === 'session' ? st + '.session.json' : kind === 'mp4' ? st + '-' + ex + '.mp4' : st + '.' + kind;
        };
        var noFilm = function (p) {
          var svgOk = !!p && Array.isArray(p.outputs) && p.outputs.includes('vector');
          return Promise.reject(new Error('this piece is a still: it declares no timeline, so it has no film. Export PNG' + (svgOk ? ' or SVG' : '') + ', or give the piece a time field to make it a film.'));
        };
        return __cache[id] = { exports: {
          pngWithManifest: pngWithManifest,
          recipe: recipeFn,
          fileName: fileNameFn,
          filmOffer: function () { return Promise.resolve({ format: null, reason: 'still' }); },
          flashNote: function () { return ''; },
          webmNote: function () { return ''; },
          filmSaved: function () { return ''; },
          filmFigures: function () { return ''; },
          png: function (p, s, at, k, opts) {
            var rd = __require('')('core/render.js');
            var mf = Object.assign(recipeFn(p, s, at), { scale: k });
            var sh = rd.exportShutter(p, opts && opts.shutter);
            if (sh) mf.shutter = sh;
            var o = document.createElement('canvas');
            o.width = Math.round(p.size.w * k); o.height = Math.round(p.size.h * k);
            rd.drawFrame(o.getContext('2d'), p, s, at, { scale: k, shutter: sh === undefined ? null : sh, export: true });
            return new Promise(function (res, rej) {
              o.toBlob(function (b) { if (b) res(b); else rej(new Error('the browser could not encode a ' + o.width + ' x ' + o.height + ' PNG')); });
            }).then(function (b) { return b.arrayBuffer(); }).then(function (buf) {
              return new Blob([pngWithManifest(new Uint8Array(buf), mf)], { type: 'image/png' });
            });
          },
          svg: function (p) { throw new Error('export: piece "' + p.name + '" declares raster only, so it has no SVG'); },
          mp4: noFilm,
          webm: noFilm,
          save: function (blob, nm) {
            if (typeof addEventListener === 'function') addEventListener('pagehide', revokeUrl);
            revokeUrl();
            var a = document.createElement('a');
            a.href = savedUrl = URL.createObjectURL(blob); a.download = nm; a.click();
          },
        } }, __cache[id].exports;
      }
      unbundled();
    }
    var m = __cache[id] = { exports: {} };
    fn(m, m.exports, __require(id));
    return m.exports;
  };
}
`;

/** Tagged template marking an optional browser-JS fragment so lint scans it as code. */
function optionalScript(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += values[i] + strings[i + 1];
  return out;
}

const BUNDLE_META_PREFIX = '/* art-bundle:';
const BUNDLE_META_RE = /^\/\* art-bundle:(\{[^\n]*\}) \*\/\n/;

function bundleMeta(external) {
  if (!external) return null;
  const extPieces = externalPieces(external);
  return {
    play: extPieces.some((p) => Boolean(p && p.play)),
    film: extPieces.some((p) => Boolean(p && (p.time || p.play))),
    panel: extPieces.some((p) => Boolean(p && p.play && p.play.panel)),
  };
}

function parseBundle(input) {
  if (input && typeof input === 'object' && typeof input.source === 'string') {
    const parsed = parseBundle(input.source);
    return { source: parsed.source, meta: input.meta ?? parsed.meta };
  }
  if (typeof input !== 'string') {
    throw new TypeError('build: bundle must be a string or { source, meta }');
  }
  const match = BUNDLE_META_RE.exec(input);
  if (!match) return { source: input, meta: null };
  try {
    const raw = JSON.parse(match[1]);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        source: input.slice(match[0].length),
        meta: { play: Boolean(raw.play), film: Boolean(raw.film), panel: Boolean(raw.panel) },
      };
    }
  } catch {
    // Treat a malformed metadata header as plain bundle source.
  }
  return { source: input, meta: null };
}

function html(bundleInput, options = {}) {
  const parsedBundle = parseBundle(bundleInput);
  const bundleSource = parsedBundle.source;
  const meta = options.meta ?? parsedBundle.meta;
  // Counted, never written out: the word "Five" shipped in the delivered page
  // for as long as there were five examples, and stayed there when there were six.
  const count = options.count === undefined ? MODULES.filter((m) => m.startsWith('examples/')
    && m !== 'examples/index.js' && m !== 'examples/stroke-font.js').length : options.count;
  const description = options.count === undefined
    ? count + " idioms that break each other's assumptions. The seed and the playhead are the only inputs."
    : 'Adjust the seed, playhead and declared parameters of your piece.';
  // Capitals only for the eye: Edge names a control from the transformed text,
  // and a screen reader can spell "SEED" letter by letter. The visible copy is
  // hidden from assistive technology, which reads the untransformed one.
  const caps = (text) => `<span aria-hidden="true">${text}</span><span class="sr">${text}</span>`;
  const stripShell = options.strip ?? true;
  const rawScript = options.script;
  if (rawScript !== undefined && rawScript !== null && typeof rawScript !== 'string') {
    throw new TypeError('build: options.script must be a string');
  }
  const extraScript = rawScript || '';
  if (extraScript && /<\/script/i.test(extraScript)) {
    throw new Error('build: options.script contains a literal </script');
  }
  if (extraScript && /<!--|<script/i.test(extraScript)) {
    throw new Error('build: options.script contains a literal <!-- or <script');
  }
  const edition = options.edition;
  if (edition && !/^[0-9a-f]{32}$/.test(options.studioId)) throw new Error('build: invalid studio ID');
  if (edition && !/^"\.\/source\/[\p{L}\p{M}\p{N}_. ()-]+"$/u.test(edition)) throw new Error('build: invalid edition source');
  const editionControls = edition ? `
    <div class="group">
      <button type="button" id="copyEdition" aria-describedby="editionNote" disabled>Copy edition command</button>
      <div class="note" id="editionNote">Edition <b>${options.studioId.slice(0, 8)}</b> · Run in the matching trusted folder to save a new copy. For previous.html, use the earlier folder.</div>
      <div class="facts" id="editionStatus" role="status" aria-live="polite"></div>
      <textarea id="editionCommand" aria-label="Edition command" rows="5" readonly hidden></textarea>
    </div>` : '';
  const editionScript = edition ? optionalScript`
var copyEdition = document.getElementById('copyEdition');
var command = document.getElementById('editionCommand');
var statusNode = document.getElementById('editionStatus');
var seedInput = document.getElementById('seed');
function clearEdition() {
  copyEdition.disabled = true;
  command.hidden = true;
  command.value = '';
  statusNode.textContent = '';
}
seedInput.oninput = function () {
  clearEdition();
  if (seedInput.value !== '' && seedInput.validity.valid) seedInput.onchange();
};
copyEdition.onclick = async function () {
  if (copyEdition.disabled) return;
  stop();
  var shown = recipe();
  if (Object.keys(shown.params).some(function (k) { return !/^[\\p{L}\\p{M}\\p{N}_.][\\p{L}\\p{M}\\p{N}_.-]*$/u.test(k) || !Number.isFinite(shown.params[k]); })) {
    statusNode.textContent = 'Use a studio export with --settings for these controls.';
    return;
  }
  var text = 'art edition ' + ${JSON.stringify(edition)} + ' --from . --studio ${options.studioId} --seed ' + shown.seed;
${options.editionFilm ? '' : `  if (current.time) text += ' --frame ' + (piece.frameIndex(current, shown.t) + 1);
`}  Object.keys(shown.params).forEach(function (k) { text += ' --set ' + k + '=' + shown.params[k]; });
  var id = Array.from(crypto.getRandomValues(new Uint8Array(8)), function (v) { return v.toString(16).padStart(2, '0'); });
  text += ' --out ../revision-' + id.join('');
  command.value = text;
  command.hidden = false;
  statusNode.textContent = 'Copying command…';
  try {
    await navigator.clipboard.writeText(text);
    if (command.value === text) statusNode.textContent = 'Copied. Run the command from the original edition folder.';
  } catch (e) {
    if (command.value !== text) return;
    command.select();
    statusNode.textContent = 'Copy the selected command manually, then run it from the original edition folder.';
  }
};
` : '';
  const editionOnFrame = edition ? optionalScript`
  if (current !== base) statusNode.textContent = 'Return to the original box to copy a command.';
  else if (seedInput.value === '' || Number(seedInput.value) !== solved.seed) statusNode.textContent = 'Enter a seed from 0 to 4294967295.';
  else copyEdition.disabled = paramInputs.some(function (n) { return n.validity && !n.validity.valid; });
` : '';
  const standalone = options.standalone !== undefined ? Boolean(options.standalone) : Boolean(options.player && options.count !== undefined);
  const withPlay = options.count === undefined || (meta ? meta.play !== false : true);
  const withFilm = options.count === undefined || withPlay || (meta ? meta.film !== false : true);
  const withPanel = options.panel !== undefined
    ? Boolean(options.panel)
    : (options.count === undefined || Boolean(meta && meta.panel));
  const panelCss = withPanel ? `
  .play-panel { position: fixed; margin: 0; inset: auto; z-index: 4; max-width: min(300px, calc(100vw - 16px)); min-width: 196px;
                background: rgba(28, 30, 37, .96); color: var(--fg); border: 1px solid var(--line); border-radius: 5px;
                padding: 10px 12px; box-shadow: 0 12px 32px rgba(0, 0, 0, .55); font-size: 12px; line-height: 1.45; }
  .play-panel[hidden] { display: none; }
  .play-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
  .play-panel-title { font-weight: bold; font-size: 12px; color: var(--fg); margin: 0; }
  .play-panel-close { padding: 2px 6px; min-width: 24px; min-height: 24px; font-size: 12px; line-height: 1.1; }
  .play-panel-body { color: var(--dim); margin: 4px 0 6px; font-size: 11px; }
  .play-panel-rows { display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; margin: 6px 0; font-size: 11px; }
  .play-panel-rows dt { color: var(--dim); }
  .play-panel-rows dd { margin: 0; text-align: right; color: var(--fg); }
  .play-panel-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }` : '';
  const panelMarkup = withPanel
    ? '<div id="playPanel" class="play-panel" popover="manual" role="dialog" aria-labelledby="playPanelTitle" hidden></div>'
    : '';
  const panelDefs = withPanel ? optionalScript`
var openPanelTarget = null, openPanelCard = null, openPanelSource = null, openPanelStruct = '';
function closePanel(restoreFocus) {
  var el = document.getElementById('playPanel');
  var src = openPanelSource, prevTarget = openPanelTarget;
  openPanelTarget = null;
  openPanelCard = null;
  openPanelSource = null;
  openPanelStruct = '';
  if (el) {
    if (!el.hidden && typeof el.hidePopover === 'function') { try { el.hidePopover(); } catch (x) { /* already closed */ } }
    el.hidden = true;
    el.innerHTML = '';
  }
  syncPanelExpanded();
  if (restoreFocus) {
    if (src === 'target' && prevTarget) {
      var host = document.getElementById('targets');
      if (host && host.children) {
        for (var i = 0; i < host.children.length; i++) {
          if (host.children[i].dataset && host.children[i].dataset.target === prevTarget && host.children[i].focus) {
            host.children[i].focus();
            return;
          }
        }
      }
    }
    if (c && c.focus) c.focus();
  }
}
function syncPanelExpanded() {
  var host = document.getElementById('targets');
  if (!host || !host.children) return;
  var hasPanel = !!(current && current.play && current.play.panel);
  for (var i = 0; i < host.children.length; i++) {
    var btn = host.children[i];
    if (!hasPanel) continue;
    btn.setAttribute('aria-controls', 'playPanel');
    btn.setAttribute('aria-expanded', openPanelTarget && btn.dataset && btn.dataset.target === openPanelTarget ? 'true' : 'false');
  }
}
function positionPanel(el, targetName) {
  if (!el || !el.style || !c.getBoundingClientRect || !current || !current.size) return;
  var item = null;
  for (var i = 0; i < lastTargets.length; i++) {
    if (lastTargets[i].name === targetName) { item = lastTargets[i]; break; }
  }
  if (!item) return;
  var rect = c.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return;
  var tb = playMod.targetBounds(item);
  var sx = rect.width / current.size.w, sy = rect.height / current.size.h;
  var anchorLeft = rect.left + tb.x * sx;
  var anchorRight = rect.left + (tb.x + tb.w) * sx;
  var anchorTop = rect.top + tb.y * sy;
  var anchorBottom = rect.top + (tb.y + tb.h) * sy;
  var vw = typeof window.innerWidth === 'number' && window.innerWidth > 0 ? window.innerWidth : rect.right + 16;
  var vh = typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : rect.bottom + 16;
  var pr = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
  var pw = pr && pr.width > 0 ? pr.width : 240;
  var ph = pr && pr.height > 0 ? pr.height : 120;
  var gap = 8;
  var x = anchorRight + gap + pw <= vw - 8 ? anchorRight + gap
    : anchorLeft - gap - pw >= 8 ? anchorLeft - gap - pw
      : Math.max(8, Math.min(vw - pw - 8, (anchorLeft + anchorRight - pw) * 0.5));
  var y = Math.max(8, Math.min(vh - ph - 8, anchorTop));
  if (y + ph > vh - 8 && anchorBottom - ph >= 8) y = anchorBottom - ph;
  el.style.left = Math.round(x) + 'px';
  el.style.top = Math.round(y) + 'px';
}
function renderPanel(targetName, sourceKind, moveFocus) {
  if (!playSession || !current || !current.play || !current.play.panel) { closePanel(false); return; }
  var card;
  try { card = playSession.panel(targetName); } catch (e) {
    err.textContent = 'play.panel threw at tick ' + playSession.tick + ': ' + String(e.message || e);
    closePanel(false);
    stop();
    return;
  }
  if (!card) { closePanel(false); return; }
  var el = document.getElementById('playPanel');
  if (!el) return;
  var wasOpen = openPanelTarget === targetName && !el.hidden;
  openPanelTarget = targetName;
  openPanelCard = card;
  if (sourceKind) openPanelSource = sourceKind;
  var rows = card.rows || [], acts = card.actions || [];
  var nextStruct = JSON.stringify([targetName, Boolean(card.body), rows.length, acts.map(function (a) { return a.name; })]);
  if (wasOpen && nextStruct === openPanelStruct && el.children && el.children.length) {
    var titleNode = el.children[0] && el.children[0].children && el.children[0].children[0];
    if (titleNode && titleNode.textContent !== card.title) titleNode.textContent = card.title;
    var cIdx = 1;
    if (card.body) {
      var bodyNode = el.children[cIdx++];
      if (bodyNode && bodyNode.textContent !== card.body) bodyNode.textContent = card.body;
    }
    if (rows.length) {
      var dlNode = el.children[cIdx++];
      if (dlNode && dlNode.children) {
        for (var r = 0; r < rows.length; r++) {
          var dtNode = dlNode.children[r * 2], ddNode = dlNode.children[r * 2 + 1];
          if (dtNode && dtNode.textContent !== rows[r][0]) dtNode.textContent = rows[r][0];
          if (ddNode && ddNode.textContent !== rows[r][1]) ddNode.textContent = rows[r][1];
        }
      }
    }
    if (acts.length) {
      var actNode = el.children[cIdx];
      if (actNode && actNode.children) {
        for (var a = 0; a < acts.length; a++) {
          if (actNode.children[a] && actNode.children[a].textContent !== acts[a].label) {
            actNode.children[a].textContent = acts[a].label;
          }
        }
      }
    }
  } else {
    openPanelStruct = nextStruct;
    el.innerHTML = '';
    var head = document.createElement('div');
    head.className = 'play-panel-head';
    var title = document.createElement('div');
    title.id = 'playPanelTitle';
    title.className = 'play-panel-title';
    title.textContent = card.title;
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'play-panel-close';
    closeBtn.setAttribute('aria-label', 'Close panel');
    closeBtn.textContent = '\\u00d7';
    closeBtn.onclick = function () { closePanel(true); };
    head.appendChild(title);
    head.appendChild(closeBtn);
    el.appendChild(head);
    if (card.body) {
      var body = document.createElement('div');
      body.className = 'play-panel-body';
      body.textContent = card.body;
      el.appendChild(body);
    }
    if (rows.length) {
      var dl = document.createElement('dl');
      dl.className = 'play-panel-rows';
      rows.forEach(function (pair) {
        var dt = document.createElement('dt');
        dt.textContent = pair[0];
        var dd = document.createElement('dd');
        dd.textContent = pair[1];
        dl.appendChild(dt);
        dl.appendChild(dd);
      });
      el.appendChild(dl);
    }
    if (acts.length) {
      var actRow = document.createElement('div');
      actRow.className = 'play-panel-actions';
      acts.forEach(function (act) {
        var ab = document.createElement('button');
        ab.type = 'button';
        ab.dataset.action = act.name;
        ab.textContent = act.label;
        ab.onclick = function () {
          if (!playSession || exportPauses || !listens('pointer')) return;
          wakeSound();
          playQueue.push({ kind: 'action', target: targetName, action: act.name });
        };
        actRow.appendChild(ab);
      });
      el.appendChild(actRow);
    }
    el.onkeydown = function (ke) {
      if (ke && ke.key === 'Escape' && openPanelTarget !== null) {
        if (ke.preventDefault) ke.preventDefault();
        closePanel(true);
      }
    };
  }
  el.hidden = false;
  if (!wasOpen && typeof el.showPopover === 'function') {
    try { el.showPopover(); } catch (x) { /* fallback to hidden=false */ }
  }
  syncPanelExpanded();
  positionPanel(el, targetName);
  if (moveFocus) {
    var firstBtn = el.children && el.children[0] && el.children[0].children && el.children[0].children[1];
    if (firstBtn && firstBtn.focus) firstBtn.focus();
  }
}` : '';
  const panelOnActivate = withPanel ? optionalScript`\n  if (current.play.panel) renderPanel(name, 'target', true);` : '';
  const panelOnSyncOff = withPanel ? optionalScript`\n    if (openPanelTarget !== null) closePanel(false);` : '';
  const panelOnSyncPrune = withPanel
    ? optionalScript`\n  if (openPanelTarget !== null && !list.some(function (t) { return t.name === openPanelTarget; })) closePanel(false);`
    : '';
  const panelOnSyncSame = withPanel ? optionalScript`\n    syncPanelExpanded();` : '';
  const panelOnSyncEnd = withPanel ? optionalScript`\n  syncPanelExpanded();` : '';
  const panelOnStart = withPanel ? optionalScript`\n    closePanel(false);` : '';
  const panelOnDraw = withPanel ? optionalScript`\n    if (current.play.panel && openPanelTarget !== null) renderPanel(openPanelTarget, null, false);` : '';
  const panelOnPointerDown = withPanel ? optionalScript`
      if (current.play.panel && current.play.targets) {
        var hitName = playMod.hitTarget(lastTargets, px, py);
        if (hitName) renderPanel(hitName, 'pointer', false);
        else if (openPanelTarget !== null) closePanel(false);
      }` : '';
  const panelOnKeyInput = withPanel ? optionalScript`
    if (down && e.key === 'Escape' && openPanelTarget !== null) {
      if (e.preventDefault) e.preventDefault();
      closePanel(true);
      return;
    }` : '';
  const panelOnWinKey = withPanel ? optionalScript`
  if (document.querySelector) {
    var asideHost = document.querySelector('aside');
    if (asideHost) asideHost.onpointerdown = function () { if (openPanelTarget !== null) closePanel(false); };
  }
  window.addEventListener('keydown', function (e) {
    if (e && e.key === 'Escape' && openPanelTarget !== null) {
      if (e.preventDefault) e.preventDefault();
      closePanel(true);
    }
  });` : '';
  const panelOnRead = withPanel
    ? optionalScript`, current.play.panel ? { panel: openPanelCard ? { target: openPanelTarget, card: openPanelCard } : null } : {}`
    : '';
  const playDefs = withPlay ? optionalScript`
// THE PLAY LOOP. An interactive piece is stepped on fixed ticks, play.hz a
// second: each animation frame advances as many ticks as real time asks, at
// most MAX_CATCHUP, so a stall drops time instead of replaying it as a burst,
// and a hidden page advances none. Real time only decides how fast ticks pass;
// the tick count is the truth, and the log is all a session keeps. The inputs
// that arrived since the last tick go to the next one. Then the piece is drawn
// once, at its session time: the tick plus the part of one already passed.
var MAX_CATCHUP = 4;
var playSession = null, playOrigin = 0, playQueue = [], playRaf = 0, playRunning = false, pointerDown = false, exportPauses = 0, exportResumeSession = null, tickHook = null, described = null;
// Declared targets: live list, focused target name (passed as clock.focus), hover coordinates, and re-entry guard.
var focusedTarget = null, lastTargets = [], hoverPoint = null, syncingTargets = false;${panelDefs}
// The live sound of a session: all live cues and the shared room route through
// one -6 dB headroom bus and a 4x-oversampled soft-ceiling WaveShaper limiter
// pre-scaled by 1/16 across [-16, +16] post-headroom (exact linear gain 0.5 up
// to 0 dBFS raw cue sum so a single quiet cue stays uncoloured, smooth tanh
// ceiling toward -2 dBFS above without hard endpoint clamping), with at most
// MAX_LIVE_CUES sounding at once.
var LIVE_BUS_HEADROOM = 0.5;
var LIVE_LIMITER_SCALE = 16;
var LIVE_LIMITER_KNEE = 0.5;
var LIVE_LIMITER_CEILING = 0.7943282347242815;
var LIVE_STEAL_FADE = 0.008;
var LIVE_PRUNE_PAD = 0.02;
var heardCues = 0, liveSource = null, liveRoom = null;
var liveBus = null, liveLimiter = null, liveCurve = null;
var liveCues = [], fadingCues = [], droppedCues = 0, capNoted = false, liveSeq = 0, liveGeneration = 0;

function updateCursor() {
  if (!c.style) return;
  if (!playSession || !current || !current.play || !current.play.targets || !listens('pointer')) { c.style.cursor = ''; return; }
  var hit = hoverPoint ? playMod.hitTarget(lastTargets, hoverPoint.x, hoverPoint.y) : null;
  c.style.cursor = hit ? 'pointer' : 'default';
}

function activateTarget(name) {
  if (!playSession || exportPauses || !listens('pointer')) return;
  var list = lastTargets;
  try { list = playSession.targets((playSession.tick + 1) / current.play.hz); } catch (e) { /* fall back to lastTargets */ }
  var pt = playMod.hitPoint(list, name);
  if (!pt) return;
  wakeSound();
  playQueue.push({ kind: 'down', x: pt.x, y: pt.y });
  playQueue.push({ kind: 'up', x: pt.x, y: pt.y });${panelOnActivate}
}

// Reconcile visually-hidden buttons in place so browser focus survives moving targets.
function syncTargets(list) {
  var host = document.getElementById('targets');
  if (!host) return;
  if (!playSession || !current || !current.play || !current.play.targets || !listens('pointer')) {
    host.hidden = true;
    if (host.children.length || host.innerHTML) host.innerHTML = '';
    focusedTarget = null;${panelOnSyncOff}
    return;
  }
  host.hidden = false;
  if (focusedTarget !== null && !list.some(function (t) { return t.name === focusedTarget; })) focusedTarget = null;${panelOnSyncPrune}
  var same = host.children.length === list.length && list.every(function (t, i) {
    return host.children[i].dataset && host.children[i].dataset.target === t.name;
  });
  if (same) {
    for (var i = 0; i < list.length; i++) {
      if (host.children[i].textContent !== list[i].label) host.children[i].textContent = list[i].label;
      if (document.activeElement && document.activeElement === host.children[i]) focusedTarget = list[i].name;
    }${panelOnSyncSame}
    return;
  }
  var keepFocus = focusedTarget;
  syncingTargets = true;
  try {
    host.innerHTML = '';
    list.forEach(function (item) {
      var b = document.createElement('button');
      b.type = 'button';
      b.dataset.target = item.name;
      b.textContent = item.label;
      b.onfocus = function () {
        focusedTarget = item.name;
        if (!syncingTargets && playSession) drawPlay(performance.now());
      };
      b.onblur = function () {
        if (focusedTarget === item.name) {
          focusedTarget = null;
          if (!syncingTargets && playSession) drawPlay(performance.now());
        }
      };
      b.onclick = function () { activateTarget(item.name); };
      host.appendChild(b);
      if (keepFocus === item.name && b.focus) b.focus();
    });
  } finally {
    syncingTargets = false;
  }${panelOnSyncEnd}
}

// Asked once per session, so the saved session says how it was played.
function reducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }

// A browser starts audio only inside a user gesture, so the first press or key makes the context.
function wakeSound() {
  if (typeof AudioContext !== 'function') return;
  if (!listener) listener = new AudioContext();
  if (listener.state === 'suspended') listener.resume();
}

// Soft-ceiling limiter curve over u in [-1, 1] representing x = 16 * u in
// [-16, +16] post-headroom ([-32, +32] raw cue sum): exact linear y = x for
// |x| <= 0.5 (|u| <= 1/32, landing on exact grid index 1024/32768) and smooth
// tanh compression toward LIVE_LIMITER_CEILING (-2 dBFS) above it.
function liveLimiterCurve() {
  if (liveCurve) return liveCurve;
  var n = 65537, half = (n - 1) / 2, span = LIVE_LIMITER_CEILING - LIVE_LIMITER_KNEE;
  var curve = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    var x = ((i - half) / half) * LIVE_LIMITER_SCALE, a = Math.abs(x);
    curve[i] = a <= LIVE_LIMITER_KNEE
      ? x
      : (x < 0 ? -1 : 1) * (LIVE_LIMITER_KNEE + span * Math.tanh((a - LIVE_LIMITER_KNEE) / span));
  }
  return (liveCurve = curve);
}

// Single shared live bus: headroom + 1/16 pre-scale GainNode -> 4x-oversampled
// soft-ceiling WaveShaperNode -> destination.
function ensureLiveBus() {
  if (liveBus && liveBus._ctx === listener) return liveBus;
  liveBus = listener.createGain();
  liveBus.gain.value = LIVE_BUS_HEADROOM / LIVE_LIMITER_SCALE;
  liveBus._ctx = listener;
  liveLimiter = listener.createWaveShaper();
  liveLimiter.curve = liveLimiterCurve();
  liveLimiter.oversample = '4x';
  liveBus.connect(liveLimiter);
  liveLimiter.connect(listener.destination);
  return liveBus;
}

function disconnectCue(entry) {
  if (entry.timer && typeof clearTimeout === 'function') { clearTimeout(entry.timer); entry.timer = 0; }
  var fi = fadingCues.indexOf(entry);
  if (fi >= 0) fadingCues.splice(fi, 1);
  if (entry.disconnected) return;
  entry.disconnected = true;
  try { if (entry.node && entry.node.stop) entry.node.stop(); } catch (e) { /* already stopped or non-source */ }
  try { if (entry.node && entry.node.disconnect) entry.node.disconnect(); } catch (e) { /* ignore */ }
  try { if (entry.send && entry.send.disconnect) entry.send.disconnect(); } catch (e) { /* ignore */ }
  try { if (entry.gate && entry.gate.disconnect) entry.gate.disconnect(); } catch (e) { /* ignore */ }
}

function releaseCue(entry, at) {
  if (entry.released) return;
  entry.released = true;
  if (at !== undefined && entry.gate && entry.gate.gain) {
    var g = entry.gate.gain;
    if (g.cancelScheduledValues) g.cancelScheduledValues(at);
    if (g.setValueAtTime) g.setValueAtTime(g.value, at);
    if (g.linearRampToValueAtTime) g.linearRampToValueAtTime(0, at + LIVE_STEAL_FADE);
    fadingCues.push(entry);
    var gen = liveGeneration;
    entry.timer = setTimeout(function () {
      if (gen !== liveGeneration) return;
      disconnectCue(entry);
    }, Math.ceil(LIVE_STEAL_FADE * 1000) + 12);
  } else {
    disconnectCue(entry);
  }
}

function resetLiveSound() {
  liveGeneration++;
  for (var i = 0; i < liveCues.length; i++) disconnectCue(liveCues[i]);
  liveCues = [];
  while (fadingCues.length) disconnectCue(fadingCues[0]);
  droppedCues = 0;
  capNoted = false;
  if (liveRoom) {
    try { liveRoom.disconnect(); } catch (e) { /* ignore */ }
    liveRoom = null;
  }
  var sn = document.getElementById('soundnote');
  if (sn) sn.textContent = '';
}

function remainingLevel(entry, now) {
  var held = entry.startAt + (entry.hold || 0);
  if (now <= held) return entry.level;
  var tail = Math.max(0.001, entry.duration - (entry.hold || 0));
  var frac = Math.min(1, (now - held) / tail);
  return entry.level * Math.pow(1e-3, frac);
}

function pickVictim(now) {
  var best = 0, bestLevel = remainingLevel(liveCues[0], now);
  for (var i = 1; i < liveCues.length; i++) {
    var lvl = remainingLevel(liveCues[i], now);
    if (lvl < bestLevel - 1e-12
      || (Math.abs(lvl - bestLevel) <= 1e-12
        && (liveCues[i].startAt < liveCues[best].startAt
          || (liveCues[i].startAt === liveCues[best].startAt && liveCues[i].seq < liveCues[best].seq)))) {
      best = i;
      bestLevel = lvl;
    }
  }
  return best;
}

function playCues(s) {
  if (!listener || listener.state !== 'running') { heardCues = s.sounds.length; return; }
  var hz = current.play.hz, cur = listener.currentTime, now = cur + (listener.outputLatency || listener.baseLatency || 0);
  for (var p = liveCues.length - 1; p >= 0; p--) {
    if (liveCues[p].endAt <= cur) {
      disconnectCue(liveCues[p]);
      liveCues.splice(p, 1);
    }
  }
  for (; heardCues < s.sounds.length; heardCues++) {
    var row = s.sounds[heardCues];
    try {
      var at = now + Math.max(0, row.tick - s.tick) / hz;
      var est = playMod.cueEstimate(row);
      var v = playMod.cueNode(listener, liveSource, row, at);
      var bus = ensureLiveBus();
      while (liveCues.length >= playMod.MAX_LIVE_CUES) {
        var idx = pickVictim(now);
        var victim = liveCues.splice(idx, 1)[0];
        releaseCue(victim, now);
        droppedCues++;
        if (!capNoted) {
          capNoted = true;
          var sn = document.getElementById('soundnote');
          if (sn) sn.textContent = 'Live sound is capped at ' + playMod.MAX_LIVE_CUES + ' sounding cues; older quiet cues are dropped live, while exported films render every cue.';
        }
      }
      var gate = listener.createGain();
      gate.gain.value = 1;
      v.connect(gate);
      gate.connect(bus);
      var send = null;
      if (row.wet) {
        if (!liveRoom) (liveRoom = sound.room(listener, liveSource, 'room')).connect(bus);
        send = listener.createGain();
        send.gain.value = row.wet;
        gate.connect(send);
        send.connect(liveRoom);
      }
      liveCues.push({
        node: v, gate: gate, send: send, startAt: at, endAt: at + est.duration + LIVE_PRUNE_PAD,
        duration: est.duration, hold: est.hold || 0, level: est.level, seq: ++liveSeq,
        released: false, disconnected: false, timer: 0,
      });
    } catch (e) { err.textContent = 'Sound cue ' + heardCues + ' (' + row.name + ') could not play: ' + String(e.message || e); }
  }
}

function startPlay(keepLive) {
  cancelAnimationFrame(playRaf);
  playRaf = 0;
  playRunning = false;
  exportResumeSession = null;
  if (!keepLive) {
    resetLiveSound();
    playQueue = [];
    keysDown = {};
    pointerDown = false;
    described = null;
    focusedTarget = null;
    lastTargets = [];
    hoverPoint = null;${panelOnStart}
    document.getElementById('describe').textContent = '';
  }
  heardCues = playSession.sounds.length;
  if (!keepLive || !liveSource) liveSource = rand.rng(solved.seed);
  var now = performance.now();
  holdTick(now);
  if (!player) c.setAttribute('aria-label', currentName + ', seed ' + solved.seed + ': an interactive piece; press on it, or focus it and use the keys');
${standalone ? '' : optionalScript`  facts.innerHTML = [
    'declared <b>' + current.outputs.join(' + ') + '</b>',
    'design box <b>' + current.size.w + ' \\u00d7 ' + current.size.h + '</b>',
    'seed <b>' + solved.seed + '</b>',
    'build <b>' + solved.__ms.toFixed(1) + ' ms</b> in <b>' + solved.stages.of + '</b> stage(s)',
    'ticks <b>' + current.play.hz + '</b> a second',
  ].join('<br>');
  toUrl();
`}  if (drawPlay(now)) {
    if (exportPauses > 0) {
      exportResumeSession = playSession;
    } else {
      playRunning = true;
      playRaf = requestAnimationFrame(playStep);
    }
  }
}

function playStep(now) {
  playRaf = 0;
  var s = playSession;
  if (!s || !playRunning) return;
  var hz = current.play.hz;
  if (document.hidden) holdTick(now);
  var due = Math.floor(((now - playOrigin) * hz) / 1000) - s.tick;
  if (due > MAX_CATCHUP) { playOrigin += ((due - MAX_CATCHUP) * 1000) / hz; due = MAX_CATCHUP; }
  for (var i = 0; i < due; i++) {
    try { s.advance(playQueue.splice(0)); } catch (e) {
      err.textContent = 'Play stopped at tick ' + s.tick + ': ' + String(e.message || e) + '${standalone ? '' : '. Save session keeps the ticks played so far.'}';
      playRunning = false;
      cancelAnimationFrame(playRaf);
      playRaf = 0;
      return;
    }
    if (tickHook) tickHook(s);
  }
  playCues(s);
  if (!drawPlay(now)) return;
  if (playRunning) playRaf = requestAnimationFrame(playStep);
}

${standalone ? '' : optionalScript`function pausePlayForExport() {
  if (!playSession) return null;
  if (exportPauses === 0 && playRunning) {
    exportResumeSession = playSession;
    playRunning = false;
    cancelAnimationFrame(playRaf);
    playRaf = 0;
  }
  exportPauses++;
  buildControls(!!solved);
  return true;
}

function resumePlayAfterExport(token) {
  if (!token) return;
  exportPauses = Math.max(0, exportPauses - 1);
  if (exportPauses === 0) {
    buildControls(!!solved);
    var target = exportResumeSession;
    exportResumeSession = null;
    if (target && playSession === target && !playRunning) {
      holdTick(performance.now());
      playRunning = true;
      playRaf = requestAnimationFrame(playStep);
    }
  }
}

var savedCompanion = null;
function revokeCompanion() {
  if (savedCompanion) URL.revokeObjectURL(savedCompanion);
  savedCompanion = null;
}
function saveCompanion(file, name) {
  if (window.addEventListener) window.addEventListener('pagehide', revokeCompanion);
  revokeCompanion();
  var a = document.createElement('a');
  a.href = savedCompanion = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  a.download = name;
  a.click();
}

function sessionTarget() {
  var file = sessionFile();
  if (!file) return null;
  var stem = file.seed + '-t' + file.ticks;
  var sessionName = exporter.fileName('session', currentName, stem);
  var p = playMod.film(current, file, sessionName);
  var s = piece.solve(p, file.seed, file.params);
  if (s.stages.error) {
    var e = s.stages.error;
    throw new Error('build stage "' + e.stage + '" (' + (e.at + 1) + ' of ' + e.of + ') threw: ' + e.message);
  }
  return { piece: p, solved: s, file: file, stem: stem, sessionName: sessionName };
}

`}function holdTick(now) { if (playSession) playOrigin = now - (playSession.tick * 1000) / current.play.hz; }
document.onvisibilitychange = function () { holdTick(performance.now()); };

function drawPlay(now) {
  var s = playSession, hz = current.play.hz;
  var part = Math.min(1, Math.max(0, ((now - playOrigin) * hz) / 1000 - s.tick));
  var at = (s.tick + part) / hz;
  if (current.play.targets) {
    try { lastTargets = s.targets(at); } catch (e) {
      err.textContent = 'play.targets threw at tick ' + s.tick + ': ' + String(e.message || e);
      stop();
      return false;
    }
    syncTargets(lastTargets);
    updateCursor();${panelOnDraw}
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  var drawOpts = current.play.targets
    ? { scale: view, reducedMotion: s.reducedMotion, focus: focusedTarget }
    : { scale: view, reducedMotion: s.reducedMotion };
  try { render.drawFrame(ctx, current, solved, at, drawOpts); } catch (e) {
    err.textContent = String(e.message);
    if (!player) c.setAttribute('aria-label', currentName + ': no picture, the frame could not be drawn');
    stop();
    return false;
  }
${standalone ? '' : optionalScript`  document.getElementById('tickread').textContent = 'tick ' + s.tick + ', ' + s.log.length + ' inputs';
`}  var said;
  try { said = s.describe(); } catch (e) {
    err.textContent = 'play.describe threw at tick ' + s.tick + ': ' + String(e.message || e);
    stop();
    return false;
  }
  if (said !== null && said !== described) document.getElementById('describe').textContent = described = said;
  return true;
}

var PLAY_KEYS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Escape'], keysDown = {};
function listens(kind) { return !!playSession && current.play.inputs.indexOf(kind) >= 0; }
function pointerInput(kind) {
  var isRelease = kind === 'up' || kind === 'cancel';
  return function (e) {
    if (!listens('pointer') || e.isPrimary === false) return;
    if (kind === 'cancel' && !pointerDown) return;
    if (exportPauses && (!isRelease || !pointerDown)) return;
    var r = c.getBoundingClientRect();
    var px, py;
    if (r.width > 0 && r.height > 0 && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      px = ((e.clientX - r.left) / r.width) * current.size.w;
      py = ((e.clientY - r.top) / r.height) * current.size.h;
    } else if (isRelease && hoverPoint) {
      px = hoverPoint.x;
      py = hoverPoint.y;
    } else return;
    hoverPoint = { x: px, y: py };
    if (kind === 'down') {
      pointerDown = true;
      focusedTarget = null;
      wakeSound();
      if (c.focus) c.focus();
      if (c.setPointerCapture && e.pointerId !== undefined) { try { c.setPointerCapture(e.pointerId); } catch (x) { /* a released pointer cannot be captured */ } }${panelOnPointerDown}
    } else if (isRelease) {
      pointerDown = false;
    }
    if (current.play.targets) updateCursor();
    var last = playQueue[playQueue.length - 1];
    if (kind === 'move' && last && last.kind === 'move') playQueue.pop();
    playQueue.push({ kind: isRelease ? 'up' : kind, x: px, y: py });
    if (e.preventDefault) e.preventDefault();
  };
}
function keyInput(down) {
  return function (e) {${panelOnKeyInput}
    if (!listens('key')) return;
    if (down && (exportPauses || e.repeat || e.ctrlKey || e.metaKey || e.altKey)) return;
    if (PLAY_KEYS.indexOf(e.key) < 0 && String(e.key).length !== 1) return;
    if (!down && !keysDown[e.key]) return;
    if (down) keysDown[e.key] = true;
    else delete keysDown[e.key];
    if (e.preventDefault) e.preventDefault();
    if (down) wakeSound();
    playQueue.push({ kind: 'key', key: e.key, down: down });
  };
}
c.onpointerdown = pointerInput('down');
c.onpointermove = pointerInput('move');
c.onpointerup = pointerInput('up');
c.onpointercancel = pointerInput('cancel');
c.onpointerleave = function () { hoverPoint = null; updateCursor(); };
c.onkeydown = keyInput(true);
c.onkeyup = keyInput(false);
if (window.addEventListener) {${panelOnWinKey}
  window.addEventListener('keyup', function (e) { if (e.target !== c) keyInput(false)(e); });
  window.addEventListener('pointerup', function (e) { if (e.target !== c && pointerDown) pointerInput('up')(e); });
  window.addEventListener('pointercancel', function (e) { if (e.target !== c && pointerDown) pointerInput('cancel')(e); });
}

${standalone ? '' : optionalScript`function sessionFile() { return playSession ? playSession.save() : null; }

document.getElementById('restart').onclick = function () { if (playSession && !exportPauses) resolve(); };
document.getElementById('saveSession').onclick = function () {
  if (exportPauses) return;
  var file = sessionFile();
  if (file) save(new Blob([JSON.stringify(file)], { type: 'application/json' }), exporter.fileName('session', currentName, file.seed));
};
`}` : optionalScript`
var playSession = null, playRaf = 0, playRunning = false, exportPauses = 0, exportResumeSession = null, tickHook = null, described = null;
var focusedTarget = null, lastTargets = [], hoverPoint = null, heardCues = 0, liveCues = [], droppedCues = 0;
function syncTargets() {}
function reducedMotion() { return false; }
function resetLiveSound() {}
function startPlay() {}
function drawPlay() { return false; }
function pausePlayForExport() { return null; }
function resumePlayAfterExport() {}
function saveCompanion() {}
function sessionTarget() { return null; }
function sessionFile() { return null; }
function keyInput() { return null; }
`;
  const filmUiDefs = withFilm ? optionalScript`
filmButtons.forEach(function (button) {
  button.onclick = function () {
    if (!solved || filmBusy || exportPauses) return;
    var request = solved;
    var note = document.getElementById('filmnote');
    var figures = document.getElementById('filmfigures');
    var total = playSession ? playSession.tick + 1 : render.playheads(current).length;
    filmBusy = true;
    filmButtons.forEach(function (b) { b.disabled = true; });
    err.textContent = '';
    figures.textContent = '';
    note.setAttribute('aria-busy', 'true');
    note.textContent = 'drawing and encoding ' + total + ' frames...';
    var lastNote = note.textContent;
    exportFilm({
      scale: button.dataset.film ? Number(button.dataset.film) : undefined,
      onProgress: function (done, _total, restart) {
        if (solved === request && note.textContent === lastNote) {
          note.textContent = 'frame ' + done + ' of ' + total + (restart ? ', ' + restart : '');
          lastNote = note.textContent;
        }
      },
    }).then(function (r) {
      save(r.blob, r.name);
      if (r.sessionFile && r.sessionName) saveCompanion(r.sessionFile, r.sessionName);
      if (solved !== request) return;
      note.textContent = exporter.filmSaved(r);
      figures.textContent = exporter.filmFigures(r);
    }).catch(function (e) {
      if (solved !== request) return;
      note.textContent = '';
      err.textContent = String(e.message || e);
    }).finally(function () {
      filmBusy = false;
      note.setAttribute('aria-busy', 'false');
      buildControls(!!solved);
      if (solved !== request && note.textContent === lastNote) note.textContent = '';
    });
  };
});

document.getElementById('video').onclick = function () {
  if (!solved || videoBusy || exportPauses) return;
  var b = this;
  var request = solved;
  var note = document.getElementById('videonote');
  var figures = document.getElementById('videofigures');
  b.disabled = true;
  videoBusy = true;
  err.textContent = '';
  figures.textContent = '';
  var pendingNote = 'encoding ' + (playSession ? playSession.tick + 1 : render.playheads(current).length) + ' frames...';
  note.textContent = pendingNote;
  exportVideo().then(function (r) {
    save(r.blob, r.name);
    if (r.sessionFile && r.sessionName) saveCompanion(r.sessionFile, r.sessionName);
    if (solved !== request) return;
    note.textContent = 'Saved the WebM film: ' + r.frames + ' frames, ' + r.seconds.toFixed(2) + ' s, '
      + Math.round(r.bytes / 1024) + ' kB.' + exporter.flashNote(r.flashes);
    figures.textContent = 'Gap between frames: median ' + r.medianGapMs.toFixed(1)
      + ' ms, p95 ' + r.p95GapMs.toFixed(1) + ' ms, max ' + r.maxGapMs.toFixed(1) + ' ms. Render '
      + r.renderMs.toFixed(0) + ' ms, encode ' + r.encodeMs.toFixed(0) + ' ms.';
  }).catch(function (e) {
    if (solved !== request) return;
    note.textContent = '';
    err.textContent = String(e.message || e);
  }).finally(function () {
    videoBusy = false;
    buildControls(!!solved);
    if (solved !== request && note.textContent === pendingNote) note.textContent = '';
  });
};` : '';
  let placeholder = '', scriptSlot = '';
  if (stripShell) {
    placeholder = '__ART_BUNDLE_SLOT__';
    while (bundleSource.includes(placeholder) || extraScript.includes(placeholder)) placeholder += '_';
    if (extraScript) {
      scriptSlot = '__ART_SCRIPT_SLOT__';
      while (bundleSource.includes(scriptSlot) || extraScript.includes(scriptSlot) || scriptSlot === placeholder) scriptSlot += '_';
    }
  }
  const playerPage = () => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>A·R·T</title>
<style>
body { margin:0; background:#111; color:white; --fg:white; --dim:#ccc; --line:#555; --accent:#acf; font:14px sans-serif }
main { position:fixed; inset:0; display:grid; place-items:center }
canvas[role=application] { touch-action:none; cursor:pointer }
.sr { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
#err { position:fixed; bottom:0; background:#111 }
${panelCss}
</style></head>
<body class="player"><main><canvas id="c" tabindex="0" role="img"></canvas>
${withPlay ? '<div id="targets" class="sr" role="group" aria-label="Interactive targets" hidden></div><div id="describe" class="sr" aria-live="polite"></div>' + panelMarkup : ''}
<div id="err" role="alert"></div></main>
<script>
(function () {
${stripShell ? placeholder : bundleSource}
var req = __require(''), piece = req('core/piece.js'), render = req('core/render.js');
var c = document.getElementById('c'), ctx = c.getContext('2d'), err = document.getElementById('err');
var player = true, listener = null, current, solved, view, origin, voice, soundtrack, animation, starting = false;
var q = new URLSearchParams(location.search), catalog = req('examples/index.js');
var currentName = q.get('piece') || Object.keys(catalog)[0];
function fail(error) { err.textContent = String(error.message || error); }
${withPlay ? optionalScript`
var playMod = req('core/play.js'), sound = req('core/sound.js'), rand = req('core/rand.js');
function stop() { playRunning = false; cancelAnimationFrame(playRaf); }
${playDefs}
` : ''}
try {
  if (!Object.hasOwn(catalog, currentName)) throw new Error('Unknown piece: ' + currentName);
  document.title = currentName;
  c.setAttribute('aria-label', currentName);
  var base = piece.validate(catalog[currentName]);
  var params = Object.create(null);
  q.forEach(function (v, k) { if (k.startsWith('p.')) params[k.slice(2)] = Number(v); });
  var seed = q.has('seed') ? Number(q.get('seed')) : base.seed;
  var t = Math.min(1, Math.max(0, Number(q.get('t')) || 0));
  var frames = render.playheads(base);
  function fit() {
    var next = base;
    if (base.boxes && !base.reframe) {
      var clamp = function (n, range) { return Math.min(range[1], Math.max(range[0], Math.round(n))); };
      next = piece.atBox(base, { w: clamp(innerWidth, base.boxes.w), h: clamp(innerHeight, base.boxes.h) });
    }
    var w = next.size.w, h = next.size.h, scale = Math.min(innerWidth / w, innerHeight / h);
    var changed = !current || w !== current.size.w || h !== current.size.h;
    if (changed) {
      if (current && current.sound) pause();
      var session = next.play && playMod.session(next, seed, params, { reducedMotion: reducedMotion() });
      var result = session ? session.solved : piece.solve(next, seed, params);
      if (result.stages.error) throw new Error(result.stages.error.stage + ': ' + result.stages.error.message);
      current = next;
      solved = result;
      soundtrack = null;
      err.textContent = '';
      if (session) {
        c.setAttribute('role', 'application');
        playSession = session;
      }
    }
    view = scale * (window.devicePixelRatio || 1);
    c.style.width = w * scale + 'px';
    c.style.height = h * scale + 'px';
    c.width = Math.round(w * view);
    c.height = Math.round(h * view);
    if (!current.play) paint();
    else if (changed) startPlay(false);
    else drawPlay(performance.now());
  }
  function paint() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    render.drawFrame(ctx, current, solved, t, { scale: view });
  }
  function tick(now) {
    if (origin === undefined) return;
    t = frames[Math.floor(Math.max(0, now - origin) * current.time.hz / 1000) % frames.length];
    try { paint(); } catch (error) { pause(); fail(error); return; }
    animation = requestAnimationFrame(tick);
  }
  function pause() {
    origin = undefined;
    cancelAnimationFrame(animation);
    if (voice) { voice.stop(); voice = null; }
  }
  async function toggle() {
    if (origin !== undefined) return pause();
    if (current.sound) {
      var target = solved;
      if (!listener) listener = new AudioContext();
      await listener.resume();
      if (target !== solved) return;
      if (!soundtrack) {
        var buffer = await render.renderSound(current, target, { OfflineAudioContext: OfflineAudioContext });
        if (target !== solved) return;
        soundtrack = buffer;
      }
      voice = listener.createBufferSource();
      voice.buffer = soundtrack;
      voice.loop = true;
      voice.connect(listener.destination);
      voice.start(0, piece.frameIndex(current, t) / current.time.hz);
    }
    origin = performance.now() - piece.frameIndex(current, t) * 1000 / current.time.hz;
    animation = requestAnimationFrame(tick);
  }
  fit();
  window.addEventListener('resize', function () { try { fit(); } catch (error) { fail(error); } });
  if (current.time) {
    c.setAttribute('role', 'button');
    c.setAttribute('aria-label', currentName + ', play or pause');
    c.onclick = function () {
      if (starting) return;
      starting = !!current.sound && origin === undefined;
      toggle().catch(fail).finally(function () { starting = false; });
    };
    c.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); c.click(); } };
    if (!current.sound) c.onclick();
  }
} catch (error) { fail(error); }
})();${extraScript ? '\n' + (stripShell ? scriptSlot : extraScript) : ''}
</script></body></html>
`;
  const page = standalone ? playerPage() : `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>A·R·T examples</title>
<style>
  :root {
    --bg: #14151a; --panel: #1c1e25; --line: #2e313b;
    --fg: #e7e4dc; --dim: #8e8f99; --accent: #d8a24a;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font-size: 13px; }
  .wrap { display: flex; min-height: 100vh; }
  aside { width: 320px; flex: none; background: var(--panel); border-right: 1px solid var(--line);
          padding: 18px; overflow-y: auto; height: 100vh; position: sticky; top: 0; }
  main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; min-width: 0; }
  canvas { max-width: 100%; max-height: calc(100vh - 48px); background: #fff;
           box-shadow: 0 10px 40px rgba(0,0,0,.5); }
  /* An interactive piece keeps a drag over it, shows the pointer cursor in both views, and shows where focus is. */
  canvas[role=application] { touch-action: none; cursor: pointer; }
  canvas[role=application]:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  h1 { font-size: 13px; letter-spacing: .18em; margin: 0 0 4px; text-transform: uppercase; }
  .sub { color: var(--dim); margin: 0 0 18px; line-height: 1.5; font-size: 11px; }
  .group { border-top: 1px solid var(--line); padding-top: 14px; margin-top: 14px; }
  .label { display: block; color: var(--dim); text-transform: uppercase; letter-spacing: .12em; font-size: 10px; margin-bottom: 8px; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; text-transform: none; }
  button { font: inherit; background: #262932; color: var(--fg); border: 1px solid var(--line);
           padding: 6px 10px; cursor: pointer; border-radius: 3px; }
  button:hover:not(:disabled) { border-color: var(--accent); }
  button:disabled { opacity: .35; cursor: not-allowed; }
  button.on { background: var(--accent); color: #14151a; border-color: var(--accent); }
  .pieces { display: grid; gap: 6px; }
  .pieces button { text-align: left; }
  .pieces .kind { color: var(--dim); font-size: 10px; display: block; margin-top: 2px; }
  .pieces button.on .kind { color: #14151a; opacity: .75; }
  .row { display: flex; gap: 6px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
  input[type=number] { font: inherit; width: 100px; background: #262932; color: var(--fg);
                       border: 1px solid var(--line); padding: 5px 7px; border-radius: 3px; }
  #params .facts { display: flex; align-items: center; justify-content: space-between; gap: 6px; overflow-wrap: anywhere; }
  #params input[type=number] { font-size: 13px; }
  #params input:invalid { border-color: #e8705a; }
  ${edition ? `#copyEdition:not(:disabled) { background: var(--accent); color: var(--bg); }
  #editionNote, #editionStatus { font-size: 11px; color: var(--fg); }
  #editionCommand { margin-top: 6px; padding: 8px; width: 100%; resize: vertical; color: var(--fg);
                    font: inherit; font-size: 12px; line-height: 1.4; background: var(--bg); border: 1px solid var(--line); border-radius: 3px; }
  #editionCommand:focus, #copyEdition:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }` : ''}
  input[type=range] { width: 100%; accent-color: var(--accent); }
  #previewMode { font: inherit; color: var(--fg); background: #262932; border: 1px solid #737681;
                 border-radius: 3px; min-height: 32px; padding: 5px 7px; width: 100%; }
  #previewMode:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
  #previewStatus { color: var(--fg); }
  .facts { color: var(--dim); line-height: 1.7; font-size: 11px; }
  .facts b { color: var(--fg); font-weight: normal; }
  .meaning { color: var(--dim); font-size: 10px; line-height: 1.5; opacity: .75;
             margin: 0 0 3px 1px; }
  .note { color: var(--dim); font-size: 10px; line-height: 1.5; margin-top: 8px; }
  .err { color: #e8705a; white-space: pre-wrap; line-height: 1.5; font-size: 11px; }
  a { color: var(--accent); }
  @media (max-width: 720px) {
    body:not(.player) .wrap { flex-direction: column; height: 100dvh; min-height: 0; }
    body:not(.player) main { order: -1; flex: none; height: 40dvh; padding: 12px; }
    body:not(.player) canvas { max-height: 100%; }
    body:not(.player) aside { width: 100%; height: auto; min-height: 0; flex: 1; overflow-wrap: anywhere; }
    .group { margin-top: 9px; padding-top: 9px; }
    aside :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  }
  /* The live player: the piece alone, at the size of whatever frame holds the page. */
  body.player aside { display: none; }
  body.player main { position: fixed; inset: 0; padding: 0; }
  body.player canvas { max-width: none; max-height: none; box-shadow: none; cursor: pointer; }
  .studio-open { position: fixed; top: 12px; left: 12px; z-index: 2; padding: 4px 9px; font-size: 11px;
                 background: rgba(28, 30, 37, .76); color: var(--dim); border: 1px solid rgba(255, 255, 255, .16);
                 border-radius: 3px; opacity: .7; transition: opacity .15s, color .15s; }
  .studio-open:hover, .studio-open:focus-visible { opacity: 1; color: var(--fg); border-color: var(--accent); }
  .studio-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  body:not(.player) .studio-open { display: none; }${panelCss}
</style>
</head>
<body${options.player ? ' class="player"' : ''}>
<div class="wrap">
  <aside>
    <h1>${caps('A·R·T')}</h1>
    <p class="sub">${description}</p>

    <div class="pieces" id="pieces"></div>

    <div class="group">
      <label class="label" for="seed">${caps('Seed')}</label>
      <div class="row">
        <input type="number" id="seed" min="0" step="1">
        <button id="reroll">re-roll</button>
      </div>
      <label class="label" for="t" style="margin-top:12px">${caps('Playhead')}</label>
      <div class="row">
        <button id="play">play</button>
        <span id="tread" class="facts"></span>
      </div>
      <input type="range" id="t" min="0" max="1000" value="0">
      <div class="note"><a id="playerLink" href="?player=1">Open in the live player</a>: the piece alone, fitted to the window.</div>
    </div>

    <div class="group" id="playGroup" hidden>
      <div class="label">${caps('Session')}</div>
      <div class="row">
        <button id="restart">restart</button>
        <button id="saveSession">save session</button>
        <span id="tickread" class="facts"></span>
      </div>
      <div class="note" id="describe" role="status" aria-live="polite"></div>
      <div class="note" id="soundnote" role="status" aria-live="polite"></div>
      <div class="note">Press on the piece, or focus it and use the keys, to play. Restart plays again from the same seed. PNG (and SVG when vector is declared) saves the current tick, and film buttons save the session played so far (pausing live play while exporting and resuming afterward), each downloading its matching .session.json companion for art replay.</div>
    </div>

    <div class="group" id="paramsGroup" hidden>
      <div class="label">${caps('Declared parameters')}</div>
      <div id="params"></div>
      <div class="note" id="paramnote" role="status" aria-live="polite"></div>
    </div>

${editionControls}
    <div class="group" id="boxGroup" hidden>
      <div class="label">${caps('Box')}</div>
      <div id="boxes"></div>
      <div class="note">This piece recomposes to its box. Exports draw at it and their recipes record it.</div>
    </div>

    <div class="group" id="imagesGroup" hidden>
      <div class="label">${caps('Images')}</div>
      <div class="facts" id="images"></div>
      <div class="note">The piece draws over, from or after these images. Exports record each one's source and rights.</div>
    </div>

    <div class="group" id="previewGroup" hidden>
      <label class="label" for="previewMode">${caps('Preview renderer')}</label>
      <select id="previewMode" aria-describedby="previewStatus">
        <option value="cpu">CPU reference</option>
        <option value="gpu">GPU preview</option>
      </select>
      <div class="note" id="previewStatus" role="status" aria-live="polite">CPU reference. Exports always use CPU.</div>
    </div>

    <div class="group">
      <div class="label">${caps('Outputs')}</div>
      <div class="row">
        <button data-png="1">PNG 1x</button>
        <button data-png="4">PNG 4x</button>
        <button data-png="8">PNG 8x</button>
      </div>
      <div class="row"><button id="svg" aria-describedby="svgnote">SVG</button></div>
      <div class="note" id="svgnote" aria-live="polite"></div>
      <div id="mp4">
        <div class="row" style="margin-top:10px">
          <button id="film1" data-film="" title="Long edge at 1920 pixels or more" aria-describedby="filmnote">MP4 1920 px</button>
          <button id="film2" data-film="1" title="The design box, for a quick draft" aria-describedby="filmnote">MP4 1x draft</button>
        </div>
        <div class="note" id="filmnote" aria-live="polite"></div>
        <div class="note" id="filmfigures"></div>
      </div>
      <div id="webm" hidden>
        <div class="row" style="margin-top:10px"><button id="video" aria-describedby="videonote">WebM film</button></div>
        <div class="note" id="videonote" aria-live="polite"></div>
        <div class="note" id="videofigures"></div>
      </div>
      <div role="alert" style="margin-top:10px">
        <div class="err" id="err"></div>
        <div class="err" id="errnext"></div>
      </div>
    </div>

    <div class="group">
      <div class="label">${caps('Measured')}</div>
      <div class="facts" id="facts"></div>
    </div>
  </aside>
  <main><canvas id="c" role="img" aria-label="the piece"></canvas><div id="targets" class="sr" role="group" aria-label="Interactive targets" hidden></div>${panelMarkup}</main>
  <button type="button" id="studioOpen" class="studio-open" aria-label="Open studio controls"${options.player ? '' : ' hidden'}>Studio</button>
</div>

<script>
// Everything is inside one function. window.__art, also under its first name
// window.__artifex, is the ONLY global the page publishes, because the moment a page hands out a test hook, someone
// drives it from a console script -- and a bare top-level "var render" is
// clobbered by the first helper of that name. That happened within minutes of
// the hook existing, and it looked exactly like a library bug.
(function () {
${stripShell ? placeholder : bundleSource}

var __req = __require('');
var piece = __req('core/piece.js');
var render = __req('core/render.js');
var vector = __mods['core/surface-vector.js'] ? __req('core/surface-vector.js') : null;
var gpuPreview = __mods['core/webgpu-preview.js'] ? __req('core/webgpu-preview.js') : null;
var film = __mods['core/film.js'] ? __req('core/film.js') : null;
var exporter = __req('core/export.js'), save = exporter.save;
var playMod = __mods['core/play.js'] ? __req('core/play.js') : null;
var sound = __mods['core/sound.js'] ? __req('core/sound.js') : null, rand = __mods['core/rand.js'] ? __req('core/rand.js') : null;
var EXAMPLES = __req('examples/index.js');
var bundledExamples = Object.assign({}, EXAMPLES), workerBundle = null;
function bundleSource() {
  if (!workerBundle) {
    workerBundle = 'var __mods = {}, __cache = {};\\n'
      + 'var __def = ' + __def.toString() + ';\\n'
      + 'var __resolve = ' + __resolve.toString() + ';\\n'
      + 'var __require = ' + __require.toString() + ';\\n'
      + Object.keys(__mods).map(function (k) {
        return '__def(' + JSON.stringify(k) + ', ' + __mods[k].toString() + ');';
      }).join('\\n');
  }
  return workerBundle;
}

var names = Object.keys(EXAMPLES);
// base is the piece as declared; current is base at the box chosen for it.
var base = null, current = null, currentName = null, solved = null, t = 0, playing = false, overrides = {}, raf = 0, videoBusy = false, filmBusy = false;
// What the last build kept, so a slider that moves a parameter only some stages read builds again from the first of those (core/piece.js solve, options.cache).
var buildCache = {};
// The live player shows the piece alone, fitted to the window, and a piece that
// declares boxes takes the window's box. view is device pixels per design unit.
var defaultPlayer = ${Boolean(options.player)};
var searchText = String(location.search || '');
var player = /(^|[?&])player=1(&|$)/.test(searchText) ? true
  : /(^|[?&])player=0(&|$)/.test(searchText) ? false : defaultPlayer, view = 1;
var filmButtons = [document.getElementById('film1'), document.getElementById('film2')];
var c = document.getElementById('c'), ctx = c.getContext('2d');
var facts = document.getElementById('facts'), err = document.getElementById('err'), errNext = document.getElementById('errnext');
var previewMode = 'cpu', previewSession = null, previewPending = null, previewLoop = null;
var frameRevision = 0, transportRevision = 0;
// The selected piece's frame count, counted once per build rather than per drawn frame.
var frameTotal = 0;
var previewInfo = { mode: 'cpu', status: 'reference', presented: null };

function previewStatus(message) {
  var node = document.getElementById('previewStatus');
  if (node.textContent !== message) node.textContent = message;
}

function makePreviewSession() {
  var session = gpuPreview.createPreview({
    gpu: typeof navigator === 'undefined' ? null : navigator.gpu,
    createCanvas: function () { return document.createElement('canvas'); },
    onLoss: function (message) { if (previewSession === session) previewFallback(message); },
  });
  return session;
}

function resetPreview() {
  frameRevision++;
  previewPending = null;
  if (previewSession) previewSession.dispose();
  previewSession = null;
  previewMode = 'cpu';
  document.getElementById('previewMode').value = 'cpu';
  previewInfo = { mode: 'cpu', status: 'reference', presented: null };
  previewStatus('CPU reference. Exports always use CPU.');
}

function previewFallback(message) {
  resetPreview();
  previewInfo.status = 'fallback';
  previewInfo.reason = message;
  previewStatus('CPU fallback: ' + message + '. Choose GPU preview to retry. Exports use CPU.');
  frame();
}

function setPreview(mode) {
  if (mode !== 'cpu' && mode !== 'gpu') throw new Error('preview renderer must be cpu or gpu');
  if (mode === 'gpu' && (!current || !current.preview || !gpuPreview)) throw new Error('this piece has no GPU preview');
  stop();
  resetPreview();
  previewMode = mode;
  document.getElementById('previewMode').value = mode;
  if (mode === 'gpu') {
    previewInfo = { mode: 'gpu', status: 'preparing', presented: null };
    previewStatus('Preparing GPU preview. Exports always use CPU.');
  }
  return frame();
}

document.getElementById('previewMode').onchange = function () { setPreview(this.value); };
if (window.addEventListener) window.addEventListener('pagehide', resetPreview);

function kindOf(p) {
  return (p.time ? Math.round(p.time.duration * p.time.hz) + ' frames' : p.play ? 'interactive' : 'a still')
    + ' \\u00b7 ' + p.outputs.join(' + ');
}

var box = document.getElementById('pieces');
names.forEach(function (n) {
  var b = document.createElement('button');
  b.innerHTML = n + '<span class="kind">' + kindOf(piece.validate(EXAMPLES[n])) + '</span>';
  b.onclick = function () { if (exportPauses) return; select(n); };
  b.dataset.name = n;
  box.appendChild(b);
});

function select(name) {
  stop();
  resetPreview();
  err.textContent = '';
  errNext.textContent = '';
  // The piece is never decorated. playheads() validates whatever it is handed
  // and a stowaway key is refused BY NAME -- which is the contract working, so
  // the name lives beside the piece rather than on it.
  base = current = piece.validate(EXAMPLES[name]);
  currentName = name;
  document.getElementById('previewGroup').hidden = !current.preview;
  overrides = {};
  buildCache = {};
  document.getElementById('seed').value = current.seed;
  sizeCanvas();
  buildBox();
  buildImages();
  t = current.time ? 0 : 0;
  document.getElementById('t').value = 0;
  document.getElementById('t').disabled = !current.time;
  document.getElementById('play').disabled = !current.time;
  document.getElementById('playGroup').hidden = !current.play;
  // An interactive piece takes focus, the pointer and the keys; any other is a picture, as it always was.
  if (current.play) c.tabIndex = 0;
  else if (c.removeAttribute) c.removeAttribute('tabindex');
  c.setAttribute('role', current.play ? 'application' : 'img');
  if (c.style) c.style.cursor = '';
  focusedTarget = null;
  lastTargets = [];
  hoverPoint = null;
  syncTargets([]);
  var can = current.outputs.indexOf('vector') >= 0;
  var canFilm = !!(current.time || current.play);
  document.getElementById('svg').disabled = !can;
  document.getElementById('svgnote').textContent = can
    ? current.play
      ? 'SVG saves the current tick as vector paths with its matching .session.json companion. Live play pauses during export and resumes afterward.'
      : 'SVG saves this frame as vector paths, sharp at any size.'
    : 'SVG is off: this piece draws pixels, not vector paths. Export PNG instead.';
  document.getElementById('video').disabled = !canFilm || videoBusy;
  document.getElementById('videonote').textContent = '';
  document.getElementById('videofigures').textContent = '';
  document.getElementById('filmfigures').textContent = '';
  Array.prototype.forEach.call(filmButtons, function (b) { b.disabled = !canFilm || filmBusy; });
  document.getElementById('filmnote').textContent = current.time
    ? render.playheads(current).length + ' frames, each encoded at its own time however long it takes to draw'
      + (current.sound ? ', with the soundtrack the piece declares.' : '.')
    : current.play
    ? 'Exports the session played so far at ' + current.play.hz + ' frames a second, with any sound cues pushed so far and its matching .session.json companion. Live play pauses during export and resumes afterward.'
    : (film ? film.stillFilmRefusal(current) : ('this piece is a still: it declares no timeline, so it has no film. Export PNG' + (current && Array.isArray(current.outputs) && current.outputs.includes('vector') ? ' or SVG' : '') + ', or give the piece a time field to make it a film.')).replace(/^./, function (c) { return c.toUpperCase(); });
  offerFilm();
  Array.prototype.forEach.call(box.children, function (b) { b.classList.toggle('on', b.dataset.name === name); });
  buildParams();
  resolve();
}

// THE FILM ON OFFER. MP4 is the film export wherever this browser encodes it
// (core/export.js filmOffer). Only where it cannot does the page offer the
// real-time WebM recorder, which loses frames on a piece slower than real time
// and carries no sound. Nothing waits for the encoders: MP4 shows until they answer.
var asked = {}, filmOffer = null;

function offerFilm() {
  var p = current;
  var probe = p.play ? { size: p.size, time: { duration: 1 / p.play.hz, hz: p.play.hz }, sound: function () {} } : p;
  document.getElementById('mp4').hidden = false;
  document.getElementById('webm').hidden = true;
  filmOffer = exporter.filmOffer(probe, asked).then(function (choice) {
    // An answer about a piece no longer selected says nothing about this one.
    if (p === current) {
      document.getElementById('mp4').hidden = choice.format === 'webm';
      document.getElementById('webm').hidden = choice.format !== 'webm';
      document.getElementById('videonote').textContent = choice.format === 'webm'
        ? (p.play
          ? 'Records the session played so far in real time and without sound (with its matching .session.json companion), because '
            + (choice.reason === 'soundtrack'
              ? 'this browser encodes neither AAC nor Opus for session sound cues.'
              : 'this browser cannot encode the MP4 film.')
            + ' Live play pauses during export and resumes afterward.'
          : exporter.webmNote(p, choice.reason))
        : '';
    }
    return choice;
  });
}

${editionScript}
var paramInputs = [];
function buildParams() {
  paramInputs = [];
  var host = document.getElementById('params');
  var keys = Object.keys(current.params);
  document.getElementById('paramsGroup').hidden = keys.length === 0;
  host.innerHTML = '';
  keys.forEach(function (k, i) {
    var d = current.params[k];
    // An override already in hand wins over the declared default -- otherwise a
    // link that names a parameter opens with the right picture and the wrong
    // slider, and the panel is lying about the thing it is there to show.
    var at = k in overrides ? overrides[k] : d.value;
    var lab = document.createElement('div');
    lab.className = 'facts';
    lab.textContent = k + ' ';
    var exact = document.createElement('input');
    exact.type = 'number';
    exact.min = d.min; exact.max = d.max;
    exact.step = 'any';
    exact.required = true;
    exact.value = at;
    lab.appendChild(exact);
    // What the knob DOES, from the piece's own declaration. A slider labelled
    // only with its name asks the reader to guess, and a reader that cannot
    // read the source -- an agent, or anyone a page is handed to -- cannot.
    var why = document.createElement('div');
    why.className = 'meaning';
    why.id = 'meaning-' + i;
    why.textContent = d.meaning;
    var r = document.createElement('input');
    r.type = 'range';
    r.min = d.min; r.max = d.max;
    // Keep the normal keyboard step when the thumb can land on this value.
    function position(value) {
      r.step = (d.max - d.min) / 200;
      r.value = value;
      if (Number(r.value) !== value) { r.step = 'any'; r.value = value; }
    }
    position(at);
    // A short name to reach it by, and the meaning read after it.
    r.setAttribute('aria-label', k);
    r.setAttribute('aria-describedby', why.id);
    exact.setAttribute('aria-label', k + ' exact value');
    exact.setAttribute('aria-describedby', why.id);
    paramInputs.push(r, exact);
    r.oninput = exact.oninput = function () {
      if (exportPauses) return;
      var value = Number(this.value);
      if (this.value === '' || !Number.isFinite(value) || value < d.min || value > d.max) {
        setParamNote('Enter ' + k + ' between ' + d.min + ' and ' + d.max + '.');${edition ? ' clearEdition();' : ''}
        return;
      }
      if (this === r) exact.value = value;
      else position(value);
      overrides[k] = value;
      resolve(true);
    };
    host.appendChild(lab);
    host.appendChild(why);
    host.appendChild(r);
  });
}

// THE BOX. A piece that declares boxes is drawn at the one chosen for it, and
// solved again for it, so it recomposes rather than stretches. Exports read
// current.size, so they draw at the chosen box and their recipes record it.
function sizeCanvas() {
  view = 1;
  if (player) {
    // One design unit is one CSS pixel while the box fits the window; a box
    // that cannot, such as a fixed piece's, is fitted whole. The backing store
    // has the device's pixels, so the player is sharp at any zoom.
    var fit = Math.min(window.innerWidth / current.size.w, window.innerHeight / current.size.h);
    view = fit * (window.devicePixelRatio || 1);
    c.style.width = current.size.w * fit + 'px';
    c.style.height = current.size.h * fit + 'px';
  } else if (c.style) {
    c.style.width = '';
    c.style.height = '';
  }
  c.width = Math.round(current.size.w * view);
  c.height = Math.round(current.size.h * view);
}

function setBox(to) {
  // atBox refuses a box, or a box timeline, the piece cannot take by name, and
  // leaves the piece as it was.
  current = piece.atBox(base, to);
  sizeCanvas();
  offerFilm();
  resolve();
}

function buildBox() {
  var host = document.getElementById('boxes');
  document.getElementById('boxGroup').hidden = !base.boxes;
  host.innerHTML = '';
  if (!base.boxes) return;
  [['w', 'width'], ['h', 'height']].forEach(function (axis) {
    var k = axis[0];
    var lab = document.createElement('div');
    lab.className = 'facts';
    lab.textContent = axis[1] + ' ';
    var val = document.createElement('b');
    val.textContent = current.size[k];
    lab.appendChild(val);
    var r = document.createElement('input');
    r.type = 'range';
    r.min = base.boxes[k][0]; r.max = base.boxes[k][1];
    r.step = 1;
    r.value = current.size[k];
    r.setAttribute('aria-label', 'box ' + axis[1]);
    r.oninput = function () {
      if (exportPauses) return;
      val.textContent = r.value;
      var box = { w: current.size.w, h: current.size.h };
      box[k] = Number(r.value);
      setBox(box);
    };
    host.appendChild(lab);
    host.appendChild(r);
  });
}

// THE IMAGES. Each image the piece declares, with its source and rights, so
// the credit shows wherever the piece does.
function imagesOf(p) {
  return Object.keys(p.images || {}).map(function (k) {
    var d = p.images[k];
    return { name: k, w: d.w, h: d.h, channels: d.channels, source: d.source, rights: d.rights };
  });
}

function buildImages() {
  var list = imagesOf(base), host = document.getElementById('images');
  document.getElementById('imagesGroup').hidden = !list.length;
  host.innerHTML = '';
  list.forEach(function (d) {
    var row = document.createElement('div');
    row.textContent = d.name + ' \\u00b7 ' + d.w + ' x ' + d.h + ' \\u00b7 ' + d.source + ' \\u00b7 ' + d.rights;
    host.appendChild(row);
  });
}

// The player's box is the window's, held inside the declared ranges. A box
// timeline plays as it is, its frame fitted whole into the window.
function fitPlayer() {
  if (!current) return;
  if (base.boxes && !current.reframe) {
    var clampTo = function (v, range) { return Math.min(range[1], Math.max(range[0], Math.round(v))); };
    var w = clampTo(window.innerWidth, base.boxes.w), h = clampTo(window.innerHeight, base.boxes.h);
    if (w !== current.size.w || h !== current.size.h) return setBox({ w: w, h: h });
  }
  sizeCanvas();
  frame();
}

function buildControls(ready) {
  var canFilm = !!(current.time || current.play);
  var locked = exportPauses > 0;
  document.getElementById('previewMode').disabled = !ready || locked;
  document.getElementById('play').disabled = !ready || !current.time || locked;
  document.getElementById('t').disabled = !ready || !current.time || locked;
  document.getElementById('svg').disabled = !ready || locked || current.outputs.indexOf('vector') < 0;
  document.getElementById('video').disabled = !ready || locked || !canFilm || videoBusy;
  Array.prototype.forEach.call(filmButtons, function (b) { b.disabled = !ready || locked || !canFilm || filmBusy; });
  Array.prototype.forEach.call(document.querySelectorAll('[data-png]'), function (b) { b.disabled = !ready || locked; });
  document.getElementById('restart').disabled = !ready || !current.play || locked;
  document.getElementById('saveSession').disabled = !ready || !current.play || locked;
  document.getElementById('seed').disabled = locked;
  document.getElementById('reroll').disabled = locked;
  Array.prototype.forEach.call(box.children, function (b) { b.disabled = locked; });
  paramInputs.forEach(function (n) { n.disabled = locked; });
  Array.prototype.forEach.call(document.getElementById('boxes').children, function (n) { if (n.type === 'range') n.disabled = locked; });
}

function failBuild(message) {${edition ? ' clearEdition();' : ''}
  // A partial solve is diagnostic state, never a frame or an export recipe.
  solved = null;
  playSession = null;
  setParamNote('');
  focusedTarget = null;
  lastTargets = [];
  hoverPoint = null;
  syncTargets([]);
  if (c.style) c.style.cursor = '';
  resetPreview();
  err.textContent = message;
  errNext.textContent = 'Playback and exports are off until the piece builds: try another seed or parameter value, or fix the stage the error names.';
  stop();
  buildControls(false);
  if (!player) c.setAttribute('aria-label', currentName + ': no picture, the build failed');
  document.getElementById('t').setAttribute('aria-valuetext', 'no picture');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  facts.innerHTML = '';
  document.getElementById('tread').textContent = '';
}

// Ceiling checked between ticks for silent log replay on a parameter move
// (after solve finishes); measured in Edge at 6.6 ms for 36000 light ticks and
// 62 ms for 3600 heavy ticks, so 500 ms keeps live tuning responsive.
var PARAM_RERUN_MS = 500;

function setParamNote(message) {
  var node = document.getElementById('paramnote');
  if (node && node.textContent !== message) node.textContent = message;
}

function resolve(keepSession) {
  var t0 = performance.now();
  var prev = keepSession && current && current.play && playSession ? playSession.save() : null;
  var replayed = false, note = '';
  // A new solve has its own soundtrack: the old one stops and is dropped.
  soundtrack = null;
  silence();
  try {
    // An interactive piece keeps a live session on a parameter change by
    // solving again with the new parameters and replaying its input log
    // silently up to the present tick (bounded between ticks by PARAM_RERUN_MS),
    // falling back to a fresh session at tick 0 if replay throws or exceeds that
    // bound. A seed change, piece change or Restart starts a fresh session at tick 0.
    playSession = null;
    if (current.play) {
      var seedVal = Number(document.getElementById('seed').value);
      if (prev) {
        try {
          playSession = playMod.rerun(current, prev, null, { params: overrides, maxMs: PARAM_RERUN_MS });
          solved = playSession.solved;
          replayed = true;
          note = prev.ticks > 0
            ? 'Session played again to tick ' + playSession.tick + ' with the new parameters; state may differ where a parameter feeds step.'
            : '';
        } catch (replayErr) {
          if (replayErr && replayErr.buildError) throw replayErr;
          playSession = playMod.session(current, seedVal, overrides, { reducedMotion: reducedMotion() });
          solved = playSession.solved;
          note = replayErr && replayErr.code === 'RERUN_TIMEOUT'
            ? 'Replaying the session with the new parameters took over ' + PARAM_RERUN_MS + ' ms; started a new session from tick 0.'
            : 'Replaying the session with the new parameters failed (' + String(replayErr.message || replayErr) + '); started a new session from tick 0.';
        }
      } else {
        playSession = playMod.session(current, seedVal, overrides, { reducedMotion: reducedMotion() });
        solved = playSession.solved;
      }
    } else solved = piece.solve(current, Number(document.getElementById('seed').value), overrides, { cache: buildCache });
    err.textContent = '';
    errNext.textContent = '';
  } catch (e) { failBuild(String(e.message)); return; }
  if (solved.stages.error) {
    var s = solved.stages.error;
    failBuild('build stage "' + s.stage + '" (' + (s.at + 1) + ' of ' + s.of + ') threw: ' + s.message);
    return;
  }
  solved.__ms = performance.now() - t0;
  frameTotal = render.playheads(current).length;
  if (previewMode === 'gpu') {
    ctx.clearRect(0, 0, c.width, c.height);
    previewInfo.presented = null;
  }
  buildControls(true);
  setParamNote(note);
  if (playSession) return startPlay(replayed);
  frame();
  // A parameter changed while playing: the transport plays on, so its sound
  // does too, from the new solve.
  if (playing) playSound(transportRevision);
}
${playDefs}
// Each piece's own declaration while the film of one of its sessions stands in for it.
var declared = {};

// The frame the playhead asks for, spoken in place of its 0-1000 value.
function frameText(at) { return current.time ? 'frame ' + (piece.frameIndex(current, at) + 1) + ' of ' + frameTotal : 'a still'; }

function frame() {${edition ? ' clearEdition();' : ''}
  if (!solved) return;
  if (playSession) return drawPlay(performance.now());
  // Set on request, so a GPU preview still drawing or a frame that fails to draw cannot leave it stale.
  document.getElementById('t').setAttribute('aria-valuetext', frameText(t));
  var revision = ++frameRevision;
  if (previewMode === 'gpu') {
    previewPending = { p: current, s: solved, t: t, revision: revision, width: c.width, height: c.height };
    previewInfo.requested = { seed: solved.seed, t: piece.frameT(current, t), params: Object.assign({}, solved.state.params) };
    if (!playing) {
      ctx.clearRect(0, 0, c.width, c.height);
      previewInfo.presented = null;
      toUrl();
    }
    if (previewLoop) return previewLoop;
    // One in-flight frame plus a replaceable latest request. Playback waits
    // for this loop so slow GPUs cannot be invalidated on every animation tick.
    previewLoop = (async function () {
      while (previewPending && previewMode === 'gpu') {
        var request = previewPending;
        previewPending = null;
        if (!previewSession) previewSession = makePreviewSession();
        var active = previewSession;
        try {
          var result = await active.draw(request.p, request.s, request.t, request.width, request.height, {
            isCurrent: function () { return previewMode === 'gpu' && previewSession === active && request.revision === frameRevision; },
            present: function (image) {
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.drawImage(image, 0, 0);
            },
          });
          if (!result.stale && previewSession === active && request.revision === frameRevision) {
            previewInfo = { mode: 'gpu', status: 'active', presented: {
              seed: request.s.seed, t: result.t, params: Object.assign({}, request.s.state.params),
            }, timing: result };
            previewStatus('GPU preview is approximate. Exports always use CPU.');
            showFrame(result.t, result.totalMs, 'preview');
          }
        } catch (e) {
          if (previewSession === active) previewFallback(String(e.message || e));
        }
      }
    })().finally(function () { previewLoop = null; });
    return previewLoop;
  }
  var t0 = performance.now();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  var qt;
  try { qt = render.drawFrame(ctx, current, solved, t, { scale: view }); }
  catch (e) {
    err.textContent = String(e.message);
    if (!player) c.setAttribute('aria-label', currentName + ': no picture, the frame could not be drawn');
    stop();
    return;
  }
  var ms = performance.now() - t0;
  previewInfo.presented = { seed: solved.seed, t: qt, params: Object.assign({}, solved.state.params) };
  showFrame(qt, ms, 'draw');
}

function showFrame(qt, ms, timingLabel) {${editionOnFrame}
  document.getElementById('tread').textContent = current.time ? ${edition ? "frameText(qt) + ' · ' + qt.toFixed(3)" : "qt.toFixed(3) + ' of 1'"} : 'a still';
  // What the canvas shows, as the site names its own: piece, seed and frame.
  if (!player) c.setAttribute('aria-label', currentName + ', seed ' + solved.seed + ', ' + frameText(qt));
  facts.innerHTML = [
    'declared <b>' + current.outputs.join(' + ') + '</b>',
    'design box <b>' + current.size.w + ' \\u00d7 ' + current.size.h + '</b>',
    'seed <b>' + solved.seed + '</b>',
    'build <b>' + solved.__ms.toFixed(1) + ' ms</b> in <b>' + solved.stages.of + '</b> stage(s)',
    timingLabel + ' <b>' + ms.toFixed(1) + ' ms</b>',
    current.time ? 'frames <b>' + frameTotal + '</b>' : 'no timeline',
  ].join('<br>');
  if (!playing) toUrl();
}

function stop() {
  playing = false;
  transportRevision++;
  cancelAnimationFrame(raf);
  silence();
  resetLiveSound();
  playRunning = false;
  exportResumeSession = null;
  cancelAnimationFrame(playRaf);
  playRaf = 0;
  var b = document.getElementById('play');
  b.classList.remove('on');
  b.textContent = 'play';
  toUrl();
}

// THE SOUNDTRACK IN THE TRANSPORT. Playing a piece that declares sound plays its
// soundtrack with the picture, so an author hears the two together while
// working. It is rendered once per solve, on the first play, by the renderSound
// the exports use, and started where the transport is. The transport's own
// clock still draws every frame: the audio clock is read only to start the
// sound, and every change to the transport stops it. Exports never touch it.
var listener = null;       // the page's AudioContext, made or resumed in the play click
var soundtrack = null;     // { solved, buffer: a promise of its AudioBuffer }
var voice = null;          // the one playing source, or null
var transportOrigin = 0;   // performance.now() at the transport's playhead 0

// A lap of the transport lasts the frame grid, frames / hz, as the soundtrack
// and the film do. A declared duration that is no whole number of frames would
// otherwise add a silence and an off-grid playhead at every wrap.
function lapMs(p) { return (render.playheads(p).length / p.time.hz) * 1000; }

function silence() {
  if (!voice) return;
  var v = voice;
  voice = null;
  try { v.stop(); } catch (e) { /* a source that never started cannot stop */ }
  v.disconnect();
}

// Start the soundtrack where the transport is once it is rendered, unless the
// transport or the solve has moved on by then.
function playSound(transport) {
  if (!listener || !current.sound || !solved) return;
  var s = solved;
  if (!soundtrack || soundtrack.solved !== s) {
    soundtrack = { solved: s, buffer: render.renderSound(current, s, {
      OfflineAudioContext: typeof OfflineAudioContext === 'function' ? OfflineAudioContext : undefined,
    }) };
  }
  var entry = soundtrack;
  entry.buffer.then(function (buffer) {
    if (!playing || transport !== transportRevision || solved !== s || soundtrack !== entry) return;
    silence();
    var dur = lapMs(current);
    // Where the picture is now, plus the time the sound takes to reach the
    // speakers, so the two are heard and seen together.
    var at = ((performance.now() - transportOrigin) % dur) / 1000 + (listener.outputLatency || listener.baseLatency || 0);
    var v = listener.createBufferSource();
    v.buffer = buffer;
    v.connect(listener.destination);
    v.start(0, Math.min(at, buffer.duration));
    voice = v;
  }, function (e) {
    if (soundtrack === entry) err.textContent = 'the soundtrack could not be rendered: ' + String(e.message || e);
  });
}

// THE ADDRESS BAR IS THE RECIPE. solve() knows the piece, the seed and every
// parameter at the moment it runs, and until now the page threw all of it away
// -- so a picture someone liked was gone on the next click, and there was no
// way to send one to anybody.
//
// replaceState rather than pushState: scrubbing a playhead would otherwise put
// a hundred entries in the back button, and the picture is a VIEW of this page,
// not a place you navigated to.
//
// Not called from frame() while playing. That runs once per animation frame,
// and a browser is entitled to throttle a page that rewrites its own URL sixty
// times a second. stop() calls it, so the address bar is right the moment
// anyone could act on it.
function toUrl() {
  if (!current) return;
  var q = ['piece=' + encodeURIComponent(currentName),
    'seed=' + encodeURIComponent(document.getElementById('seed').value)];
  if (current.time) q.push('t=' + t.toFixed(4));
  Object.keys(overrides).forEach(function (k) {
    q.push('p.' + encodeURIComponent(k) + '=' + encodeURIComponent(overrides[k]));
  });
  // The piece's own box timeline is not named; a box or a timeline chosen instead is.
  if (base.boxes && !current.reframe) q.push('box=' + current.size.w + 'x' + current.size.h);
  if (current.reframe && current.reframe !== base.reframe) {
    q.push('reframe=' + current.reframe.map(function (k) { return k.t + ':' + k.w + 'x' + k.h; }).join(','));
  }
  document.getElementById('playerLink').href = '?' + q.concat('player=1').join('&');
  if (player !== defaultPlayer) q.push('player=' + (player ? '1' : '0'));
  // Sandboxed documents and data URLs can refuse address-bar updates. The
  // recipe is optional persistence; a refusal must not interrupt the controls.
  try { history.replaceState(null, '', '?' + q.join('&')); }
  catch (e) { /* address-bar synchronization is best effort */ }
}

// Read it back. Every value is checked against the piece that is actually here
// rather than trusted: a URL is the one input to this page that arrives from
// outside it, and a stale link naming a parameter this build no longer declares
// would otherwise throw on load and leave a blank page.
function fromUrl() {
  // Escaped twice on purpose: this whole page body is a template literal, so a
  // single backslash is eaten before it ever reaches the browser. The first
  // draft of this line shipped /^?/ and the page died on load with "Nothing to
  // repeat" -- and the builder's module check cannot see that, because the
  // bundle resolved perfectly.
  var q = String(location.search || '').replace(/^\\?/, '');
  if (!q) return null;
  var out = { piece: null, seed: null, t: null, params: {}, box: null, reframe: null };
  q.split('&').forEach(function (kv) {
    var i = kv.indexOf('=');
    if (i < 0) return;
    var k = decodeURIComponent(kv.slice(0, i));
    var v = decodeURIComponent(kv.slice(i + 1));
    if (k === 'piece') out.piece = v;
    else if (k === 'seed' && /^[0-9]+$/.test(v)) out.seed = Number(v);
    else if (k === 't' && isFinite(Number(v))) out.t = Math.min(1, Math.max(0, Number(v)));
    else if (k.indexOf('p.') === 0 && isFinite(Number(v))) out.params[k.slice(2)] = Number(v);
    else if (k === 'box' && /^[0-9.]+x[0-9.]+$/.test(v)) out.box = { w: Number(v.split('x')[0]), h: Number(v.split('x')[1]) };
    else if (k === 'reframe') out.reframe = v;
  });
  return out.piece ? out : null;
}

document.getElementById('play').onclick = function () {
  if (!solved || !current.time) return;
  if (playing) return stop();
  playing = true;
  this.classList.add('on');
  this.textContent = 'pause';
  var dur = lapMs(current);
  var transport = ++transportRevision;
  var t0 = performance.now() - t * dur;
  transportOrigin = t0;
  // A browser starts audio only inside a user gesture, so the context is made,
  // or woken, here in the click. A piece without sound never makes one.
  if (current.sound && typeof AudioContext === 'function') {
    if (!listener) listener = new AudioContext();
    if (listener.state === 'suspended') listener.resume();
  }
  playSound(transport);
  var lap = 0;
  (function step(now) {
    if (!playing) return;
    // The wall clock drives the TRANSPORT and nothing else. drawFrame quantises
    // the playhead to the drawn-frame grid, so no mark ever sees this number. A
    // frame stamped before the click would put it below 0, so it is held there.
    t = Math.max(0, (now - t0) % dur) / dur;
    // The transport wrapped, so the soundtrack starts again with it. Laps are
    // counted rather than playheads compared: an animation frame can be stamped
    // a little before the click that started the transport.
    var laps = Math.floor((now - t0) / dur);
    if (laps > lap) { lap = laps; playSound(transport); }
    document.getElementById('t').value = t * 1000;
    var pending = frame();
    function next() { if (playing && transport === transportRevision) raf = requestAnimationFrame(step); }
    if (pending && pending.then) pending.then(next); else next();
  })(performance.now());
};

document.getElementById('t').oninput = function () { if (exportPauses) return; stop(); t = Number(this.value) / 1000; frame(); };
document.getElementById('seed').onchange = function () { if (exportPauses) return; stop(); resolve(); };
document.getElementById('reroll').onclick = function () {
  if (exportPauses) return;
  stop();
  document.getElementById('seed').value = Math.floor(Math.random() * 4294967296);
  resolve();
};

Array.prototype.forEach.call(document.querySelectorAll('[data-png]'), function (b) {
  b.onclick = function () {
    if (!solved || exportPauses) return;
    var k = Number(b.dataset.png);
    var pauseToken = pausePlayForExport();
    var p = current, s = solved, at = t, target = null;
    try {
      if (playSession) {
        target = sessionTarget();
        p = target.piece;
        s = target.solved;
        at = 1;
      }
    } catch (e) {
      resumePlayAfterExport(pauseToken);
      err.textContent = String(e.message || e);
      return;
    }
    var filename = target
      ? exporter.fileName('png', currentName, target.stem, k)
      : exporter.fileName('png', currentName, s.seed, k);
    // Drawn at the click, with the recipe as it stands then.
    exporter.png(p, s, at, k).then(function (blob) {
      save(blob, filename);
      if (target) saveCompanion(target.file, target.sessionName);
    })
      .catch(function (e) { err.textContent = String(e.message || e); })
      .finally(function () { resumePlayAfterExport(pauseToken); });
  };
});

// The recipe for what is on screen: the frame drawn, not the one the slider
// was left at. Saved files carry the same one.
function recipe() {
  return exporter.recipe(current, solved, t);
}

document.getElementById('svg').onclick = function () {
  if (!solved || exportPauses) return;
  var pauseToken = pausePlayForExport();
  try {
    var p = current, s = solved, at = t, target = null;
    if (playSession) {
      target = sessionTarget();
      p = target.piece;
      s = target.solved;
      at = 1;
    }
    var filename = target
      ? exporter.fileName('svg', currentName, target.stem)
      : exporter.fileName('svg', currentName, s.seed);
    save(new Blob([exporter.svg(p, s, at)], { type: 'image/svg+xml' }), filename);
    if (target) saveCompanion(target.file, target.sessionName);
  } catch (e) {
    err.textContent = String(e.message || e);
  } finally {
    resumePlayAfterExport(pauseToken);
  }
};

// THE FILMS, from core/export.js: the real-time WebM, offered only where the
// MP4 cannot be encoded (see offerFilm), and the frame-exact MP4. Each saves
// nothing itself; the buttons save, and a headless check calls these and reads
// the report. The piece and its solve are held at the call, because an export
// runs for the length of the film and nothing stops anyone choosing another
// piece while it does.
async function exportVideo() {
  var p = current, s = solved, name = currentName, live = !!playSession, target = null;
  if (!s) throw new Error(err.textContent || 'the piece has no successful build to export');
  var pauseToken = live ? pausePlayForExport() : null;
  try {
    if (live) {
      target = sessionTarget();
      p = target.piece;
      s = target.solved;
    }
    var r = await exporter.webm(p, s, name);
    if (target) {
      r.name = exporter.fileName('webm', name, target.stem);
      r.sessionFile = target.file;
      r.sessionName = target.sessionName;
    }
    return r;
  } finally {
    resumePlayAfterExport(pauseToken);
  }
}

async function exportFilm(opts) {
  var p = current, s = solved, name = currentName, live = !!playSession, target = null;
  if (!s) throw new Error(err.textContent || 'the piece has no successful build to export');
  var pauseToken = live ? pausePlayForExport() : null;
  try {
    if (live) {
      target = sessionTarget();
      p = target.piece;
      s = target.solved;
    }
    var callOpts = Object.assign({}, opts);
    if (callOpts.bundle === undefined && !live && !declared[name] && EXAMPLES[name] === bundledExamples[name]) callOpts.bundle = bundleSource();
    var r = await exporter.mp4(p, s, name, callOpts);
    if (target) {
      r.name = exporter.fileName('mp4', name, target.stem, r.width + 'x' + r.height);
      r.sessionFile = target.file;
      r.sessionName = target.sessionName;
    }
    // The exported solve's shot list, so art film marks its cuts without building the piece again:
    // plain copies, so the report always serialises, and null unless every shot lies within the film's frames.
    var list = s.state && s.state.cues && s.state.cues.shots;
    r.shots = Array.isArray(list) && list.length && list.every(function (x) {
      return x && typeof x.name === 'string' && x.name && Number.isInteger(x.start) && Number.isInteger(x.end) && x.start >= 0 && x.end > x.start && x.end <= r.frames;
    }) ? list.map(function (x) { return { name: x.name, start: x.start, end: x.end }; }) : null;
    return r;
  } finally {
    resumePlayAfterExport(pauseToken);
  }
}
${filmUiDefs}

// Published so a headless check can drive the page without screenshot diffing.
// The modules go with it: a raster check must render into its OWN canvas with
// willReadFrequently set, because a displayed canvas is GPU-rasterised until the
// browser decides otherwise, and its anti-aliasing changes when it switches.
// That is a property of the browser, not of the piece, and a check that reads
// the visible canvas measures the wrong thing.
window.__art = {
  names: names,
  select: select,
  piece: piece,
  render: render,
  vector: vector,
  gpu: gpuPreview,
  setPreview: setPreview,
  video: exportVideo,
  film: exportFilm,
  // Integrated loudness and true peak of an AudioBuffer, by the meter the film
  // export levels its soundtrack with, so a decoded film can be measured, and
  // the levelling itself, gain and limiter, applied in place for a codec's
  // sample entry, so a fresh render can be levelled as the export levelled it.
  loudness: film ? film.measureLoudness : null,
  level: film ? film.normalizeLoudness : null,
  // What the export would write of a levelled soundtrack, so that replay can
  // compare a film's packets with its recipe's.
  encodedSound: film ? film.encodedSound : null,
  // The film export the page offers for the selected piece, once the encoders
  // have answered: 'mp4', 'webm' where H.264 cannot encode it or no codec can
  // encode its declared soundtrack, or null for a still. filmOffer() says why,
  // from the decision the WebM note is written from: { format, reason }, the
  // reason 'h264', 'soundtrack', 'still', or null for the MP4. video() and
  // film() stay callable either way; only the controls follow this.
  filmFormat: function () { return filmOffer.then(function (choice) { return choice.format; }); },
  filmOffer: function () { return filmOffer.then(function (choice) { return { format: choice.format, reason: choice.reason }; }); },
  examples: EXAMPLES,
  setSeed: function (s) { document.getElementById('seed').value = s; resolve(); },
  // Move controls by name, { width: 160 }, each value already checked against what the piece declares.
  setParams: function (values) { Object.assign(overrides, values); buildParams(); resolve(); },
  // Draw the selected piece at another box it declares; throws by name otherwise.
  setBox: function (w, h) { setBox({ w: w, h: h }); buildBox(); },
  // Play the selected piece along a box timeline, [{ t, w, h }, ...]; throws by name otherwise.
  setReframe: function (keys) { setBox(keys); buildBox(); },
  setT: function (v) { stop(); t = v; document.getElementById('t').value = v * 1000; frame(); },
  setPlayer: function (on) { setPlayer(Boolean(on)); },
  read: function () {
    return {
      name: currentName, seed: solved && solved.seed, t: t,
      outputs: current.outputs, size: current.size, boxes: current.boxes, images: imagesOf(current), player: player, view: view,
      frames: render.playheads(current).length,
      error: err.textContent || null,
      preview: previewInfo,
      play: playSession ? Object.assign({
        tick: playSession.tick, hz: current.play.hz, inputs: playSession.log.length, describe: described,
        cues: playSession.sounds.length, heard: heardCues, sounding: liveCues.length, dropped: droppedCues,
        sound: listener ? listener.state : null, reducedMotion: playSession.reducedMotion,
      }, current.play.targets ? { focus: focusedTarget, targets: lastTargets } : {}${panelOnRead}) : null,
    };
  },
  // core/play.js, so a check can run a saved session again in this page.
  play: playMod,
  // The session being played, as save session writes it; null for a piece without play.
  saveSession: sessionFile,
  // Called with the session after every tick the page plays, or never again with null.
  onTick: function (fn) { tickHook = typeof fn === 'function' ? fn : null; },
  // The saved session file of one of this page's pieces becomes that piece:
  // its film, one frame per tick (or at opt.fps when given), which select, the
  // exports and a replay's redraw then take as any piece with a timeline.
  // name, the session file's name, goes in the manifest of every file made
  // from it. Refused by name when the file is not a session of the piece it names.
  session: function (file, name, opt) {
    var n = file && file.piece;
    if (!Object.prototype.hasOwnProperty.call(EXAMPLES, n)) throw new Error('session: this page has no piece named ' + JSON.stringify(n));
    if (!playMod) throw new Error('play: ' + JSON.stringify(n) + ' declares no play');
    var own = declared[n] || EXAMPLES[n];
    var f = playMod.film(own, file, name || null, opt);
    EXAMPLES[n] = f;
    declared[n] = own;
    var out = { piece: n, ticks: file.ticks, hz: file.hz, frames: piece.frameCount(f) };
    if (f.time.hz !== file.hz) out.fps = f.time.hz;
    return out;
  },
  // Stop the build after a named stage and describe what it had made. read()
  // above answers what is on screen; this answers what the piece was holding
  // part-way through, which is the look the build graph is a graph FOR. The
  // state comes back summarised, never raw: raw state is typed arrays and
  // nested polylines, and a caller that JSON.stringify'd it would get either
  // the wrong answer or megabytes of one.
  //
  // NO BACKTICKS ANYWHERE IN HERE. This whole page body is one template
  // literal, so an unescaped backtick in a comment ends it early.
  stages: function () { return current ? current.build.map(function (s) { return s[0]; }) : []; },
  inspect: function (stage) {
    if (!current) return null;
    var s = piece.solve(current, Number(document.getElementById('seed').value), overrides, { until: stage });
    return {
      stage: stage,
      ran: s.stages.ms.length,
      of: s.stages.of,
      ms: s.stages.ms,
      error: s.stages.error,
      state: piece.summarise(s.state),
    };
  },
  // The recipe for what is on screen right now; saved SVGs carry the same one.
  manifest: recipe,
};
// Its name before 0.8.0, for a script written then.
window.__artifex = window.__art;

// Open what the address bar asks for, when this build actually has it. The
// order matters: select() clears the overrides and resets the seed, so the
// URL's values go on AFTER it, not before.
var from = fromUrl();
if (from && EXAMPLES[from.piece]) {
  select(from.piece);
  if (from.seed !== null) document.getElementById('seed').value = from.seed;
  if (from.t !== null && current.time) {
    t = from.t;
    document.getElementById('t').value = t * 1000;
  }
  Object.keys(from.params).forEach(function (k) {
    var d = current.params[k];
    if (d && from.params[k] >= d.min && from.params[k] <= d.max) overrides[k] = from.params[k];
  });
  // A box this piece does not accept is left out, as a stale parameter is.
  if (from.box) {
    try { current = piece.atBox(base, from.box); } catch (e) { /* the declared box stands */ }
    sizeCanvas();
    offerFilm();
    buildBox();
  }
  // A box timeline it cannot play is refused by name, and its own box stands.
  var refused = null;
  if (from.reframe) {
    try { current = piece.atBox(base, piece.parseReframe(from.reframe)); } catch (e) { refused = e.message + '. The piece keeps its own box.'; }
    sizeCanvas();
    offerFilm();
    buildBox();
  }
  buildParams();
  resolve();
  if (refused && !err.textContent) err.textContent = refused;
} else {
  select(names[0]);
}

var togglePlay = function () { var b = document.getElementById('play'); b.onclick.call(b); };
var studioOpen = document.getElementById('studioOpen');
var playerLink = document.getElementById('playerLink');

function syncViewRole() {
  document.body.classList.toggle('player', player);
  studioOpen.hidden = !player;
  if (!current) return;
  if (current.play) {
    c.tabIndex = 0;
    c.setAttribute('role', 'application');
    c.onclick = null;
    c.onkeydown = keyInput(true);
    if (!player && solved) {
      c.setAttribute('aria-label', currentName + ', seed ' + solved.seed + ': an interactive piece; press on it, or focus it and use the keys');
    }
  } else if (player) {
    c.tabIndex = 0;
    c.setAttribute('role', 'button');
    c.setAttribute('aria-label', currentName + ': play or pause');
    c.onclick = togglePlay;
    c.onkeydown = function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); togglePlay(); } };
  } else {
    if (c.removeAttribute) c.removeAttribute('tabindex');
    c.setAttribute('role', 'img');
    c.onclick = null;
    c.onkeydown = keyInput(true);
  }
}

function setPlayer(next, moveFocus) {
  player = Boolean(next);
  syncViewRole();
  if (player) {
    fitPlayer();
    toUrl();
    if (moveFocus) {
      var target = current && current.play ? c : studioOpen;
      if (target && target.focus) target.focus();
    }
  } else {
    sizeCanvas();
    // Keep any running interactive playSession intact across opening the studio panel.
    if (playSession) {
      drawPlay(performance.now());
      toUrl();
    } else {
      frame();
    }
    if (moveFocus && playerLink && playerLink.focus) playerLink.focus();
  }
}

studioOpen.onclick = function () { setPlayer(false, true); };
playerLink.onclick = function (e) {
  if (e && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (e.button !== undefined && e.button !== 0))) return;
  if (e && e.preventDefault) e.preventDefault();
  setPlayer(true, true);
};

// Debounced: a rebuild waits until the window has kept its size for 100 ms,
// so a drag rebuilds once rather than on every event, and it then runs at the
// start of an animation frame, never in the middle of drawing one.
var fitting = 0, settling = 0;
if (window.addEventListener) window.addEventListener('resize', function () {
  if (!player) return;
  clearTimeout(settling);
  settling = setTimeout(function () {
    if (!fitting && player) fitting = requestAnimationFrame(function () { fitting = 0; if (player) fitPlayer(); });
  }, 100);
});

syncViewRole();
if (player) {
  fitPlayer();
  // A browser starts sound only inside a gesture, so a piece with a soundtrack
  // waits for the first click; a silent one plays at once.
  if (current.time && !current.sound) togglePlay();
}
})();${extraScript ? '\n' + (stripShell ? scriptSlot : extraScript) : ''}
</script>
</body>
</html>
`;
  if (!stripShell) return page;
  const open = page.indexOf('<script>');
  const close = page.lastIndexOf('</script>');
  const script = stripComments(page.slice(open + 8, close), { trimIndent: true });
  let outScript = script.replace(placeholder, () => bundleSource);
  if (scriptSlot) outScript = outScript.replace(scriptSlot, () => extraScript);
  return page.slice(0, open + 8) + '\n' + outScript + '\n' + page.slice(close);
}

/**
 * Parse the script this page is about to ship.
 *
 * checkResolvable verifies module paths. This check also parses the page body
 * emitted by the template literal before writing the output file.
 *
 * Template escaping can turn a valid regex in this source into invalid browser
 * JavaScript, so validation must use the emitted script.
 *
 * Its sibling -- a backtick inside a comment in the literal, which ends the
 * literal early -- is NOT caught here: it breaks this file instead, and fails
 * when anything requires it. Two different faults, two different guards.
 *
 * `new Function` compiles without running, so this costs nothing and fails at
 * build time with the browser's own message.
 */
function checkParses(page) {
  const m = page.match(/<script>([\s\S]*)<\/script>/);
  if (!m) throw new Error('build-page: the emitted page has no script block');
  if (/<!--|<\/?script/i.test(m[1])) {
    throw new Error('build-page: the emitted page script contains an unescaped HTML5 script boundary');
  }
  try {
    new Function(m[1]);     // eslint-disable-line no-new-func
  } catch (e) {
    throw new Error(`build-page: the emitted page does not parse -- ${e.message}`);
  }
  return true;
}

const USAGE = 'usage: art page [--player] [--json] [path/to/piece.cjs]';

/** The page's file: out/index.html (the library's out/ from inside it, else the caller's), or <stem>-page.html in the piece's outputDirectory. */
function pageFile(external, cwd) {
  return path.join(outputDirectory(external, cwd), external ? external.stem + '-page.html' : 'index.html');
}

function main(argv = process.argv.slice(2)) {
  const { help, json } = require('./cli.js').commonArgs(argv);
  if (json && help) {
    return console.log(require('./record.js').success('page', { usage: USAGE }));
  }
  if (help) return console.log(USAGE);
  const started = Date.now();
  const refuse = (cause) => new Error('page: ' + cause + '\n' + USAGE);
  const players = argv.filter((arg) => arg === '--player').length;
  if (players > 1) throw refuse('give --player only once');
  const args = argv.filter((arg) => arg !== '--player' && arg !== '--json');
  const style = args[0] === '--style';
  if (style && (!args[1] || args[1].startsWith('--'))) throw refuse('--style needs a style name; art styles lists them');
  const late = args.indexOf('--style', 1);
  if (late > 0 && !args[0].startsWith('-')) throw refuse('give a piece or --style, not both; got "' + args[0] + '" and ' + args.slice(late, late + 2).join(' '));
  const option = args.find((arg, i) => arg.startsWith('-') && !(style && i === 0));
  if (option) throw refuse('unknown option ' + option);
  if (args.length > (style ? 2 : 1)) throw refuse('one piece per page, got "' + args.slice(style ? 1 : 0).join('" and "') + '"');
  // Required when used: tools/styles.js requires this module.
  if (style) throw refuse(require('./styles.js').styleCause(args[1]));
  const external = args.length ? loadExternal(args[0]) : null;
  const standalone = players > 0;
  const omit = omittedOptional(external);
  let ids = pageModules(external);
  if (standalone) {
    const roots = ['core/piece.js', 'core/render.js'];
    if (!external || external.piece.play) roots.push('core/play.js', 'core/sound.js', 'core/rand.js');
    ids = reach([...roots, ...(external ? external.library : ['examples/index.js'])], omit);
  } else if (!external) {
    const reached = new Set(reach([...SHELL_MODULES, 'examples/index.js'], omit));
    if (!reached.has('core/film-scaffold.js')) ids = ids.filter((id) => id !== 'core/film-scaffold.js');
  }
  const page = html(bundle(external, ids, { omit }), { ...(external ? { count: 1 } : {}), standalone });
  checkParses(page);
  const file = pageFile(external);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  saveWhole(file, page, 'page');
  const count = ids.length + (external ? external.moduleCount : 0);
  // Under --json stdout holds only the record, so the prose goes to stderr.
  (json ? console.error : console.log)(`${shown(file)}  ${(Buffer.byteLength(page) / 1024).toFixed(1)} kB  ${count} modules, no dependencies`);
  if (json) {
    console.log(require('./record.js').success('page', {
      piece: external ? external.stem : null, seed: null, outputs: [{ path: file, bytes: Buffer.byteLength(page) }], ms: { total: Date.now() - started }, modules: count,
    }));
  }
}

/**
 * The module runtime plus the library modules `ids`: for an external piece,
 * what the page shell and the piece reach; for the library page (`external ===
 * null`), every module in `MODULES`. A list that leaves out a module one of
 * its own requires is refused by name here, before anything is written.
 */
function bundle(external = null, ids = pageModules(external), options = {}) {
  const omit = options.omit || omittedOptional(external);
  checkResolvable(ids, omit);
  const strip = options.strip ?? true;
  const sources = ids.map((id) => wrap(id, { strip }));
  if (external) sources.push(external.source);
  if (ids.includes('core/surface-vector.js') && sources.some((src, i) => ids[i] !== 'core/surface-vector.js' && /\bPath2D\b/.test(src))) {
    sources.unshift(browserPath2D());
  }
  const source = [RUNTIME, ...sources].join(String.fromCharCode(10));
  const meta = bundleMeta(external);
  return meta ? `${BUNDLE_META_PREFIX}${JSON.stringify(meta)} */\n${source}` : source;
}

module.exports = { modules, checkResolvable, reach, pageModules, SHELL_MODULES, checkParses, bundle, bundleMeta, parseBundle, html, wrap, pageFile, extractRequires, optionalScript, MODULES, USAGE, main };

// Requirable, so the resolution check can be tested. Without this the only
// check the delivery tool has would itself be unchecked. It runs after the
// exports are set, since --style reaches this module back through
// tools/styles.js.
if (require.main === module) {
  require('./record.js').cli(main);
}
