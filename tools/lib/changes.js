'use strict';

/*@LAYOUT_INDEX
 * What stayed and what changed between two saved versions of one artwork.
 *   svgFacts      how many marks an SVG holds, and whether any shows on its sheet
 *   svgChange     marks, matched one by one in Node, whatever order they are in, and where the others are
 *   pngChange     pixels, compared in Node, past the noise of a GPU redraw
 *   filmChange    encoded frames and sound in Node, then decoded frames in Edge
 *   compareFiles  picks one of them by format, up to COMPARE_BYTES
 *   describe      one sentence for each, naming what was not compared
 *   earlier       the file a command's --against names, checked before it draws
 */

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { png } = require('./native-read.js');
const { TIMEOUT_MS, evaluate, waitFor, pageErrors } = require('./edge-cdp.js');
const { seekFrame, withSeekFrame } = require('./film-frame.js');
const { readMp4 } = require('../../core/film.js');
const { inkBox } = require('../../core/surface-vector.js');

// Both files are held in memory, so two larger ones are left uncompared.
const COMPARE_BYTES = 512 * 1024 * 1024;
// Two draws of one picture on a GPU canvas differ by up to this many levels (tools/replay.js measures it).
const PIXEL_LEVELS = 4;
// Frames decoded from two films are compared in square tiles, each a square of
// four cells whose colours are averaged first: a codec moves one pixel by
// dozens of levels, up in one place and down in the next, and a cell by few.
// Measured in installed Edge on a film of rain over textured houses drawn
// again with four gulls added, at 1920 x 1080 and 30 frames a second: away
// from the gulls no tile of 24 frames moved by more than 2.7 levels at the
// default size, 5.2 at 8 Mbit/s and 6.5 at 4 Mbit/s, and half the gulls' own
// tiles moved by over 19.
const TILE = 16;
const TILE_LEVELS = 7;
const FILM_FRAMES = 48;
// The changed stretches of a film, or the places of marks, a sentence names one
// by one. The record holds every stretch, and one box round all the marks.
const STRETCHES = 6;

/** The painted marks of an SVG this library wrote, each `{ clips, tag }` with the clips and gradients it draws through in place of their numbered names. */
function paintedIn(svg) {
  const defs = new Map();
  for (const [whole, , id] of svg.matchAll(/<(clipPath|linearGradient|radialGradient) id="([^"]+)".*?<\/\1>/gs)) defs.set(id, whole.replace(` id="${id}"`, ''));
  const resolved = (tag) => tag.replace(/url\(#([^)]+)\)/g, (name, id) => defs.get(id) ?? name);
  const marks = [], clips = [];
  for (const [tag] of svg.slice(svg.lastIndexOf('</defs>') + 1).matchAll(/<(?:rect|path) [^>]*\/>|<g [^>]*>|<\/g>/g)) {
    if (tag === '</g>') clips.pop();
    else if (tag.startsWith('<g ')) clips.push(resolved(tag));
    else marks.push({ clips: [...clips], tag: resolved(tag) });
  }
  return marks;
}

/** A painted mark as one text, equal for two marks that paint the same. */
const textOf = ({ clips, tag }) => clips.join('') + tag;

/** A box, [left, top, right, bottom], that holds every point of the path data `d`: a curve by its control points, an arc by its two radii. */
function pathBox(d) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [, command, list] of d.matchAll(/([MLCA])([^MLCAZ]*)/g)) {
    const v = (list.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/g) ?? []).map(Number);
    const reach = command === 'A' ? 2 * Math.max(v[0], v[1]) : 0;
    for (let i = command === 'A' ? 5 : 0; i + 1 < v.length; i += 2) {
      box[0] = Math.min(box[0], v[i] - reach); box[1] = Math.min(box[1], v[i + 1] - reach);
      box[2] = Math.max(box[2], v[i] + reach); box[3] = Math.max(box[3], v[i + 1] + reach);
    }
  }
  return box;
}

const attribute = (tag, name) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];

/** A box that holds all a path can paint, quick to find and often too large. */
function looseBox(tag) {
  // A mitred corner reaches past its line by up to the limit, 10 unless the mark says so.
  const pad = attribute(tag, 'stroke') === undefined ? 0 : Number(attribute(tag, 'stroke-width') ?? 1) / 2 * Math.max(2, Number(attribute(tag, 'stroke-miterlimit') ?? 10));
  const [left, top, right, bottom] = pathBox(attribute(tag, 'd'));
  return [left - pad, top - pad, right + pad, bottom + pad];
}

/** The width and height of the sheet in the units its marks are drawn in, or null. */
const drawnOn = (svg) => /^<svg [^>]*viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)?.slice(1).map(Number) ?? null;

/** The part of the `w` x `h` sheet a mark can show in, through its clips, or null when it cannot show; `boxOf` gives the box of one path. */
function shownBox({ clips, tag }, [w, h], boxOf) {
  const paint = attribute(tag, 'stroke') === undefined ? 'fill' : 'stroke';
  if (attribute(tag, paint) === 'transparent' || attribute(tag, paint + '-opacity') === '0') return null;
  let seen = [0, 0, w, h];
  for (const part of [tag, ...clips]) {
    // The one mark without path data is the sheet's own ground.
    if (attribute(part, 'd') === undefined) continue;
    const box = boxOf(part);
    seen = [Math.max(seen[0], box[0]), Math.max(seen[1], box[1]), Math.min(seen[2], box[2]), Math.min(seen[3], box[3])];
  }
  return seen[0] < seen[2] && seen[1] < seen[3] ? seen : null;
}

/**
 * Where `marks` show on their sheet: how many do, the boxes of the first
 * STRETCHES of them in the order painted, and one box round all. Boxes are in
 * the piece's units, rounded outwards. A path another program wrote in a form
 * this library does not is placed no closer than the sheet.
 */
function placesOf(marks, sheet) {
  const boxOf = (tag) => (/^M[MLCAZ0-9e+ .-]*$/.test(attribute(tag, 'd')) ? inkBox(tag) : [0, 0, ...sheet]);
  const boxes = marks.map((mark) => shownBox(mark, sheet, boxOf)).filter(Boolean).map((box) => box.map((v, i) => (i < 2 ? Math.floor(v) : Math.ceil(v))));
  return { shown: boxes.length, places: boxes.slice(0, STRETCHES), box: boxes.reduce(union, null) };
}

/**
 * `{ marks }`, how many marks an SVG this library wrote paints, with
 * `showing: 0` when it paints some and none can show: each is wholly
 * transparent, or lies outside the sheet or a clip it draws through. Boxes
 * decide, so a mark they cannot rule out counts as showing.
 */
function svgFacts(svg) {
  const marks = paintedIn(svg), sheet = drawnOn(svg);
  return { marks: marks.length, ...(marks.length > 0 && sheet && !marks.some((mark) => shownBox(mark, sheet, looseBox)) && { showing: 0 }) };
}

/** The width and height an SVG's root states, with their units. */
const sheetOf = (svg) => { const root = /^<svg [^>]*>/.exec(svg)?.[0] ?? ''; return ['width', 'height'].map((name) => new RegExp(` ${name}="([^"]*)"`).exec(root)?.[1]); };

/** How many marks `after` shares with `before`, repeats counted, whether the shared ones are painted in another order, where the `removed` and the `added` ones show, and the sheet's size when it changed. */
function svgChange(before, after) {
  const size = sheetOf(after), sizeWas = sheetOf(before);
  const was = paintedIn(before), now = paintedIn(after), wasTexts = was.map(textOf), nowTexts = now.map(textOf);
  const count = (marks) => marks.reduce((all, mark) => all.set(mark, (all.get(mark) ?? 0) + 1), new Map());
  const inWas = count(wasTexts), inNow = count(nowTexts);
  const split = (marks, texts) => {
    const left = new Map([...inWas].map(([text, n]) => [text, Math.min(n, inNow.get(text) ?? 0)])), shared = [], alone = [];
    texts.forEach((text, i) => { const n = left.get(text) ?? 0; if (n) { left.set(text, n - 1); shared.push(text); } else alone.push(marks[i]); });
    return { shared, alone };
  };
  const { shared: kept, alone: removed } = split(was, wasTexts), { shared: order, alone: added } = split(now, nowTexts);
  const places = (key, marks, svg) => { const sheet = marks.length ? drawnOn(svg) : null; return sheet && { [key]: placesOf(marks, sheet) }; };
  return { unit: 'marks', before: was.length, after: now.length, kept: kept.length, reordered: kept.some((mark, i) => mark !== order[i]), ...places('removed', removed, before), ...places('added', added, after), ...(size.join() !== sizeWas.join() && { size, resizedFrom: sizeWas }) };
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

// Serialized into the page with seekFrame, where /file holds the earlier film and
// then the later one. For each named frame, the box of the cells that moved by more than
// `levels` in the tiles that did, or null.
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
  const picture = async (video, frame) => {
    const { frame: held } = await seekFrame(video, (frame + 0.5) / hz, frame / hz);
    if (!held) throw new Error('edition: the browser could not read frame ' + (frame + 1) + ' of a film to compare it');
    try { g.drawImage(held, 0, 0); } finally { held.close(); }
    return g.getImageData(0, 0, W, H).data;
  };
  const rows = [];
  for (const frame of frames) {
    const a = await picture(films[0], frame), b = await picture(films[1], frame);
    let box = null;
    for (let top = 0; top < H; top += tile) for (let left = 0; left < W; left += tile) {
      const cells = [];
      for (let y = top; y < Math.min(H, top + tile); y += tile / 2) for (let x = left; x < Math.min(W, left + tile); x += tile / 2) {
        const right = Math.min(W, x + tile / 2), bottom = Math.min(H, y + tile / 2), sums = [0, 0, 0];
        for (let row = y; row < bottom; row++) for (let i = 4 * (row * W + x); i < 4 * (row * W + right); i += 4) for (let c = 0; c < 3; c++) sums[c] += b[i + c] - a[i + c];
        cells.push({ x, y, right, bottom, moved: sums.reduce((all, sum) => all + Math.abs(sum), 0) / (3 * (right - x) * (bottom - y)) });
      }
      if (cells.reduce((all, cell) => all + cell.moved, 0) / cells.length <= levels) continue;
      for (const { x, y, right, bottom, moved } of cells) {
        if (moved > levels) box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], right - 1), Math.max(box[3], bottom - 1)] : [x, y, right - 1, bottom - 1];
      }
    }
    rows.push(box);
  }
  return rows;
}

/** The body of an MPEG-4 descriptor of type `tag`, or null. Its length takes one byte or more, seven bits in each. */
function descriptor(bytes, tag) {
  if (bytes[0] !== tag) return null;
  let at = 1, length = 0;
  do length = length * 128 + (bytes[at] & 127); while (bytes[at++] & 128);
  return bytes.subarray(at, at + length);
}

/**
 * What a sound track's decoder is told. Each tool writes its own sample entry
 * around it, with another bitrate or one more box for the same sound. A codec
 * whose settings are not read here gives its whole entry.
 */
function decoderSettings(entry) {
  const bytes = Buffer.from(entry);
  for (let at = 36, size; at + 8 <= bytes.length && (size = bytes.readUInt32BE(at)) >= 8; at += size) {
    const kind = bytes.toString('latin1', at + 4, at + 8), body = bytes.subarray(at + 8, at + size);
    if (kind === 'dOps') return body;
    if (kind !== 'esds') continue;
    // The stream's descriptor opens with its id and flags, and the decoder's inside it with 13 bytes of type and rates.
    const stream = descriptor(body.subarray(4), 3), decoder = stream && descriptor(stream.subarray(3), 4);
    const settings = decoder && descriptor(decoder.subarray(13), 5);
    if (settings) return settings;
  }
  return bytes;
}

/**
 * When a track is heard, in milliseconds: where each packet starts in it, then
 * where and for how long each edit plays it, at what rate, one after the other.
 * Without an edit list all of it plays from its start. An empty edit, which
 * plays nothing, starts a second before it, where no packet can.
 */
function heardAt({ deltas, timescale, edits }, movie) {
  const times = [];
  let end = 0;
  for (const [count, delta] of deltas) for (let i = 0; i < count; i++) { times.push(end * 1000 / timescale); end += delta; }
  const whole = [{ mediaTime: 0, duration: end * movie.timescale / timescale, rate: 1 }];
  for (const { mediaTime, duration, rate } of edits ?? whole) times.push(mediaTime < 0 ? -1000 : mediaTime * 1000 / timescale, duration * 1000 / movie.timescale, rate * 1000);
  return times;
}

/** Two sound tracks a decoder plays alike: equal packets, equal settings, and every time within the millisecond some tools round to. */
const sameSound = (a, b) => a.digest === b.digest && a.times.length === b.times.length && a.times.every((time, i) => Math.abs(time - b.times[i]) <= 1);

function readFilm(bytes) {
  const { tracks, movie } = readMp4(bytes);
  const video = tracks.find((t) => t.kind === 'vide'), audio = tracks.find((t) => t.kind === 'soun');
  const samples = (track) => track.positions.map((at, i) => bytes.subarray(at, at + track.sizes[i]));
  const digest = audio && [decoderSettings(audio.entry), ...samples(audio)].reduce((all, part) => all.update(part), createHash('sha256').update(audio.sizes.join())).digest('hex');
  return { video, frames: samples(video), hz: video.timescale / video.deltas[0][1], sound: audio && { digest, times: heardAt(audio, movie) } };
}

/**
 * Where two films of `shared` frames can show different pictures: `runs`, each
 * [first, last], and `edges`, the frames whose own bytes differ. A frame is
 * drawn over the ones before it back to its key frame, so after an unequal
 * frame every picture is in doubt until a key frame with equal bytes. Films
 * not stored in the order they show are in doubt from end to end.
 */
function doubtful(was, now, shared) {
  const inOrder = !was.video.reordered && !now.video.reordered && Buffer.from(was.video.avcC).equals(now.video.avcC);
  const starts = [was, now].map(({ video }) => video.keys && new Set(video.keys));
  const runs = [], edges = [];
  let doubt = false;
  for (let i = 0; i < shared; i++) {
    if (!inOrder || !was.frames[i].equals(now.frames[i])) { edges.push(i); doubt = true; }
    else if (starts.every((keys) => !keys || keys.has(i + 1))) doubt = false;
    if (!doubt) continue;
    if (runs.at(-1)?.[1] === i - 1) runs.at(-1)[1] = i;
    else runs.push([i, i]);
  }
  return { runs, edges };
}

/** The stretches of `runs` that hold no frame of the set `seen`, each [first, last]. */
function unlooked(runs, seen) {
  const out = [];
  for (const [first, last] of runs) {
    for (let i = first, from = first; i <= last + 1; i++) {
      if (i <= last && !seen.has(i)) continue;
      if (i > from) out.push([from, i - 1]);
      from = i + 1;
    }
  }
  return out;
}

const lengthOf = ([first, last]) => last - first + 1;

/**
 * Up to `most` frames of `runs` to look at, in order. Where few bytes differ, a
 * change starts or ends at one of `edges`, so each is looked at with the frame
 * before it, and so is the last frame of each run. The rest are shared among
 * the runs by length, at even steps from the first frame of each, and what is
 * left over goes to the middle of the longest stretch still not looked at.
 */
function framesToSee({ runs, edges }, most = FILM_FRAMES) {
  if (!runs.length) return [];
  const firsts = new Set(runs.map(([first]) => first));
  const near = new Set([...edges.flatMap((i) => (firsts.has(i) ? [i] : [i - 1, i])), ...runs.map(([, last]) => last)]);
  const chosen = near.size <= most / 2 ? near : new Set();
  const left = most - chosen.size;
  // More runs than frames to look at: even steps through all of them end to end, so a long run is never passed over for short ones.
  if (runs.length > left) {
    const total = runs.reduce((all, run) => all + lengthOf(run), 0);
    let at = 0, before = 0;
    return Array.from({ length: left }, (_, k) => {
      const step = Math.floor(k * total / left);
      while (step >= before + lengthOf(runs[at])) before += lengthOf(runs[at++]);
      return runs[at][0] + step - before;
    });
  }
  const shares = runs.map((run) => ({ first: run[0], length: lengthOf(run), count: 1 }));
  for (let n = shares.length; n < left; n++) {
    const widest = shares.reduce((a, b) => (b.length / b.count > a.length / a.count ? b : a));
    if (widest.count === widest.length) break;
    widest.count++;
  }
  for (const { first, length, count } of shares) for (let k = 0; k < count; k++) chosen.add(first + Math.floor(k * length / count));
  while (chosen.size < most) {
    const rest = unlooked(runs, chosen);
    if (!rest.length) break;
    const [first, last] = rest.reduce((a, b) => (lengthOf(b) > lengthOf(a) ? b : a));
    chosen.add(Math.floor((first + last) / 2));
  }
  return [...chosen].sort((a, b) => a - b);
}

/**
 * Two MP4 films. One browser encodes one film to the same bytes every time, so
 * equal bytes back to a key frame are an equal frame, or an equal soundtrack
 * when they are heard at equal times, and need no browser. Of the others, up to
 * FILM_FRAMES are decoded and compared through `open`, check-browser's withEdge.
 * `stretches` holds each run of changed frames with its own box, no unchanged
 * frame seen inside it, and `seen`, how many of its frames were looked at. `unseen` counts the frames not looked at and `gap` the
 * most of them in a row. Frames
 * count from 1, as edition --frame counts them. Boxes are as inPiece leaves them.
 */
async function filmChange(before, after, open, width) {
  const was = readFilm(before), now = readFilm(after);
  const change = {
    unit: 'frames', before: was.frames.length, after: now.frames.length, hz: now.hz,
    sound: !was.sound ? (now.sound ? 'added' : 'none') : !now.sound ? 'removed' : sameSound(was.sound, now.sound) ? 'identical' : 'changed',
  };
  const size = [now.video.width, now.video.height];
  if (was.video.width !== size[0] || was.video.height !== size[1]) return { ...change, size, resizedFrom: [was.video.width, was.video.height] };
  if (was.hz !== now.hz) return { ...change, size, retimedFrom: was.hz };
  const shared = Math.min(was.frames.length, now.frames.length);
  const doubt = doubtful(was, now, shared), { runs } = doubt;
  const same = shared - runs.reduce((all, [first, last]) => all + last - first + 1, 0);
  Object.assign(change, { size, identical: runs[0]?.[0] ?? shared, same, compared: 0, changed: [], box: null, stretches: [] });
  if (!runs.length) return change;
  const frames = framesToSee(doubt);
  const passed = unlooked(runs, new Set(frames)).map(lengthOf);
  Object.assign(change, { unseen: passed.reduce((all, n) => all + n, 0), gap: passed.reduce((most, n) => Math.max(most, n), 0) });
  const page = '<!doctype html><meta charset="utf-8"><title>edition</title>';
  const rows = await open(page, { command: 'edition', file: Buffer.concat([before, after]), timeoutMs: TIMEOUT_MS + frames.length * 1000 }, async (client, context) => {
    await waitFor(client, context, 'document.readyState === "complete"');
    context.phase = 'comparing two films';
    const found = await evaluate(client, `${withSeekFrame(filmBoxes)}(${[before.length, JSON.stringify(frames), now.hz, TILE, TILE_LEVELS].join(', ')})`);
    pageErrors(client, context);
    return found;
  });
  change.compared = rows.length;
  const runOf = (frame) => runs.findIndex(([, last]) => frame <= last);
  rows.forEach((box, i) => {
    if (!box) return;
    const frame = frames[i] + 1;
    change.changed.push(frame);
    change.box = union(change.box, box);
    const open = i > 0 && rows[i - 1] && runOf(frames[i - 1]) === runOf(frames[i]) && change.stretches.at(-1);
    if (open) Object.assign(open, { to: frame, seen: open.seen + 1, box: union(open.box, box) });
    else change.stretches.push({ from: frame, to: frame, seen: 1, box });
  });
  return inPiece(change, width);
}

/** `change` with its boxes in the piece's own units, `width` of them across the picture, rounded outwards. */
function inPiece(change, width = change.size[0]) {
  const scale = change.size[0] / width;
  for (const held of [change, ...(change.stretches ?? [])]) if (held.box) held.box = held.box.map((v, i) => (i < 2 ? Math.floor(v / scale) : Math.ceil((v + 1) / scale) - 1));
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
    return format === 'png' ? inPiece(pngChange(was, now), width) : await filmChange(was, now, open, width);
  } catch (error) {
    return { unknown: error.message.split('\n')[0] };
  }
}

const SOUND = { identical: ' The soundtrack is identical.', changed: ' The soundtrack changed or was encoded again.', added: ' It gained a soundtrack.', removed: ' It lost its soundtrack.' };
const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** `change` as a sentence that names the earlier version `name`. */
function describe(change, name) {
  const says = (text) => `Compared with ${name}: ${text}${SOUND[change.sound] ?? ''}`;
  const { unit, size, resizedFrom, before, after, box } = change;
  const within = (b) => `inside x ${b[0]} to ${b[2]}, y ${b[1]} to ${b[3]}`, inside = box && within(box);
  if (change.unknown) return says(`UNKNOWN, the two were not measured: ${change.unknown}.`);
  if (unit === 'marks') {
    const { kept, reordered } = change;
    const order = (reordered ? ' Some are painted in another order.' : '') + (resizedFrom ? ` The sheet went from ${resizedFrom.join(' x ')} to ${size.join(' x ')}.` : '');
    const where = (word, found, count) => {
      if (!found) return '';
      const named = found.places.map(within);
      if (found.shown > named.length) named.push(`and ${found.shown - named.length} more, all ${within(found.box)}`);
      if (found.shown < count) named.push(found.shown ? `${count - found.shown} out of sight` : 'none shows on the sheet');
      return ` ${word}: ${named.join('; ')}.`;
    };
    const all = before === 1 ? 'its one mark' : `all ${plural(before, 'mark')}`;
    if (kept === before && kept === after) return says(`${all} ${before === 1 ? 'is' : 'are'} the same.${order || ' The picture did not change.'}`);
    return says(`${kept === before ? all : `${kept} of its ${plural(before, 'mark')}`} stayed exactly the same${kept === before ? '' : `, ${before - kept} removed`}${kept === after ? '' : `, ${after - kept} added`}.${where('Removed', change.removed, before - kept)}${where('Added', change.added, after - kept)}${order}`);
  }
  if (resizedFrom) return says(`the picture went from ${resizedFrom.join(' x ')} to ${size.join(' x ')} pixels, so nothing in it was compared.`);
  if (unit === 'pixels') {
    const { changed, near } = change;
    if (!changed) return says(near ? `no pixel changed by more than ${PIXEL_LEVELS} levels of 255.` : 'every pixel is exactly the same.');
    const kept = 100 * (1 - changed / (size[0] * size[1]));
    return says(`${kept > 99.9 ? 'over 99.9' : kept.toFixed(1)}% of the pixels stayed ${near ? `the same to within ${PIXEL_LEVELS} levels of 255` : 'exactly the same'}, and every ${near ? 'larger ' : ''}change is ${inside}.`);
  }
  const { hz, identical, same, compared, changed, stretches, unseen, gap, retimedFrom } = change;
  const length = before / (retimedFrom ?? hz) === after / hz ? '' : ` It runs ${(after / hz).toFixed(2)} s instead of ${(before / (retimedFrom ?? hz)).toFixed(2)} s.`;
  if (retimedFrom) return says(`the film went from ${retimedFrom} to ${hz} frames a second, so its frames were not compared.${length}`);
  if (!compared) return says(`${before === after ? 'every frame is' : `the ${plural(identical, 'frame')} they share are`} identical.${length}`);
  const start = same > identical ? `${same} of the ${Math.min(before, after)} frames are identical. Of ${compared} other`
    : identical ? `the first ${identical === 1 ? 'frame is' : `${identical} frames are`} identical. Of ${compared} later` : `of ${compared}`;
  const named = stretches.slice(0, STRETCHES).map(({ from, to, seen, box: b }) => `${from === to ? `frame ${from}` : `frames ${from} to ${to}`}${seen <= to - from ? ` (${seen} looked at)` : ''} ${within(b)}`);
  if (stretches.length > STRETCHES) named.push(`and ${stretches.length - STRETCHES} more up to frame ${changed.at(-1)}, all ${inside}`);
  const limit = unseen ? ` Another ${plural(unseen, 'frame')} that may differ ${unseen === 1 ? 'was' : 'were'} not looked at, so a change that lasts ${gap === 1 ? 'one frame' : `${gap} frames or fewer`} can be missed.` : '';
  return says(`${start} frames compared, ${changed.length || 'none'} changed by more than ${TILE_LEVELS} levels of 255${named.length ? `: ${named.join('; ')}` : ''}.${limit}${length}`);
}

/**
 * The earlier file `text` names from `cwd`, for a command about to write `file`.
 * It is checked before anything is drawn: it exists, holds the same format, and
 * is not the file about to be replaced, which would leave nothing to compare.
 */
function earlier(text, file, cwd, refuse) {
  const at = path.resolve(cwd, text), kind = path.extname(file).toLowerCase();
  if (path.extname(at).toLowerCase() !== kind) throw refuse(`--against takes an earlier ${kind} file, as the new one is, got ${text}`);
  if (!fs.statSync(at, { throwIfNoEntry: false })?.isFile()) throw refuse('--against names no file: ' + text);
  if (fs.existsSync(file) && fs.realpathSync.native(at) === fs.realpathSync.native(file)) throw refuse('--against names the file this would replace; give the new one another name with --out');
  return at;
}

module.exports = { svgFacts, framesToSee, svgChange, pngChange, filmChange, filmBoxes, compareFiles, describe, earlier };
