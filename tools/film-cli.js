#!/usr/bin/env node
'use strict';

// Save a piece's MP4 film from the command line.
//
// The film is made by the page's own __artifex.film(), in installed Edge on
// check-browser's withEdge lifecycle, so the file is the one the page's MP4
// button saves: the same frames, soundtrack, levelling and replay manifest.
// This adds no exporter of its own; it carries the bytes back and writes them.
//
//   npm run film -- readout                          out/readout.mp4
//   npm run film -- ./boat.cjs --out boat.mp4        beside the caller
//   npm run film -- readout --bitrate 30000000       more bits than the default
//   npm run film -- ./slow.cjs --workers 4           its frames shared among four workers
//   npm run film -- readout --seed 7                 at seed 7 instead of the piece's own
//   npm run film -- settle --force no-aac            with AAC refused, so an Opus soundtrack
//   npm run film -- refit --reframe 0:720x720,1:405x720   along another box timeline
//   npm run film -- cues --crash-gpu 1500            with Edge's GPU process crashed 1.5 s into the export
//   npm run film -- ./game.cjs --session game-1.session.json   an interactive piece's saved session, one frame a tick
//   npm run film -- ./game.cjs --events taps.json --ticks 240  a session scripted from log rows, played headless
//
// Writes the MP4 and its report, the MP4's name with .json added, and prints
// one summary line. Exits 1 with the page's own message when the export fails.
// On stderr one line says which looks of "Look at a film" npm run seeds has not drawn,
// or drew before the piece's module, or a module bundled with it, last changed.

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const { receiveBinary } = require('./lib/edge-cdp.js');
const { settings, settingsText } = require('./lib/settings.js');
const EXAMPLES = require('../examples/index.js');
const { bundle, html } = require('./build-page.js');
const { filmNote, captionSidecar } = require('../core/export.js');
const { validate, atBox, parseReframe, solve } = require('../core/piece.js');
const { withEdge, waitFor, evaluate, evaluateInPieces, pageErrors, FORCED, timeoutArg, rasterArg, withRaster } = require('./check-browser.js');
const { callerDirectory, shown, quote, hint, resolvePiece, outputDirectory, sessionInput, autoSessionInput, scriptArg, scriptedSessionInput, smallTargetsLine, keepSessionBeside } = require('./piece-input.js');
const { success, cli } = require('./record.js');
const { contactList } = require('./contact-sheet.js');
const { SOUND_HELPERS, soundSquares, soundPicture, soundSummary, soundRises, drawSound, silentSpans, SOUND_WAVE, SOUND_ROWS } = require('./lib/sound-metrics.js');
const { parseCheck, cueFrames, filmChecks, checkLine } = require('./check-run.js');
const { compareFiles, describe, earlier } = require('./lib/changes.js');
const { saveWhole } = require('./lib/save.js');

const USAGE = 'usage: artifex film <piece | ./piece.cjs> [--out file.mp4] [--seed n] [--set control=value ...] [--scale n, default 1920 / long edge, at least 1] [--bitrate bit/s] [--shutter n] [--workers n] [--reframe t:WxH,t:WxH,...] [--against earlier.mp4]'
  + ' [--session file.session.json | --events rows.json --ticks N] [--fps n] [--captions vtt|srt|both] [--force no-aac|no-webgl2] [--crash-gpu ms] [--check[=strip,replay]] [--edge PATH] [--raster gpu|software] [--timeout-ms N] [--headed] [--json]';
// A long film takes minutes to draw and encode; the deadline still ends a hung export.
const TIMEOUT_MS = 600000, MAX_TIMEOUT_MS = 3600000;
// The decoded soundtrack's picture, in pixels across the whole film.
const SOUND_WIDTH = 1280;
/** A refused argument: its cause, then the usage line. */
const refuse = (cause) => new Error('film: ' + cause + '\n' + USAGE);

function parseArgs(args) {
  const out = { piece: null, style: null, out: null, film: {}, browser: { timeoutMs: TIMEOUT_MS } };
  let sawTimeout = false;
  const value = (i) => {
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw refuse(args[i] + ' needs a value');
    return args[i + 1];
  };
  const nonempty = (i) => {
    const flag = args[i], v = value(i);
    if (!v) throw refuse(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') {
      if (out.out !== null) throw refuse('give --out only once');
      out.out = nonempty(i++);
    }
    else if (a === '--style') {
      if (out.style !== null) throw refuse('give --style only once');
      out.style = nonempty(i++);
    }
    // Checked as npm run still checks it; absent, the film is at the piece's own seed.
    else if (a === '--seed') {
      if (out.seed !== undefined) throw refuse('give --seed only once');
      const text = value(i++), n = Number(text);
      if (!/^\d+$/.test(text) || n > 0xffffffff) throw refuse('--seed takes a whole number from 0 to 4294967295, got ' + text);
      out.seed = n;
    }
    // An earlier film to say the change from; main checks it before drawing.
    else if (a === '--against') {
      if (out.against) throw refuse('give --against only once');
      out.against = nonempty(i++);
    }
    // Checked by filmTarget, which knows the controls the piece declares.
    else if (a === '--set') (out.set ??= []).push(value(i++));
    else if (a === '--scale' || a === '--bitrate') {
      const key = a.slice(2);
      if (out.film[key] !== undefined) throw refuse('give ' + a + ' only once');
      const raw = value(i);
      const n = raw.trim() ? Number(raw) : NaN;
      if (!(Number.isFinite(n) && n > 0)) throw refuse(a + ' must be a positive number, got ' + raw);
      out.film[a.slice(2)] = n;
      i++;
    }
    else if (a === '--shutter') {
      if (out.film.shutter !== undefined) throw refuse('give --shutter only once');
      const text = value(i++), n = Number(text);
      // 1 draws one instant, so it also turns a declared finish.shutter off.
      if (!/^\d+$/.test(text) || n < 1 || n > 16) throw refuse('--shutter takes a whole number of sub-frames from 1 to 16, got ' + text);
      out.film.shutter = n;
    }
    // How many workers draw the frames; one draws them on the page's own thread, as when not asked.
    else if (a === '--workers') {
      if (out.film.workers !== undefined) throw refuse('give --workers only once');
      const text = value(i++), n = Number(text);
      if (!/^\d+$/.test(text) || n < 1 || n > 32) throw refuse('--workers takes a whole number of workers from 1 to 32, got ' + text);
      out.film.workers = n;
    }
    // A box timeline read as text here; filmTarget refuses one the piece cannot play.
    else if (a === '--reframe') {
      if (out.reframe) throw refuse('give --reframe only once');
      const text = value(i++);
      try { out.reframe = parseReframe(text); } catch (e) { throw refuse('--' + e.message); }
    }
    // An interactive piece's saved session; filmTarget reads and checks it.
    else if (a === '--session') {
      if (out.session) throw refuse('give --session only once');
      out.session = value(i++);
    }
    // A session scripted from log rows; filmTarget plays it.
    else if (a === '--events' || a === '--ticks') i += scriptArg(args, i, out, refuse) - 1;
    // Frame rate for a session film; filmTarget refuses it on a non-interactive piece.
    else if (a === '--fps') {
      if (out.fps !== undefined) throw refuse('give --fps only once');
      const text = value(i++), n = text.trim() ? Number(text) : NaN;
      if (!(Number.isFinite(n) && n > 0)) throw refuse('--fps must be a positive number, got ' + text);
      out.fps = n;
    }
    // Optional WebVTT and/or SRT sidecars formatted from state.cues.captions.
    else if (a === '--captions') {
      if (out.captions) throw refuse('give --captions only once');
      const format = value(i++);
      if (format !== 'vtt' && format !== 'srt' && format !== 'both') {
        throw refuse('--captions takes vtt, srt or both, got ' + format);
      }
      out.captions = format;
    }
    else if (a === '--edge') {
      if (out.browser.edge !== undefined) throw refuse('give --edge only once');
      out.browser.edge = nonempty(i++);
    }
    else if (a === '--raster') {
      if (out.raster) throw refuse('give --raster only once');
      out.raster = rasterArg(value(i++), refuse);
    }
    else if (a === '--timeout-ms') {
      if (sawTimeout) throw refuse('give --timeout-ms only once');
      sawTimeout = true;
      out.browser.timeoutMs = timeoutArg(value(i++), refuse, { max: MAX_TIMEOUT_MS, fallback: TIMEOUT_MS });
    }
    else if (a === '--headed') out.browser.headed = true;
    // A probe: the owned Edge's GPU process crashed this many milliseconds into the export.
    else if (a === '--crash-gpu') {
      if (out.crashGpu !== undefined) throw refuse('give --crash-gpu only once');
      const text = value(i++), ms = Number(text);
      if (!/^\d+$/.test(text)) throw refuse('--crash-gpu takes whole milliseconds from 0, got ' + text);
      // Node runs a timer set past 2^31 - 1 ms after 1 ms instead.
      if (ms > 2147483647) throw refuse('--crash-gpu takes at most 2147483647 ms, got ' + text);
      out.crashGpu = ms;
    }
    // The browser check's conditions, installed by withEdge, one per film.
    else if (a === '--force') {
      const force = value(i++);
      if (out.browser.force) throw refuse('give --force only once');
      // Without H.264 the page offers only its WebM recording, which this command does not save.
      if (force === 'no-h264') throw refuse('--force no-h264 leaves the page only its WebM recording, which artifex film does not save; check that recording with node tools/check-browser.js --force no-h264 from the library root, which takes no piece and records the first film its run exports');
      // The crash itself comes from --crash-gpu; FORCED's gpu-crash only hides WebGL2.
      if (force === 'gpu-crash') throw refuse('--force gpu-crash only hides WebGL2 and crashes nothing here; use --crash-gpu <ms> to crash the GPU process that many milliseconds into the export');
      if (!Object.hasOwn(FORCED, force)) throw refuse('--force takes no-aac or no-webgl2, got ' + force);
      out.browser.force = force;
    }
    else if (a === '--json') out.json = true;
    // Strip and replay in this call's browser; check-run.js reads the facts.
    else if (a === '--check' || a.startsWith('--check=')) {
      if (out.check) throw refuse('give --check only once');
      out.check = parseCheck(a, refuse);
    }
    else if (a.startsWith('-')) throw refuse('unknown option ' + a);
    else if (out.piece) throw refuse('one piece per film, got "' + out.piece + '" and "' + a + '"');
    else out.piece = a;
  }
  if (!out.piece && !out.style) throw refuse('name the piece to film: an example or ./piece.cjs');
  if (out.piece && out.style) throw refuse('give a piece or --style, not both; got "' + out.piece + '" and --style ' + out.style);
  // Only an .mp4 is written, so a slip of the option never replaces a piece or its data.
  if (out.out !== null && !/\.mp4$/i.test(out.out)) throw refuse('--out must name an .mp4 file, got ' + out.out);
  if (out.check && out.crashGpu !== undefined) throw refuse('give --check or --crash-gpu, not both: a crashed export is a probe, not a film to check');
  out.browser = withRaster(out.browser, out.raster);
  return out;
}

/**
 * Build and format caption sidecars from `target`'s `state.cues.captions` before
 * Edge starts, refusing stills, build errors, missing cues or invalid cues by name.
 */
function captionSidecars(target, want) {
  const own = validate(target.external ? target.external.piece : EXAMPLES[target.name]);
  if (!own.time) throw refuse(`${target.name} declares no timeline, so it has no film or caption sidecar; nothing was written`);
  const piece = target.reframe ? atBox(own, target.reframe) : own;
  const seed = target.seed ?? piece.seed;
  const solved = solve(piece, seed, target.params);
  if (solved.stages.error) {
    throw refuse(`--captions: build stage "${solved.stages.error.stage}" failed: ${solved.stages.error.message}; nothing was written`);
  }
  const cues = solved.state && solved.state.cues && solved.state.cues.captions;
  if (!Array.isArray(cues) || !cues.length) {
    throw refuse(`--captions: ${target.name} keeps no cues in state.cues.captions; nothing was written`);
  }
  const formats = want === 'both' ? ['vtt', 'srt'] : [want];
  const stem = target.file.replace(/\.mp4$/i, '');
  try {
    return formats.map((fmt) => {
      const sidecar = captionSidecar(cues, fmt);
      return { format: sidecar.format, file: stem + sidecar.ext, text: sidecar.text };
    });
  } catch (e) {
    throw refuse('--captions: ' + e.message.replace(/^(?:captions|export): /, '') + '; nothing was written');
  }
}

/**
 * The piece to film and where its film goes: `{ name, external, file }`. A
 * registered example writes under out/ (the library's own from inside it, else
 * the caller's, so an installed copy holds no output), an external piece beside
 * its module (a piece inside the library goes under out/pieces/ instead; see
 * docs/knowledge/command-line-tools.md#external-pieces), unless `--out` names
 * the file, relative to the caller's directory. `--style` is
 * refused with where the style's guide and mark functions are, since a style
 * is no piece.
 */
function filmTarget(options, cwd = callerDirectory()) {
  const { name, external, file } = resolvePiece(options, cwd, refuse, '.mp4');
  const own = validate(external ? external.piece : EXAMPLES[name]);
  const params = options.set ? settings(own, options.set, refuse) : null;
  if (params && (options.session || options.events != null || options.ticks != null || own.play)) {
    throw refuse('give --set only for a timed piece: a session plays at the settings it was played at');
  }
  const target = { name, external, file, ...(options.seed !== undefined && { seed: options.seed }), ...(params && { params }) };
  // A session scripted from log rows is played here and kept beside the film as <stem>-auto.session.json.
  if (options.events != null || options.ticks != null) {
    if (options.reframe) throw refuse('give --reframe or --events and --ticks, not both: a session plays at the box it was played at');
    if (options.captions) throw refuse('give --captions only for a timed piece, not with --events and --ticks');
    const session = scriptedSessionInput(own, options, cwd, file, refuse, '.mp4');
    return { ...target, file: session.output, session };
  }
  // An interactive piece without play.targets needs a session; one with play.targets synthesizes an automatic session.
  if (!options.session && own.play) {
    if (!own.play.targets) {
      throw refuse(`${name} is interactive, so its film comes from a session; pass --session <file> as the page's save session wrote it, or script one with --events <rows> and --ticks N`);
    }
    if (options.reframe) throw refuse('give --reframe or --session, not both: a session plays at the box it was played at');
    if (options.captions) throw refuse('give --captions only for a timed piece, not with --session');
    const session = autoSessionInput(own, options, file, refuse, '.mp4');
    return { ...target, file: session.output, session };
  }
  // A saved session is read and checked here, before Edge starts, and names the film after itself.
  if (options.session) {
    if (options.reframe) throw refuse('give --reframe or --session, not both: a session plays at the box it was played at');
    if (options.captions) throw refuse('give --captions only for a timed piece, not with --session');
    const session = sessionInput(options, cwd, refuse, own, file);
    return { ...target, file: session.output, session };
  }
  if (options.fps !== undefined) {
    throw refuse(`--fps sets a session film's frame rate, and ${name} declares no play; set time.hz on a timed piece instead`);
  }
  const withCaptions = (t) => (options.captions ? { ...t, captions: captionSidecars(t, options.captions) } : t);
  if (!options.reframe) return withCaptions(target);
  // A box timeline the piece cannot play is refused by name before Edge starts.
  try { atBox(validate(external ? external.piece : EXAMPLES[name]), options.reframe); }
  catch (e) { throw refuse('--reframe: ' + e.message.replace(/^atBox: /, '')); }
  return withCaptions({ ...target, reframe: options.reframe });
}

// Serialized into the page. The page's own export of `name`, along the box
// timeline `reframe`, at `seed` and with the controls in `params` when those are
// given, or the film of the saved `session` ({ file, name }) when one is given,
// with `opts` ({ scale, bitrate, shutter, workers }) passed through. The film's bytes stay in
// `globalThis.__artifexFilmBytes` for readFilmBytes to carry back by POST,
// avoiding a whole-file string past V8's string limit. A film with sound also
// returns `picture(bytes, report)`, the picture of its decoded soundtrack, as
// `sound`.
async function exportInPage(name, opts, reframe = null, picture = null, seed = null, session = null, params = null) {
  const api = window.__artifex;
  if (session) {
    if (session.fps !== undefined) api.session(session.file, session.name, { fps: session.fps });
    else api.session(session.file, session.name);
  }
  api.select(name);
  if (reframe) api.setReframe(reframe);
  // After select, which resets the seed to the piece's own.
  if (seed !== null) api.setSeed(seed);
  if (params) api.setParams(params);
  const report = await api.film(opts);
  // Read by crashAfter: past here, a crash would land on the transfer, not the export.
  globalThis.__artifexFilmEnded = true;
  const bytes = new Uint8Array(await report.blob.arrayBuffer());
  delete report.blob;
  const sound = report.sound && picture ? await picture(bytes, report) : null;
  globalThis.__artifexFilmBytes = bytes;
  return { report, length: bytes.length, sound };
}

async function readFilmBytes(client, length) {
  try {
    return await receiveBinary(client, length);
  } finally {
    await evaluate(client, 'delete globalThis.__artifexFilmBytes').catch(() => {});
  }
}

// Serialized into the page beside sound-metrics's SOUND_HELPERS, soundPicture,
// soundSummary, soundRises, drawSound and silentSpans. The saved film's soundtrack as the browser decodes it from
// the file's `bytes`, AAC or Opus, drawn as a time strip's --sound picture
// `width` pixels wide with the frames a nine-frame strip shows marked, a
// cut where each of `shots` after the first starts and each silent stretch shaded, so what shows is what the
// file plays: { png, seconds, driftMs, lufs, dbtp, peakDb, rmsDb: { min, max }, rises }, the PNG in
// base64, or { error } when the browser cannot decode it or it holds no samples.
async function soundInPage(bytes, report, width, wave, rows, shots = null, loudness = typeof window !== 'undefined' && window.__artifex && window.__artifex.loudness) {
  try {
    const buffer = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes.slice().buffer);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const squares = soundSquares(channels), pic = soundPicture(channels, buffer.sampleRate, width, rows, squares);
    const x = (frame) => Math.min(width - 1, Math.round((frame / report.hz / pic.seconds) * width));
    const frames = [...new Set(Array.from({ length: 9 }, (_, i) => Math.round((i * (report.frames - 1)) / 8)))];
    const marks = frames.map((frame) => ({ frame, x: x(frame) }));
    // The page's report carries only a shot list that lies within the film's frames, or null.
    const cuts = (shots || []).slice(1).map((s) => ({ shot: s.name, frame: s.start, x: x(s.start) }));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = 16 + wave + 6 + rows + 18;
    drawSound(canvas.getContext('2d', { willReadFrequently: true }), pic, { wave, marks, cuts, silences: silentSpans(squares, buffer.sampleRate) });
    const { peakDb, rmsDb } = soundSummary(pic), round = (db) => Math.round(db * 10) / 10;
    const round2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
    const meter = typeof loudness === 'function' ? loudness(buffer) : null;
    const driftMs = report && report.frames && report.hz ? Math.round((pic.seconds - report.frames / report.hz) * 1000) : undefined;
    return {
      png: canvas.toDataURL('image/png').split(',')[1], seconds: pic.seconds,
      ...(driftMs !== undefined && { driftMs }),
      ...(meter && { lufs: round2(meter.lufs), dbtp: round2(meter.dbtp) }),
      peakDb: round(peakDb), rmsDb: { min: round(rmsDb.min), max: round(rmsDb.max) },
      rises: soundRises(channels, buffer.sampleRate),
    };
  } catch (e) { return { error: String((e && e.message) || e) }; }
}

/**
 * Crash the owned Edge's GPU process through CDP `ms` after `exported`, the
 * film export, started. Resolves to whether it crashed: false when the page's
 * export ended first.
 */
async function crashAfter(client, context, exported, ms) {
  let ended = false;
  exported.then(() => { ended = true; }, () => { ended = true; });
  await Promise.race([delay(ms, undefined, { signal: context.signal, ref: false }), exported.catch(() => {})]);
  // An export that ends within the next CDP round trip still counts as crashed, though the crash hits its transfer.
  if (ended || await evaluate(client, 'globalThis.__artifexFilmEnded === true')) return false;
  await client.send('Browser.crashGpuProcess');
  return true;
}

/**
 * Export `target`'s film in installed Edge; resolves to { browser, report, bytes, sound },
 * with `crashed` when `crashGpu` milliseconds asked for the GPU process to crash.
 * `edge` stands in for withEdge in tests.
 */
async function exportFilm(target, film = {}, browser = {}, crashGpu, edge = withEdge) {
  const page = html(bundle(target.external), target.external ? { count: 1 } : {});
  // The page draws a film again in memory when its graphics are lost, which --crash-gpu is there to show.
  return edge(page, { ...browser, command: 'film', recovers: true, ...(crashGpu !== undefined && { once: true }) }, async (client, context) => {
    await waitFor(client, context, 'document.readyState === "complete" && !!window.__artifex');
    context.phase = 'film export ' + target.name;
    // The export's metadata and soundtrack picture return through evaluateInPieces;
    // the film's bytes cross afterward as a binary POST to a one-use loopback URL.
    // The sound picture's cuts are the shots of the solve the page exported, carried in its report.
    const picture = '(bytes, report) => (' + soundInPage + ')(bytes, report, ' + [SOUND_WIDTH, SOUND_WAVE, SOUND_ROWS] + ', report.shots)';
    const exported = evaluateInPieces(client, '(() => {\n' + SOUND_HELPERS + soundPicture + '\n' + soundSummary + '\n' + soundRises + '\n' + drawSound + '\n' + silentSpans + '\nreturn (' + exportInPage.toString() + ')('
      + JSON.stringify(target.name) + ', ' + JSON.stringify(film) + ', ' + JSON.stringify(target.reframe || null) + ', ' + picture + ', ' + JSON.stringify(target.seed ?? null)
      + ', ' + JSON.stringify(target.session ? { file: target.session.file, name: target.session.name, ...(target.session.fps !== undefined && { fps: target.session.fps }) } : null) + ', ' + JSON.stringify(target.params ?? null) + ');\n})()');
    const crashed = crashGpu === undefined ? undefined : await crashAfter(client, context, exported, crashGpu);
    const { report, length = 0, sound } = await exported;
    pageErrors(client, context);
    context.phase = 'film transfer ' + target.name;
    // --check reads the film in this page after its transfer, which clears __artifexFilmBytes.
    if (target.check) await evaluate(client, 'window.__replayBytes = globalThis.__artifexFilmBytes, true');
    const bytes = await readFilmBytes(client, length);
    pageErrors(client, context);
    const checked = target.check ? await filmChecks(client, context, bytes, report, sound, target) : null;
    return { browser: context.version.Browser, report, bytes, sound, ...(crashed !== undefined && { crashed }), ...(checked && { checked }) };
  });
}

// The looks of films.md's "Look at a film", by the npm run seeds strip that
// draws each; shots only for a film whose report carries a shot list, contacts
// only for a piece whose built state keeps a contact list, sound only for one
// with a soundtrack.
const LOOKS = ['seeds', 'frames', 'at', 'shots', 'contacts', 'loupe', 'sound'];

/**
 * The dotted names of the lists in `target`'s state, built at the film's seed,
 * that npm run seeds --contacts draws, such as `cues.contacts`, searched three
 * levels deep.
 */
function contactKeys(target) {
  const own = validate(target.external ? target.external.piece : EXAMPLES[target.name]);
  // Along the film's box timeline, as npm run seeds --reframe builds it.
  const p = target.reframe ? atBox(own, target.reframe) : own;
  const seed = target.seed ?? p.seed, keys = [];
  // Built once; a piece that fails to build keeps no list npm run seeds --contacts would draw.
  const solved = solve(p, seed, target.params);
  if (solved.stages.error) return keys;
  const walk = (v, key, depth) => {
    if (Array.isArray(v)) {
      // Only a list whose first entry is on a frame or at seconds is offered to contactList, which reads the same state.
      const c = v[0];
      if (c && (Number.isInteger(c.frame) || Number.isFinite(c.seconds))) {
        try { contactList(p, key, seed, solved.state); keys.push(key); } catch {}
      }
    } else if (v && typeof v === 'object' && depth < 3) {
      for (const k of Object.keys(v)) if (/^[\w$]+$/.test(k)) walk(v[k], key ? key + '.' + k : k, depth + 1);
    }
  };
  walk(solved.state, '', 0);
  return keys;
}
// A strip's file name as npm run seeds writes it (contact-sheet's sheetStem), after the piece's stem:
// the look, a contact list with its case hash, then the seed, sound and box suffixes.
const FILMS_MD = path.join(__dirname, '..', 'skills', 'artifex', 'reference', 'films.md');
const STRIP_NAME = /^-(seeds|frames|at|shots|contacts-[\w$.]+(?:-[0-9a-f]{6})?)(?:-loupe)?(-seed\d+)?(-sound)?(-reframe|-\d+x\d+)?(?:-reference)?\.html$/;

/**
 * Which required looks of `target` npm run seeds has drawn since its source
 * last changed: { source, fresh, stale, missing }, each a list of LOOKS names,
 * with `contacts`, the contactKeys, when the piece keeps a contact list.
 * `source` is the newest of the modules loadExternal bundled for the piece (an example: its own module);
 * one that can no longer be read is skipped, and with none left `source` is null.
 * Only strips at the film's seed and box timeline count. A look is fresh when one of its strips is no older than `source`,
 * stale when all of them are older, missing when none was drawn.
 */
function filmLooks(target, report) {
  const files = target.external ? target.external.modules.map((m) => m.file) : [path.join(__dirname, '..', 'examples', target.name + '.js')];
  const times = files.flatMap((file) => { try { return [[file, fs.statSync(file).mtimeMs]]; } catch { return []; } });
  const [source, changed] = times.reduce((a, b) => (b[1] > a[1] ? b : a), [null, -Infinity]);
  const dir = outputDirectory(target.external), stem = target.external ? target.external.stem : target.name;
  const newest = {};
  const saw = (look, ms) => { newest[look] = Math.max(newest[look] ?? -Infinity, ms); };
  // Only a strip at the film's seed and box timeline counts; a contact sheet sweeps seeds, so it has no seed suffix.
  const seed = target.seed !== undefined ? '-seed' + target.seed : '', box = target.reframe ? '-reframe' : '';
  for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const m = file.startsWith(stem) && STRIP_NAME.exec(file.slice(stem.length));
    if (!m || (m[2] ?? '') !== (m[1] === 'seeds' ? '' : seed) || (m[4] ?? '') !== box) continue;
    const ms = fs.statSync(path.join(dir, file)).mtimeMs;
    saw(m[1].replace(/-.*/, ''), ms);
    if (m[3]) saw('sound', ms);
    if (/var STRIP = \{[^\n]*"loupe":\{/.test(fs.readFileSync(path.join(dir, file), 'utf8'))) saw('loupe', ms);
  }
  const looks = { source, fresh: [], stale: [], missing: [] };
  const contacts = contactKeys(target);
  if (contacts.length) looks.contacts = contacts;
  for (const look of LOOKS) {
    if ((look === 'shots' && !report.shots) || (look === 'contacts' && !contacts.length) || (look === 'sound' && !report.sound)) continue;
    looks[newest[look] === undefined ? 'missing' : newest[look] >= changed ? 'fresh' : 'stale'].push(look);
  }
  return looks;
}

/**
 * The cue frames of `target`'s built state at the film's seed and box
 * timeline, for --check's strip: none for a piece that fails to build.
 */
function checkCues(target) {
  const declared = validate(target.external ? target.external.piece : EXAMPLES[target.name]);
  const built = target.reframe ? atBox(declared, target.reframe) : declared;
  if (!built.time) return [];
  const solved = solve(built, target.seed ?? built.seed, target.params);
  return solved.stages.error ? [] : cueFrames(solved.state, built.time.hz);
}

/**
 * The film's looks as one state line: how many are missing, stale (older than
 * the module named) and fresh, each count with its looks' names, then where
 * films.md defines them.
 */
function looksLine({ source, fresh, stale, missing }) {
  const count = (list, word) => list.length + ' ' + word + (list.length ? ' (' + list.join(', ') + ')' : '');
  return 'film: looks: ' + count(missing, 'missing') + ', ' + count(stale, 'stale') + (stale.length && source ? ' older than ' + shown(source) : '') + ', ' + count(fresh, 'fresh') + `. Looks: ${shown(FILMS_MD)}#look-at-a-film`;
}

async function main(args = process.argv.slice(2), run = exportFilm, cwd = callerDirectory(), print = console.log) {
  if (args.includes('--json') && (args.includes('--help') || args.includes('-h'))) return print(success('film', { usage: USAGE }));
  if (args.includes('--help') || args.includes('-h')) return console.log(USAGE);
  const options = parseArgs(args);
  const target = filmTarget(options, cwd);
  const against = options.against && earlier(options.against, target.file, cwd, refuse);
  if (options.check) {
    if (target.session) throw refuse('give --check only for a timed piece: a session\'s film is checked by artifex replay beside its session');
    Object.assign(target, { check: options.check, cues: checkCues(target) });
  }
  // A warm Edge from npm run edge -- start, when one runs; crashing a GPU process takes a cold one.
  const edge = options.crashGpu === undefined ? require('./warm-edge.js').freshEdge : undefined;
  const { browser, report, bytes, sound = null, crashed, checked = null } = await run(target, options.film, options.browser, options.crashGpu, edge);
  // --raster software was confirmed in the page to draw in memory, where the film's own probe, finding no GPU to tell apart, reads null.
  if (options.raster) Object.assign(report, { raster: options.raster }, options.raster === 'software' && report.rasterizer == null && { rasterizer: 'memory' });
  // A film cut short in transfer is never written.
  if (bytes.length !== report.bytes) throw new Error(`film: ${bytes.length} of the film's ${report.bytes} bytes arrived; nothing was written`);
  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  saveWhole(target.file, bytes, 'film');
  const writtenCaptions = target.captions && target.captions.map((c) => {
    saveWhole(c.file, c.text, 'film', { follow: false });
    return { format: c.format, file: c.file, bytes: Buffer.byteLength(c.text, 'utf8') };
  });
  // Replay reads a session's film beside the session it was played from.
  if (target.session) keepSessionBeside(target.session);
  // The decoded soundtrack's picture; an earlier run's is removed, so a film without sound leaves none.
  const soundFile = target.file + '.sound.png';
  const picture = sound && sound.png ? Buffer.from(sound.png, 'base64') : null;
  if (picture) saveWhole(soundFile, picture, 'film', { follow: false });
  else fs.rmSync(soundFile, { force: true });
  // Its size, from the PNG's IHDR, is what reading the picture costs the caller.
  const decoded = sound && (picture ? {
    file: soundFile, width: picture.readUInt32BE(16), height: picture.readUInt32BE(20), seconds: sound.seconds,
    ...(sound.driftMs !== undefined && { driftMs: sound.driftMs }),
    ...(sound.lufs !== undefined && { lufs: sound.lufs, dbtp: sound.dbtp }),
    peakDb: sound.peakDb, rmsDb: sound.rmsDb,
    ...(sound.rises !== undefined && { rises: sound.rises }),
  } : { error: sound.error });
  const reportFile = target.file + '.json';
  const forced = options.browser.force;
  const gpuCrash = options.crashGpu !== undefined && { atMs: options.crashGpu, crashed: !!crashed };
  const looks = filmLooks(target, report);
  const change = against && { against, ...await compareFiles('mp4', against, target.file, { width: report.manifest?.size?.w }) };
  const autoReport = target.session && target.session.auto
    ? { presses: target.session.presses, smallTargets: target.session.smallTargets, ...(target.session.unreachable && target.session.unreachable.length && { unreachable: target.session.unreachable }) }
    : null;
  const sidecar = { file: target.file, piece: target.name, browser, ...report, ...(forced && { forced }), ...(gpuCrash && { gpuCrash }), ...(decoded && { decoded }), ...(writtenCaptions && { captions: writtenCaptions }), ...(autoReport && { smallTargets: autoReport.smallTargets, autoSession: autoReport }), ...(change && { change }), looks };
  // --check's strip beside the film, an earlier run's removed, and its facts in the report.
  const stripFile = target.file + '.strip.png';
  const strip = checked && checked.strip && { path: stripFile, width: checked.strip.width, height: checked.strip.height, frames: checked.strip.cells.map((c) => c.frame) };
  if (strip) saveWhole(stripFile, Buffer.from(checked.strip.png, 'base64'), 'film', { follow: false });
  else if (options.check) fs.rmSync(stripFile, { force: true });
  if (checked) Object.assign(sidecar, { looks: { ...looks, ...(strip && { strip }) }, checks: checked.checks });
  saveWhole(reportFile, JSON.stringify(sidecar, null, 2) + '\n', 'film', { follow: false });
  const crashNote = !gpuCrash ? '' : gpuCrash.crashed ? ' GPU process crashed ' + gpuCrash.atMs + ' ms into the export.' : ' The export ended before ' + gpuCrash.atMs + ' ms, so the GPU process was not crashed.';
  const soundNote = !decoded ? '' : decoded.file ? ' Decoded soundtrack: ' + shown(soundFile) + '.' : ' The soundtrack could not be decoded to draw it: ' + decoded.error + '.';
  const captionsNote = !writtenCaptions ? '' : ' Captions: ' + writtenCaptions.map((c) => shown(c.file)).join(', ') + '.';
  // Where the frames were drawn, in the browser check's words, when the export could tell.
  const drawn = report.rasterizer ? ' Film made from frames drawn ' + (report.rasterizer === 'gpu' ? 'on the GPU' : 'in memory') + '.' : '';
  // Frames drawn in memory can fall under replay's floor when redrawn on the GPU.
  const replayNote = options.raster === 'software' ? ' Check it with ' + hint('replay', quote(shown(target.file, cwd)), ...(target.external ? ['--piece', quote(shown(target.external.entry, cwd))] : []), '--raster', 'software') + '.' : '';
  // A forced film says so first, as a forced browser check does.
  const sessionNote = target.session ? ' Played from ' + shown(target.session.beside) + ', which replay reads beside it.' : '';
  // Under --json stdout holds only the record, so the prose goes to stderr.
  const say = options.json ? console.error : console.log;
  say('film' + (forced ? ' with ' + FORCED[forced].means : '') + ': ' + shown(target.file) + ': ' + filmNote(report) + (target.params ? ' With ' + settingsText(target.params) + '.' : '') + drawn + replayNote + crashNote + soundNote + captionsNote + sessionNote + ' Report: ' + shown(reportFile));
  const smallLine = autoReport && smallTargetsLine(autoReport.smallTargets);
  if (smallLine) say(smallLine);
  if (checked) say(checkLine('film', checked.checks, strip && { ...strip, path: shown(stripFile) }));
  if (change) say('film: ' + describe(change, shown(against, cwd)));
  const sized = (file) => ({ path: file, bytes: fs.statSync(file).size });
  // The record as printed, returned to a caller that drives main itself (tools/run.js).
  let record;
  if (options.json) {
    record = success('film', {
      ...sidecar, ok: !(checked && checked.checks.failed.length), seed: report.manifest ? report.manifest.seed : null,
      outputs: [
        { path: target.file, bytes: bytes.length, width: report.width, height: report.height, frames: report.frames, seconds: report.seconds },
        sized(reportFile), ...(decoded && decoded.file ? [{ ...sized(soundFile), width: decoded.width, height: decoded.height }] : []), ...(writtenCaptions || []).map((c) => sized(c.file)),
        ...(strip ? [{ ...sized(stripFile), width: strip.width, height: strip.height }] : []),
      ],
      ms: { total: report.totalMs, draw: report.drawMs, convert: report.convertMs, encodeWait: report.encodeWaitMs, flash: report.flashMs, sound: report.soundMs },
    });
    print(record);
  }
  // filmLooks does not track session strips (which npm run seeds draws with --session), so a session's film states no looks.
  if (!target.session) console.error(looksLine(looks));
  // Exit 1 on a fact the checks measured; the film and its report are written first.
  if (checked && checked.checks.failed.length) process.exitCode = 1;
  return record && JSON.parse(record);
}

if (require.main === module) cli(main);

module.exports = { parseArgs, filmTarget, checkCues, exportInPage, readFilmBytes, soundInPage, crashAfter, exportFilm, filmLooks, main, TIMEOUT_MS, USAGE };
