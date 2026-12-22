'use strict';

/*@LAYOUT_INDEX
 * What stayed and what changed between two saved versions of one artwork.
 *   svgChange     marks, matched one by one in Node, whatever order they are in
 *   pngChange     pixels, compared in Node, past the noise of a GPU redraw
 *   filmChange    encoded frames and sound in Node, then decoded frames in Edge
 *   compareFiles  picks one of them by format, up to COMPARE_BYTES
 *   describe      one sentence for each, naming what was not compared
 */

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { png } = require('./native-read.js');
const { TIMEOUT_MS, evaluate, waitFor, pageErrors } = require('./edge-cdp.js');
const { readMp4 } = require('../../core/film.js');

// Both files are held in memory, so two larger ones are left uncompared.
const COMPARE_BYTES = 512 * 1024 * 1024;
// Two draws of one picture on a GPU canvas differ by up to this many levels (tools/replay.js measures it).
const PIXEL_LEVELS = 4;
// Frames decoded from two films are compared in square tiles by their mean
// difference: a codec moves one pixel by dozens of levels and a tile by few.
// Measured in installed Edge on eight films encoded again with one square
// added, no tile away from the square moved by more than 4.0 levels.
const TILE = 8;
const TILE_LEVELS = 6;
const FILM_FRAMES = 24;

/** The painted marks of an SVG this library wrote, each with the clips and gradients it draws through in place of their numbered names. */
function marksOf(svg) {
  const defs = new Map();
  for (const [whole, , id] of svg.matchAll(/<(clipPath|linearGradient|radialGradient) id="([^"]+)".*?<\/\1>/gs)) defs.set(id, whole.replace(` id="${id}"`, ''));
  const resolved = (tag) => tag.replace(/url\(#([^)]+)\)/g, (name, id) => defs.get(id) ?? name);
  const marks = [], clips = [];
  for (const [tag] of svg.slice(svg.lastIndexOf('</defs>') + 1).matchAll(/<(?:rect|path) [^>]*\/>|<g [^>]*>|<\/g>/g)) {
    if (tag === '</g>') clips.pop();
    else if (tag.startsWith('<g ')) clips.push(resolved(tag));
    else marks.push(clips.join('') + resolved(tag));
  }
  return marks;
}

/** The width and height an SVG's root states, with their units. */
const sheetOf = (svg) => { const root = /^<svg [^>]*>/.exec(svg)?.[0] ?? ''; return ['width', 'height'].map((name) => new RegExp(` ${name}="([^"]*)"`).exec(root)?.[1]); };

/** How many marks `after` shares with `before`, repeats counted, whether the shared ones are painted in another order, and the sheet's size when it changed. */
function svgChange(before, after) {
  const size = sheetOf(after), sizeWas = sheetOf(before);
  const was = marksOf(before), now = marksOf(after);
  const count = (marks) => marks.reduce((all, mark) => all.set(mark, (all.get(mark) ?? 0) + 1), new Map());
  const inWas = count(was), inNow = count(now);
  const shared = (marks) => {
    const left = new Map([...inWas].map(([mark, n]) => [mark, Math.min(n, inNow.get(mark) ?? 0)]));
    return marks.filter((mark) => { const n = left.get(mark) ?? 0; if (n) left.set(mark, n - 1); return n > 0; });
  };
  const kept = shared(was), order = shared(now);
  return { unit: 'marks', before: was.length, after: now.length, kept: kept.length, reordered: kept.some((mark, i) => mark !== order[i]), ...(size.join() !== sizeWas.join() && { size, resizedFrom: sizeWas }) };
}

/** Pixels that differ by more than PIXEL_LEVELS, the box that holds them, [left, top, right, bottom], its last pixels included, and `near`, the pixels that differ by less. */
function pngChange(before, after) {
  const was = png(before), now = png(after), size = [now.width, now.height];
  if (was.width !== now.width || was.height !== now.height) return { unit: 'pixels', size, resizedFrom: [was.width, was.height] };
  const a = was.rgba(), b = now.rgba();
  let changed = 0, near = 0, box = null;
  for (let i = 0; i < b.length; i += 4) {
    let most = 0;
    for (let c = i; c < i + 4; c++) most = Math.max(most, Math.abs(a[c] - b[c]));
    if (most <= PIXEL_LEVELS) { if (most) near++; continue; }
    const x = (i / 4) % now.width, y = Math.floor(i / 4 / now.width);
    box = union(box, [x, y, x, y]);
    changed++;
  }
  return { unit: 'pixels', size, changed, near, box };
}

const union = (a, b) => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b);

// Serialized into the page, where /file holds the earlier film and then the
// later one. For each named frame, the box of the tiles whose mean difference
// is over `levels`, or null.
async function filmBoxes(split, frames, hz, tile, levels) {
  const all = new Uint8Array(await (await fetch('/file')).arrayBuffer());
  const open = async (bytes) => {
    const video = document.createElement('video');
    video.muted = true;
    video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('edition: the film does not decode in this browser'));
    });
    return video;
  };
  const films = [await open(all.subarray(0, split)), await open(all.subarray(split))];
  const W = films[1].videoWidth, H = films[1].videoHeight;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  // Sought and read as tools/replay.js does: a seek can report done before its frame can be read.
  const picture = async (video, frame) => {
    const sought = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 10000);
      video.onseeked = () => { clearTimeout(timer); resolve(true); };
      video.currentTime = (frame + 0.5) / hz;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    let held = null;
    for (let tries = 0; sought && !held && tries < 100; tries++) {
      if (tries) await new Promise((resolve) => setTimeout(resolve, 20));
      try { held = new VideoFrame(video); } catch (e) { if (e.name !== 'InvalidStateError') throw e; }
    }
    if (!held) throw new Error('edition: the browser could not read frame ' + (frame + 1) + ' of a film to compare it');
    try { g.drawImage(held, 0, 0); } finally { held.close(); }
    return g.getImageData(0, 0, W, H).data;
  };
  const rows = [];
  for (const frame of frames) {
    const a = await picture(films[0], frame), b = await picture(films[1], frame);
    let box = null;
    for (let top = 0; top < H; top += tile) for (let left = 0; left < W; left += tile) {
      const right = Math.min(W, left + tile), bottom = Math.min(H, top + tile);
      let sum = 0;
      for (let y = top; y < bottom; y++) for (let i = 4 * (y * W + left); i < 4 * (y * W + right); i += 4) for (let c = i; c < i + 3; c++) sum += Math.abs(b[c] - a[c]);
      if (sum / (3 * (right - left) * (bottom - top)) <= levels) continue;
      box = box ? [Math.min(box[0], left), Math.min(box[1], top), Math.max(box[2], right - 1), Math.max(box[3], bottom - 1)] : [left, top, right - 1, bottom - 1];
    }
    rows.push(box);
  }
  return rows;
}

function readFilm(bytes) {
  const { tracks } = readMp4(bytes);
  const video = tracks.find((t) => t.kind === 'vide'), audio = tracks.find((t) => t.kind === 'soun');
  const samples = (track) => track.positions.map((at, i) => bytes.subarray(at, at + track.sizes[i]));
  const sound = audio && createHash('sha256').update(audio.entry);
  if (sound) for (const sample of samples(audio)) sound.update(sample);
  return { video, frames: samples(video), hz: video.timescale / video.deltas[0][1], sound: sound && sound.digest('hex') };
}

/**
 * Two MP4 films. One browser encodes one film to the same bytes every time, so
 * equal bytes are an equal soundtrack or an equal frame, and the frames before
 * the first unequal one need no browser. From there on, up to FILM_FRAMES are
 * decoded and compared through `open`, check-browser's withEdge. Frames count
 * from 1, as edition --frame counts them. The box is in the piece's own units,
 * `width` of them across the picture, rounded outwards.
 */
async function filmChange(before, after, open, width) {
  const was = readFilm(before), now = readFilm(after);
  const change = {
    unit: 'frames', before: was.frames.length, after: now.frames.length, hz: now.hz,
    sound: was.sound === now.sound ? (now.sound ? 'identical' : 'none') : !was.sound ? 'added' : !now.sound ? 'removed' : 'changed',
  };
  const size = [now.video.width, now.video.height];
  if (was.video.width !== size[0] || was.video.height !== size[1]) return { ...change, size, resizedFrom: [was.video.width, was.video.height] };
  if (was.hz !== now.hz) return { ...change, size, retimedFrom: was.hz };
  const shared = Math.min(was.frames.length, now.frames.length);
  // Samples lie in the order they decode in, which is the order they show in unless the track is reordered.
  const inOrder = !was.video.reordered && !now.video.reordered && Buffer.from(was.video.avcC).equals(now.video.avcC);
  let identical = 0;
  while (inOrder && identical < shared && was.frames[identical].equals(now.frames[identical])) identical++;
  Object.assign(change, { size, identical, compared: 0, changed: [], box: null });
  const later = shared - identical;
  if (!later) return change;
  const count = Math.min(FILM_FRAMES, later);
  const frames = Array.from({ length: count }, (_, k) => identical + (count > 1 ? Math.round(k * (later - 1) / (count - 1)) : 0));
  const page = '<!doctype html><meta charset="utf-8"><title>edition</title>';
  const rows = await open(page, { command: 'edition', file: Buffer.concat([before, after]), timeoutMs: TIMEOUT_MS + frames.length * 1000 }, async (client, context) => {
    await waitFor(client, context, 'document.readyState === "complete"');
    context.phase = 'comparing two films';
    const found = await evaluate(client, `(${filmBoxes})(${[before.length, JSON.stringify(frames), now.hz, TILE, TILE_LEVELS].join(', ')})`);
    pageErrors(client, context);
    return found;
  });
  change.compared = rows.length;
  rows.forEach((box, i) => {
    if (!box) return;
    change.changed.push(frames[i] + 1);
    change.box = union(change.box, box);
  });
  const scale = size[0] / (width ?? size[0]);
  if (change.box) change.box = change.box.map((v, i) => (i < 2 ? Math.floor(v / scale) : Math.ceil((v + 1) / scale) - 1));
  return change;
}

/**
 * The change between two saved files of one `format`. Both are finished work
 * by then, so a comparison that cannot run is reported as `unknown`, with its
 * cause, and never as an error of the save.
 */
async function compareFiles(format, before, after, { limit = COMPARE_BYTES, open = require('../warm-edge.js').freshEdge, width } = {}) {
  try {
    const bytes = fs.statSync(before).size + fs.statSync(after).size;
    if (bytes > limit) return { unknown: `the two files hold ${bytes} bytes, over the limit of ${limit}` };
    const [was, now] = [before, after].map((file) => fs.readFileSync(file));
    if (format === 'svg') return svgChange(was.toString('utf8'), now.toString('utf8'));
    return format === 'png' ? pngChange(was, now) : await filmChange(was, now, open, width);
  } catch (error) {
    return { unknown: error.message.split('\n')[0] };
  }
}

const SOUND = { identical: ' The soundtrack is identical.', changed: ' The soundtrack changed.', added: ' It gained a soundtrack.', removed: ' It lost its soundtrack.' };
const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** `change` as a sentence that names the earlier version `name`. */
function describe(change, name) {
  const says = (text) => `Compared with ${name}: ${text}${SOUND[change.sound] ?? ''}`;
  const { unit, size, resizedFrom, before, after, box } = change;
  const inside = box && `inside x ${box[0]} to ${box[2]}, y ${box[1]} to ${box[3]}`;
  if (change.unknown) return says(`UNKNOWN, the two were not measured: ${change.unknown}.`);
  if (unit === 'marks') {
    const { kept, reordered } = change;
    const order = (reordered ? ' Some are painted in another order.' : '') + (resizedFrom ? ` The sheet went from ${resizedFrom.join(' x ')} to ${size.join(' x ')}.` : '');
    const all = before === 1 ? 'its one mark' : `all ${plural(before, 'mark')}`;
    if (kept === before && kept === after) return says(`${all} ${before === 1 ? 'is' : 'are'} the same.${order || ' The picture did not change.'}`);
    return says(`${kept === before ? all : `${kept} of its ${plural(before, 'mark')}`} stayed exactly the same${kept === before ? '' : `, ${before - kept} removed`}${kept === after ? '' : `, ${after - kept} added`}.${order}`);
  }
  if (resizedFrom) return says(`the picture went from ${resizedFrom.join(' x ')} to ${size.join(' x ')} pixels, so nothing in it was compared.`);
  if (unit === 'pixels') {
    const { changed, near } = change;
    if (!changed) return says(near ? `no pixel changed by more than ${PIXEL_LEVELS} levels of 255.` : 'every pixel is exactly the same.');
    const kept = 100 * (1 - changed / (size[0] * size[1]));
    return says(`${kept > 99.9 ? 'over 99.9' : kept.toFixed(1)}% of the pixels stayed ${near ? `the same to within ${PIXEL_LEVELS} levels of 255` : 'exactly the same'}, and every ${near ? 'larger ' : ''}change is ${inside}.`);
  }
  const { hz, identical, compared, changed, retimedFrom } = change;
  const length = before / (retimedFrom ?? hz) === after / hz ? '' : ` It runs ${(after / hz).toFixed(2)} s instead of ${(before / (retimedFrom ?? hz)).toFixed(2)} s.`;
  if (retimedFrom) return says(`the film went from ${retimedFrom} to ${hz} frames a second, so its frames were not compared.${length}`);
  if (!compared) return says(`${before === after ? 'every frame is' : `the ${plural(identical, 'frame')} they share are`} identical.${length}`);
  const start = identical ? `the first ${identical === 1 ? 'frame is' : `${identical} frames are`} identical. Of ${compared} later` : `of ${compared}`;
  return says(`${start} frames compared, ${changed.length ? `${changed.length} changed, ${inside}` : `none changed by more than ${TILE_LEVELS} levels of 255`}.${length}`);
}

module.exports = { marksOf, svgChange, pngChange, filmChange, filmBoxes, compareFiles, describe };
