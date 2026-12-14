#!/usr/bin/env node
'use strict';

// How far one raster backend draws from another, in pixels.
//
// Each piece is drawn by both backends at its declared size and seed, at the
// playheads 0, 0.5 and 1 when it is timed and at 1 when it is not, and each
// pair of frames is measured: the largest and the mean level difference, the
// share of pixels more than 2, 8 and 32 levels apart, and PSNR. A pixel's
// difference is the largest of its four channels' (red, green, blue and alpha,
// unpremultiplied, as the backend hands them over); "more than" is strict, so a
// pixel exactly 2 levels apart is not over 2. The mean is over every channel
// value, and so is the squared error PSNR is taken from, against a peak of 255;
// identical frames have an infinite PSNR, which the record writes as null.
//
// A BACKEND IS one of:
//   edge                 installed Edge, launched afresh for each piece;
//   edge:<arg>,<arg>     installed Edge launched with those extra arguments;
//   <module path>        a module exporting async draw(piece, { seed, at, scale })
//                        that resolves to { width, height, rgba } (rgba holding
//                        width * height * 4 bytes, row by row) or throws
//                        { code: 'unsupported', call } for a call it cannot draw.
//
// A DISTANCE MEANS NOTHING WITHOUT A CONTROL. Edge's own GPU raster differs by a
// few levels between launches, so --a edge --b edge, two launches of one
// backend, is the distance a second backend has to be read against.
//
// NOTHING IS SKIPPED SILENTLY. A frame a backend cannot draw keeps its place in
// the record with the call it named and no distance, and the totals count each
// such call by backend. Any other throw stops the run. Two frames of different
// sizes are refused, never resampled.
//
// The pieces are every example and, in a clone, every piece of the Canvas2D
// call corpus in tests/fixtures/parity/; --pieces names some of them, or piece
// files, instead.
//
//   node tools/parity.js --a edge --b edge --json

const fs = require('node:fs');
const path = require('node:path');
const EXAMPLES = require('../examples/index.js');
const { validate } = require('../core/piece.js');
const { callerDirectory, isPiecePath, loadExternal } = require('./piece-input.js');
const { success, cli } = require('./record.js');

const USAGE = 'usage: node tools/parity.js --a <backend> --b <backend> [--pieces <name,...>] [--timeout-ms N] [--json]\n'
  + '  a backend is edge, edge:<arg>,<arg> or the path of a module exporting async draw(piece, { seed, at, scale })';
const CORPUS = path.join(__dirname, '..', 'tests', 'fixtures', 'parity');
const OVER = [2, 8, 32];

const refuse = (cause) => new Error('parity: ' + cause + '\n' + USAGE);

function parseArgs(args) {
  const options = { a: null, b: null, pieces: null, timeoutMs: undefined, json: false };
  const value = (i) => {
    if (i + 1 >= args.length || !args[i + 1] || args[i + 1].startsWith('--')) throw refuse(args[i] + ' needs a value');
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--a' || arg === '--b') {
      const side = arg.slice(2);
      if (options[side] !== null) throw refuse('give ' + arg + ' only once');
      options[side] = value(i++);
    }
    else if (arg === '--pieces') {
      if (options.pieces !== null) throw refuse('give --pieces only once');
      options.pieces = value(i++).split(',').map((s) => s.trim()).filter(Boolean);
    }
    else if (arg === '--timeout-ms') {
      if (options.timeoutMs !== undefined) throw refuse('give --timeout-ms only once');
      const raw = value(i++), ms = Number(raw);
      if (!/^[1-9]\d*$/.test(raw) || ms > 2147483647) {
        throw refuse('--timeout-ms takes a whole number of milliseconds from 1 to 2147483647, got ' + raw);
      }
      options.timeoutMs = ms;
    } else throw refuse(arg.startsWith('-') ? 'unknown option ' + arg : 'unexpected argument "' + arg + '"');
  }
  for (const side of ['a', 'b']) if (!options[side]) throw refuse('missing --' + side);
  if (options.pieces && !options.pieces.length) throw refuse('--pieces names no piece');
  return options;
}

/**
 * The distance from frame `a` to frame `b`, both `w` x `h` RGBA bytes:
 * { max, mean, over: { 2, 8, 32 }, psnr }, as the header defines them.
 */
function distance(a, b, w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) throw new Error(`parity: a frame is whole pixels wide and high, at least 1 each, not ${w} x ${h}`);
  const n = w * h;
  if (a.length !== n * 4 || b.length !== n * 4) throw new Error(`parity: a ${w} x ${h} frame has ${n * 4} bytes, got ${a.length} and ${b.length}`);
  let max = 0, sum = 0, squares = 0;
  const over = OVER.map(() => 0);
  for (let i = 0; i < n * 4; i += 4) {
    let px = 0;
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(a[i + c] - b[i + c]);
      sum += d;
      squares += d * d;
      if (d > px) px = d;
    }
    if (px > max) max = px;
    for (let k = 0; k < OVER.length; k++) if (px > OVER[k]) over[k]++;
  }
  const mse = squares / (n * 4);
  return {
    max,
    mean: sum / (n * 4),
    over: Object.fromEntries(OVER.map((k, i) => [k, over[i] / n])),
    psnr: mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse),
  };
}

/** The playheads each piece is drawn at. */
const playheadsOf = (piece) => (validate(piece).time ? [0, 0.5, 1] : [1]);

/** The corpus pieces present, by name, in a clone; none in an install. */
function corpus() {
  if (!fs.existsSync(CORPUS)) return [];
  return fs.readdirSync(CORPUS).filter((f) => f.endsWith('.cjs')).sort().map((f) => path.join(CORPUS, f));
}

/** The pieces to compare: { name, piece, external }, external null for an example. */
function piecesOf(names, cwd) {
  const files = corpus();
  const byStem = new Map(files.map((f) => [path.basename(f, '.cjs'), f]));
  const external = (file) => {
    const ext = loadExternal(file, cwd);
    return { name: ext.names[0], piece: ext.piece, external: ext };
  };
  if (!names) return [...Object.keys(EXAMPLES).map((name) => ({ name, piece: EXAMPLES[name], external: null })), ...files.map(external)];
  return names.map((name) => {
    if (Object.hasOwn(EXAMPLES, name)) return { name, piece: EXAMPLES[name], external: null };
    if (byStem.has(name)) return external(byStem.get(name));
    if (isPiecePath(name)) return external(name);
    throw refuse(`no example or corpus piece called "${name}". Known: ${[...Object.keys(EXAMPLES), ...byStem.keys()].join(', ')}`);
  });
}

/**
 * A backend from its spelling: { label, frames(entry, heads, seed, scale) },
 * where frames resolves to one { width, height, rgba } or { unsupported: call }
 * per playhead.
 */
function backend(spec, cwd, timeoutMs) {
  if (spec === 'edge' || spec.startsWith('edge:')) {
    const browserArgs = spec === 'edge' ? [] : spec.slice(5).split(',').filter(Boolean);
    if (spec !== 'edge' && !browserArgs.length) throw refuse('edge: names no Edge argument');
    return {
      label: spec,
      async frames(entry, heads, seed) {
        const { pngInEdge } = require('./styles.js');
        const { withEdge } = require('./check-browser.js');
        const { decodePng } = require('./measure-reference.js');
        const width = validate(entry.piece).size.w;
        // A cold Edge each time, never a warm one: the control is two launches.
        const shots = await pngInEdge(entry.external, entry.name, seed, heads, width, { timeoutMs, browserArgs }, null, withEdge, 'parity');
        return shots.map((shot) => {
          const { w, h, rgba } = decodePng(shot.bytes, entry.name);
          return { width: w, height: h, rgba };
        });
      },
    };
  }
  const file = path.resolve(cwd, spec);
  if (!fs.existsSync(file)) throw refuse(`backend "${spec}" is not edge, edge:<arg>,<arg> or a module that exists (${file})`);
  const mod = require(file);
  if (typeof mod.draw !== 'function') throw refuse(`backend ${file} exports no draw(piece, { seed, at, scale })`);
  return {
    label: spec,
    async frames(entry, heads, seed, scale) {
      const out = [];
      for (const at of heads) {
        let frame;
        try { frame = await mod.draw(entry.piece, { seed, at, scale }); }
        catch (error) {
          if (error && error.code === 'unsupported') { out.push({ unsupported: String(error.call) }); continue; }
          throw new Error(`parity: backend ${spec} threw drawing ${entry.name} at ${at}: ${error && error.message || error}`, { cause: error });
        }
        const { width, height, rgba } = frame || {};
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || !rgba || rgba.length !== width * height * 4) {
          throw new Error(`parity: backend ${spec} drew ${entry.name} at ${at} as no { width, height, rgba } of width * height * 4 bytes, width and height at least 1`);
        }
        out.push({ width, height, rgba });
      }
      return out;
    },
  };
}

const round = (v, places) => (Number.isFinite(v) ? Math.round(v * 10 ** places) / 10 ** places : v);

/** Draw every piece with both backends and measure each frame. */
async function compare(options, cwd = callerDirectory()) {
  const started = Date.now();
  const sides = { a: backend(options.a, cwd, options.timeoutMs), b: backend(options.b, cwd, options.timeoutMs) };
  const pieces = [];
  const totals = { frames: 0, compared: 0, max: 0, mean: 0, over: Object.fromEntries(OVER.map((k) => [k, 0])), psnr: Infinity, unsupported: { a: {}, b: {} } };
  let pixels = 0;
  for (const entry of piecesOf(options.pieces, cwd)) {
    const seed = validate(entry.piece).seed;
    const heads = playheadsOf(entry.piece);
    const drawn = {};
    for (const side of ['a', 'b']) drawn[side] = await sides[side].frames(entry, heads, seed, 1);
    const frames = heads.map((at, i) => {
      const fa = drawn.a[i], fb = drawn.b[i];
      const unsupported = { a: fa.unsupported ? [fa.unsupported] : [], b: fb.unsupported ? [fb.unsupported] : [] };
      totals.frames++;
      for (const side of ['a', 'b']) for (const call of unsupported[side]) totals.unsupported[side][call] = (totals.unsupported[side][call] || 0) + 1;
      if (fa.unsupported || fb.unsupported) return { at, max: null, mean: null, over: null, psnr: null, unsupported };
      if (fa.width !== fb.width || fa.height !== fb.height) {
        throw new Error(`parity: ${entry.name} at ${at} is ${fa.width} x ${fa.height} from ${sides.a.label} and ${fb.width} x ${fb.height} from ${sides.b.label}; frames of different sizes are not compared`);
      }
      const d = distance(fa.rgba, fb.rgba, fa.width, fa.height);
      const n = fa.width * fa.height;
      totals.compared++;
      totals.max = Math.max(totals.max, d.max);
      totals.mean += d.mean;
      for (const k of OVER) totals.over[k] += d.over[k] * n;
      totals.psnr = Math.min(totals.psnr, d.psnr);
      pixels += n;
      return { at, max: d.max, mean: round(d.mean, 4), over: Object.fromEntries(OVER.map((k) => [k, round(d.over[k], 6)])), psnr: round(d.psnr, 2), unsupported };
    });
    pieces.push({ name: entry.name, seed, frames });
  }
  // The total mean is the mean of the frames' means; each share is over every compared pixel; the PSNR is the lowest.
  totals.mean = totals.compared ? round(totals.mean / totals.compared, 4) : null;
  for (const k of OVER) totals.over[k] = pixels ? round(totals.over[k] / pixels, 6) : null;
  totals.psnr = totals.compared ? round(totals.psnr, 2) : null;
  if (!totals.compared) totals.max = null;
  return { a: sides.a.label, b: sides.b.label, pieces, totals, ms: Date.now() - started };
}

const percent = (share) => (share === null ? '-' : (share * 100).toFixed(share && share < 0.001 ? 4 : 2) + '%');
const db = (psnr) => (psnr === null ? '-' : psnr === Infinity ? 'identical' : psnr.toFixed(2) + ' dB');

/** One line a frame, then the totals. */
function lines(result) {
  const out = [];
  for (const p of result.pieces) {
    for (const f of p.frames) {
      const missing = ['a', 'b'].filter((s) => f.unsupported[s].length).map((s) => `${result[s]} cannot draw ${f.unsupported[s].join(', ')}`);
      out.push(`parity: ${p.name} at ${f.at}: ` + (missing.length ? missing.join('; ')
        : `max ${f.max}, mean ${f.mean}, over 2 ${percent(f.over[2])}, over 8 ${percent(f.over[8])}, over 32 ${percent(f.over[32])}, PSNR ${db(f.psnr)}`));
    }
  }
  const t = result.totals;
  const calls = ['a', 'b'].map((s) => Object.values(t.unsupported[s]).reduce((x, y) => x + y, 0));
  out.push(`parity: ${result.a} against ${result.b}: ${t.compared} of ${t.frames} frames compared, max ${t.max ?? '-'}, mean ${t.mean ?? '-'}, `
    + `over 2 ${percent(t.over[2])}, over 8 ${percent(t.over[8])}, over 32 ${percent(t.over[32])}, lowest PSNR ${db(t.psnr)}; `
    + `unsupported calls ${calls[0]} from a, ${calls[1]} from b; ${(result.ms / 1000).toFixed(1)} s`);
  return out;
}

async function main(args = process.argv.slice(2), { cwd = callerDirectory(), print = console.log } = {}) {
  if (args.includes('--help') || args.includes('-h')) {
    return print(args.includes('--json') ? success('parity', { usage: USAGE }) : USAGE);
  }
  const options = parseArgs(args);
  const result = await compare(options, cwd);
  // Under --json stdout holds only the record, so the prose goes to stderr.
  for (const line of lines(result)) (options.json ? console.error : print)(line);
  if (options.json) print(success('parity', result));
  return result;
}

if (require.main === module) cli(main);

module.exports = { parseArgs, distance, playheadsOf, corpus, piecesOf, backend, compare, lines, main, USAGE, CORPUS };
