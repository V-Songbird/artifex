'use strict';

// --check for artifex film and artifex still: in the browser launch that drew
// the output, draw a strip of it and replay it against its recipe, and gather
// the facts its export already measured (a film's flashes and soundtrack
// level). One record holds them; the call exits 1 only on a fact: the replay
// does not match, a flash count is over the limit, a frame is empty, or a
// declared soundtrack renders silent. Nothing here judges how the output looks.

const { evaluate, evaluateInPieces, pageErrors } = require('./check-browser.js');
const { frameDetail, STRIP_RULES } = require('./contact-sheet.js');
const replay = require('./replay.js');
const { WCAG } = require('../core/flash.js');

const CHECKS = ['strip', 'replay'];
// A strip cell's width in pixels; its frame is measured at MEASURE pixels wide,
// the width STRIP_RULES.floor was calibrated at.
const CELL = 320, MEASURE = 640, COLUMNS = 6, LABEL = 16;
// The frames a film's strip shows: EVEN spread evenly, each shot's first and
// each cue's, at most MAX_CELLS, cues thinned first.
const EVEN = 9, MAX_CELLS = 24;
// A declared soundtrack whose loudest decoded sample stays under this renders
// silent: under the 16-bit floor, about -90.3 dBFS.
const SILENT_DB = -90;
// Base64 characters sent into the page per evaluate.
const SEND_CHARS = 3 * 1024 * 1024;

/**
 * The checks `arg` asks for: `--check` alone is every one of CHECKS, and
 * `--check=strip,replay` names them. `refuse` makes the tool's refusal.
 */
function parseCheck(arg, refuse) {
  if (arg === '--check') return [...CHECKS];
  const names = arg.slice('--check='.length).split(',');
  for (const name of names) {
    if (!CHECKS.includes(name)) throw refuse('--check takes ' + CHECKS.join(', ') + ' or both, comma-separated, got ' + JSON.stringify(name));
  }
  if (new Set(names).size !== names.length) throw refuse('--check names each check once, got ' + arg.slice('--check='.length));
  return names;
}

/**
 * A film's strip frames: EVEN at even times, each shot's start and each cue's
 * frame in `cues`, deduplicated, in order, at most MAX_CELLS; past that, cues
 * are kept evenly. `shots` is the report's shot list or null.
 */
function stripFrames(frames, shots, cues = []) {
  const even = Array.from({ length: Math.min(EVEN, frames) }, (_, i) => (frames < 2 ? 0 : Math.round((i * (frames - 1)) / (Math.min(EVEN, frames) - 1))));
  const kept = new Set([...even, ...(shots || []).map((s) => s.start)].filter((f) => f >= 0 && f < frames));
  const extra = [...new Set(cues)].filter((f) => Number.isInteger(f) && f >= 0 && f < frames && !kept.has(f)).sort((a, b) => a - b);
  const room = Math.max(0, MAX_CELLS - kept.size);
  const chosen = extra.length <= room ? extra : Array.from({ length: room }, (_, i) => extra[Math.floor((i * extra.length) / room)]);
  return [...kept, ...chosen].sort((a, b) => a - b).slice(0, Math.max(MAX_CELLS, kept.size));
}

/**
 * The frames the cue lists in `state.cues` name: each entry's whole `frame`,
 * or its `seconds` at `hz`. `shots` is left to the report's shot list.
 */
function cueFrames(state, hz) {
  const cues = state && state.cues, out = [];
  if (!cues || typeof cues !== 'object') return out;
  for (const [key, list] of Object.entries(cues)) {
    if (key === 'shots' || !Array.isArray(list)) continue;
    for (const c of list) {
      if (c && Number.isInteger(c.frame)) out.push(c.frame);
      else if (c && Number.isFinite(c.seconds)) out.push(Math.floor(c.seconds * hz + 1e-6));
    }
  }
  return out;
}

// Serialized into the page beside frameDetail. A strip of `frames` from the
// output in `bytes`: a film ('mp4') sought at the middle of each frame at `hz`
// and read through a VideoFrame as replay reads it, or a still ('png'), one
// cell. Each frame is measured at `measure` pixels wide, then drawn into a cell
// `cell` pixels wide, `columns` to a row, over a `label`-pixel band naming it.
// Returns { png, width, height, cells: [{ frame, detail }] }, the PNG in base64.
async function stripInPage(bytes, type, frames, hz, cell, measure, columns, label) {
  let source, W, H, video = null;
  if (type === 'png') {
    source = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    W = source.width; H = source.height;
  } else {
    video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('check: the film does not decode in this browser'));
    });
    W = video.videoWidth; H = video.videoHeight;
  }
  const mh = Math.max(1, Math.round((measure * H) / W)), ch = Math.max(1, Math.round((cell * H) / W));
  const m = document.createElement('canvas');
  m.width = measure; m.height = mh;
  const mg = m.getContext('2d', { willReadFrequently: true });
  const cols = Math.min(columns, frames.length), rows = Math.ceil(frames.length / cols);
  const strip = document.createElement('canvas');
  strip.width = cols * cell; strip.height = rows * (ch + label);
  // In memory, as the measured cell is: a browser that loses its graphics process would leave it empty.
  const sg = strip.getContext('2d', { willReadFrequently: true });
  sg.fillStyle = '#fff'; sg.fillRect(0, 0, strip.width, strip.height);
  sg.font = '11px sans-serif'; sg.textBaseline = 'middle';
  const cells = [];
  for (const [i, frame] of frames.entries()) {
    mg.fillStyle = '#000'; mg.fillRect(0, 0, measure, mh);
    if (video) {
      const sought = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 10000);
        video.onseeked = () => { clearTimeout(timer); resolve(true); };
        video.currentTime = (frame + 0.5) / hz;
      });
      if (!sought) throw new Error('check: the browser did not finish seeking the film to frame ' + frame + ' within 10 s');
      await new Promise((resolve) => setTimeout(resolve, 60));
      let read = null;
      for (let tries = 0; !read && tries < 100; tries++) {
        if (tries) await new Promise((resolve) => setTimeout(resolve, 20));
        try { read = new VideoFrame(video); } catch (e) { if (e.name !== 'InvalidStateError') throw e; }
      }
      if (!read) throw new Error('check: the browser held no frame of the film to read at frame ' + frame);
      try { mg.drawImage(read, 0, 0, measure, mh); } finally { read.close(); }
    } else {
      mg.clearRect(0, 0, measure, mh);
      mg.drawImage(source, 0, 0, measure, mh);
    }
    const detail = frameDetail(mg.getImageData(0, 0, measure, mh)).detail;
    cells.push({ frame, detail: Math.round(detail * 10000) / 10000 });
    const x = (i % cols) * cell, y = Math.floor(i / cols) * (ch + label);
    sg.drawImage(m, x, y, cell, ch);
    sg.fillStyle = '#222';
    sg.fillText(video ? 'frame ' + frame + ' · ' + (frame / hz).toFixed(2) + ' s' : W + ' × ' + H, x + 4, y + ch + label / 2);
  }
  if (video) URL.revokeObjectURL(video.src);
  const u = new Uint8Array(await (await new Promise((resolve) => strip.toBlob(resolve, 'image/png'))).arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return { png: btoa(s), width: strip.width, height: strip.height, cells };
}

/** Put `bytes` in the page as `window.__replayBytes`, in base64 pieces of SEND_CHARS. */
async function sendBytes(client, bytes) {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  await evaluate(client, 'window.__checkParts = [], true');
  for (let at = 0; at < text.length; at += SEND_CHARS) await evaluate(client, 'window.__checkParts.push(' + JSON.stringify(text.slice(at, at + SEND_CHARS)) + '), true');
  const held = await evaluate(client, '(() => { const s = atob(window.__checkParts.join("")); delete window.__checkParts;'
    + ' const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); window.__replayBytes = u; return u.length; })()');
  if (held !== bytes.length) throw new Error(`check: the page received ${held} of the output's ${bytes.length} bytes`);
}

/** Draw the strip of the output the page holds at window.__replayBytes; resolves to stripInPage's result. */
function drawStrip(client, type, frames, hz) {
  return evaluateInPieces(client, '(() => {\n' + frameDetail + '\nreturn (' + stripInPage + ')(window.__replayBytes, '
    + [type, frames, hz, CELL, MEASURE, COLUMNS, LABEL].map((v) => JSON.stringify(v)).join(', ') + ');\n})()');
}

/**
 * Replay the film the page holds at window.__replayBytes, whose bytes Node
 * holds as `bytes`, against the recipe its own manifest names: `external`,
 * loadExternal's result for an external piece. Resolves to { ok, worstDb, detail },
 * with `unread`, the frame the browser would not show, when that ended it.
 */
async function replayFilm(client, bytes, external) {
  const { manifest } = replay.manifestOf(bytes, 'the film');
  const { piece } = replay.pieceFor(manifest, external ? external.entry : null, undefined, external);
  const frames = replay.filmPlan(bytes, manifest, piece), plan = replay.soundPlan(bytes, piece);
  const rows = await evaluate(client, '(' + replay.compareFilm + ')(' + ['window.__replayBytes', JSON.stringify(manifest), JSON.stringify(frames), 0].join(', ') + ')');
  let heard = plan;
  if (plan && plan.codec) {
    heard = (await replay.hear(client, bytes, JSON.stringify(manifest), plan.codec)).heard;
  }
  const verdict = replay.replayVerdict(rows, heard);
  const measured = rows.filter((r) => Number.isFinite(r.psnr)).map((r) => r.psnr);
  return { ok: verdict.match, worstDb: measured.length ? Math.min(...measured) : null, ...(verdict.unread !== undefined && { unread: verdict.unread }), detail: verdict.detail };
}

/** Replay the PNG the page holds at window.__replayBytes against `manifest`; resolves to { ok, worstDb, detail }. */
async function replayPng(client, bytes, manifest, external) {
  const { piece } = replay.pieceFor(manifest, external ? external.entry : null, undefined, external);
  const plan = replay.pngPlan(bytes, manifest, piece);
  const rows = await evaluate(client, '(' + replay.comparePng + ')(window.__replayBytes, ' + [manifest, plan.heads, plan.frames].map((v) => JSON.stringify(v)).join(', ') + ')');
  const own = rows.find((r) => r.frame === plan.at);
  const verdict = replay.pngVerdict(rows, plan.at, { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) });
  return { ok: verdict.match, worstDb: own.psnr, detail: verdict.detail };
}

/** Run `fn`, timing it into `ms[name]`; a thrown error resolves to { error } instead. */
async function timed(ms, name, fn) {
  const started = Date.now();
  try { return await fn(); } catch (e) { return { error: String((e && e.message) || e) }; } finally { ms[name] = Date.now() - started; }
}

/**
 * A film's checks, in the page that exported it and still holds its bytes at
 * window.__replayBytes: `bytes`, the film's bytes in Node; `report`, the
 * page's export report; `sound`, film-cli's decoded soundtrack summary or
 * null; `target`, film-cli's target with `check`, the checks asked for, and
 * `cues`, the cue frames. Resolves to { strip, checks }, `strip` the strip's
 * stripInPage result or null.
 */
async function filmChecks(client, context, bytes, report, sound, target) {
  const ms = {}, checks = {};
  let strip = null;
  if (target.check.includes('strip')) {
    context.phase = 'check strip ' + target.name;
    const frames = stripFrames(report.frames, report.shots, target.cues);
    if (report.sound && !sound?.error && Array.isArray(sound?.rises) && frames.length < MAX_CELLS) {
      for (const seconds of sound.rises.slice(0, 4)) {
        if (!Number.isFinite(seconds) || seconds < 0) continue;
        const frame = Math.min(report.frames - 1, Math.round(seconds * report.hz));
        if (!frames.includes(frame)) frames.push(frame);
        if (frames.length === MAX_CELLS) break;
      }
      frames.sort((a, b) => a - b);
    }
    strip = await timed(ms, 'strip', () => drawStrip(client, 'mp4', frames, report.hz));
    checks.frames = strip.error ? { error: strip.error } : { shown: strip.cells.length, empty: emptyCells(strip.cells, report.hz) };
    if (strip.error) strip = null;
  }
  if (target.check.includes('replay')) {
    context.phase = 'check replay ' + target.name;
    checks.replay = await timed(ms, 'replay', () => replayFilm(client, new Uint8Array(bytes), target.external));
    if (checks.replay.error) checks.replay = { ok: false, worstDb: null, unread: null, detail: checks.replay.error };
  }
  pageErrors(client, context);
  Object.assign(checks, exportFacts(report, sound));
  return { strip, checks: { ...checks, failed: failures(checks), ms } };
}

/** What a film's export measured by itself: its flashes and its soundtrack's level, from the page's `report` and the decoded soundtrack's summary. */
function exportFacts(report, sound) {
  const f = report.flashes || {};
  return {
    flashes: { general: f.general ?? null, red: f.red ?? null, ...(f.worst && f.worst.flashes > WCAG.flashes && { worst: f.worst }) },
    ...(report.sound && { sound: !sound || sound.error ? { error: sound ? sound.error : 'the soundtrack was not decoded' }
      : { lufs: sound.lufs ?? null, dbtp: sound.dbtp ?? null, peakDb: sound.peakDb, silent: sound.peakDb < SILENT_DB } }),
  };
}

/**
 * A PNG still's checks, in the page that drew it: `drawn`, pngInEdge's page
 * result ({ png, manifest }); `target`, still-cli's target with `check`.
 * Resolves to { strip, checks } as filmChecks does.
 */
async function stillChecks(client, context, drawn, target) {
  const ms = {}, checks = {};
  const bytes = Buffer.from(drawn.png, 'base64');
  await sendBytes(client, bytes);
  let strip = null;
  if (target.check.includes('strip')) {
    context.phase = 'check strip ' + target.name;
    strip = await timed(ms, 'strip', () => drawStrip(client, 'png', [0], null));
    checks.frames = strip.error ? { error: strip.error } : { shown: 1, empty: emptyCells(strip.cells, null) };
    if (strip.error) strip = null;
  }
  if (target.check.includes('replay')) {
    context.phase = 'check replay ' + target.name;
    checks.replay = await timed(ms, 'replay', () => replayPng(client, bytes, drawn.manifest, target.external));
    if (checks.replay.error) checks.replay = { ok: false, worstDb: null, unread: null, detail: checks.replay.error };
  }
  pageErrors(client, context);
  await evaluate(client, 'delete window.__replayBytes, true');
  return { strip, checks: { ...checks, failed: failures(checks), ms } };
}

/** The cells whose detail is under STRIP_RULES.floor: { frame, seconds, detail }, `seconds` only for a film. */
function emptyCells(cells, hz) {
  return cells.filter((c) => c.detail < STRIP_RULES.floor).map((c) => ({ frame: c.frame, ...(hz && { seconds: Math.round((c.frame / hz) * 1000) / 1000 }), detail: c.detail }));
}

/** Each fact in `checks` that fails the call, as a phrase naming it. */
function failures(checks) {
  const out = [];
  if (checks.marks === 0) out.push('the drawing is empty: it paints no mark');
  // A comparison that could not run to its end says nothing of the output.
  if (checks.replay && !checks.replay.ok) out.push(('unread' in checks.replay ? 'replay did not finish: ' : 'replay does not match: ') + checks.replay.detail);
  const w = checks.flashes && checks.flashes.worst;
  if (w) out.push(`flashes ${w.flashes} times in the second from ${w.start} s (${w.kind}), over the ${WCAG.flashes} a second WCAG 2.3.1 allows`);
  if (checks.frames && checks.frames.error) out.push('strip not drawn: ' + checks.frames.error);
  for (const e of (checks.frames && checks.frames.empty) || []) out.push(`frame ${e.frame}${e.seconds !== undefined ? ' (' + e.seconds + ' s)' : ''} is empty: detail ${e.detail} under ${STRIP_RULES.floor}`);
  if (checks.sound && checks.sound.error) out.push('soundtrack not decoded: ' + checks.sound.error);
  if (checks.sound && checks.sound.silent) out.push(`the declared soundtrack renders silent: peak ${checks.sound.peakDb} dBFS, under ${SILENT_DB}`);
  return out;
}

/** The checks as one state line after `tool`: each fact measured, then what failed, or that none did. */
function checkLine(tool, checks, strip = null) {
  const parts = [];
  if (checks.marks !== undefined) parts.push(`${checks.marks} mark${checks.marks === 1 ? '' : 's'}`);
  if (checks.replay) parts.push(checks.replay.ok ? `replay matches (worst ${checks.replay.worstDb} dB)` : 'unread' in checks.replay ? 'replay did not finish' : 'replay does not match');
  if (checks.flashes) parts.push(`flashes ${checks.flashes.general} general, ${checks.flashes.red} red`);
  if (checks.frames && !checks.frames.error) parts.push(`${checks.frames.empty.length} of ${checks.frames.shown} strip frames empty`);
  if (checks.sound && !checks.sound.error) parts.push(`sound ${checks.sound.lufs} LUFS, ${checks.sound.dbtp} dBTP, peak ${checks.sound.peakDb} dBFS`);
  const where = strip ? `. Strip: ${strip.path} (${strip.width} x ${strip.height})` : '';
  return `${tool}: checks: ${parts.join('; ')}${where}. ${checks.failed.length ? 'Failed: ' + checks.failed.join('; ') : 'None failed'}.`;
}

module.exports = { parseCheck, stripFrames, cueFrames, stripInPage, sendBytes, drawStrip, replayFilm, replayPng, filmChecks, stillChecks, exportFacts, emptyCells, failures, checkLine, CHECKS, SILENT_DB, CELL, MEASURE, MAX_CELLS };
