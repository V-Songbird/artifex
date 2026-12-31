#!/usr/bin/env node
'use strict';

// Join MP4 films that Artifex exported into one film, without encoding again.
//
// A long film is made scene by scene, since one tab cannot hold minutes of
// frames and sound at once. Each scene's film is read with core/film.js's
// reader, checked as the export checks it, and its samples are copied into one
// video track and one soundtrack written by the same writer. The films must
// share their size, frame rate and codec configurations, so one decoder plays
// every scene; any other film is refused by name.
//
// THE PICTURES JOIN EXACTLY. Every scene starts on a keyframe, so its frames
// follow the scene before on the one frame grid.
//
// THE SOUND JOINS ON A PACKET. Each scene's soundtrack opens with its encoder's
// priming, which its own edit list skipped. One soundtrack has one edit, which
// skips the first scene's priming; every later scene drops the whole packets of
// its priming instead, and the scene before it is cut on a packet boundary so
// that the later scene's sound starts on its first frame or up to one packet
// after it, never before. A codec decodes a packet from the one before it as
// well, so the first packet after a join mixes the end of one scene into the
// start of the next, like a crossfade one packet long; an Opus decoder also
// predicts each packet's band energies from the packets before it, so the
// scene before colours up to SETTLE.Opus packets after the join. The joined
// manifest records where each scene's sound starts and which of its samples
// lie past that, the samples replay judges.
//
// THE FILM STREAMS. The command holds no film whole: it reads each film's boxes,
// writes the joined film's, then copies every sample from its scene as it goes,
// so a long film needs about the memory of its sample tables, not of its bytes.
//
// WITH --joins IT READS EACH JOIN, once the joined film is written. Installed
// Edge decodes the frames from two seconds before each join to two seconds
// after it, from the keyframe before them; the last frame before and the first
// after are measured as a cut by joinCut from tools/contact-sheet.js, and
// core/flash.js's counter runs across the join as one stretch. It reports and
// never fails.
//
//   npm run stitch -- a.mp4 b.mp4 c.mp4 -o film.mp4 [--joins]

const fs = require('node:fs');
const path = require('node:path');
const { readMp4, muxMp4, writeMp4, filmCheck } = require('../core/film.js');
const { flashNote } = require('../core/flash.js');
const { callerDirectory } = require('./piece-input.js');
const { success, cli } = require('./record.js');
const { beside, replace } = require('./lib/save.js');

const USAGE = 'usage: artifex stitch <a.mp4> <b.mp4> [more.mp4 ...] -o <out.mp4> [--json] [--joins]';

// --joins measures the last frame before a join and the first after it at most
// this many pixels wide.
const JOIN_WIDTH = 320;

// The writer's box sizes and chunk offsets are 32-bit; this much is left for
// everything ahead of the media.
const MAX_MEDIA = 2 ** 32 - 2 ** 24;

// How many packets after a join the scene before still reaches, by codec.
// Measured in installed Edge 153: past its first packet, an AAC scene decoded
// to the same samples it decodes to in its own film. An Opus scene of speech
// after drums decoded 10 to 15 dB further from its render than in its own film
// over its first 100 ms, and within 0.1 dB of its own film's decode from 200 ms.
const SETTLE = { mp4a: 1, Opus: 10 };

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
/** Run-length pairs [count, value] as one value per sample. */
const expand = (runs) => runs.flatMap(([n, v]) => Array(n).fill(v));
const codecName = (track) => (track.codec === 'mp4a' ? 'AAC' : track.codec);

/**
 * A film as the joiner reads it: `bytes` held whole, or a file on disk read a
 * sample at a time. Its `head` holds every box ahead of the media data, or the
 * whole file when the media data is not its last box; `close` lets the file go.
 */
function source(film) {
  if (film.bytes) {
    const { bytes } = film;
    return { name: film.name, head: bytes, size: bytes.length, read: (at, n) => bytes.subarray(at, at + n), close() {} };
  }
  const fd = fs.openSync(film.file, 'r');
  const size = fs.fstatSync(fd).size;
  const read = (at, n) => {
    const b = new Uint8Array(n);
    for (let got = 0, r = 1; got < n && r; got += r) r = fs.readSync(fd, b, got, n - got, at + got);
    return b;
  };
  let head = size;
  for (let at = 0; at + 8 <= size;) {
    const h = Buffer.from(read(at, Math.min(16, size - at)));
    const n = h.readUInt32BE(0) === 1 && h.length === 16 ? Number(h.readBigUInt64BE(8)) : h.readUInt32BE(0) || size - at;
    if (h.toString('latin1', 4, 8) === 'mdat' && at + n === size) { head = at + (h.readUInt32BE(0) === 1 ? 16 : 8); break; }
    if (n < 8) break;
    at += n;
  }
  return { name: film.name, head: read(0, head), size, read, close: () => fs.closeSync(fd) };
}

/** A film read and checked for joining; throws naming `name`. */
function readScene({ name, head, size, read }) {
  let file;
  try { file = readMp4(head, { size, read }); } catch (e) { throw new Error(`stitch: ${name} is not a readable MP4: ${e.message.replace(/^film: /, '')}`); }
  const manifest = file.manifest;
  if (!manifest) throw new Error(`stitch: ${name} carries no replay manifest, so it is no film Artifex exported`);
  if (manifest.scenes) throw new Error(`stitch: ${name} is already a joined film; join the films of its scenes in one run`);
  if (!manifest.film) throw new Error(`stitch: ${name}'s manifest has no frame grid, so it is no film Artifex exported`);
  const video = file.tracks.find((t) => t.kind === 'vide');
  const audio = file.tracks.find((t) => t.kind === 'soun') || null;
  try {
    filmCheck({
      frames: manifest.film.frames, hz: manifest.film.hz, width: video && video.width, height: video && video.height,
      sound: !!audio, priming: audio && audio.edits && audio.edits.length ? audio.edits[0].mediaTime : 0, manifest,
    }, file);
  } catch (e) { throw new Error(`stitch: ${name}: ${e.message.replace(/^film: /, '').replace(/ Nothing was saved\.$/, '')}`); }
  return { name, read, manifest, video, audio };
}

/** Refuse `b` unless one decoder plays it and `a` alike, naming the difference. */
function refuseMismatch(a, b) {
  const refuse = (what) => { throw new Error(`stitch: ${what}; films join only at one size, frame rate and codec configuration`); };
  if (b.video.width !== a.video.width || b.video.height !== a.video.height) {
    refuse(`${b.name} is ${b.video.width} x ${b.video.height} and ${a.name} is ${a.video.width} x ${a.video.height}`);
  }
  if (b.manifest.film.hz !== a.manifest.film.hz || b.video.timescale !== a.video.timescale) {
    refuse(`${b.name} runs at ${b.manifest.film.hz} frames a second and ${a.name} at ${a.manifest.film.hz}`);
  }
  if (!sameBytes(b.video.entry, a.video.entry)) refuse(`${b.name}'s H.264 stream is configured otherwise than ${a.name}'s, so one decoder cannot play both`);
  if (!!b.audio !== !!a.audio) refuse(b.audio ? `${b.name} has a soundtrack and ${a.name} has none` : `${b.name} has no soundtrack and ${a.name} has one`);
  if (!a.audio) return;
  if (b.audio.codec !== a.audio.codec) refuse(`${b.name}'s soundtrack is ${codecName(b.audio)} and ${a.name}'s is ${codecName(a.audio)}`);
  if (!sameBytes(b.audio.entry, a.audio.entry)) refuse(`${b.name}'s ${codecName(b.audio)} soundtrack is configured otherwise than ${a.name}'s`);
}

/**
 * The joined soundtrack's packets and each scene's `sound`: `at`, the sample
 * of the joined soundtrack, as a player hears it, where the scene's own sample
 * 0 lands, and `judged`, the scene's own samples [from, to) that were decoded
 * from its own packets alone. `starts[k]` is scene k's first frame, and the
 * last entry the film's length, in frames.
 */
function joinSound(scenes, starts, hz) {
  const rate = scenes[0].audio.timescale;
  const first = scenes[0].audio.edits[0].mediaTime;
  const plan = scenes.map((s, k) => {
    const durations = expand(s.audio.deltas), priming = s.audio.edits[0].mediaTime;
    let skip = 0, dropped = 0;
    // Every scene after the first drops the whole packets of its priming.
    if (k) while (skip < durations.length && dropped + durations[skip] <= priming) dropped += durations[skip++];
    return { s, durations, skip, lead: priming - dropped };
  });
  const samples = (frames) => (frames * rate) / hz;
  const packets = [];
  let media = 0;
  plan.forEach(({ s, durations, skip, lead }, k) => {
    const own = s.audio;
    const zero = media + lead;
    const length = Math.round((s.manifest.film.frames / hz) * rate);
    // Packets are kept up to where the next scene's first kept packet must go
    // for its sound to start on its first frame, or past it by less than a
    // packet; the last scene's until the film's end is covered.
    const until = k + 1 < plan.length ? first + samples(starts[k + 1]) - plan[k + 1].lead : first + samples(starts[k + 1]);
    // The writer gives every AAC packet 1024 samples.
    if (own.codec === 'mp4a' && durations.some((d) => d !== 1024)) throw new Error(`stitch: ${s.name}'s AAC packets are not all 1024 samples long, so it is no film Artifex exported`);
    const opened = media + durations.slice(skip, skip + SETTLE[own.codec]).reduce((n, d) => n + d, 0);
    const kept = packets.length;
    for (let j = skip; j < durations.length && media < until; j++) {
      const at = own.positions[j], n = own.sizes[j];
      packets.push(() => s.read(at, n));
      media += durations[j];
    }
    if (packets.length === kept) throw new Error(`stitch: ${s.name} is shorter than the packet its sound would start in, so none of its sound would be heard; lengthen it or export it with a neighbouring scene`);
    // One that ends a fraction of a sample early has only rounded its own length.
    if (k + 1 < plan.length && media <= until - 1) throw new Error(`stitch: ${s.name}'s soundtrack ends before its last frame, so the sound of the film after it would start early; export it again`);
    const to = Math.max(0, Math.min(length, Math.floor((k + 1 < plan.length ? media : first + samples(starts[k + 1])) - zero)));
    // The packets just after a join are decoded with the scene before's state.
    const from = Math.min(to, k ? Math.max(0, opened - zero) : 0);
    s.sound = { at: zero - first, judged: [from, to] };
  });
  return { rate, priming: first, packets };
}

/**
 * The joined film of `sources` as muxMp4 takes it, each sample read from its
 * scene only when written, and `finish(file)`, which checks the joined file as
 * readMp4 reads it and returns { report, joins }.
 */
function join(sources) {
  if (sources.length < 2) throw new Error('stitch: name at least two films to join\n' + USAGE);
  const scenes = sources.map(readScene);
  for (const s of scenes.slice(1)) refuseMismatch(scenes[0], s);
  const { hz } = scenes[0].manifest.film;
  const v = scenes[0].video;
  const media = scenes.reduce((n, s) => n + s.video.bytes + (s.audio ? s.audio.bytes : 0), 0);
  if (media > MAX_MEDIA) throw new Error(`stitch: the films hold ${media} bytes of media, more than one MP4 with 32-bit offsets can address; join fewer or smaller films`);

  const starts = [0];
  const samples = [];
  for (const s of scenes) {
    const t = s.video, keys = new Set(t.keys), offsets = t.offsets ? expand(t.offsets) : null;
    for (let i = 0; i < t.samples; i++) {
      const at = t.positions[i], n = t.sizes[i];
      samples.push({ data: () => s.read(at, n), key: keys.has(i + 1), offset: offsets ? offsets[i] : 0 });
    }
    starts.push(starts[starts.length - 1] + t.samples);
  }
  const sound = scenes[0].audio ? joinSound(scenes, starts, hz) : null;
  const manifest = {
    scenes: scenes.map((s, k) => ({ recipe: s.manifest, frames: [starts[k], starts[k + 1]], ...(s.sound && { sound: s.sound }) })),
  };
  const film = {
    video: { width: v.width, height: v.height, timescale: v.timescale, delta: v.deltas[0][1], avcC: v.avcC, samples },
    audio: sound && {
      codec: scenes[0].audio.codec === 'Opus' ? 'opus' : 'mp4a', entry: scenes[0].audio.entry, sampleRate: sound.rate,
      samples: sound.packets, priming: sound.priming,
    },
    manifest,
  };
  const finish = (file) => {
    const report = filmCheck({
      frames: samples.length, hz, width: v.width, height: v.height, sound: !!sound, priming: sound ? sound.priming : 0, manifest,
    }, file);
    const joins = scenes.slice(1).map((s, i) => ({
      seconds: starts[i + 1] / hz,
      ...(s.sound && { lateMs: +(((s.sound.at - (starts[i + 1] * sound.rate) / hz) * 1000) / sound.rate).toFixed(2) }),
    }));
    return { report: { ...report, hz }, joins };
  };
  return { film, finish };
}

/**
 * Join `films`, [{ name, bytes }] in playing order, into one MP4. Returns
 * { bytes, report, joins }: the report filmCheck reads from the joined file and
 * each join's `seconds`, where the later scene starts, and `lateMs`, how long
 * after its first frame its sound starts.
 */
function stitch(films) {
  const { film, finish } = join(films.map(source));
  const bytes = muxMp4(film);
  return { bytes, ...finish(readMp4(bytes)) };
}

/**
 * Join the films at `films`, [{ name, file }] in playing order, into the file
 * `target`, holding neither them nor it: each sample is read from its scene as
 * it is written, and the joined file is checked as it is read back. The film is
 * written beside `target`, under a name no other run takes, and takes the
 * target's name only once it passes; one that then cannot stays where it is, and
 * the error names it. Returns { report, joins } as stitch does.
 */
function stitchFile(films, target) {
  const sources = [];
  const part = beside(target);
  let result;
  try {
    for (const f of films) sources.push(source(f));
    const { film, finish } = join(sources);
    const fd = fs.openSync(part, 'wx');
    try {
      writeMp4(film, (p) => { for (let at = 0; at < p.length;) at += fs.writeSync(fd, p, at); });
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    const out = source({ name: target, file: part });
    try { result = finish(readMp4(out.head, out)); } finally { out.close(); }
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  } finally {
    for (const s of sources) s.close();
  }
  replace(part, target, 'stitch');
  return result;
}

// Serialized into a page holding the bundle: decodes window `w`'s samples
// with WebCodecs, from a keyframe, and hands each frame from `w.from` to
// `w.to` to core/flash.js's flashReader in order; reads the last frame before
// the join at frame `w.at` and the first after it, at most `w.measure` pixels
// wide, as base64 RGBA. Resolves to { w, h, before, after, flashes }.
async function readJoin(w) {
  const flash = __require('')('core/flash.js');
  const canvas = (cw, ch) => { const c = document.createElement('canvas'); c.width = cw; c.height = ch; return c; };
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const text = (data) => { let s = ''; for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000)); return btoa(s); };
  const full = canvas(w.width, w.height), fg = full.getContext('2d');
  const mw = Math.min(w.width, w.measure), mh = Math.max(1, Math.round((mw * w.height) / w.width));
  const small = canvas(mw, mh), sg = small.getContext('2d', { willReadFrequently: true });
  const reader = flash.flashReader(canvas, w.width, w.height, w.hz, { over: true, startFrame: w.from, reportStart: w.reportStart, reportEnd: w.reportEnd });
  const pair = {};
  let next = w.from, failure = null;
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        const i = Math.round(frame.timestamp / 1000);
        if (failure || i < w.from || i >= w.to) return;
        if (i !== next) throw new Error(`stitch: --joins decoded frame ${i} of the joined film where frame ${next} was due`);
        next++;
        fg.clearRect(0, 0, w.width, w.height);
        fg.drawImage(frame, 0, 0);
        reader.read(full);
        if (i === w.at - 1 || i === w.at) {
          sg.clearRect(0, 0, mw, mh);
          sg.drawImage(frame, 0, 0, mw, mh);
          pair[i === w.at ? 'after' : 'before'] = text(sg.getImageData(0, 0, mw, mh).data);
        }
      } catch (e) { failure = failure || e; } finally { frame.close(); }
    },
    error(e) { failure = failure || e; },
  });
  try {
    decoder.configure({ codec: w.codec, description: bytes(w.avcC), codedWidth: w.width, codedHeight: w.height });
    for (const s of w.samples) decoder.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.at * 1000, data: bytes(s.data) }));
    await decoder.flush();
  } catch (e) { failure = failure || e; } finally { if (decoder.state !== 'closed') decoder.close(); }
  if (!failure && next !== w.to) failure = new Error(`stitch: --joins decoded the joined film's frames ${w.from} to ${next - 1} of ${w.from} to ${w.to - 1}`);
  if (failure) { reader.close(); throw failure; }
  return { w: mw, h: mh, before: pair.before, after: pair.after, flashes: await reader.result({ w: w.width, h: w.height }) };
}

/**
 * --joins: each join of the joined film at `file`, read in installed Edge
 * through `open` (withEdge by default), one join at a time with the samples it
 * needs read from disk: [{ join, scenes, seconds, ...joinCut, flashes }], the
 * cut from its last frame before to its first after, and `flashes`,
 * flashCounter's result ({ general, red, worst, over }, in the film's pixels)
 * over the second each side of the join, counted with a second more of context
 * each side. `scenes` names the two scenes by number, from 1.
 */
async function measureJoins(file, open = null) {
  const { joinCut } = require('./contact-sheet.js');
  const { bundle } = require('./build-page.js');
  const { withEdge, waitFor, evaluateInPieces, pageErrors } = require('./check-browser.js');
  const film = source({ name: file, file });
  try {
    const joined = readMp4(film.head, film);
    const v = joined.tracks.find((t) => t.kind === 'vide');
    const scenes = joined.manifest.scenes, hz = scenes[0].recipe.film.hz, ring = Math.ceil(hz);
    const isKey = (i) => !v.keys || v.keys.includes(i + 1);
    const offsets = v.offsets ? expand(v.offsets) : null, delta = v.deltas[0][1];
    const shared = {
      codec: 'avc1.' + [...v.avcC.subarray(1, 4)].map((b) => b.toString(16).padStart(2, '0')).join(''),
      avcC: Buffer.from(v.avcC).toString('base64'), width: v.width, height: v.height, hz, measure: JOIN_WIDTH,
    };
    const page = '<!doctype html><meta charset="utf-8"><script>\n' + bundle() + '\n</script>\n';
    return await (open || withEdge)(page, { command: 'stitch', phaseDeadline: true },async (client, context) => {
      await waitFor(client, context, 'document.readyState === "complete" && typeof __require === "function"');
      const out = [];
      for (const [k, scene] of scenes.slice(1).entries()) {
        context.phase = `join ${k + 1}`;
        const at = scene.frames[0], from = Math.max(0, at - 2 * ring), to = Math.min(v.samples, at + 2 * ring);
        let first = from;
        while (first > 0 && !isKey(first)) first--;
        // A film whose frames are reordered decodes on to its next keyframe.
        let end = to;
        while (offsets && end < v.samples && !isKey(end)) end++;
        const samples = [];
        for (let i = first; i < end; i++) {
          samples.push({ key: isKey(i), at: i + (offsets ? offsets[i] / delta : 0), data: Buffer.from(film.read(v.positions[i], v.sizes[i])).toString('base64') });
        }
        const w = { ...shared, at, from, to, reportStart: Math.max(0, at - ring), reportEnd: Math.min(v.samples, at + ring), samples };
        const got = await evaluateInPieces(client, '(' + readJoin + ')(' + JSON.stringify(w) + ')');
        pageErrors(client, context);
        const image = (b64) => ({ data: new Uint8ClampedArray(Buffer.from(b64, 'base64')), width: got.w, height: got.h });
        out.push({ join: k + 1, scenes: [k + 1, k + 2], seconds: +(at / hz).toFixed(3), ...joinCut(image(got.before), image(got.after)), flashes: got.flashes });
      }
      return out;
    });
  } finally { film.close(); }
}

/** The line --joins prints for a join measureJoins measured. */
function joinLine(j) {
  const cut = j.cut === 'none' ? 'no cut, the picture holds'
    : j.cut === 'jump' ? `jump: the same picture moved ${j.jump} frame widths (${j.shift.x} right, ${j.shift.y} down), ${j.scale} times as large, turned ${j.tilt} degrees`
      : 'new shot';
  const measured = [`change ${j.change}`, ...(j.off === null ? [] : [`${(100 * j.off).toFixed(1)}% of its edges off`]), ...(j.flipped ? ['mass flipped'] : [])].join(', ');
  return `  join ${j.join} at ${j.seconds.toFixed(3)} s, scene ${j.scenes[0]} to ${j.scenes[1]}: ${cut} (${measured}); from a second before it to a second after, ${j.flashes.general} general and ${j.flashes.red} red flashes.${flashNote(j.flashes)}`;
}

function parseArgs(args) {
  const out = { films: [], out: null };
  const refuse = (cause) => new Error('stitch: ' + cause + '\n' + USAGE);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out') {
      if (out.out !== null) throw refuse('give -o only once');
      if (args[i + 1] === undefined || !args[i + 1] || args[i + 1].startsWith('-')) throw refuse(a + ' needs the .mp4 file to write');
      out.out = args[++i];
    } else if (a === '--joins') out.joins = true;
    else if (a === '--json') out.json = true;
    else if (a.startsWith('-')) throw refuse('unknown option ' + a);
    else out.films.push(a);
  }
  if (!out.out) throw refuse('name the joined film with -o <out.mp4>');
  if (!/\.mp4$/i.test(out.out)) throw refuse('-o must name an .mp4 file, got ' + out.out);
  if (out.films.length < 2) throw refuse('name at least two films to join');
  return out;
}

// Relative paths resolve from npm's invocation directory; the joined film never
// replaces one of the films it is made from. With --joins, resolves once each
// join's line is printed; `open` stands in for withEdge.
function main(args = process.argv.slice(2), cwd = callerDirectory(), open = null) {
  if (args.includes('--json') && (args.includes('--help') || args.includes('-h'))) return console.log(success('stitch', { usage: USAGE }));
  if (args.includes('--help') || args.includes('-h')) return console.log(USAGE);
  const started = Date.now();
  const options = parseArgs(args);
  const target = path.resolve(cwd, options.out);
  const films = options.films.map((f) => {
    const file = path.resolve(cwd, f);
    if (path.relative(file, target) === '') throw new Error(`stitch: -o ${options.out} names one of the films to join; write the joined film elsewhere`);
    return { name: f, file };
  });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const { report, joins } = stitchFile(films, target);
  const sound = report.sound ? `, ${report.sound.codec === 'mp4a' ? 'AAC' : report.sound.codec}; ` + joins.map((j, i) => `scene ${i + 2}'s sound starts ${j.lateMs} ms after its first frame`).join(', ') : ', no soundtrack';
  // Under --json stdout holds only the record, so the prose goes to stderr.
  const say = options.json ? console.error : console.log;
  say(`stitch: ${target}: ${films.length} scenes, ${report.frames} frames (${report.seconds.toFixed(3)} s), ${report.width} x ${report.height} at ${report.hz} Hz${sound}`);
  const record = (measured) => options.json && console.log(success('stitch', {
    piece: null, seed: null, scenes: films.length, hz: report.hz, sound: report.sound || null,
    outputs: [{ path: target, bytes: fs.statSync(target).size, width: report.width, height: report.height, frames: report.frames, seconds: report.seconds }],
    ms: { total: Date.now() - started }, ...(measured && { joins: measured }),
  }));
  if (!options.joins) return void record();
  return measureJoins(target, open).then((measured) => { for (const j of measured) say(joinLine(j)); record(measured); });
}

if (require.main === module) cli(main);

module.exports = { stitch, stitchFile, parseArgs, main, measureJoins, SETTLE, USAGE };
