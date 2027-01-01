'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createRequire, isBuiltin } = require('node:module');
const { createHash } = require('node:crypto');
const { validate } = require('../core/piece.js');
const { scan, lineEnd, quotedEnd, templateEnd, regexEnd, regexAfter, keywordsIn, memberDot, memberName, numberEnd } = require('./js-comments.js');

const ROOT = path.resolve(__dirname, '..');
const CORE = fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js'));
const SCRIPTS = require('../package.json').scripts;
const json = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
/** The one of `names` within an edit distance of max(2, a third of `name`), nearest first, or null. */
function closest(name, names) {
  const distance = (a, b) => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  };
  const limit = Math.max(2, Math.floor(name.length / 3));
  const [best] = names.map((n) => [distance(name, n), n]).filter(([d]) => d <= limit).sort((a, b) => a[0] - b[0]);
  return best ? best[1] : null;
}
/** The core module whose name is within an edit distance of max(2, a third of `name`), nearest first, or null. */
function closestCore(name) {
  const best = closest(name.replace(/\.js$/, ''), CORE.map((f) => f.slice(0, -3)));
  return best && best + '.js';
}
const PATH2D_OPS = Symbol.for('art.path2d.ops');

function isPath2D(value) {
  return Boolean(value) && typeof value === 'object' && Array.isArray(value[PATH2D_OPS]);
}

function clonePathOps(ops) {
  return ops.map((op) => {
    if (op[0] === 'addPath') return ['addPath', op[1] && op[1].slice(), clonePathOps(op[2])];
    if (op[0] === 'roundRect' && Array.isArray(op[5])) {
      return ['roundRect', op[1], op[2], op[3], op[4], op[5].map((r) => (typeof r === 'object' && r !== null ? { x: r.x, y: r.y } : r))];
    }
    return op.slice();
  });
}

function parseMatrix2DInit(m) {
  if (m === undefined) return null;
  if (m === null || typeof m !== 'object') throw new TypeError('Path2D.addPath: transform must be an object');
  const axis = (k2, k4, fallback) => {
    const has2 = m[k2] !== undefined, has4 = m[k4] !== undefined;
    const v2 = has2 ? Number(m[k2]) : fallback, v4 = has4 ? Number(m[k4]) : fallback;
    if (has2 && has4 && !Object.is(v2, v4) && !(v2 === 0 && v4 === 0)) {
      throw new TypeError(`Path2D.addPath: conflicting ${k2} and ${k4} in transform`);
    }
    return has2 ? v2 : v4;
  };
  const out = [axis('a', 'm11', 1), axis('b', 'm12', 0), axis('c', 'm21', 0), axis('d', 'm22', 1), axis('e', 'm41', 0), axis('f', 'm42', 0)];
  if (!out.every(Number.isFinite)) return 'skip';
  return out[0] === 1 && out[1] === 0 && out[2] === 0 && out[3] === 1 && out[4] === 0 && out[5] === 0 ? null : out;
}

function svgArcToOps(ops, x1, y1, rxIn, ryIn, rotDeg, largeArcFlag, sweepFlag, x2, y2) {
  if (x1 === x2 && y1 === y2) return;
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) { ops.push(['lineTo', x2, y2]); return; }
  const phi = (rotDeg % 360) * (Math.PI / 180), c = Math.cos(phi), s = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = c * dx + s * dy, y1p = -s * dx + c * dy;
  if (x1p === 0 && y1p === 0) return;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) { const scale = Math.sqrt(lambda); rx *= scale; ry *= scale; }
  const rx2 = rx * rx, ry2 = ry * ry, denom = rx2 * y1p * y1p + ry2 * x1p * x1p;
  const sign = Boolean(largeArcFlag) === Boolean(sweepFlag) ? -1 : 1;
  const coef = denom > 0 ? sign * Math.sqrt(Math.max(0, (rx2 * ry2 - denom) / denom)) : 0;
  const cxp = (coef * rx * y1p) / ry, cyp = (-coef * ry * x1p) / rx;
  const cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2;
  const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
  const theta1 = Math.atan2(uy, ux);
  let dTheta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (!sweepFlag && dTheta > 0) dTheta -= Math.PI * 2;
  else if (sweepFlag && dTheta < 0) dTheta += Math.PI * 2;
  ops.push(['ellipse', cx, cy, rx, ry, phi, theta1, theta1 + dTheta, !sweepFlag]);
}

function parseSvgPath(d) {
  const str = String(d), len = str.length, ops = [];
  const numRe = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  let i = 0, curX = 0, curY = 0, startX = 0, startY = 0, hasSub = false;
  let prevKind = '', lastCX = 0, lastCY = 0, lastQX = 0, lastQY = 0;
  const isWs = (cc) => cc === 32 || cc === 9 || cc === 10 || cc === 12 || cc === 13;
  const skipWs = () => { while (i < len && isWs(str.charCodeAt(i))) i++; };
  const skipCommaWs = () => { skipWs(); if (i < len && str.charCodeAt(i) === 44) { i++; skipWs(); } };
  const readNum = (allowComma) => {
    const save = i;
    if (allowComma) skipCommaWs(); else skipWs();
    numRe.lastIndex = i;
    const m = numRe.exec(str);
    if (!m) { i = save; return null; }
    const v = Number(m[0]);
    if (!Number.isFinite(v)) { i = save; return null; }
    i = numRe.lastIndex;
    return v;
  };
  const readFlag = () => {
    const save = i;
    skipCommaWs();
    const cc = str.charCodeAt(i);
    if (cc !== 48 && cc !== 49) { i = save; return null; }
    i++;
    return cc - 48;
  };
  while (true) {
    skipWs();
    if (i >= len) break;
    const cmd = str[i];
    if ((!hasSub && cmd !== 'M' && cmd !== 'm') || !'MmLlHhVvCcSsQqTtAaZz'.includes(cmd)) break;
    i++;
    if (cmd === 'Z' || cmd === 'z') {
      ops.push(['closePath']);
      curX = startX; curY = startY; prevKind = 'Z';
      continue;
    }
    const rel = cmd >= 'a', up = cmd.toUpperCase();
    let tuple = 0;
    while (true) {
      const before = i, allowComma = tuple > 0;
      if (up === 'M') {
        const x = readNum(allowComma), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        const nx = rel ? curX + x : x, ny = rel ? curY + y : y;
        if (tuple === 0) { ops.push(['moveTo', nx, ny]); startX = nx; startY = ny; hasSub = true; }
        else ops.push(['lineTo', nx, ny]);
        curX = nx; curY = ny; prevKind = 'M';
      } else if (up === 'L') {
        const x = readNum(allowComma), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        curX = rel ? curX + x : x; curY = rel ? curY + y : y;
        ops.push(['lineTo', curX, curY]); prevKind = 'L';
      } else if (up === 'H') {
        const x = readNum(allowComma);
        if (x === null) { i = before; break; }
        curX = rel ? curX + x : x;
        ops.push(['lineTo', curX, curY]); prevKind = 'H';
      } else if (up === 'V') {
        const y = readNum(allowComma);
        if (y === null) { i = before; break; }
        curY = rel ? curY + y : y;
        ops.push(['lineTo', curX, curY]); prevKind = 'V';
      } else if (up === 'C') {
        const x1 = readNum(allowComma), y1 = x1 === null ? null : readNum(true);
        const x2 = y1 === null ? null : readNum(true), y2 = x2 === null ? null : readNum(true);
        const x = y2 === null ? null : readNum(true), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        const ox = rel ? curX : 0, oy = rel ? curY : 0;
        lastCX = ox + x2; lastCY = oy + y2; curX = ox + x; curY = oy + y;
        ops.push(['bezierCurveTo', ox + x1, oy + y1, lastCX, lastCY, curX, curY]); prevKind = 'C';
      } else if (up === 'S') {
        const x2 = readNum(allowComma), y2 = x2 === null ? null : readNum(true);
        const x = y2 === null ? null : readNum(true), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        const ox = rel ? curX : 0, oy = rel ? curY : 0;
        const x1 = prevKind === 'C' ? 2 * curX - lastCX : curX, y1 = prevKind === 'C' ? 2 * curY - lastCY : curY;
        lastCX = ox + x2; lastCY = oy + y2; curX = ox + x; curY = oy + y;
        ops.push(['bezierCurveTo', x1, y1, lastCX, lastCY, curX, curY]); prevKind = 'C';
      } else if (up === 'Q') {
        const x1 = readNum(allowComma), y1 = x1 === null ? null : readNum(true);
        const x = y1 === null ? null : readNum(true), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        const ox = rel ? curX : 0, oy = rel ? curY : 0;
        lastQX = ox + x1; lastQY = oy + y1; curX = ox + x; curY = oy + y;
        ops.push(['quadraticCurveTo', lastQX, lastQY, curX, curY]); prevKind = 'Q';
      } else if (up === 'T') {
        const x = readNum(allowComma), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        const ox = rel ? curX : 0, oy = rel ? curY : 0;
        lastQX = prevKind === 'Q' ? 2 * curX - lastQX : curX;
        lastQY = prevKind === 'Q' ? 2 * curY - lastQY : curY;
        curX = ox + x; curY = oy + y;
        ops.push(['quadraticCurveTo', lastQX, lastQY, curX, curY]); prevKind = 'Q';
      } else if (up === 'A') {
        const rx = readNum(allowComma), ry = rx === null ? null : readNum(true);
        const rot = ry === null ? null : readNum(true);
        const large = rot === null ? null : readFlag(), sweep = large === null ? null : readFlag();
        const x = sweep === null ? null : readNum(true), y = x === null ? null : readNum(true);
        if (y === null) { i = before; break; }
        const nx = rel ? curX + x : x, ny = rel ? curY + y : y;
        svgArcToOps(ops, curX, curY, rx, ry, rot, large, sweep, nx, ny);
        curX = nx; curY = ny; prevKind = 'A';
      }
      tuple++;
    }
    if (tuple === 0) break;
  }
  return ops;
}

class NodePath2D {
  constructor(arg) {
    if (arg === undefined) this[PATH2D_OPS] = [];
    else if (isPath2D(arg)) this[PATH2D_OPS] = clonePathOps(arg[PATH2D_OPS]);
    else this[PATH2D_OPS] = parseSvgPath(arg);
  }
  moveTo(x, y) {
    const nx = Number(x), ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) this[PATH2D_OPS].push(['moveTo', nx, ny]);
  }
  lineTo(x, y) {
    const nx = Number(x), ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) this[PATH2D_OPS].push(['lineTo', nx, ny]);
  }
  quadraticCurveTo(cpx, cpy, x, y) {
    const a = Number(cpx), b = Number(cpy), c = Number(x), d = Number(y);
    if ([a, b, c, d].every(Number.isFinite)) this[PATH2D_OPS].push(['quadraticCurveTo', a, b, c, d]);
  }
  bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) {
    const a = Number(cp1x), b = Number(cp1y), c = Number(cp2x), d = Number(cp2y), e = Number(x), f = Number(y);
    if ([a, b, c, d, e, f].every(Number.isFinite)) this[PATH2D_OPS].push(['bezierCurveTo', a, b, c, d, e, f]);
  }
  arcTo(x1, y1, x2, y2, radius) {
    const a = Number(x1), b = Number(y1), c = Number(x2), d = Number(y2), r = Number(radius);
    if (![a, b, c, d, r].every(Number.isFinite)) return;
    if (r < 0) throw new RangeError('arcTo: radius must be non-negative');
    this[PATH2D_OPS].push(['arcTo', a, b, c, d, r]);
  }
  arc(x, y, radius, startAngle, endAngle, counterclockwise = false) {
    const cx = Number(x), cy = Number(y), r = Number(radius), a0 = Number(startAngle), a1 = Number(endAngle);
    if (![cx, cy, r, a0, a1].every(Number.isFinite)) return;
    if (r < 0) throw new RangeError('arc: radius must be non-negative');
    this[PATH2D_OPS].push(['arc', cx, cy, r, a0, a1, Boolean(counterclockwise)]);
  }
  ellipse(x, y, radiusX, radiusY, rotation, startAngle, endAngle, counterclockwise = false) {
    const cx = Number(x), cy = Number(y), rx = Number(radiusX), ry = Number(radiusY), rot = Number(rotation), a0 = Number(startAngle), a1 = Number(endAngle);
    if (![cx, cy, rx, ry, rot, a0, a1].every(Number.isFinite)) return;
    if (rx < 0 || ry < 0) throw new RangeError('ellipse: radii must be non-negative');
    this[PATH2D_OPS].push(['ellipse', cx, cy, rx, ry, rot, a0, a1, Boolean(counterclockwise)]);
  }
  rect(x, y, w, h) {
    const nx = Number(x), ny = Number(y), nw = Number(w), nh = Number(h);
    if ([nx, ny, nw, nh].every(Number.isFinite)) this[PATH2D_OPS].push(['rect', nx, ny, nw, nh]);
  }
  roundRect(x, y, w, h, radii = 0) {
    const nx = Number(x), ny = Number(y), nw = Number(w), nh = Number(h);
    if (![nx, ny, nw, nh].every(Number.isFinite)) return;
    const list = typeof radii === 'object' && radii !== null && typeof radii[Symbol.iterator] === 'function'
      ? Array.from(radii)
      : [radii];
    if (list.length < 1 || list.length > 4) throw new RangeError('roundRect: radii list must have 1 to 4 entries');
    const saved = [];
    for (const entry of list) {
      if (typeof entry === 'object' && entry !== null) {
        const rx = Number(entry.x ?? 0), ry = Number(entry.y ?? 0);
        if (!Number.isFinite(rx) || !Number.isFinite(ry)) return;
        if (rx < 0 || ry < 0) throw new RangeError('roundRect: corner radius must be non-negative');
        saved.push({ x: rx, y: ry });
      } else {
        const rv = Number(entry);
        if (!Number.isFinite(rv)) return;
        if (rv < 0) throw new RangeError('roundRect: corner radius must be non-negative');
        saved.push(rv);
      }
    }
    this[PATH2D_OPS].push(['roundRect', nx, ny, nw, nh, saved]);
  }
  closePath() {
    this[PATH2D_OPS].push(['closePath']);
  }
  addPath(path, transform) {
    if (!isPath2D(path)) throw new TypeError('Path2D.addPath: expected a Path2D');
    const matrix = parseMatrix2DInit(transform);
    if (matrix === 'skip') return;
    const cloned = clonePathOps(path[PATH2D_OPS]);
    if (cloned.length) this[PATH2D_OPS].push(['addPath', matrix, cloned]);
  }
}

// A page-local constructor keeps paths made in module scope or build usable
// by both native Canvas and the SVG recorder. Leave the browser global alone.
function browserPath2D() {
  return `const Path2D = (() => {
    const PATH2D_OPS = Symbol.for(${JSON.stringify(Symbol.keyFor(PATH2D_OPS))});
    ${[isPath2D, clonePathOps, parseMatrix2DInit, svgArcToOps, parseSvgPath, NodePath2D].join('\n')}
    const Native = globalThis.Path2D;
    if (!Native) return NodePath2D;
    class RecordedPath extends Native {
      constructor(arg) {
        super(arg);
        this[PATH2D_OPS] = new NodePath2D(arg)[PATH2D_OPS];
      }
    }
    for (const name of Object.getOwnPropertyNames(NodePath2D.prototype)) {
      if (name === 'constructor') continue;
      RecordedPath.prototype[name] = function (...args) {
        Native.prototype[name].apply(this, args);
        NodePath2D.prototype[name].apply(this, args);
      };
    }
    return RecordedPath;
  })();`;
}

function installPath2D() {
  if (typeof globalThis.Path2D !== 'function') globalThis.Path2D = NodePath2D;
  return globalThis.Path2D;
}

installPath2D();

function callerDirectory(cwd = process.cwd(), env = process.env) {
  // npm run changes cwd to the package selected by --prefix. INIT_CWD belongs
  // to that invocation; do not let an unrelated/stale environment override node.
  // Every package.json script that runs a library tool counts, so a new one needs no edit here,
  // except the test runner: its test children inherit this env and spawn tools with their own cwd.
  const samePath = (a, b) => fold(a) === fold(b);
  return /^node tools\/(?!run-tests\.js)/.test(SCRIPTS[env.npm_lifecycle_event]) && env.npm_package_json && env.INIT_CWD
    && samePath(path.resolve(env.npm_package_json), path.join(ROOT, 'package.json'))
    ? path.resolve(env.INIT_CWD) : cwd;
}

function isPiecePath(value) {
  return path.isAbsolute(value) || /[\\/]/.test(value) || /\.(?:c?js|json)$/i.test(value);
}

function outputStem(file) {
  return path.basename(file, path.extname(file)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/g, '') || 'piece';
}

// Windows volumes ignore case, and so do macOS default ones (an assumption: a case-sensitive macOS volume
// would match a miscased path wrongly); elsewhere paths compare exactly. `platform` is a parameter for tests.
const fold = (text, platform = process.platform) => platform === 'win32' || platform === 'darwin' ? text.toLowerCase() : text;

function splitPathSegments(p, sep = path.sep) {
  const parts = p.split(sep);
  while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** `target`'s path relative to the library root in the target's own spelling, or null when it lies outside the library. */
function inLibrary(target, platform, rootDir = ROOT) {
  const full = path.resolve(target), root = path.resolve(rootDir);
  const rParts = splitPathSegments(root), fParts = splitPathSegments(full);
  if (fParts.length < rParts.length) return null;
  for (let i = 0; i < rParts.length; i++) {
    if (fold(fParts[i], platform) !== fold(rParts[i], platform)) return null;
  }
  return fParts.slice(rParts.length).join(path.sep);
}

/** `file`'s real path on disk (its own case, links followed), or `file` itself when it cannot be resolved, such as a missing file. */
function realPath(file) {
  try { return fs.realpathSync.native(file); } catch { return file; }
}

/** `file` with forward slashes (Node accepts them on Windows), so a path pasted unquoted into Git Bash keeps its separators. */
const slash = (file) => file.split(path.sep).join('/');

// What `quote` prints for a path no quoting reads the same in bash and PowerShell, and the clause `hint` adds for it.
const BY_HAND = '"<path>"';
const BY_HAND_NOTE = ' # replace "<path>" with the path, quoted by hand: it holds a single quote and a $, a !, a backtick, a backslash or a double quote, straight or curly';

/**
 * `text` as one shell argument, the same in bash and PowerShell: double-quoted, or single-quoted
 * when it holds a `$`, a `!` (bash expands it inside double quotes), a backtick, a `\` (bash reads
 * `\\` and a closing `\"` as escapes there) or a `"`, which both shells read literally in single quotes.
 * PowerShell also reads the curly double quotes U+201C to U+201E as a `"` and the curly single
 * quotes U+2018 to U+201B as a `'`. Text holding a single quote too has no such form, so it comes
 * back as the placeholder `"<path>"`, which `hint` explains.
 */
function quoteWord(text) {
  if (!/[$!`"\\“-„]/.test(text)) return `"${text}"`;
  return /['‘-‛]/.test(text) ? BY_HAND : `'${text}'`;
}

/** `file` as one shell argument, with forward slashes, so a path holding a space pastes whole; see `quoteWord`. */
const quote = (file) => quoteWord(slash(file));

/**
 * A command a tool prints for a next step, as `node "<library root>/tools/<file>.js" <args>` for
 * the package.json script `tool`: it runs as printed from any folder and in any shell, where
 * PowerShell's npm shim drops the `--` that `npm run <tool> -- <args>` needs and npm then takes
 * a flag such as `--json` for its own. `args` are words already shell-ready, a path through
 * `quote` and a placeholder such as `"<s,s,...>"` quoted so a shell reads no redirection;
 * an empty one is left out. When `quote` could not make a path paste-safe, one trailing comment
 * says so, which both shells ignore.
 */
const hint = (tool, ...args) => {
  const file = quote(path.join(ROOT, SCRIPTS[tool].replace(/^node /, '')));
  return ['node', file, ...args].filter(Boolean).join(' ') + (args.some((arg) => arg.includes(BY_HAND)) || file === BY_HAND ? BY_HAND_NOTE : '');
};

/**
 * `target` as a command prints it, with forward slashes: relative to `base`
 * when one is given, else from the library root when inside it, else in full.
 */
function shown(target, base = null) {
  return slash(base !== null ? path.relative(base, target) : inLibrary(target) ?? target);
}

/** True when `directory` is out/ or a folder Git ignores, so it holds no tracked file. */
function untracked(directory, within) {
  return fold(within).split(path.sep)[0] === 'out'
    || spawnSync('git', ['check-ignore', '-q', directory], { cwd: ROOT, stdio: 'ignore' }).status === 0;
}

/**
 * The out/ folder a command run from `cwd` writes to: the library's own when
 * `cwd` is inside the library (a clone), else `cwd`'s. An installed plugin is
 * a copy its host replaces on update, so no output may land inside it.
 */
function outRoot(cwd = callerDirectory()) {
  return path.join(inLibrary(cwd) === null ? cwd : ROOT, 'out');
}

/** The edition folder that holds `dir`, at any depth, or null. */
function editionAround(dir) {
  for (let folder = path.resolve(dir); ; folder = path.dirname(folder)) {
    if (fs.existsSync(path.join(folder, 'edition.json'))) return folder;
    if (folder === path.dirname(folder)) return null;
  }
}

/**
 * What sets a file apart from the piece's own, as the end of its name: `-seed<n>`,
 * each `--set` as `-<control><value>`, `-at<seconds>`, a box as `-<w>x<h>`,
 * `-reframe`, then `-scale<k>` and the other options that change the picture,
 * as npm run seeds names a strip. So changing one of them writes another file.
 * Two box timelines, or two scripted sessions, still share one name.
 */
function variant({ seed, set, at, box, reframe, scale, fps, shutter, from, to, film }) {
  return (seed != null ? '-seed' + seed : '')
    + (set || []).map((item) => '-' + item.replace('=', '').replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '_')).join('')
    + (typeof at === 'number' && at > 0 ? '-at' + at : '') + (box ? '-' + box.w + 'x' + box.h : '') + (reframe ? '-reframe' : '')
    + Object.entries({ scale, fps, shutter, from, to, ...film }).filter(([, value]) => value != null).map(([name, value]) => '-' + name + value).join('');
}

/**
 * The folder a command writes `external`'s files to: out/ (see outRoot) for a
 * registered example, beside an external piece, and under
 * out/pieces/<its folder>/ for a piece in a tracked folder of the library,
 * such as a test fixture, so no output lands in a tracked folder. A piece
 * in a folder under out/ or in a folder Git ignores writes beside itself; one
 * at the top of out/ writes to out/pieces/, so it never replaces a registered
 * example's output. A piece kept in an edition writes beside that folder, in
 * <folder>-out/, because a file added to an edition stops it matching its receipt.
 */
function outputDirectory(external, cwd = callerDirectory()) {
  if (!external) return outRoot(cwd);
  const edition = editionAround(external.directory);
  if (edition) return edition + '-out';
  const within = inLibrary(external.directory);
  if (within === null) return external.directory;
  if (fold(within) === 'out') return path.join(outRoot(cwd), 'pieces');
  return untracked(external.directory, within) ? external.directory : path.join(outRoot(cwd), 'pieces', within);
}

/**
 * The piece a command names and where its file goes: `{ name, external, file }`.
 * `options` holds `piece`, `style` and `out`; `refuse(cause)` makes the
 * command's own error and `extension` (with its dot) ends the default file.
 * `--style` is refused with where the style's guide and mark functions are,
 * since a style draws nothing. A registered example writes under out/ (the
 * library's from inside it, else `cwd`'s; see outRoot), an external piece
 * beside its module and one in a tracked folder of the library under
 * out/pieces/<its folder>/; one at the top of out/ also writes to out/pieces/
 * (see outputDirectory). `--out` names the file, relative to `cwd`.
 * Without `--out`, the options that change the picture join the name (see
 * variant).
 */
function resolvePiece(options, cwd, refuse, extension) {
  installPath2D();
  const EXAMPLES = require('../examples/index.js');
  let external = null, name = options.piece;
  if (options.style) throw refuse(require('./styles.js').styleCause(options.style));
  if (isPiecePath(name)) external = loadExternal(name, cwd);
  else if (!Object.hasOwn(EXAMPLES, name)) throw refuse(`no example called "${name}". Known: ${Object.keys(EXAMPLES).join(', ')}. ${require('./styles.js').pieceHint(name)}`);
  if (external) name = external.names[0];
  const file = options.out !== null ? path.resolve(cwd, options.out)
    : path.join(outputDirectory(external, cwd), (external ? external.stem : name) + variant(options) + extension);
  return { name, external, file };
}

/**
 * The saved session `options.session` names, for a film or still of `piece`
 * (validated) whose file would be `file`: read relative to `cwd` and checked
 * against the piece before any browser starts. Returns { file, name, film,
 * text, path, beside, output }: `file` the parsed session, `name` its file
 * name, which the output's manifest records, `film` the session's film (see
 * core/play.js), and `beside` where the session must sit for replay to find
 * it, next to `output`. Without --out the output is named after the session,
 * `<stem>` of `<stem>.session.json` with `file`'s extension, so two sessions
 * never share a file, with the options that change the picture (see variant).
 * A session at a seed, another file of the session's name
 * already beside the output, or a file that is no session of the piece is
 * refused through `refuse(cause)`.
 */
function sessionInput(options, cwd, refuse, piece, file) {
  if (options.seed != null) throw refuse('give --seed or --session, not both: a session plays at the seed it was played at');
  const where = path.resolve(cwd, options.session);
  let text, session;
  try { text = fs.readFileSync(where, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') throw refuse(`--session: no session file at ${slash(where)}; name the file the page's save session wrote`);
    throw e;
  }
  try { session = JSON.parse(text); } catch (e) { throw refuse(`--session: ${shown(where)} is not JSON: ${e.message}`); }
  const name = path.basename(where);
  const filmOpt = options.fps !== undefined ? { fps: options.fps } : undefined;
  let film;
  try { film = require('../core/play.js').film(piece, session, name, filmOpt); } catch (e) {
    if (e.name !== 'PieceError') throw e;
    throw refuse('--session: ' + e.message);
  }
  const output = options.out !== null ? file : path.join(path.dirname(file), name.replace(/(\.session)?\.json$/i, '') + variant(options) + path.extname(file));
  const beside = path.join(path.dirname(output), name);
  if (fold(beside) !== fold(where) && fs.existsSync(beside) && fs.readFileSync(beside, 'utf8') !== text) {
    throw refuse(`--session: ${shown(beside)} already holds another session, and replay reads the session beside the file it checks; move it, or write the file elsewhere with --out`);
  }
  return { file: session, name, film, text, path: where, beside, output, ...(options.fps !== undefined && { fps: options.fps }) };
}

/** Copies a sessionInput's session beside its output, where replay reads it, unless it is there already. */
function keepSessionBeside(session) {
  if (session.path && fold(session.beside) === fold(session.path)) return;
  fs.mkdirSync(path.dirname(session.beside), { recursive: true });
  fs.writeFileSync(session.beside, session.text);
}

/**
 * Synthesize an automatic session for an interactive piece that declares
 * `play.targets(state, t)`, returning the same shape as `sessionInput` plus
 * `auto: true`, `presses`, and `smallTargets`. `path` is null so
 * `keepSessionBeside` writes `<stem>-auto.session.json` beside `output`.
 */
function autoSessionInput(piece, options, file, refuse, ext = path.extname(file)) {
  let auto;
  try {
    auto = require('../core/play.js').autoSession(piece, { ...(options.seed != null && { seed: options.seed }) });
  } catch (e) {
    if (e.name !== 'PieceError') throw e;
    throw refuse(e.message);
  }
  return {
    ...synthesizedInput(piece, auto.session, options, file, refuse, ext),
    auto: true, presses: auto.presses, unreachable: auto.unreachable, smallTargets: auto.smallTargets,
  };
}

/** The sessionInput shape for a session made here, not read from a file: named `<stem>-auto.session.json`, beside `file`. */
function synthesizedInput(piece, session, options, file, refuse, ext) {
  const stem = ext && file.toLowerCase().endsWith(ext.toLowerCase())
    ? path.basename(file.slice(0, -ext.length))
    : path.basename(file, path.extname(file));
  const name = stem + '-auto.session.json';
  const filmOpt = options.fps !== undefined ? { fps: options.fps } : undefined;
  let film;
  try { film = require('../core/play.js').film(piece, session, name, filmOpt); } catch (e) {
    if (e.name !== 'PieceError') throw e;
    throw refuse(e.message);
  }
  return {
    file: session, name, film, text: JSON.stringify(session), path: null, beside: path.join(path.dirname(file), name), output: file,
    ...(options.fps !== undefined && { fps: options.fps }),
  };
}

/**
 * Reads `--events` and `--ticks` at `args[i]` into `out` and returns how many
 * arguments it took, 0 when `args[i]` is neither. `--events` is a file of log
 * rows or the rows themselves as JSON text starting with `[`; `--ticks` is the
 * session's length in ticks.
 */
function scriptArg(args, i, out, refuse) {
  const flag = args[i], text = args[i + 1];
  if (flag !== '--events' && flag !== '--ticks') return 0;
  if (out[flag.slice(2)] != null) throw refuse(`give ${flag} only once`);
  if (flag === '--events') {
    if (text === undefined || text.startsWith('--')) throw refuse('--events needs a file of [tick, kind, ...values] rows, or the rows as JSON, such as [[1,"down",40,30],[2,"up",40,30]]');
    out.events = text;
  } else {
    const { MAX_TICKS } = require('../core/play.js');
    if (!/^\d+$/.test(text || '') || Number(text) > MAX_TICKS) throw refuse(`--ticks takes a whole number of ticks from 0 to ${MAX_TICKS}, got ${text === undefined ? 'nothing' : text}`);
    out.ticks = Number(text);
  }
  return 2;
}

/**
 * The session of interactive `piece` that `options.events` (log rows, a file
 * read from `cwd` or JSON text) and `options.ticks` script, played tick by
 * tick in Node from `options.seed` (the piece's own when null). It lasts
 * `options.ticks`, or to the latest row's tick without it. Rows are checked as a
 * saved session's are, and the session returned is the one the play recorded,
 * so its digest is the one replay computes. Refused through `refuse(cause)`.
 */
function scriptedSession(piece, options, cwd, refuse) {
  if (options.session) throw refuse('give --session or --events and --ticks, not both: a saved session already holds its inputs');
  if (!piece.play) throw refuse(`${piece.name} declares no play, so --events and --ticks have no session to drive`);
  let log = [];
  if (options.events != null) {
    let text = options.events, from = '--events';
    if (!text.trimStart().startsWith('[')) {
      const where = path.resolve(cwd, text);
      try { text = fs.readFileSync(where, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') throw refuse(`--events: no events file at ${slash(where)}; give a file of [tick, kind, ...values] rows, or the rows as JSON`);
        throw e;
      }
      from = '--events: ' + shown(where);
    }
    try { log = JSON.parse(text); } catch (e) { throw refuse(`${from} is not JSON: ${e.message}`); }
    if (!Array.isArray(log)) throw refuse(`${from} must be a list of [tick, kind, ...values] rows, as a saved session's log holds them`);
  }
  // Without --ticks the session ends at the latest row, so rows out of order are refused for their order.
  const ticks = options.ticks != null ? options.ticks : log.reduce((most, row) => (Array.isArray(row) && Number.isInteger(row[0]) ? Math.max(most, row[0]) : most), 0);
  const play = require('../core/play.js');
  try {
    const start = play.session(piece, options.seed != null ? options.seed : undefined).save();
    return play.rerun(piece, { ...start, ticks, log }).save();
  } catch (e) {
    if (e.name !== 'PieceError') throw e;
    throw refuse('--events: ' + e.message.replace(/^play: /, ''));
  }
}

/** autoSessionInput's shape, with `scripted: true` for `auto`, for the session `--events` and `--ticks` script: it presses nothing, so it has no presses or targets. */
function scriptedSessionInput(piece, options, cwd, file, refuse, ext = path.extname(file)) {
  return { ...synthesizedInput(piece, scriptedSession(piece, options, cwd, refuse), options, file, refuse, ext), scripted: true };
}

/** One compact informative line naming targets smaller than MIN_TARGET_PX, or null when none. */
function smallTargetsLine(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const minPx = require('../core/play.js').MIN_TARGET_PX;
  return `small targets (< ${minPx} px): ${list.map((t) => `${t.name} (${t.w} x ${t.h}, "${t.label}")`).join(', ')}`;
}

const IMPORT_CALL_RE = /import\s*\(/y;
const IDENT_WORD_RE = /(?:[$_\p{ID_Start}]|\\u(?:\{[\da-f]+\}|[\da-f]{4}))(?:[$\u200c\u200d\p{ID_Continue}]|\\u(?:\{[\da-f]+\}|[\da-f]{4}))*/iuy;
const AWAIT_WORD_RE = /await(?![\w$])/y;

// Read direct literal CommonJS imports without treating comments or ordinary
// strings as imports. Dynamic requires cannot be made self-contained reliably.
function imports(source, file) {
  const found = [];
  const controlOpenings = new Set(), parentheses = [];
  const keywords = keywordsIn(source);
  let expressionStart = true;
  // Past the closing quote. A quoted string left open stops at a CR or LF, as
  // the shared scanner reads it, or refuses when `strict`; one left open at the
  // end of the source always refuses. A template's `${…}` is followed.
  const pastQuote = (start, strict) => {
    const end = source[start] === '`' ? templateEnd(source, start, keywords) : quotedEnd(source, start);
    if (source[end] === source[start]) return end + 1;
    if (strict || end >= source.length) throw new Error('piece: unterminated string in ' + file);
    return end;
  };
  let triviaBrokeLine = false;
  const skipTrivia = (start) => {
    let at = start;
    triviaBrokeLine = false;
    while (at < source.length) {
      const ch = source[at];
      if (/\s/.test(ch)) {
        if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') triviaBrokeLine = true;
        at++;
        continue;
      }
      if (ch === '/' && source[at + 1] === '/') {
        at = lineEnd(source, at);
        continue;
      }
      if (ch === '/' && source[at + 1] === '*') {
        const end = source.indexOf('*/', at + 2);
        const stop = end < 0 ? source.length : end + 2;
        if (!triviaBrokeLine) {
          for (let k = at + 2; k < stop; k++) {
            const c = source[k];
            if (c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029') { triviaBrokeLine = true; break; }
          }
        }
        at = stop;
        continue;
      }
      break;
    }
    return at;
  };
  let lineBreak = false; // a line terminator since the last token, in whitespace or a comment
  let held = null; // the last code character before that whitespace or comment
  let numberDot = -1; // the `.` that ended the last numeric literal ending in one
  for (let i = 0; i < source.length;) {
    const after = skipTrivia(i);
    if (after > i) { lineBreak ||= triviaBrokeLine; held = i - 1; i = after; continue; }
    const broken = lineBreak, gap = held ?? i - 1; // the last code character before this token
    lineBreak = false; held = null;
    // A ++ or -- right after an operand on the same line is postfix, so a slash after it divides.
    if (!expressionStart && !broken && (source.startsWith('++', i) || source.startsWith('--', i))) { i += 2; continue; }
    if ('\'"`'.includes(source[i])) {
      const end = pastQuote(i);
      if (source[i] === '`') {
        const lit = source.slice(i, end);
        if (/<!--|<\/?script/i.test(lit)) {
          throw new Error('piece: template literals containing script-boundary text are unsupported in ' + file + '; use an ordinary quoted string or JSON');
        }
        if (lit.includes('${') && /\brequire\s*\(/.test(lit)) {
          throw new Error('piece: move require calls outside template literals in ' + file);
        }
      }
      i = end; expressionStart = false; continue;
    }
    if (source[i] === '/' && expressionStart) {
      // A regular expression stops at its line terminator, as the shared scanner reads it.
      i = regexEnd(source, i);
      if (source[i] === '/') i++;
      while (/[a-z]/i.test(source[i] || ' ')) i++;
      expressionStart = false; continue;
    }
    if (source.startsWith('import', i) && !/[\w$]/.test(source[i - 1] || '') && !memberName(source, gap, numberDot)) {
      IMPORT_CALL_RE.lastIndex = i;
      if (IMPORT_CALL_RE.test(source)) {
        throw new Error('piece: dynamic import is not supported in ' + file);
      }
    }
    if (source.startsWith('require', i) && !/[\w$]/.test(source[i - 1] || '') && !memberName(source, gap, numberDot) && !/[\w$]/.test(source[i + 7] || '')) {
      const open = skipTrivia(i + 7);
      if (source[open] === ':') { i += 7; expressionStart = false; continue; }
      if (source[open] === '(') {
        const start = skipTrivia(open + 1);
        if (!'\'"'.includes(source[start] || ' ')) throw new Error('piece: require needs a literal module path in ' + file);
        const end = pastQuote(start, true);
        const close = skipTrivia(end);
        if (source[close] !== ')') throw new Error('piece: require needs one literal module path in ' + file);
        const spec = new Function('return ' + source.slice(start, end))();
        found.push({ start: i, end: close + 1, spec });
        i = close + 1; expressionStart = false; continue;
      }
      throw new Error('piece: use direct literal require calls instead of aliases in ' + file);
    }
    IDENT_WORD_RE.lastIndex = i;
    const word = IDENT_WORD_RE.exec(source);
    if (word) {
      const next = skipTrivia(i + word[0].length), member = memberName(source, gap, numberDot);
      if (!member && /^(if|while|for|with|switch|catch)$/.test(word[0]) && source[next] === '(') controlOpenings.add(next);
      if (!member && word[0] === 'for') {
        AWAIT_WORD_RE.lastIndex = next;
        if (AWAIT_WORD_RE.test(source)) controlOpenings.add(skipTrivia(next + 5)); // for await (
      }
      expressionStart = regexAfter(source, i + word[0].length, parentheses[parentheses.length - 1] === true, keywords, gap, numberDot);
      i += word[0].length; continue;
    }
    if (source[i] === '(') { parentheses.push(controlOpenings.has(i)); expressionStart = true; i++; continue; }
    if (source[i] === ')') { expressionStart = parentheses.pop() === true; i++; continue; }
    const number = numberEnd(source, i);
    if (number > i) { if (source[number - 1] === '.') numberDot = number - 1; i = number; expressionStart = false; continue; }
    // A slash after a `.` divides unless the `.` ends a spread `...`: memberDot() is true for every other
    // `.`, a number's decimal point included (an operand has ended there either way); only memberName()
    // tells a member access from the `.` that ends a number.
    expressionStart = !/[\w)\]]/.test(source[i]) && !memberDot(source, i);
    i++;
  }
  return found;
}

/**
 * Escape HTML5 script-data boundaries (`</script`, `<!--`, `<script`) in JS
 * source without altering runtime string/regex values, JS syntax, or line counts.
 */
function escapeScriptData(source) {
  if (!/<!--|<\/?script/i.test(source)) return source;
  const escapeLiteral = (text) => text.replace(/(\\*)((?:<!--|<\/?script))/gi, (_, slashes, marker) => (
    slashes.length % 2 === 1
      ? slashes.slice(0, -1) + '\\x3c' + marker.slice(1)
      : slashes + '\\x3c' + marker.slice(1)
  ));
  const escapeCode = (text) => text
    .replace(/<!--/g, '//')
    .replace(/<\/?script/gi, (marker) => '< ' + marker.slice(1));
  let out = '', at = 0;
  for (const [kind, a, b] of scan(source)) {
    let code = escapeCode(source.slice(at, a));
    const text = source.slice(a, b);
    // A `<` in code right before `/script.../` forms `</script` across the regex delimiter.
    if (kind === 'regex' && code.endsWith('</') && /^script/i.test(text)) {
      code = code.slice(0, -1) + ' /';
    }
    out += code;
    if (kind === 'string' || kind === 'regex') out += escapeLiteral(text);
    else if (kind === 'comment') out += text.replace(/<!--|<\/?script/gi, (marker) => '\\x3c' + marker.slice(1));
    else out += text;
    at = b;
  }
  return out + escapeCode(source.slice(at));
}

/** A library path as it is written now: pieces made before 0.8.0 say artifex/ or artifex-engine/. */
const libraryName = (spec) => spec.replace(/^artifex-engine(?=\/)/, '@oscinium/art').replace(/^artifex(?=\/)/, 'art')
  .replace(/^(@oscinium\/art\/skills\/)artifex(?=\/)/, '$1art');

// `input` is one piece path, or a list of them. A list shares one module table,
// so a helper two pieces require is defined once, and says which modules each
// piece reaches, so a caller can split the definitions per piece, and which
// library modules the pieces require, all together and each piece's own
// (`library`), so a caller can bundle only those.
// `require('art/core/<file>.js')` (`artifex/core/` before 0.8.0) names a library core module from any folder,
// and `require('art/styles/<file>.js')` a built-in style's marks, or else an
// installed style pack's module when the pack matches its style.json and is
// trusted, bundled with its listed files as the piece's own modules.
// `confine: { root, files }` refuses every piece and require other than those
// files (paths relative to root, forward slashes) and art/core modules.
// Node runs the pieces from the same module table and sources the page gets.
function loadExternal(input, cwd = callerDirectory(), { confine } = {}) {
  installPath2D();
  const list = Array.isArray(input);
  if (list && !input.length) throw new Error('piece: loadExternal needs at least one piece');
  const ids = new Map(), modules = [], requires = new Map(), libraries = new Map(), library = new Set(), table = new Map();
  // Both sides are real paths (on-disk case, links followed), so a miscased or linked spelling of a listed file is that file.
  const root = confine && fs.realpathSync.native(path.resolve(cwd, confine.root));
  // The list takes the same form: a file spelled in another case is listed in its on-disk case. A listed link stays
  // as spelled (it lists itself, not its target), so a link to an unlisted file never matches the target's real path.
  const files = confine && new Set(confine.files.map((name) => {
    const given = path.resolve(root, name), real = realPath(given);
    return fold(real) === fold(given) ? slash(path.relative(root, real)) : name;
  }));
  const listed = (file) => files.has(slash(path.relative(root, realPath(file))));
  const outside = (file, spec) => new Error('piece: ' + file + ' requires ' + spec + ', which is not a listed file of ' + root + ' or art/core/<file>.js');
  // Installed style packs this call reached, by real folder: a pack's own files require only its listed files and art/core.
  const packs = [];
  const packOf = (real) => packs.find((pack) => { const within = path.relative(pack.real, real); return within && !within.startsWith('..') && !path.isAbsolute(within); });
  // The module of the installed pack `module` (`<name>.js`) names, once its files match its style.json and it is
  // trusted as it is now, before any of its code is read; refused after `where` otherwise.
  function installedPack(module, where) {
    const missing = where + 'skills/art/styles/ has no module ' + module;
    let pack = null;
    try { pack = module.endsWith('.js') ? require('./styles.js').resolve(module.slice(0, -3)) : null; }
    catch (error) { throw new Error(missing + ', and ' + error.message.replace(/^style: /, '')); }
    if (!pack || pack.source !== 'installed') throw new Error(missing);
    try { require('./styles.js').verify(pack); } catch (error) { throw new Error(where + error.message.replace(/^style: /, 'the style pack ')); }
    if (!pack.trusted) throw new Error(where + 'the style pack ' + pack.name + ' is not trusted as it is now, so it was not loaded. Read its files in ' + pack.folder + ', then run: ' + hint('styles', 'trust', pack.name));
    const real = realPath(pack.folder);
    if (!packs.some((one) => one.real === real)) packs.push({ name: pack.name, real, files: pack.manifest.files });
    return path.join(real, pack.manifest.module);
  }
  function visit(file, fromStyle = false) {
    // The file's on-disk spelling, so a miscased path to core still names the library module,
    // and one module reached under two spellings (another case, a link) gets one id.
    const real = realPath(file);
    const within = inLibrary(real) ?? inLibrary(file);
    const relative = within === null ? '' : slash(within);
    if (/^(core|examples)\/[^/]+\.js$/.test(relative)) { library.add(relative); return relative; }
    if (ids.has(real) && !fromStyle) {
      const existing = modules.find((one) => one.real === real);
      if (existing) delete existing.style;
    }
    if (ids.has(real)) return ids.get(real);
    const extension = path.extname(file).toLowerCase();
    if (!['.js', '.cjs', '.json'].includes(extension)) throw new Error('piece: browser bundles support CommonJS .js/.cjs and .json, not ' + file);
    const id = 'external/' + ids.size + '.js';
    ids.set(real, id);
    let source = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/^#![^\n]*/, '');
    fingerprints.set(id, createHash('sha256').update(source.replace(/\r\n/g, '\n')).digest('hex'));
    requires.set(id, []);
    libraries.set(id, []);
    if (extension === '.json') {
      let data;
      try { data = JSON.parse(source); }
      catch (error) { throw new SyntaxError('piece: invalid JSON in ' + file + ': ' + error.message, { cause: error }); }
      source = 'module.exports = JSON.parse(' + json(JSON.stringify(data)) + ');';
    }
    else {
      try { new Function('module', 'exports', 'require', source); }
      catch (error) { throw new Error('piece: expected browser-compatible CommonJS in ' + file + ': ' + error.message); }
      const localRequire = createRequire(file);
      const dependencies = imports(source, file);
      const pack = packOf(real), own = pack && slash(path.relative(pack.real, real));
      for (const dependency of dependencies) {
        if (isBuiltin(dependency.spec)) throw new Error('piece: Node builtin ' + dependency.spec + ' cannot run in the browser (' + file + ')');
        const named = libraryName(dependency.spec);
        const coreMatch = /^(?:@oscinium\/)?art\/core\/([^/\\]+)$/.exec(named);
        const core = coreMatch && (named.startsWith('@oscinium/art/') && !coreMatch[1].endsWith('.js')
          ? [coreMatch[0], coreMatch[1] + '.js'] : coreMatch);
        const styleMatch = !confine && (/^(?:@oscinium\/)?art\/styles\/([^/\\]+)$/.exec(named)
          || (named === '@oscinium/art/skills/art/styles/kit.js' ? [named, 'kit.js'] : null));
        const style = styleMatch && (/^@oscinium\/art\/styles\/(?:kit|paint|render)$/.test(named) ? [styleMatch[0], styleMatch[1] + '.js'] : styleMatch);
        let resolved, depStyle = false;
        if (pack && !core) {
          const target = /^\.\.?\//.test(dependency.spec) && path.posix.join(path.posix.dirname(own), dependency.spec);
          if (!target || !Object.hasOwn(pack.files, target)) throw new Error('piece: the style pack ' + pack.name + ': ' + own + ' requires ' + dependency.spec + ', which is not a listed file of the pack or art/core/<file>.js');
          resolved = path.join(pack.real, target);
          depStyle = fromStyle;
        }
        else if (core) {
          if (!CORE.includes(core[1])) {
            const closest = closestCore(core[1]);
            throw new Error('piece: cannot resolve ' + dependency.spec + ' from ' + file + ': core/ has no module ' + core[1] + (closest ? '; the closest is ' + closest : '') + '; the modules are the .js files of ' + path.join(ROOT, 'core'));
          }
          resolved = path.join(ROOT, 'core', core[1]);
        }
        else if (style) {
          resolved = path.join(ROOT, 'skills', 'art', 'styles', style[1]);
          if (!style[1].endsWith('.js') || !fs.existsSync(resolved)) resolved = installedPack(style[1], 'piece: cannot resolve ' + dependency.spec + ' from ' + file + ': ');
          depStyle = true;
        }
        else {
          if (confine && dependency.spec[0] !== '.') throw outside(file, dependency.spec);
          try { resolved = localRequire.resolve(dependency.spec); }
          catch (error) { throw new Error('piece: cannot resolve ' + dependency.spec + ' from ' + file + ': ' + error.message); }
          if (confine && !listed(resolved)) throw outside(file, dependency.spec + ' (' + resolved + ')');
          if (fromStyle && dependency.spec[0] === '.') {
            const depRel = inLibrary(realPath(resolved)) ?? inLibrary(resolved);
            if (depRel && slash(depRel).startsWith('skills/art/styles/')) depStyle = true;
          }
        }
        dependency.id = visit(resolved, depStyle);
        (dependency.id.startsWith('external/') ? requires.get(id) : libraries.get(id)).push(dependency.id);
      }
      // A require written over several lines keeps its line breaks, so every later line stays the file's own.
      for (const dependency of dependencies.reverse()) {
        const breaks = source.slice(dependency.start, dependency.end).split('\n').length - 1;
        source = source.slice(0, dependency.start) + 'require(' + json(dependency.id) + ')' + '\n'.repeat(breaks) + source.slice(dependency.end);
      }
    }
    // Strings, regexes, comments or expressions containing HTML5 script
    // boundaries (</script, <!--, <script) can terminate or double-escape
    // the enclosing <script> element. Escape them without altering JS values.
    source = escapeScriptData(source);
    source = '__def(' + json(id) + ', function (module, exports, require) {\n' + source + '\n});';
    // `file` as first spelled, `real` its real path, so callers judge or key it by the file on disk.
    modules.push({ id, file, real, source, ...(fromStyle && { style: true }) });
    remember(file, source);
    // The same text the page runs, compiled here so Node defines the module as the page does.
    vm.runInThisContext('(function (__def) {' + source + '\n})', { filename: file, lineOffset: -1 })((key, fn) => table.set(key, fn));
    return id;
  }
  // The page's require over the same table: library modules are the files the page bundles.
  // A require imports() did not read keeps its own id; it is refused by name rather than resolved
  // against the library root, which is not the piece's folder, where the page bundle lacks it and,
  // under confine, no listed-file check would see it.
  const cache = new Map();
  function run(id, from) {
    if (!table.has(id)) {
      if (!library.has(id)) throw new Error(from + ' requires ' + id + ' where no direct literal require was read, so ' + (confine ? 'it cannot be checked against the listed files of ' + root : 'the page cannot bundle it') + '; write it as its own require(\'<path>\') call');
      return require(path.join(ROOT, id));
    }
    if (!cache.has(id)) {
      const m = { exports: {} }, { file } = modules.find((one) => one.id === id);
      cache.set(id, m);
      table.get(id)(m, m.exports, (next) => run(next, file));
    }
    return cache.get(id).exports;
  }
  // Every module a piece reaches, itself first, each once.
  function reach(id, found = new Set()) {
    if (!found.has(id)) { found.add(id); for (const next of requires.get(id)) reach(next, found); }
    return found;
  }
  const fingerprints = new Map();
  const pieces = [], byName = new Map();
  for (const one of list ? input : [input]) {
    let entry;
    try { entry = require.resolve(path.resolve(cwd, one)); }
    catch (error) { throw new Error('piece: cannot load ' + path.resolve(cwd, one) + ': ' + error.message); }
    if (confine && !listed(entry)) throw new Error('piece: ' + entry + ' is not a listed file of ' + root);
    const id = visit(entry);
    if (library.has(id)) {
      const EXAMPLES = require('../examples/index.js'), module = require(path.join(ROOT, id)), known = Object.keys(EXAMPLES).find((name) => EXAMPLES[name] === module);
      throw new Error('piece: ' + entry + ' is ' + (known ? 'the example ' + known + ', which still, film and seeds draw by its name, ' + known + '. To change it or save an edition of it, give a copy of it in your own folder'
        : 'a module of the library, not a piece. To build on it, give a piece in your own folder') + ', with its library files required as \'art/core/<file>.js\'');
    }
    let piece;
    try { piece = validate(run(id)); }
    // A PieceError's diagnostic stays on the refusal, so a --json record can carry its code, path, expected and got,
    // and a throw in the piece's own code keeps where it was thrown.
    catch (error) {
      const at = errorAt(error && error.stack);
      throw Object.assign(new Error('piece: invalid module ' + entry + ': ' + error.message), error.diagnostic && { diagnostic: error.diagnostic }, at && { errorAt: at });
    }
    // One registry name per piece: a second module under the same name would replace the first.
    // Pieces compare by module id, so one file listed under two spellings is one piece.
    const named = byName.get(piece.name);
    if (named && named.id !== id) throw new Error('piece: ' + named.entry + ' and ' + entry + ' are both named ' + piece.name);
    const reached = [...reach(id)];
    // Hash the source in dependency order, independent of path and bundle-local module ids.
    const sourceDigest = createHash('sha256').update(reached.map((key) => fingerprints.get(key)).join('')).digest('hex');
    piece[Symbol.for('art.sourceDigest')] = sourceDigest;
    byName.set(piece.name, { entry, id, sourceDigest });
    pieces.push({ entry, id, piece, modules: reached, library: [...new Set(reached.flatMap((m) => libraries.get(m)))] });
  }
  const names = [...byName.keys()];
  const registry = "__def('examples/index.js', function (module, exports, require) {\n"
    + 'module.exports = Object.create(null);\n'
    + 'function tagged(piece, digest) {\n'
    + '  var fields = Object.getOwnPropertyDescriptors(piece);\n'
    + '  fields[Symbol.for("art.sourceDigest")] = { value: digest, enumerable: true };\n'
    + '  return Object.create(Object.getPrototypeOf(piece), fields);\n'
    + '}\n'
    + names.map((name) => 'module.exports[' + json(name) + '] = tagged(require(' + json(byName.get(name).id) + '), ' + json(byName.get(name).sourceDigest) + ');\n').join('')
    + '});';
  const source = modules.map((m) => m.source).concat(registry).join('\n');
  if (list) return { pieces, names, source, moduleCount: ids.size, modules, library: [...library], registry };
  const [{ entry, piece }] = pieces;
  // One piece reaches every module loaded, so `modules` is the piece's own set, library modules never among them;
  // neither `modules` nor `library` is enumerable, so the result's listed fields stay as they were.
  return Object.defineProperties(
    { entry, piece, names, source, moduleCount: ids.size, stem: outputStem(entry), directory: path.dirname(entry) },
    { modules: { value: modules }, library: { value: [...library] } },
  );
}

// The external modules loadExternal has read in this process, by their bundled
// text: a page holding that text runs that file, so a stack frame in the page
// can be named by the file. The oldest goes past MAX_REMEMBERED.
const remembered = new Map();
const MAX_REMEMBERED = 512;
function remember(file, source) {
  remembered.delete(source);
  remembered.set(source, file);
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
}

// The spans of `page` that run a remembered module's own lines, as
// { file, header, last }: the page's line `header + n` is the file's line `n`
// (its `__def(...)` line comes first), up to the page's line `last`.
let lastPage = null, lastSpans = [];
function bundleSpans(page) {
  if (page === lastPage) return lastSpans;
  const found = [];
  for (const [source, file] of remembered) {
    const at = page.indexOf(source);
    if (at >= 0) found.push({ at, file, lines: source.split('\n').length });
  }
  found.sort((a, b) => a.at - b.at);
  let line = 1, from = 0;
  const spans = found.map(({ at, file, lines }) => {
    for (let i = page.indexOf('\n', from); i >= 0 && i < at; i = page.indexOf('\n', i + 1)) line++;
    from = at;
    return { file, header: line, last: line + lines - 1 };
  });
  lastPage = page;
  lastSpans = spans;
  return spans;
}

/**
 * `text`, a stack as the page served at http://127.0.0.1:<port>/ gave it, with
 * each frame in a piece's or helper's own lines named by that file and its
 * line there: `http://127.0.0.1:52117/:12054:22` becomes `<file>:11:22`. A
 * frame elsewhere in the page, and any text without `page`, stays as given.
 */
function mapBundleStack(text, page) {
  if (typeof text !== 'string' || typeof page !== 'string' || !/127\.0\.0\.1:\d+\//.test(text)) return text;
  return text.replace(/http:\/\/127\.0\.0\.1:\d+\/(?:index\.html)?:(\d+):(\d+)/g, (frame, given, column) => {
    const line = Number(given), span = bundleSpans(page).find((s) => line > s.header && line <= s.last);
    return span ? span.file + ':' + (line - span.header) + ':' + column : frame;
  });
}

/**
 * The first frame of the stack `text` that runs in a module loadExternal read,
 * as { file, line, column }, or null: the throw itself when the piece or its
 * helper threw, or the piece's call when a library module did. Node's frames
 * name the file already; a page's do once mapBundleStack has named them.
 */
function errorAt(text) {
  if (typeof text !== 'string') return null;
  const files = new Set(remembered.values());
  for (const frame of text.split('\n')) {
    const match = /^\s*at (?:.*? \()?(.+):(\d+):(\d+)\)?$/.exec(frame);
    if (match && files.has(match[1])) return { file: match[1], line: Number(match[2]), column: Number(match[3]) };
  }
  return null;
}

module.exports = {
  libraryName, mapBundleStack, errorAt, closest, callerDirectory, isPiecePath, outputStem, imports, loadExternal, inLibrary, realPath, slash, quote, quoteWord, hint, shown, outRoot, editionAround, variant, outputDirectory, resolvePiece, sessionInput, autoSessionInput, scriptArg, scriptedSession, scriptedSessionInput, smallTargetsLine, keepSessionBeside, PATH2D_OPS, isPath2D, installPath2D, browserPath2D };
