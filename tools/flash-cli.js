#!/usr/bin/env node
'use strict';

// Count a piece's photosensitive flashes (WCAG 2.2 SC 2.3.1) in installed Edge
// without encoding an MP4 film or rendering its soundtrack.
//
// Draws frames onto a default GPU-backed 2D canvas at the same even-rounded
// size, scale and shutter as npm run film's default encoder/GPU route, and
// feeds each frame through core/flash.js's flashReader. Reports every sliding
// one-second window exceeding 3 flashes/s with its field box in design
// coordinates, supports --from/--to subranges (with up to one second of context
// on each side so boundary transitions match the full film) and --session for
// interactive pieces, and optionally writes a --mark/--out PNG highlighting
// transitioning pixels and over-limit field boxes.
//
//   npm run flashes -- readout
//   npm run flashes -- ./my-piece.cjs --from 1 --to 3 --json
//   npm run flashes -- ./my-piece.cjs --mark --out flashes.png
//   npm run flashes -- ./game.cjs --session game-1.session.json --json
//   npm run flashes -- ./game.cjs --events taps.json --ticks 240   a session scripted from log rows

const fs = require('node:fs');
const path = require('node:path');

const EXAMPLES = require('../examples/index.js');
const { bundle } = require('./build-page.js');
const { validate, atBox, parseReframe } = require('../core/piece.js');
const { playheads } = require('../core/render.js');
const { withEdge, waitFor, evaluateInPieces, pageErrors, timeoutArg } = require('./check-browser.js');
const { callerDirectory, shown, slash, variant, resolvePiece, autoSessionInput, scriptArg, scriptedSessionInput, smallTargetsLine } = require('./piece-input.js');
const { success, cli } = require('./record.js');

const USAGE = 'usage: artifex flashes <piece | ./piece.cjs> [--from s] [--to s] [--seed n] [--scale n] [--shutter n]'
  + ' [--box WxH] [--reframe t:WxH,...] [--session file.session.json | --events rows.json --ticks N] [--mark] [--out file.png] [--json]'
  + ' [--edge PATH] [--timeout-ms N] [--headed]';
const TIMEOUT_MS = 600000, MAX_TIMEOUT_MS = 3600000;
/** A refused argument: its cause, then the usage line. */
const refuse = (cause) => new Error('flashes: ' + cause + '\n' + USAGE);

function parseArgs(args) {
  const out = {
    piece: null, style: null, from: null, to: null, out: null,
    mark: false, json: false, browser: { timeoutMs: TIMEOUT_MS },
  };
  let sawTimeout = false;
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
    else if (a === '--from') {
      if (out.from !== null) throw refuse('give --from only once');
      const text = value(i++), n = text.trim() ? Number(text) : NaN;
      if (!(Number.isFinite(n) && n >= 0)) throw refuse('--from must be a number of seconds, 0 or more, got ' + text);
      out.from = n;
    }
    else if (a === '--to') {
      if (out.to !== null) throw refuse('give --to only once');
      const text = value(i++), n = text.trim() ? Number(text) : NaN;
      if (!(Number.isFinite(n) && n > 0)) throw refuse('--to must be a positive number of seconds, got ' + text);
      out.to = n;
    }
    else if (a === '--seed') {
      if (out.seed !== undefined) throw refuse('give --seed only once');
      const text = value(i++), n = Number(text);
      if (!/^\d+$/.test(text) || n > 0xffffffff) throw refuse('--seed takes a whole number from 0 to 4294967295, got ' + text);
      out.seed = n;
    }
    else if (a === '--scale') {
      if (out.scale !== undefined) throw refuse('give --scale only once');
      const text = value(i++), n = text.trim() ? Number(text) : NaN;
      if (!(Number.isFinite(n) && n > 0)) throw refuse('--scale must be a positive number, got ' + text);
      out.scale = n;
    }
    else if (a === '--shutter') {
      if (out.shutter !== undefined) throw refuse('give --shutter only once');
      const text = value(i++), n = Number(text);
      if (!/^\d+$/.test(text) || n < 1 || n > 16) throw refuse('--shutter takes a whole number of sub-frames from 1 to 16, got ' + text);
      out.shutter = n;
    }
    else if (a === '--box') {
      if (out.box) throw refuse('give --box only once');
      const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(value(i++));
      if (!m) throw refuse('--box needs a box as WIDTHxHEIGHT, such as 405x720');
      out.box = { w: Number(m[1]), h: Number(m[2]) };
    }
    else if (a === '--reframe') {
      if (out.reframe) throw refuse('give --reframe only once');
      const text = value(i++);
      try { out.reframe = parseReframe(text); } catch (e) { throw refuse('--' + e.message); }
    }
    else if (a === '--events' || a === '--ticks') i += scriptArg(args, i, out, refuse) - 1;
    else if (a === '--session') {
      if (out.session) throw refuse('give --session only once');
      out.session = value(i++);
    }
    else if (a === '--mark') out.mark = true;
    else if (a === '--json') out.json = true;
    else if (a === '--edge') {
      if (out.browser.edge !== undefined) throw refuse('give --edge only once');
      out.browser.edge = value(i++);
    }
    else if (a === '--timeout-ms') {
      if (sawTimeout) throw refuse('give --timeout-ms only once');
      sawTimeout = true;
      out.browser.timeoutMs = timeoutArg(value(i++), refuse, { max: MAX_TIMEOUT_MS, fallback: TIMEOUT_MS });
    }
    else if (a === '--headed') out.browser.headed = true;
    else if (a.startsWith('-')) throw refuse('unknown option ' + a);
    else if (out.piece) throw refuse('one piece per flash count, got "' + out.piece + '" and "' + a + '"');
    else out.piece = a;
  }
  if (!out.piece && !out.style) throw refuse('name the piece to count flashes for: an example or ./piece.cjs');
  if (out.piece && out.style) throw refuse('give a piece or --style, not both; got "' + out.piece + '" and --style ' + out.style);
  if (out.box && out.reframe) throw refuse('give --box or --reframe, not both');
  if (out.from !== null && out.to !== null && out.to <= out.from) throw refuse('--to (' + out.to + ') must be greater than --from (' + out.from + ')');
  if (out.out !== null && !/\.png$/i.test(out.out)) throw refuse('--out must name a .png file, got ' + out.out);
  return out;
}

/**
 * Read and validate `options.session` against `piece` directly (without
 * film/still's replay-beside collision guard, since `flashes` writes no
 * replayable file or session copy).
 */
function readSession(options, cwd, piece, file) {
  if (options.seed != null) throw refuse('give --seed or --session, not both: a session plays at the seed it was played at');
  const where = path.resolve(cwd, options.session);
  let text, session;
  try { text = fs.readFileSync(where, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') throw refuse(`--session: no session file at ${slash(where)}; name the file the page's save session wrote`);
    throw e;
  }
  try { session = JSON.parse(text); } catch (e) { throw refuse(`--session: ${shown(where)} is not JSON: ${e.message}`); }
  const name = path.basename(where);
  let film;
  try { film = require('../core/play.js').film(piece, session, name); } catch (e) {
    if (e.name !== 'PieceError') throw e;
    throw refuse('--session: ' + e.message);
  }
  const output = options.out !== null ? file : path.join(path.dirname(file), name.replace(/(\.session)?\.json$/i, '') + variant(options) + '-flashes.png');
  return { file: session, name, film, output };
}

/**
 * Resolve the piece, its frame range, and optional mark PNG path before Edge
 * starts. Refuses styles, stills, interactive pieces without --session,
 * unsupported boxes/reframes, and out-of-range --from/--to bounds.
 */
function flashTarget(options, cwd = callerDirectory()) {
  const resolved = resolvePiece(options, cwd, refuse, '-flashes.png');
  const { name, external } = resolved;
  let piece = validate(external ? external.piece : EXAMPLES[name]);
  let file = resolved.file;
  let session = null;
  if (options.events != null || options.ticks != null) {
    if (options.box || options.reframe) {
      throw refuse(`give --${options.box ? 'box' : 'reframe'} or --events and --ticks, not both: a session plays at the box it was played at`);
    }
    session = scriptedSessionInput(piece, options, cwd, file, refuse, '-flashes.png');
    piece = session.film;
    file = session.output;
  } else if (!options.session && piece.play) {
    if (!piece.play.targets) {
      throw refuse(`${name} is interactive, so its frames come from a session; pass --session <file> as the page's save session wrote it, or script one with --events <rows> and --ticks N`);
    }
    if (options.box || options.reframe) {
      throw refuse(`give --${options.box ? 'box' : 'reframe'} or --session, not both: a session plays at the box it was played at`);
    }
    session = autoSessionInput(piece, options, file, refuse, '-flashes.png');
    piece = session.film;
    file = session.output;
  }
  if (options.session) {
    if (options.box || options.reframe) {
      throw refuse(`give --${options.box ? 'box' : 'reframe'} or --session, not both: a session plays at the box it was played at`);
    }
    session = readSession(options, cwd, piece, file);
    piece = session.film;
    file = session.output;
  }
  if (options.box) {
    try { piece = atBox(piece, options.box); } catch (e) { throw refuse(e.message.replace(/^atBox: /, '')); }
  }
  if (options.reframe) {
    try { piece = atBox(piece, options.reframe); } catch (e) { throw refuse('--reframe: ' + e.message.replace(/^atBox: /, '')); }
  }
  if (!piece.time) throw refuse(`${name} is a still: it declares no timeline, so it has no flashes`);
  const heads = playheads(piece);
  const hz = piece.time.hz;
  const totalFrames = heads.length;
  const duration = totalFrames / hz;
  let startFrame = 0;
  let endFrame = totalFrames;
  if (options.from !== null) {
    startFrame = Math.floor(options.from * hz + 1e-6);
    if (startFrame >= totalFrames) throw refuse(`--from ${options.from} is outside ${name}'s ${duration} s`);
  }
  if (options.to !== null) {
    if (options.to > duration + 1e-6) throw refuse(`--to ${options.to} is outside ${name}'s ${duration} s`);
    endFrame = Math.min(totalFrames, Math.ceil(options.to * hz - 1e-6));
  }
  if (endFrame <= startFrame) throw refuse(`range ${options.from ?? 0} s to ${options.to ?? duration} s holds no frames`);
  const wantMark = options.mark || options.out !== null;
  return {
    name,
    external,
    piece,
    seed: options.seed ?? piece.seed,
    markFile: wantMark ? file : null,
    range: {
      startFrame,
      endFrame,
      totalFrames,
      hz,
      from: Math.round((startFrame / hz) * 1000) / 1000,
      to: Math.round((endFrame / hz) * 1000) / 1000,
    },
    ...(options.scale !== undefined && { scale: options.scale }),
    ...(options.shutter !== undefined && { shutter: options.shutter }),
    ...(options.box && { box: options.box }),
    ...(options.reframe && { reframe: options.reframe }),
    ...(session && { session }),
  };
}

// Serialized into a minimal HTML page holding the bundle. Draws frames
// [startFrame, endFrame) on a default GPU-backed 2D canvas at the exact
// even-rounded size, scale and shutter of core/film.js, counts flashes through
// core/flash.js's flashReader without encoding, and optionally paints a
// transition heatmap and over-limit field boxes as a base64 PNG.
async function countInPage(name, opts = {}, env = null) {
  const req = env && env.require ? env.require : __require('');
  const createCanvas = env && env.createCanvas ? env.createCanvas : (w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const now = env && env.now ? env.now : () => performance.now();
  const pieceMod = req('core/piece.js');
  const renderMod = req('core/render.js');
  const filmMod = req('core/film.js');
  const finishMod = req('core/finish.js');
  const flashMod = req('core/flash.js');
  const playMod = opts.session ? req('core/play.js') : null;
  const examples = req('examples/index.js');

  const fail = (cause) => new Error('flashes: ' + cause);
  let p = pieceMod.validate(examples[name]);
  if (opts.session) p = playMod.film(p, opts.session.file, opts.session.name);
  if (opts.box) p = pieceMod.validate(pieceMod.atBox(p, opts.box));
  if (opts.reframe) p = pieceMod.validate(pieceMod.atBox(p, opts.reframe));
  const seed = opts.seed !== undefined && opts.seed !== null ? opts.seed : p.seed;
  const solved = pieceMod.solve(p, seed);
  if (solved.stages.error) throw fail('build stage ' + solved.stages.error.stage + ' threw: ' + solved.stages.error.message);

  const heads = renderMod.playheads(p);
  const hz = p.time.hz;
  const startFrame = Number.isInteger(opts.startFrame) && opts.startFrame > 0 ? opts.startFrame : 0;
  const endFrame = Number.isInteger(opts.endFrame) && opts.endFrame > startFrame ? Math.min(heads.length, opts.endFrame) : heads.length;
  const scale = opts.scale !== undefined && opts.scale !== null ? opts.scale : filmMod.filmScale(p);
  const even = (v) => Math.max(2, 2 * Math.round(v / 2));
  const width = even(p.size.w * scale);
  const height = even(p.size.h * scale);
  const chosenShutter = opts.shutter !== undefined && opts.shutter !== null ? opts.shutter : (p.finish && p.finish.shutter);
  const shutter = chosenShutter !== undefined && chosenShutter !== null
    ? finishMod.shutterValue(finishMod.shutterSpec(chosenShutter, 'flashes: shutter', true))
    : undefined;

  const canvas = createCanvas(width, height);
  const g = canvas.getContext('2d');
  const isSubrange = startFrame > 0 || endFrame < heads.length;
  const ring = Math.max(2, Math.ceil(hz));
  const drawStart = isSubrange ? Math.max(0, startFrame - ring) : 0;
  const drawEnd = isSubrange ? Math.min(heads.length, endFrame + ring) : heads.length;
  const reader = flashMod.flashReader(createCanvas, width, height, hz, {
    over: true,
    mark: !!opts.mark,
    startFrame: drawStart,
    ...(isSubrange && { reportStart: startFrame, reportEnd: endFrame }),
  });
  const started = now();
  let drawMs = 0, flashMs = 0, counted;
  try {
    for (let i = drawStart; i < drawEnd; i++) {
      const a = now();
      g.clearRect(0, 0, width, height);
      renderMod.drawFrame(g, p, solved, heads[i], { scale, shutter, createCanvas });
      const c = now();
      reader.read(canvas);
      const d = now();
      drawMs += c - a;
      flashMs += d - c;
    }
    const e = now();
    counted = await reader.result(p.size, async (read) => {
      for (let i = drawStart; i < drawEnd; i++) {
        g.clearRect(0, 0, width, height);
        renderMod.drawFrame(g, p, solved, heads[i], { scale, shutter, createCanvas });
        read(canvas);
      }
    });
    flashMs += now() - e;
  } finally {
    reader.close();
  }
  const totalMs = now() - started;

  let markPng = null;
  if (opts.mark && counted.pixels) {
    const refFrame = counted.worst
      ? Math.min(endFrame - 1, Math.max(startFrame, Math.round(counted.worst.start * hz)))
      : Math.floor((startFrame + endFrame - 1) / 2);
    g.clearRect(0, 0, width, height);
    renderMod.drawFrame(g, p, solved, heads[refFrame], { scale, shutter, createCanvas });

    const HEADER_H = 26;
    const longDesign = Math.max(p.size.w, p.size.h);
    const outScale = longDesign < 640 ? 640 / longDesign : longDesign > 1280 ? 1280 / longDesign : 1;
    const mw = Math.round(p.size.w * outScale);
    const mh = Math.round(p.size.h * outScale);
    const markCanvas = createCanvas(mw, mh + HEADER_H);
    const mg = markCanvas.getContext('2d');
    mg.fillStyle = '#111318';
    mg.fillRect(0, 0, mw, mh + HEADER_H);
    mg.save();
    mg.globalAlpha = 0.45;
    mg.drawImage(canvas, 0, 0, width, height, 0, HEADER_H, mw, mh);
    mg.restore();

    const { w: pw, h: ph, general: gp, red: rp } = counted.pixels;
    let maxG = 0, maxR = 0;
    for (let i = 0; i < gp.length; i++) {
      if (gp[i] > maxG) maxG = gp[i];
      if (rp[i] > maxR) maxR = rp[i];
    }
    if (maxG > 0 || maxR > 0) {
      const heat = createCanvas(pw, ph);
      const hg = heat.getContext('2d');
      const img = hg.createImageData(pw, ph);
      const data = img.data;
      for (let i = 0; i < gp.length; i++) {
        const gc = gp[i], rc = rp[i];
        if (!gc && !rc) continue;
        const q = i * 4;
        if (gc && rc) {
          const u = Math.max(maxG ? gc / maxG : 0, maxR ? rc / maxR : 0);
          data[q] = 255; data[q + 1] = 90; data[q + 2] = 220;
          data[q + 3] = Math.round(255 * (0.35 + 0.6 * Math.sqrt(u)));
        } else if (rc) {
          const u = rc / maxR;
          data[q] = 255; data[q + 1] = 50; data[q + 2] = 90;
          data[q + 3] = Math.round(255 * (0.25 + 0.65 * Math.sqrt(u)));
        } else {
          const u = gc / maxG;
          data[q] = 255; data[q + 1] = 190; data[q + 2] = 40;
          data[q + 3] = Math.round(255 * (0.25 + 0.65 * Math.sqrt(u)));
        }
      }
      hg.putImageData(img, 0, 0);
      mg.save();
      mg.imageSmoothingEnabled = false;
      mg.drawImage(heat, 0, 0, pw, ph, 0, HEADER_H, mw, mh);
      mg.restore();
    }

    const usedLabels = [];
    mg.font = 'bold 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    mg.textBaseline = 'top';
    for (const item of counted.over || []) {
      const bx = Math.round(item.x * outScale);
      const by = HEADER_H + Math.round(item.y * outScale);
      const bw = Math.round(item.w * outScale);
      const bh = Math.round(item.h * outScale);
      const colour = item.kind === 'red' ? '#ff4d6d' : '#ffd166';
      mg.save();
      mg.lineWidth = 4.5;
      mg.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      mg.strokeRect(bx + 1, by + 1, Math.max(1, bw - 2), Math.max(1, bh - 2));
      mg.lineWidth = 2.5;
      mg.strokeStyle = colour;
      if (item.kind === 'red' && mg.setLineDash) mg.setLineDash([8, 4]);
      mg.strokeRect(bx + 1, by + 1, Math.max(1, bw - 2), Math.max(1, bh - 2));
      mg.restore();

      const label = item.second + 's ' + item.kind + ' ' + item.flashes + '/s';
      const tw = mg.measureText ? Math.ceil(mg.measureText(label).width) : label.length * 8;
      const lx = Math.max(4, Math.min(mw - tw - 12, bx + 4));
      let ly = Math.max(HEADER_H + 4, Math.min(HEADER_H + mh - 24, by + 4));
      for (const prev of usedLabels) {
        if (Math.abs(lx - prev.x) < tw + 12 && Math.abs(ly - prev.y) < 20) ly = Math.min(HEADER_H + mh - 24, prev.y + 22);
      }
      usedLabels.push({ x: lx, y: ly });
      mg.fillStyle = 'rgba(12, 14, 18, 0.88)';
      mg.fillRect(lx, ly, tw + 10, 20);
      mg.strokeStyle = colour;
      mg.lineWidth = 1;
      mg.strokeRect(lx + 0.5, ly + 0.5, tw + 9, 19);
      mg.fillStyle = colour;
      mg.fillText(label, lx + 5, ly + 3);
    }

    const fromSec = Math.round((startFrame / hz) * 1000) / 1000;
    const toSec = Math.round((endFrame / hz) * 1000) / 1000;
    const header = name + '  ' + fromSec + '–' + toSec + ' s  general ' + counted.general + '  red ' + counted.red
      + '  over ' + (counted.over ? counted.over.length : 0)
      + '  |  amber: brightness (max ' + maxG + ')  crimson: red (max ' + maxR + ')';
    mg.fillStyle = 'rgba(12, 14, 18, 0.94)';
    mg.fillRect(0, 0, mw, HEADER_H);
    mg.fillStyle = '#f2f0ea';
    mg.fillText(header, 8, 6);

    markPng = markCanvas.toDataURL('image/png').split(',')[1];
  }

  return {
    piece: p.name,
    seed,
    width,
    height,
    scale,
    ...(shutter !== undefined && { shutter }),
    hz,
    frames: endFrame - startFrame,
    totalFrames: heads.length,
    from: Math.round((startFrame / hz) * 1000) / 1000,
    to: Math.round((endFrame / hz) * 1000) / 1000,
    drawMs: Math.round(drawMs),
    flashMs: Math.round(flashMs),
    totalMs: Math.round(totalMs),
    general: counted.general,
    red: counted.red,
    worst: counted.worst,
    over: counted.over || [],
    ...(markPng !== null && { markPng }),
  };
}

function flashBundle(target) {
  if (!target.external || !Array.isArray(target.external.library)) return bundle(target.external);
  const extra = ['core/finish.js', ...(target.session ? ['core/play.js'] : [])];
  const withDeps = Object.create(target.external, {
    library: { value: [...new Set([...target.external.library, ...extra])], enumerable: true },
  });
  return bundle(withDeps);
}

/**
 * Count `target`'s flashes in installed Edge on a minimal page holding the
 * bundle. `edge` stands in for withEdge/freshEdge in tests.
 */
async function countFlashes(target, browser = {}, edge = withEdge) {
  const page = '<!doctype html><meta charset="utf-8"><script>\n' + flashBundle(target) + '\n</script>\n';
  const opts = {
    seed: target.seed,
    startFrame: target.range.startFrame,
    endFrame: target.range.endFrame,
    mark: target.markFile !== null,
    ...(target.scale !== undefined && { scale: target.scale }),
    ...(target.shutter !== undefined && { shutter: target.shutter }),
    ...(target.box && { box: target.box }),
    ...(target.reframe && { reframe: target.reframe }),
    ...(target.session && { session: { file: target.session.file, name: target.session.name } }),
  };
  return edge(page, { ...browser, command: 'flashes' }, async (client, context) => {
    await waitFor(client, context, 'document.readyState === "complete" && typeof __require === "function"');
    context.phase = 'flash count ' + target.name;
    const result = await evaluateInPieces(client, '(' + countInPage.toString() + ')(' + JSON.stringify(target.name) + ', ' + JSON.stringify(opts) + ')');
    pageErrors(client, context);
    return { browser: context.version.Browser, result };
  });
}

/** Format human-readable summary lines for a completed flash count. */
function formatSummary(report, markFile = null) {
  const kindLabel = (k) => (k === 'red' ? 'saturated red' : 'brightness');
  const head = `flashes: ${report.piece} (${report.frames} frames, ${report.from}–${report.to} s at ${report.hz} Hz, ${report.width} × ${report.height}, ${report.totalMs} ms): ${report.general} general, ${report.red} red`;
  const lines = [];
  if (report.over && report.over.length) {
    const w = report.worst;
    const worstNote = w ? ` (worst: ${w.flashes}/s ${kindLabel(w.kind)} from ${w.start} s at ${w.x}, ${w.y}, ${w.w} x ${w.h})` : '';
    lines.push(`${head}; ${report.over.length} over the 3/s WCAG 2.3.1 limit${worstNote}.`);
    for (const item of report.over) {
      lines.push(`  second ${item.second} (from ${item.start} s): ${item.flashes}/s ${kindLabel(item.kind)} in ${item.w} x ${item.h} at ${item.x}, ${item.y}`);
    }
  } else {
    lines.push(`${head} (within the 3/s WCAG 2.3.1 limit).`);
  }
  if (markFile) lines.push(`  mark: ${shown(markFile)}`);
  const smallLine = smallTargetsLine(report.smallTargets);
  if (smallLine) lines.push(`  ${smallLine}`);
  return lines;
}

async function main(args = process.argv.slice(2), run = countFlashes, cwd = callerDirectory()) {
  if (args.includes('--help') || args.includes('-h')) {
    return console.log(args.includes('--json') ? success('flashes', { usage: USAGE }) : USAGE);
  }
  const options = parseArgs(args);
  const target = flashTarget(options, cwd);
  const edge = require('./warm-edge.js').freshEdge;
  const { browser, result } = await run(target, options.browser, edge);
  const { markPng, ...report } = result;
  if (target.markFile && markPng) {
    fs.mkdirSync(path.dirname(target.markFile), { recursive: true });
    fs.writeFileSync(target.markFile, Buffer.from(markPng, 'base64'));
  }
  const output = {
    ...report,
    browser,
    ...(target.box && { box: target.box }),
    ...(target.reframe && { reframe: target.reframe }),
    ...(target.session && { session: target.session.name }),
    ...(target.session && target.session.auto && {
      smallTargets: target.session.smallTargets,
      presses: target.session.presses,
      ...(target.session.unreachable && target.session.unreachable.length && { unreachable: target.session.unreachable }),
    }),
    // The marked picture with its size, from its PNG's IHDR.
    ...(target.markFile && markPng && { mark: { path: target.markFile, width: Buffer.from(markPng, 'base64').readUInt32BE(16), height: Buffer.from(markPng, 'base64').readUInt32BE(20) } }),
  };
  const failed = Array.isArray(output.over) && output.over.length > 0;
  if (failed) process.exitCode = 1;
  if (options.json) {
    console.log(success('flashes', { ...output, ok: !failed }));
    return;
  }
  for (const line of formatSummary(output, target.markFile && markPng ? target.markFile : null)) console.log(line);
}

module.exports = { parseArgs, flashTarget, countInPage, countFlashes, formatSummary, main, TIMEOUT_MS, USAGE };

if (require.main === module) cli(main);
