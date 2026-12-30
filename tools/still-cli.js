#!/usr/bin/env node
'use strict';

// Save one frame of a piece as a PNG or SVG from the command line, with its
// replay manifest, the file the page's PNG and SVG buttons save.
//
// A PNG is drawn by styles.drawPng in installed Edge, the page's own drawing,
// and an SVG by renderVector in Node; both carry the recipe npm run replay
// reads. This adds no drawing of its own.
//
//   npm run still -- specimen                        out/specimen.png
//   npm run still -- drift --out drift.svg           an SVG, beside the caller
//   npm run still -- ./heron.cjs --out heron.svg --plot 21cm   an SVG for a pen plotter, one layer per pen
//   npm run still -- ./heron.cjs --out heron-2.svg --against heron.svg   also says what changed since that file
//   npm run still -- readout --at 2 --seed 7         the frame holding 2 s of a film, at seed 7
//   npm run still -- readout --at 0,0.5,1            three frames on one loaded page: out/readout-at0.png, -at0.5.png, -at1.png
//   npm run still -- refit --box 405x720             at another box the piece declares
//   npm run still -- ./game.cjs --session game-1.session.json --at 2   a saved session's frame at 2 s
//   npm run still -- ./game.cjs --events taps.json --ticks 120 --at 1  a frame of a session scripted from log rows
//
// Prints one line naming the file and its recipe. A PNG of a piece that paints
// on a medium sheet adds one line per sheet: its stroke log's monotony report
// (docs/apis/medium.md#the-stroke-log), numbers only.

const fs = require('node:fs');
const path = require('node:path');

const EXAMPLES = require('../examples/index.js');
const { validate, atBox, solve } = require('../core/piece.js');
const { renderVector, playheads } = require('../core/render.js');
const { plotSVG } = require('../core/surface-vector.js');
const { targetsAt, smallTargets } = require('../core/play.js');
const { timeoutArg, rasterArg, withRaster, TIMEOUT_MS } = require('./check-browser.js');
const { callerDirectory, shown, quote, hint, resolvePiece, sessionInput, autoSessionInput, scriptArg, scriptedSessionInput, smallTargetsLine, keepSessionBeside } = require('./piece-input.js');
const { settings, settingsText } = require('./lib/settings.js');
const { success, cli } = require('./record.js');
const { parseCheck, stillChecks, checkLine, failures } = require('./check-run.js');
const { svgFacts, compareFiles, describe, earlier } = require('./lib/changes.js');
const { saveWhole } = require('./lib/save.js');

const USAGE = 'usage: artifex still <piece | ./piece.cjs> [--out file.png|file.svg] [--seed n] [--set control=value ...] [--at s[,s...]] [--scale k] [--box WxH] [--plot 21cm|8.5in] [--against earlier.png|svg]'
  + ' [--session file.session.json | --events rows.json --ticks N] [--check[=strip,replay]] [--edge PATH] [--raster gpu|software] [--timeout-ms N] [--headed] [--json]';
/** A refused argument: its cause, then the usage line. */
const refuse = (cause) => new Error('still: ' + cause + '\n' + USAGE);

function parseArgs(args) {
  const out = { piece: null, style: null, out: null, seed: null, at: 0, scale: null, box: null, session: null, browser: {} };
  let sawAt = false, sawTimeout = false;
  const value = (i) => {
    if (args[i + 1] === undefined || !args[i + 1] || args[i + 1].startsWith('--')) throw refuse(args[i] + ' needs a value');
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') {
      if (out.out !== null) throw refuse('give --out only once');
      out.out = value(i++);
    }
    else if (a === '--style') {
      if (out.style !== null) throw refuse('give --style only once');
      out.style = value(i++);
    }
    else if (a === '--seed') {
      if (out.seed !== null) throw refuse('give --seed only once');
      const text = value(i++), n = Number(text);
      if (!/^\d+$/.test(text) || n > 0xffffffff) throw refuse('--seed takes a whole number from 0 to 4294967295, got ' + text);
      out.seed = n;
    }
    // Checked by stillTarget, which knows the controls the piece declares.
    else if (a === '--set') (out.set ??= []).push(value(i++));
    else if (a === '--at' || a === '--scale') {
      if (a === '--at') {
        if (sawAt) throw refuse('give --at only once');
        sawAt = true;
      } else if (out.scale !== null) {
        throw refuse('give --scale only once');
      }
      // --at takes several seconds separated by commas, each drawn on one loaded page.
      const raw = value(i);
      const list = raw.split(',').map((v) => (v.trim() ? Number(v) : NaN));
      if (a === '--at' && list.length > 1) {
        if (!list.every((n) => Number.isFinite(n) && n >= 0)) throw refuse('--at takes seconds, 0 or more, separated by commas, such as 0,0.5,1, got ' + raw);
        out.at = list;
        i++;
        continue;
      }
      const n = raw.trim() ? Number(raw) : NaN;
      if (!(Number.isFinite(n) && (a === '--at' ? n >= 0 : n > 0))) throw refuse(a + ' must be a ' + (a === '--at' ? 'number of seconds, 0 or more' : 'positive number') + ', got ' + raw);
      out[a.slice(2)] = n;
      i++;
    }
    // A box written as npm run seeds takes it; stillTarget refuses one the piece cannot draw.
    else if (a === '--box') {
      if (out.box) throw refuse('give --box only once');
      const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(value(i++));
      if (!m) throw refuse('--box needs a box as WIDTHxHEIGHT, such as 405x720');
      out.box = { w: Number(m[1]), h: Number(m[2]) };
    }
    // An SVG's page for a pen plotter, as wide as this; plotSVG makes the layers.
    else if (a === '--plot') {
      if (out.plot) throw refuse('give --plot only once');
      const text = value(i++), m = /^(\d+(?:\.\d+)?)(cm|in)$/.exec(text);
      if (!m || !(Number(m[1]) > 0)) throw refuse('--plot takes the width of the paper in cm or in, such as 21cm or 8.5in, got ' + text);
      out.plot = { width: Number(m[1]), unit: m[2] };
    }
    // An earlier file to say the change from; main checks it before drawing.
    else if (a === '--against') {
      if (out.against) throw refuse('give --against only once');
      out.against = value(i++);
    }
    // An interactive piece's saved session; stillTarget reads and checks it.
    else if (a === '--session') {
      if (out.session) throw refuse('give --session only once');
      out.session = value(i++);
    }
    // A session scripted from log rows; stillTarget plays it.
    else if (a === '--events' || a === '--ticks') i += scriptArg(args, i, out, refuse) - 1;
    else if (a === '--edge') {
      if (out.browser.edge !== undefined) throw refuse('give --edge only once');
      out.browser.edge = value(i++);
    }
    else if (a === '--raster') {
      if (out.raster) throw refuse('give --raster only once');
      out.raster = rasterArg(value(i++), refuse);
    }
    else if (a === '--timeout-ms') {
      if (sawTimeout) throw refuse('give --timeout-ms only once');
      sawTimeout = true;
      out.browser.timeoutMs = timeoutArg(value(i++), refuse, { max: 3600000 });
    }
    else if (a === '--headed') out.browser.headed = true;
    else if (a === '--json') out.json = true;
    // Strip and replay in this call's browser; check-run.js reads the facts.
    else if (a === '--check' || a.startsWith('--check=')) {
      if (out.check) throw refuse('give --check only once');
      out.check = parseCheck(a, refuse);
    }
    else if (a.startsWith('-')) throw refuse('unknown option ' + a);
    else if (out.piece) throw refuse('one piece per still, got "' + out.piece + '" and "' + a + '"');
    else out.piece = a;
  }
  if (!out.piece && !out.style) throw refuse('name the piece to draw: an example or ./piece.cjs');
  if (out.piece && out.style) throw refuse('give a piece or --style, not both; got "' + out.piece + '" and --style ' + out.style);
  // Only a .png or .svg is written, so a slip of the option never replaces a piece or its data.
  if (out.out !== null && !/\.(png|svg)$/i.test(out.out)) throw refuse('--out must name a .png or .svg file, got ' + out.out);
  out.svg = out.out !== null && /\.svg$/i.test(out.out);
  if (out.svg && out.scale !== null) throw refuse('--scale sets a PNG\'s pixels; an SVG is drawn at the design box');
  if (out.plot && !out.svg) throw refuse('--plot prepares an SVG for a pen plotter; name it with --out file.svg');
  if (out.svg && out.raster) throw refuse('--raster chooses where Edge draws a PNG, and an SVG is drawn in Node');
  out.browser = withRaster(out.browser, out.raster);
  if (out.check && out.svg) throw refuse('--check draws and replays a PNG in Edge, and an SVG is drawn in Node; check the SVG with artifex replay');
  const scripted = out.events != null || out.ticks != null;
  if (out.check && scripted) throw refuse('give --check only without --events and --ticks: a session\'s frame is checked by artifex replay beside its session');
  if (Array.isArray(out.at) && scripted) throw refuse('give one --at with --events and --ticks: a session\'s frames are drawn one at a time');
  if (out.check && out.session) throw refuse('give --check only without --session: a session\'s frame is checked by artifex replay beside its session');
  if (Array.isArray(out.at) && out.check) throw refuse('give --check with one --at: it strips and replays one PNG');
  if (Array.isArray(out.at) && out.session) throw refuse('give one --at with --session: a session\'s frames are drawn one at a time');
  return out;
}

/**
 * The piece to draw and where its file goes: `{ name, external, piece, file, t }`,
 * `t` the playhead of the frame holding `--at` seconds. The file lands where
 * npm run film puts a film, with .png or .svg for .mp4. `--style` is refused
 * with where the style's guide and mark functions are, since a style is no piece.
 */
function stillTarget(options, cwd = callerDirectory()) {
  const resolved = resolvePiece(options, cwd, refuse, '.png');
  const { name, external } = resolved;
  let piece = validate(external ? external.piece : EXAMPLES[name]), file = resolved.file, session = null;
  const params = options.set ? settings(piece, options.set, refuse) : null;
  if (params && (options.session || options.events != null || options.ticks != null || (piece.play && options.at !== 0))) {
    throw refuse('give --set only for a frame drawn without a session: a session plays at the settings it was played at');
  }
  if (Array.isArray(options.at) && piece.play) throw refuse(`${name} is interactive, so its frames come from a session one --at at a time`);
  // A saved session's frame is a frame of its film, one a tick, named after the session.
  if (options.session && options.events == null && options.ticks == null) {
    if (options.box) throw refuse('give --box or --session, not both: a session plays at the box it was played at');
    session = sessionInput(options, cwd, refuse, piece, file);
    piece = session.film;
    file = session.output;
  } else if (options.events != null || options.ticks != null) {
    // scriptedSessionInput refuses --session beside them.
    // A session scripted from log rows, played here, kept beside the frame as <stem>-auto.session.json.
    if (options.box) throw refuse('give --box or --events and --ticks, not both: a session plays at the box it was played at');
    session = scriptedSessionInput(piece, options, cwd, file, refuse);
    piece = session.film;
    file = session.output;
  } else if (piece.play && options.at !== 0) {
    if (!piece.play.targets) {
      throw refuse(`${name} is interactive, so --at reads a session's time; pass --session <file> as the page's save session wrote it, or script one with --events <rows> and --ticks N`);
    }
    if (options.box) throw refuse('give --box or --session, not both: a session plays at the box it was played at');
    session = autoSessionInput(piece, options, file, refuse);
    piece = session.film;
    file = session.output;
  }
  // A box the piece does not declare is refused by name, with the boxes it takes.
  if (options.box) {
    try { piece = atBox(piece, options.box); } catch (e) { throw refuse(e.message.replace(/^atBox: /, '')); }
  }
  if (options.svg && !piece.outputs.includes('vector')) throw refuse(`${name} declares raster only, so it has no SVG; save a PNG`);
  const heads = playheads(piece);
  // A second belongs to the frame it falls in, as in a time strip's --at.
  const frameOf = (at) => {
    const frame = Math.floor(at * (piece.time ? piece.time.hz : 0) + 1e-6);
    if (!piece.time && at !== 0) throw refuse(`${name} is a still; --at 0 is its one frame`);
    if (frame >= heads.length) throw refuse(`--at ${at} is outside ${name}'s ${heads.length / piece.time.hz} s`);
    return frame;
  };
  if (!Array.isArray(options.at)) return { name, external, piece, file, t: heads[frameOf(options.at)], ...(params && { params }), ...(session && { session }) };
  // Several seconds: every one checked before Edge starts, each frame once, each
  // in a file named by its second beside the one a single --at writes.
  const ext = path.extname(file), stem = file.slice(0, -ext.length);
  const frames = options.at.map((at) => ({ at, frame: frameOf(at) }));
  frames.forEach((f, i) => {
    const first = frames.findIndex((o) => o.frame === f.frame);
    if (first < i) throw refuse(`--at ${frames[first].at} and ${f.at} fall in the same frame ${f.frame} of ${name}; give each frame once`);
  });
  return { name, external, piece, file, t: frames.map((f) => heads[f.frame]), ...(params && { params }), frames: frames.map((f) => ({ ...f, file: stem + '-at' + f.at + ext })) };
}

/** A drawn SVG as a pen plotter's page: `plot` holds the page, its pens and plotSVG's figures before and after. */
function plotterPage(svg, page) {
  try {
    const { svg: sheet, before, after } = plotSVG(svg, page);
    return { svg: sheet, plot: { ...page, pens: sheet.split('inkscape:groupmode="layer"').length - 1, before, after } };
  } catch (e) { throw refuse('--plot: ' + e.message.replace(/^plotSVG: /, '') + '; nothing was written'); }
}

/**
 * Draw `target`'s frame: resolves to { bytes, manifest }, or one such record a
 * frame when `target.t` holds several. `edge` stands in for withEdge in tests.
 */
async function drawStill(target, options, edge) {
  const seed = options.seed ?? target.piece.seed;
  if (options.svg) {
    const vector = (t) => {
      const drawn = renderVector(target.piece, { seed, t, params: target.params });
      const { svg, plot } = options.plot ? plotterPage(drawn.svg, options.plot) : drawn;
      return { bytes: Buffer.from(svg, 'utf8'), manifest: drawn.manifest, ...(plot && { plot }) };
    };
    return Array.isArray(target.t) ? target.t.map(vector) : vector(target.t);
  }
  // Several frames on one page: the browser's time limit for each, up to the longest timer Node keeps.
  const browser = Array.isArray(target.t) ? { ...options.browser, timeoutMs: Math.min((options.browser.timeoutMs ?? TIMEOUT_MS) * target.t.length, 2147483647) } : options.browser;
  const width = target.piece.size.w * (options.scale ?? 1);
  const session = target.session ? { file: target.session.file, name: target.session.name } : null;
  // A warm Edge from npm run edge -- start, when one runs; a session changes the page, so it goes cold.
  const inEdge = edge ?? (session ? undefined : require('./warm-edge.js').warmEdge);
  // --check strips and replays the drawn PNG in the same page, before the browser closes.
  if (options.check) {
    let checked = null;
    const open = (page, opts, work) => (inEdge ?? require('./check-browser.js').withEdge)(page, opts, async (client, context) => {
      const drawn = await work(client, context);
      checked = await stillChecks(client, context, drawn, { ...target, check: options.check });
      return drawn;
    });
    const out = await require('./styles.js').pngInEdge(target.external, target.name, seed, target.t, width, options.browser, options.box, open, 'still', null, true, target.params);
    return { ...out, checked };
  }
  return require('./styles.js').pngInEdge(target.external, target.name, seed, target.t, width, browser, options.box, inEdge, 'still', session, true, target.params);
}

const plotText = (plot) => (plot ? `, ${plot.width} ${plot.unit} wide for a pen plotter, ${plot.pens} pen${plot.pens === 1 ? '' : 's'}, pen-up travel ${Math.round(plot.before.penUp)} to ${Math.round(plot.after.penUp)} units` : '');

// One line per painting-medium sheet: how alike its marks are, as numbers.
function monotonyLines(reports = []) {
  return reports.map((m, i) => `stroke log${reports.length > 1 ? ' ' + (i + 1) : ''}: ${m.calls} calls (stroke ${m.stroke}, paint ${m.paint}); `
    + `narrowness, 0 varied to 1 all alike: ${Object.entries(m.narrowness).filter(([, v]) => v !== null).map(([k, v]) => k + ' ' + v).join(', ') || 'none'}; `
    + `mean ${m.mean}; shorter than 1.5 widths ${m.short}`);
}

async function main(args = process.argv.slice(2), draw = drawStill, cwd = callerDirectory(), print = console.log) {
  if (args.includes('--help') || args.includes('-h')) {
    return print(args.includes('--json') ? success('still', { usage: USAGE }) : USAGE);
  }
  const started = Date.now();
  const options = parseArgs(args);
  const target = stillTarget(options, cwd);
  if (options.check && target.session) throw refuse('give --check only for a frame drawn without a session: a session\'s frame is checked by artifex replay beside its session');
  if (options.against && target.frames) throw refuse('--against compares one frame with one file; give --at one second');
  const against = options.against && earlier(options.against, target.file, cwd, refuse);
  const drawn = await draw(target, options);
  // Replay finds a registered example itself, and needs to be told an external piece.
  // Replay resolves both paths from the caller's directory, so the hint does too.
  const here = (file) => shown(file, cwd);
  // A file drawn in memory replays in memory; on the GPU it can fall under replay's floor.
  const from = [...(target.external ? ['--piece', quote(here(target.external.entry))] : []), ...(options.raster === 'software' ? ['--raster', 'software'] : [])];
  // Under --json stdout holds only the record, so the prose goes to stderr.
  const say = options.json ? console.error : console.log;
  // Write one frame's file and say what it holds: a film's frame says which one it is and where the whole film comes from.
  const keep = (file, { bytes, manifest, monotony, plot }, at) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    saveWhole(file, bytes, 'still');
    const frame = target.piece.time ? `, the frame at ${at} s; artifex film saves the whole film` : '';
    say(`still: ${shown(file)}: ${manifest.piece} seed ${manifest.seed}${target.params ? ' with ' + settingsText(target.params) : ''}${options.box ? ` at box ${manifest.size.w}x${manifest.size.h}` : ''}${manifest.scale ? ' at scale ' + manifest.scale : ''}${plotText(plot)}${frame}. Check it with ${hint('replay', quote(here(file)), ...from)}`);
    for (const line of monotonyLines(monotony)) say(line);
    // Told and never stops the save: an SVG that shows nothing.
    const [warning] = options.svg ? failures(svgFacts(bytes.toString('utf8'))) : [];
    if (warning) say('still: warning: ' + warning);
    return warning && { warning };
  };
  // --raster in the record: software was confirmed in the page to draw in memory.
  const rastered = options.raster ? { raster: options.raster, ...(options.raster === 'software' && { rasterizer: 'memory' }) } : {};
  const scale = options.svg ? 1 : options.scale ?? 1;
  const size = { width: target.piece.size.w * scale, height: target.piece.size.h * scale };
  // Several seconds: a file each, listed with its second and 0-based frame.
  if (target.frames) {
    const outputs = target.frames.map((f, i) => {
      const told = keep(f.file, drawn[i], f.at);
      const monotony = drawn[i].monotony;
      return { path: f.file, at: f.at, frame: f.frame, bytes: drawn[i].bytes.length, ...size, ...(drawn[i].plot && { plot: drawn[i].plot }), ...(monotony && monotony.length && { monotony }), ...told };
    });
    if (!options.json) return undefined;
    const record = success('still', { piece: drawn[0].manifest.piece, seed: drawn[0].manifest.seed, ...(target.params && { params: drawn[0].manifest.params }), at: options.at, ...rastered, outputs, ms: { total: Date.now() - started } });
    print(record);
    return JSON.parse(record);
  }
  const { bytes, manifest, monotony, plot, checked = null } = drawn;
  const told = keep(target.file, drawn, options.at);
  // Replay reads a session's frame beside the session it was played from.
  if (target.session) keepSessionBeside(target.session);
  let small = target.session && target.session.smallTargets ? target.session.smallTargets : null;
  if (!small && target.piece.play && target.piece.play.targets) {
    const solved = solve(target.piece, options.seed ?? target.piece.seed, target.params);
    if (!solved.stages.error) small = smallTargets(targetsAt(target.piece, solved.state, 0));
  }
  const smallLine = smallTargetsLine(small);
  if (smallLine) say(smallLine);
  const change = against && { against, ...await compareFiles(path.extname(against).slice(1).toLowerCase(), against, target.file, { width: target.piece.size.w }) };
  if (change) say('still: ' + describe(change, here(against)));
  // --check's strip beside the PNG, an earlier run's removed.
  const stripFile = target.file + '.strip.png';
  const strip = checked && checked.strip && { path: stripFile, width: checked.strip.width, height: checked.strip.height };
  if (strip) saveWhole(stripFile, Buffer.from(checked.strip.png, 'base64'), 'still', { follow: false });
  else if (options.check) fs.rmSync(stripFile, { force: true });
  if (checked) say(checkLine('still', checked.checks, strip && { ...strip, path: shown(stripFile) }));
  // Exit 1 on a fact the checks measured; the PNG is written first.
  if (checked && checked.checks.failed.length) process.exitCode = 1;
  if (!options.json) return undefined;
  // The record as printed, returned to a caller that drives main itself (tools/run.js).
  const record = success('still', {
    ok: !(checked && checked.checks.failed.length),
    piece: manifest.piece, seed: manifest.seed, ...(target.params && { params: manifest.params }), at: options.at, ...rastered,
    outputs: [{ path: target.file, bytes: bytes.length, ...size, ...(plot && { plot }), ...told },
      ...(strip ? [{ path: stripFile, bytes: fs.statSync(stripFile).size, width: strip.width, height: strip.height }] : [])],
    ms: { total: Date.now() - started },
    ...(monotony && monotony.length && { monotony }),
    ...(small && small.length && { smallTargets: small }), ...(change && { change }),
    ...(checked && { looks: { ...(strip && { strip }) }, checks: checked.checks }),
  });
  print(record);
  return JSON.parse(record);
}

if (require.main === module) cli(main);

module.exports = { parseArgs, stillTarget, drawStill, main, USAGE };
