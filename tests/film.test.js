'use strict';

// The frame-exact film: MP4 written, read back and judged against the grid the
// piece declares. Encoders are stand-ins here; native encoding, decoding and
// playback are the browser check's business.

const test = require('node:test');
const assert = require('node:assert/strict');

const { validate, solve, VERSION } = require('../core/piece.js');
const { playheads, drawFrame } = require('../core/render.js');
const {
  exportFilm, workerMain, filmConfig, filmScale, muxMp4, readMp4, filmCheck, avcCodecs, aacConfig, rgbaToNV12, dither, kWeighting, measureLoudness, normalizeLoudness,
  soundMarks,
} = require('../core/film.js');
const { filmSaved } = require('../core/export.js');
const { nullSurface } = require('../tools/bench.js');
const { fakeAudio, fakeCodecs, fakeCanvas, hearing, opusHead, EDGE_AVCC } = require('./fake-media.js');
const { same } = require('./same.js');

const BT709 = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
const AVCC = EDGE_AVCC;

/** `n` Opus packets of one 20 ms fullband CELT frame each. */
const celt = (n) => Array.from({ length: n }, (_, i) => Uint8Array.of(0xfc, i & 255));

// A recipe to carry: a name with characters past Latin-1, and a parameter no
// binary fraction holds exactly.
const MANIFEST = {
  artifex: '0.1.0', piece: 'señal ✳', seed: 3, size: { w: 64, h: 48 }, outputs: ['raster'], params: { reach: 0.1 },
  film: { frames: 48, hz: 24, loop: false, scale: 1 },
};

/** The pre-skip an OpusHead names: little-endian, at byte 10. */
const preSkipOf = (head) => head[10] | (head[11] << 8);

function film({ frames = 48, delta = 1000, timescale = 24000, keys = [0, 24], audio = 94, opus = null, priming = 0, width = 64, height = 48, manifest = MANIFEST, avcC = AVCC, sample = (i) => Uint8Array.of(i, 1, 2, 3) } = {}) {
  const head = opus && (opus.head || opusHead());
  return muxMp4({
    manifest,
    video: {
      width, height, timescale, delta, avcC,
      samples: Array.from({ length: frames }, (_, i) => ({ data: sample(i), key: keys.includes(i) })),
    },
    audio: opus ? { codec: 'opus', head, samples: opus.packets, priming: preSkipOf(head) } : audio ? {
      sampleRate: 48000, channels: 2, asc: aacConfig(48000, 2), bitrate: 128000, priming,
      samples: Array.from({ length: audio }, (_, i) => Uint8Array.of(0x21, i & 255)),
    } : null,
  });
}

/** Where every box of `type` starts, at its size field. */
function boxesOf(bytes, type) {
  const out = [];
  for (let i = 4; i + 4 <= bytes.length; i++) if (String.fromCharCode(...bytes.subarray(i, i + 4)) === type) out.push(i - 4);
  return out;
}

/** The bytes of the first box of `type`, from its size field to its end. */
function boxBytes(bytes, type) {
  const at = boxesOf(bytes, type)[0];
  return [...bytes.subarray(at, at + new DataView(bytes.buffer, bytes.byteOffset).getUint32(at))];
}

const GRID = { frames: 48, hz: 24, width: 64, height: 48, sound: true, priming: 0, manifest: MANIFEST };
// What an Opus film's check expects: the 312-sample pre-skip Edge's encoder reports.
const OPUS = { ...GRID, priming: 312 };

function env(options = {}) {
  const codecs = fakeCodecs(options);
  const contexts = [];
  const draws = [];
  let clock = 0;
  return {
    codecs,
    contexts,
    draws,
    env: {
      VideoEncoder: codecs.VideoEncoder, VideoFrame: codecs.VideoFrame,
      // A decoder, which lets the encoder convert frames itself where its probes prove it.
      ...(options.decode ? { VideoDecoder: codecs.VideoDecoder, EncodedVideoChunk: codecs.EncodedVideoChunk } : {}),
      AudioEncoder: codecs.AudioEncoder, AudioData: codecs.AudioData,
      OfflineAudioContext: fakeAudio().Context,
      // The shared stand-in canvas, which paints and reads back. With `webgl`
      // it copies through WebGL2 as well; without it there is no WebGL2, so the
      // CPU converts. Every 2D context's attributes are kept in `contexts`; with
      // `options.draws`, every image one draws is kept in `draws`, as the sizes
      // of its canvas and the image.
      createCanvas: (w, h) => fakeCanvas({ width: w, height: h }, nullSurface, {
        webgl: !!options.webgl,
        onContext: (g, type, attributes) => {
          if (type !== '2d') return;
          contexts.push(attributes);
          if (!options.draws) return;
          const drawImage = g.drawImage;
          g.drawImage = function (src, ...rest) {
            draws.push([g.canvas.width, g.canvas.height, src.width, src.height]);
            return drawImage.call(this, src, ...rest);
          };
        },
      }),
      // Every reading moves the clock on, as if each frame took 250 ms to draw.
      now: () => (clock += options.step === undefined ? 250 : options.step),
      pause: async () => {},
    },
  };
}

function piece(extra = {}) {
  const p = validate({
    name: 'film-fixture', size: { w: 64, h: 48 }, seed: 3,
    time: { duration: 2, hz: 24 },
    draw(g, s, t) { g.fillRect(0, 0, 64 * t + 1, 48); },
    ...extra,
  });
  return { p, solved: solve(p, p.seed) };
}

function grab(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected a throw, and none happened');
}

test('a film is written and read back: every sample, its duration, its keyframes and its colour tag', () => {
  const bytes = film();
  const file = readMp4(bytes);
  assert.equal(file.brand, 'isom');
  const [video, audio] = file.tracks;
  assert.equal(video.codec, 'avc1');
  assert.equal(video.samples, 48);
  assert.deepEqual(video.deltas, [[48, 1000]]);
  assert.deepEqual(video.keys, [1, 25]);
  assert.deepEqual(video.colour, { primaries: 1, transfer: 1, matrix: 1, fullRange: false });
  assert.equal(video.inside, true, 'every sample lies inside the media data');
  assert.equal(audio.codec, 'mp4a');
  assert.equal(audio.duration, 94 * 1024);
  assert.equal(audio.sampleRate, 48000);

  // The offsets point at the bytes that were written, not only somewhere legal.
  const mdat = bytes.findIndex((_, i) => bytes[i] === 0x6d && bytes[i + 1] === 0x64 && bytes[i + 2] === 0x61 && bytes[i + 3] === 0x74);
  assert.deepEqual([...bytes.subarray(mdat + 4, mdat + 8)], [0, 1, 2, 3], 'the first frame starts the media data');

  const report = filmCheck(GRID, file);
  assert.equal(report.frames, 48);
  assert.equal(report.seconds, 2);
  assert.ok(Math.abs(report.sound.seconds - 2) < 1024 / 48000 * 2);
});

test('the film check refuses a file that disagrees with its frame grid, and says how', () => {
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ frames: 47 })))).message, /holds 47 of 48 frames/);
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ delta: 1100 })))).message, /a frame lasts 1100 ticks/);
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ width: 66 })))).message, /66 x 48/);
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ keys: [5] })))).message, /first frame is not a keyframe/);
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ audio: 0 })))).message, /no playable soundtrack/);
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ audio: 80 })))).message, /soundtrack lasts 1\.707 s against a 2\.000 s film/);
  assert.match(grab(() => filmCheck({ ...GRID, sound: false }, readMp4(film()))).message, /declares no sound/);

  // A chunk offset past the end of the media data is a broken file, however
  // plausible its tables look.
  const bytes = film();
  const stco = bytes.findIndex((_, i) => bytes[i] === 0x73 && bytes[i + 1] === 0x74 && bytes[i + 2] === 0x63 && bytes[i + 3] === 0x6f);
  new DataView(bytes.buffer).setUint32(stco + 12, bytes.length + 10);
  assert.match(grab(() => filmCheck(GRID, readMp4(bytes))).message, /outside the media data/);
});

test('every film is tagged limited-range BT.709, and the check refuses any other tag', () => {
  const bytes = film();
  assert.deepEqual(boxBytes(bytes, 'colr'), [0, 0, 0, 19, 0x63, 0x6f, 0x6c, 0x72, 0x6e, 0x63, 0x6c, 0x78, 0, 1, 0, 1, 0, 1, 0]);
  assert.equal(filmCheck(GRID, readMp4(bytes)).frames, 48);
  const at = bytes.findIndex((_, i) => String.fromCharCode(...bytes.subarray(i, i + 4)) === 'colr');
  const tagged = (edit) => {
    const copy = bytes.slice();
    edit(new DataView(copy.buffer), copy);
    return grab(() => filmCheck(GRID, readMp4(copy))).message;
  };
  assert.match(tagged((v, b) => { b[at + 14] = 0x80; }), /tagged primaries 1, transfer 1, matrix 1, full range/);
  assert.match(tagged((v) => v.setUint16(at + 10, 13)), /transfer 13,/, 'sRGB transfer is not BT.709');
  assert.match(tagged((v) => v.setUint16(at + 8, 6)), /primaries 6,/);
  assert.match(tagged((v) => v.setUint16(at + 12, 6)), /matrix 6,/);
  assert.match(tagged((v, b) => { b[at + 3] = 0x78; }), /no colour tag/);
});

// The colour description inside the H.264 stream: the video signal type of each
// sequence parameter set's VUI (ITU-T H.264, 7.3.2.1.1 and E.1.1). SPS NAL units
// are built from field values and read back field by field here, apart from
// core/film.js.

const HIGH = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
const PPS = [0x68, 0xee, 0x3c, 0xb0];
const EDGE_SPS = EDGE_AVCC.subarray(8, 31);
const EDGE_TAGGED = '67640020ac2b40780a3602d404040500000303e80000bb800f1c2aa0';
const TAGGED = { format: 5, fullRange: false, primaries: 1, transfer: 1, matrix: 1 };
const LIMITED_709 = { format: 5, full: 0, colour: [1, 1, 1] };

/** A NAL unit's payload: its header byte dropped, and each 03 that follows two zeros. */
function unescape(nal) {
  const out = [];
  let zeros = 0;
  for (const b of nal.subarray(1)) {
    if (zeros === 2 && b === 3) { zeros = 0; continue; }
    out.push(b);
    zeros = b === 0 ? Math.min(zeros + 1, 2) : 0;
  }
  return out;
}

/** A NAL unit from its header and payload, with 03 after every two zeros that precede 00 to 03. */
function escape(header, payload) {
  const out = [header];
  for (const b of payload) {
    if (b <= 3 && out[out.length - 1] === 0 && out[out.length - 2] === 0) out.push(3);
    out.push(b);
  }
  return Uint8Array.from(out);
}

/**
 * An SPS NAL unit from field values. `signal` is [format, full] or [format,
 * full, primaries, transfer, matrix]; `vui` null writes none.
 */
function spsOf(f) {
  const bits = [];
  const u = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push(Math.floor(v / 2 ** i) % 2); };
  const ue = (v) => { const n = Math.floor(Math.log2(v + 1)); u(0, n); u(v + 1, n + 1); };
  const se = (v) => ue(v <= 0 ? -2 * v : 2 * v - 1);
  u(f.profile, 8); u(f.constraint, 8); u(f.level, 8); ue(f.id);
  if (HIGH.includes(f.profile)) {
    ue(f.chroma); if (f.chroma === 3) u(0, 1);
    ue(f.depth || 0); ue(f.depth || 0); u(0, 1);
    u(f.scaling ? 1 : 0, 1);
    // One 4x4 list sent, whose second delta ends it; the rest use their defaults.
    if (f.scaling) for (let i = 0; i < 8; i++) { u(i === 0 ? 1 : 0, 1); if (i === 0) { se(5); se(-13); } }
  }
  ue(f.log2MaxFrame); ue(f.poc);
  if (f.poc === 0) ue(f.log2MaxPoc);
  else if (f.poc === 1) { u(1, 1); se(-2); se(3); ue(2); se(1); se(-1); }
  ue(f.refs); u(0, 1); ue(f.mbW); ue(f.mbH); u(f.frameMbsOnly, 1); if (!f.frameMbsOnly) u(1, 1);
  u(1, 1);
  u(f.crop ? 1 : 0, 1); if (f.crop) f.crop.forEach(ue);
  u(f.vui ? 1 : 0, 1);
  if (f.vui) {
    const v = f.vui;
    u(v.sar ? 1 : 0, 1); if (v.sar) { u(v.sar[0], 8); if (v.sar[0] === 255) { u(v.sar[1], 16); u(v.sar[2], 16); } }
    u(0, 1);
    u(v.signal ? 1 : 0, 1);
    if (v.signal) { u(v.signal[0], 3); u(v.signal[1], 1); u(v.signal.length > 2 ? 1 : 0, 1); v.signal.slice(2).forEach((c) => u(c, 8)); }
    u(v.chromaLoc ? 1 : 0, 1); if (v.chromaLoc) v.chromaLoc.forEach(ue);
    u(v.timing ? 1 : 0, 1); if (v.timing) { u(v.timing[0], 32); u(v.timing[1], 32); u(v.timing[2], 1); }
    u(v.hrd ? 1 : 0, 1);
    if (v.hrd) { ue(0); u(4, 4); u(6, 4); ue(2999); ue(4999); u(1, 1); u(23, 5); u(23, 5); u(23, 5); u(24, 5); }
    u(0, 1);
    if (v.hrd) u(0, 1);
    u(0, 1);
    u(v.restriction ? 1 : 0, 1); if (v.restriction) { u(1, 1); ue(0); ue(0); ue(13); ue(9); ue(0); ue(1); }
  }
  bits.push(1);
  while (bits.length % 8) bits.push(0);
  return escape(0x67, Array.from({ length: bits.length / 8 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2)));
}

/** Every field of an SPS NAL unit; `end` is whether the stop bit and zero bits end the payload. */
function spsFields(nal) {
  const b = unescape(nal);
  let at = 0;
  const u = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++, at++) {
      if (at >= b.length * 8) throw new Error('the SPS ends before its fields do');
      v = v * 2 + ((b[at >> 3] >> (7 - (at & 7))) & 1);
    }
    return v;
  };
  const ue = () => { let z = 0; while (!u(1)) z++; return 2 ** z - 1 + u(z); };
  const se = () => { const k = ue(); return k & 1 ? (k + 1) / 2 : -k / 2; };
  const f = { profile: u(8), constraint: u(8), level: u(8), id: ue() };
  if (HIGH.includes(f.profile)) {
    f.chroma = ue();
    if (f.chroma === 3) f.separate = u(1);
    f.depths = [ue(), ue(), u(1)];
    f.lists = u(1) ? Array.from({ length: f.chroma === 3 ? 12 : 8 }, (_, i) => {
      if (!u(1)) return null;
      const deltas = [];
      for (let j = 0, last = 8, next = 8; j < (i < 6 ? 16 : 64); j++) {
        if (next !== 0) { deltas.push(se()); next = (last + deltas[deltas.length - 1] + 256) % 256; }
        last = next === 0 ? last : next;
      }
      return deltas;
    }) : null;
  }
  f.log2MaxFrame = ue();
  f.poc = ue();
  if (f.poc === 0) f.log2MaxPoc = ue();
  else if (f.poc === 1) f.pocCycle = [u(1), se(), se(), ...Array.from({ length: ue() }, se)];
  f.frames = [ue(), u(1), ue(), ue()];
  f.frameMbsOnly = u(1);
  if (!f.frameMbsOnly) f.mbaff = u(1);
  f.direct8x8 = u(1);
  f.crop = u(1) ? [ue(), ue(), ue(), ue()] : null;
  if (u(1)) {
    const v = {};
    const hrd = () => {
      const count = ue();
      const out = [count, u(4), u(4)];
      for (let i = 0; i <= count; i++) out.push(ue(), ue(), u(1));
      return [...out, u(5), u(5), u(5), u(5)];
    };
    v.sar = u(1) ? [u(8)] : null;
    if (v.sar && v.sar[0] === 255) v.sar.push(u(16), u(16));
    v.overscan = u(1) ? u(1) : null;
    v.signal = u(1) ? { format: u(3), full: u(1), colour: u(1) ? [u(8), u(8), u(8)] : null } : null;
    v.chromaLoc = u(1) ? [ue(), ue()] : null;
    v.timing = u(1) ? [u(32), u(32), u(1)] : null;
    v.nalHrd = u(1) ? hrd() : null;
    v.vclHrd = u(1) ? hrd() : null;
    if (v.nalHrd || v.vclHrd) v.lowDelay = u(1);
    v.picStruct = u(1);
    v.restriction = u(1) ? [u(1), ue(), ue(), ue(), ue(), ue(), ue()] : null;
    f.vui = v;
  } else f.vui = null;
  const left = b.length * 8 - at;
  f.end = left >= 1 && left <= 8 && u(1) === 1 && u(left - 1) === 0;
  return f;
}

/** The fields apart from the signal type; no VUI reads as one that holds only a signal type. */
function besideSignal(f) {
  const vui = f.vui || { sar: null, overscan: null, signal: null, chromaLoc: null, timing: null, nalHrd: null, vclHrd: null, picStruct: 0, restriction: null };
  return { ...f, vui: { ...vui, signal: undefined } };
}

/** An avcC holding these SPS NAL units and Edge's picture parameter set. */
const avcCWith = (...sets) => Uint8Array.from([
  1, 0x64, 0, 0x20, 0xff, 0xe0 | sets.length, ...sets.flatMap((s) => [s.length >> 8, s.length & 255, ...s]), 1, 0, PPS.length, ...PPS,
]);

/** The avcC a film holds: its first six bytes, its SPS NAL units and the bytes after them. */
function avcCOf(bytes) {
  const c = Uint8Array.from(boxBytes(bytes, 'avcC').slice(8));
  const sets = [];
  let at = 6;
  for (let n = c[5] & 31; n > 0; n--) {
    const length = (c[at] << 8) | c[at + 1];
    sets.push(c.subarray(at + 2, at + 2 + length));
    at += 2 + length;
  }
  return { head: [...c.subarray(0, 6)], sets, rest: [...c.subarray(at)] };
}

/** Length-prefixed NAL units, as a sample holds them. */
const unitsOf = (...units) => Uint8Array.from(units.flatMap((n) => [0, 0, n.length >> 8, n.length & 255, ...n]));

const SHAPES = {
  edge: EDGE_SPS,
  baselineNoVui: spsOf({ profile: 66, constraint: 0xc0, level: 30, id: 0, log2MaxFrame: 0, poc: 2, refs: 1, mbW: 3, mbH: 2, frameMbsOnly: 1, crop: null, vui: null }),
  mainPoc0Crop: spsOf({
    profile: 77, constraint: 0x40, level: 31, id: 1, log2MaxFrame: 2, poc: 0, log2MaxPoc: 4, refs: 3, mbW: 79, mbH: 44, frameMbsOnly: 1,
    crop: [0, 0, 0, 4], vui: { sar: [255, 4, 3], timing: [1001, 60000, 1], restriction: true },
  }),
  // Full-range BT.601 already stated, behind scaling lists, POC type 1, fields and HRD.
  highPoc1Scaling: spsOf({
    profile: 100, constraint: 0, level: 40, id: 0, chroma: 1, scaling: true, log2MaxFrame: 4, poc: 1, refs: 4, mbW: 119, mbH: 67, frameMbsOnly: 0,
    crop: [0, 0, 0, 4], vui: { sar: [1], signal: [5, 1, 6, 6, 6], chromaLoc: [1, 1], hrd: true, restriction: true },
  }),
  // 10-bit 4:4:4, whose SPS carries a colour-plane flag, stating BT.2020 and PQ.
  high444: spsOf({
    profile: 244, constraint: 0, level: 50, id: 2, chroma: 3, depth: 2, scaling: false, log2MaxFrame: 4, poc: 2, refs: 4, mbW: 119, mbH: 67, frameMbsOnly: 1,
    crop: [0, 0, 0, 4], vui: { signal: [2, 0, 9, 16, 9] },
  }),
  // A signal type that states a range and no colour description.
  rangeOnly: spsOf({ profile: 100, constraint: 0, level: 31, id: 0, chroma: 1, scaling: false, log2MaxFrame: 0, poc: 2, refs: 1, mbW: 39, mbH: 29, frameMbsOnly: 1, crop: null, vui: { signal: [5, 1] } }),
  // A zero sample aspect ratio and zero timing put escaped runs of zeros before and after the signal type.
  zeros: spsOf({
    profile: 100, constraint: 0, level: 0, id: 0, chroma: 1, scaling: false, log2MaxFrame: 0, poc: 0, log2MaxPoc: 0, refs: 0, mbW: 0, mbH: 0, frameMbsOnly: 1,
    crop: null, vui: { sar: [255, 0, 0], timing: [0, 0, 0] },
  }),
};

test('every sequence parameter set says limited-range BT.709 and keeps every other field its encoder wrote', () => {
  assert.ok(unescape(SHAPES.zeros).length < SHAPES.zeros.length - 2, 'the zeros shape holds escaped runs');
  for (const [name, sps] of Object.entries(SHAPES)) {
    const bytes = film({ avcC: avcCWith(sps) });
    const c = avcCOf(bytes);
    assert.deepEqual(c.head, [1, 0x64, 0, 0x20, 0xff, 0xe1], `${name}: the avcC header is kept`);
    assert.deepEqual(c.rest, [1, 0, PPS.length, ...PPS], `${name}: the picture parameter set is kept`);
    const [out] = c.sets;
    const before = spsFields(sps), after = spsFields(out);
    assert.deepEqual(after.vui.signal, LIMITED_709, `${name}: limited-range BT.709`);
    assert.deepEqual(besideSignal(after), besideSignal(before), `${name}: every other field is kept`);
    assert.equal(after.end, true, `${name}: the stop bit ends the payload`);
    assert.deepEqual([...escape(out[0], unescape(out))], [...out], `${name}: every 00 00 before 00 to 03 is escaped`);
    assert.deepEqual([...avcCOf(film({ avcC: avcCWith(out) })).sets[0]], [...out], `${name}: tagging twice changes nothing`);
    assert.deepEqual(readMp4(bytes).tracks[0].sps, [TAGGED], `${name}: the reader agrees`);
    assert.equal(filmCheck(GRID, readMp4(bytes)).frames, 48, name);
  }
  assert.equal(Buffer.from(avcCOf(film()).sets[0]).toString('hex'), EDGE_TAGGED, "Edge's SPS, tagged");
});

test('a sequence parameter set a sample repeats is tagged too, and a sample that is not whole NAL units is left alone', () => {
  const slice = [0x65, 0x88, 0x84, 0x00, 0x21];
  const bytes = film({ sample: (i) => (i === 0 ? unitsOf(EDGE_SPS, PPS, slice) : Uint8Array.of(i, 1, 2, 3)) });
  const view = new DataView(bytes.buffer);
  const units = [];
  for (let at = boxesOf(bytes, 'mdat')[0] + 8, i = 0; i < 3; i++) {
    units.push([...bytes.subarray(at + 4, at + 4 + view.getUint32(at))]);
    at += 4 + view.getUint32(at);
  }
  assert.equal(Buffer.from(units[0]).toString('hex'), EDGE_TAGGED, 'the repeated SPS');
  assert.deepEqual(units.slice(1), [PPS, slice], 'the units after it');
  const file = readMp4(bytes);
  assert.equal(file.tracks[0].inside, true);
  assert.deepEqual(file.tracks[0].sps, [TAGGED, TAGGED], "the avcC's, then the sample's");
  assert.equal(filmCheck(GRID, file).frames, 48);

  // A length that runs past the sample: every byte stays as the encoder wrote
  // it, and the check still reads the untagged SPS before that length.
  const broken = Uint8Array.from([...unitsOf(EDGE_SPS), 0, 0, 0, 9, 0x65]);
  const kept = film({ sample: (i) => (i === 0 ? broken : Uint8Array.of(i, 1, 2, 3)) });
  const media = boxesOf(kept, 'mdat')[0] + 8;
  assert.deepEqual([...kept.subarray(media, media + broken.length)], [...broken]);
  assert.match(grab(() => filmCheck(GRID, readMp4(kept))).message, /the H\.264 stream carries no colour description/);
});

test('the film check refuses an H.264 stream whose colour description is missing or disagrees with colr', () => {
  // Byte 11 of Edge's tagged SPS holds the signal type's flag, format, range
  // and description flags; bytes 12 to 14 end primaries, transfer and matrix.
  const says = (bytes, at, edit) => {
    const copy = bytes.slice();
    edit(copy.subarray(at));
    return { sps: copy.subarray(at, at + EDGE_TAGGED.length / 2), message: grab(() => filmCheck(GRID, readMp4(copy))).message };
  };
  const plain = film();
  const inAvcC = boxesOf(plain, 'avcC')[0] + 16;
  const cases = [
    [(s) => { s[11] |= 0x08; }, { format: 5, full: 1, colour: [1, 1, 1] }, /the H\.264 stream says primaries 1, transfer 1, matrix 1, full range, and its colr box says limited-range BT\.709/],
    [(s) => { s[12] = 0x18; }, { format: 5, full: 0, colour: [6, 1, 1] }, /says primaries 6, transfer 1, matrix 1, limited range/],
    [(s) => { s[13] = 0x34; }, { format: 5, full: 0, colour: [1, 13, 1] }, /says primaries 1, transfer 13, matrix 1, limited range/],
    [(s) => { s[14] = 0x19; }, { format: 5, full: 0, colour: [1, 1, 6] }, /says primaries 1, transfer 1, matrix 6, limited range/],
  ];
  for (const [edit, signal, message] of cases) {
    const seen = says(plain, inAvcC, edit);
    assert.deepEqual(spsFields(seen.sps).vui.signal, signal);
    assert.match(seen.message, message);
  }
  // No colour description: the description flag cleared, so the colours read as unspecified.
  assert.match(says(plain, inAvcC, (s) => { s[11] &= ~0x04; }).message, /says primaries 2, transfer 2, matrix 2, limited range/);
  const none = film({ avcC: Uint8Array.of(1, 0x64, 0, 0x20, 0xff, 0xe0, 1, 0, PPS.length, ...PPS) });
  assert.match(grab(() => filmCheck(GRID, readMp4(none))).message, /the H\.264 stream carries no colour description/);

  // The same refusal for an SPS a sample repeats, after a tagged one in the avcC.
  const repeated = film({ sample: (i) => (i === 0 ? unitsOf(EDGE_SPS, PPS) : Uint8Array.of(i, 1, 2, 3)) });
  const seen = says(repeated, boxesOf(repeated, 'mdat')[0] + 12, (s) => { s[11] |= 0x08; });
  assert.deepEqual(spsFields(seen.sps).vui.signal, { format: 5, full: 1, colour: [1, 1, 1] });
  assert.match(seen.message, /the H\.264 stream says primaries 1, transfer 1, matrix 1, full range/);
});

test('a film carries its replay manifest in a user-data box, and no sample byte moves', () => {
  const carried = film();
  assert.deepEqual(readMp4(carried).manifest, MANIFEST);
  // One uuid box: its size, 'uuid', the extended type, then the JSON in ASCII.
  const uuid = boxBytes(carried, 'uuid');
  assert.deepEqual(uuid.slice(8, 24), [0x8b, 0x2f, 0xd9, 0x66, 0xe9, 0x23, 0x43, 0x30, 0xa2, 0x8e, 0x6d, 0x82, 0x58, 0x7d, 0x1e, 0xc9]);
  assert.ok(uuid.slice(24).every((b) => b < 0x80), 'ASCII only');
  assert.ok(String.fromCharCode(...uuid.slice(24)).startsWith('{"artifex":"0.1.0","piece":"se\\u00f1al \\u2733","seed":3,'));
  const size = (at) => new DataView(carried.buffer).getUint32(at);
  const [moov] = boxesOf(carried, 'moov'), [udta] = boxesOf(carried, 'udta'), [mdat] = boxesOf(carried, 'mdat');
  assert.ok(udta > moov && udta + size(udta) <= moov + size(moov) && udta < mdat, 'in moov, before the media data');

  // The same film without it: the media data is the same bytes, and every
  // chunk offset moves by the box, so every sample is read from them.
  const plain = film({ manifest: null });
  assert.equal(readMp4(plain).manifest, null);
  const grow = carried.length - plain.length;
  assert.equal(grow, size(udta), 'the file grows by the user-data box alone');
  const media = (b) => [...b.subarray(boxesOf(b, 'mdat')[0])];
  assert.deepEqual(media(carried), media(plain));
  const offsets = (b) => boxesOf(b, 'stco').map((at) => {
    const v = new DataView(b.buffer);
    return Array.from({ length: v.getUint32(at + 12) }, (_, i) => v.getUint32(at + 16 + i * 4));
  });
  assert.deepEqual(offsets(carried), offsets(plain).map((track) => track.map((o) => o + grow)));
});

test('the film check refuses a film whose manifest is missing or differs from the one the export drew with', () => {
  assert.deepEqual(filmCheck(GRID, readMp4(film())).manifest, MANIFEST, 'the report carries the manifest the file holds');
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ manifest: null })))).message, /carries no replay manifest/);
  const drew = (change) => grab(() => filmCheck({ ...GRID, manifest: { ...MANIFEST, ...change } }, readMp4(film()))).message;
  assert.match(drew({ seed: 4 }), /manifest gives seed 3 where the export drew with 4\./);
  assert.match(drew({ params: { reach: 0.2 } }), /gives params \{"reach":0\.1\} where the export drew with \{"reach":0\.2\}/);
  assert.match(drew({ film: { ...MANIFEST.film, loop: true } }), /gives film \{[^}]*"loop":false[^}]*\} where/);
  assert.match(drew({ t: 0.5 }), /gives t undefined where the export drew with 0\.5/);

  // Only this writer's extended type is a manifest, and a broken one is named.
  const foreign = film();
  foreign[boxesOf(foreign, 'uuid')[0] + 8] ^= 1;
  assert.equal(readMp4(foreign).manifest, null, 'a uuid box of another type is not a manifest');
  const broken = film();
  broken[boxesOf(broken, 'uuid')[0] + 24] = 0x78;
  assert.throws(() => readMp4(broken), /the replay manifest at byte \d+ is not JSON/);
});

test('a film lasts its frames: the movie, each track header, and one soundtrack edit that skips the priming', () => {
  // AAC whose encoder reported 1024 samples of priming: its 94 packets run to 2.005 s.
  const aac = readMp4(film({ priming: 1024 }));
  assert.deepEqual(aac.movie, { timescale: 24000, duration: 48000 }, "the movie counts in the video's ticks and lasts 2 s");
  assert.deepEqual(aac.tracks.map((t) => t.span), [48000, 48000]);
  assert.equal(aac.tracks[0].edits, null, 'the pictures need no edit');
  assert.deepEqual(aac.tracks[1].edits, [{ duration: 48000, mediaTime: 1024, rate: 1 }]);
  assert.equal(aac.tracks[1].duration, 94 * 1024, "the soundtrack's own samples are all kept");
  assert.deepEqual(readMp4(film({ opus: { packets: celt(101) } })).tracks[1].edits, [{ duration: 48000, mediaTime: 312, rate: 1 }]);
  // 25 frames at 24 Hz last 1.041666... s, which no count of milliseconds holds.
  const odd = readMp4(film({ frames: 25, keys: [0] }));
  assert.deepEqual(odd.movie, { timescale: 24000, duration: 25000 });
  assert.equal(odd.tracks[1].edits[0].duration, 25000);
  const silent = readMp4(film({ audio: 0 }));
  assert.deepEqual([silent.movie.duration, silent.tracks.length], [48000, 1]);
});

test('the film check refuses a movie, a track header or a soundtrack edit that disagrees with the film', () => {
  const at = (bytes, type, k = 0) => boxesOf(bytes, type)[k];
  const edited = (edit, grid = GRID, make = film) => {
    const bytes = make();
    edit(new DataView(bytes.buffer), bytes);
    return grab(() => filmCheck(grid, readMp4(bytes))).message;
  };
  // Durations: mvhd at byte 24 of its box, tkhd at 28; elst's one edit has its
  // segment at 16, its media_time at 20 and its rate at 24.
  assert.match(edited((v, b) => v.setUint32(at(b, 'mvhd') + 24, 48128)), /the movie lasts 2\.005 s against a 2\.000 s film/);
  assert.match(edited((v, b) => v.setUint32(at(b, 'tkhd', 1) + 28, 48128)), /the sound track's header gives 2\.005 s/);
  assert.match(edited((v, b) => v.setUint32(at(b, 'tkhd') + 28, 47000)), /the video track's header gives 1\.958 s/);
  assert.match(edited((v, b) => v.setUint32(at(b, 'elst') + 16, 48128)), /the soundtrack's edit lasts 2\.005 s against a 2\.000 s film/);
  assert.match(edited((v, b) => b.set([0x66, 0x72, 0x65, 0x65], at(b, 'edts') + 4)), /no single edit/);
  assert.match(edited((v, b) => v.setInt16(at(b, 'elst') + 24, 2)), /no single edit/);
  assert.match(edited((v, b) => v.setInt32(at(b, 'elst') + 20, -1)), /no single edit/);
  // The skip is held to what the encoder primed, never to the file's own dOps.
  const opus = () => film({ opus: { packets: celt(101) } });
  assert.match(edited((v, b) => v.setInt32(at(b, 'elst') + 20, 0), OPUS, opus), /edit skips 0 samples and the encoder primed 312/);
  assert.match(edited(() => {}, { ...OPUS, priming: 0 }, opus), /edit skips 312 samples and the encoder primed 0/);
  assert.match(edited(() => {}, { ...GRID, priming: 1024 }), /edit skips 0 samples and the encoder primed 1024/);
});

// Each sample of rgbaToNV12's output against the exact BT.709 value it stands
// for: the exact value plus the sample's dither, rounded. `exact` has the
// output's layout, w * h luma samples then the U, V pairs.
function assertDithered(out, w, h, exact, message) {
  assert.equal(out.length, exact.length, message);
  exact.forEach((value, i) => {
    const j = i - w * h, c = j >> 1;
    const [x, y, plane] = i < w * h ? [i % w, Math.floor(i / w), 0] : [c % (w / 2), Math.floor(c / (w / 2)), 1 + (j & 1)];
    assert.ok(Math.abs(out[i] - (value + dither(x, y, plane))) <= 0.5005, `${message}: sample ${i} is ${out[i]} for ${value}`);
  });
}

test('drawn pixels become BT.709 limited-range NV12: luma per pixel, chroma per 2x2 block, translucency over black', () => {
  // A 2x2 block of one colour gives four luma samples and one chroma pair.
  const block = (rgba) => Uint8ClampedArray.from({ length: 16 }, (_, i) => rgba[i & 3]);
  const bars = {
    black: [[0, 0, 0], [16, 128, 128]], white: [[255, 255, 255], [235, 128, 128]], grey: [[128, 128, 128], [125.929, 128, 128]],
    red: [[255, 0, 0], [62.559, 102.336, 240]], green: [[0, 255, 0], [172.629, 41.664, 26.27]], blue: [[0, 0, 255], [31.812, 240, 117.73]],
    yellow: [[255, 255, 0], [219.188, 16, 138.27]], cyan: [[0, 255, 255], [188.441, 153.664, 16]], magenta: [[255, 0, 255], [78.371, 214.336, 229.73]],
  };
  for (const [name, [rgb, want]] of Object.entries(bars)) {
    assertDithered(rgbaToNV12(block([...rgb, 255]), 2, 2), 2, 2, [want[0], want[0], want[0], want[0], want[1], want[2]], name);
  }
  // A whole level stays that level whatever the dither: black, white and the
  // primaries' extreme chroma.
  assert.deepEqual([...rgbaToNV12(block([0, 0, 0, 255]), 2, 2)], [16, 16, 16, 16, 128, 128]);
  assert.deepEqual([...rgbaToNV12(block([255, 255, 255, 255]), 2, 2)], [235, 235, 235, 235, 128, 128]);
  // The chroma pair comes from the block's average: red and blue make purple.
  const mixed = Uint8ClampedArray.of(255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255, 255, 0, 0, 255);
  assertDithered(rgbaToNV12(mixed, 2, 2), 2, 2, [62.559, 31.812, 31.812, 62.559, 171.168, 178.865], 'purple');
  // Half-transparent white over black is mid grey.
  assertDithered(rgbaToNV12(block([255, 255, 255, 128]), 2, 2), 2, 2, [125.929, 125.929, 125.929, 125.929, 128, 128], 'half white');
  // Four blocks keep their rows and columns, black, white / red, blue, with
  // each block's U and V side by side.
  const quad = new Uint8ClampedArray(64);
  const put = (x, y, rgb) => quad.set([...rgb, 255], (y * 4 + x) * 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) put(x, y, y < 2 ? (x < 2 ? [0, 0, 0] : [255, 255, 255]) : (x < 2 ? [255, 0, 0] : [0, 0, 255]));
  }
  const [r, b] = [62.559, 31.812];
  assertDithered(rgbaToNV12(quad, 4, 4), 4, 4, [
    16, 16, 235, 235, 16, 16, 235, 235, r, r, b, b, r, r, b, b,
    128, 128, 128, 128,
    102.336, 240, 240, 117.73,
  ], 'quad');
});

test('the NV12 dither is under half a level either way, mean zero, and the same for the same sample', () => {
  const values = [];
  for (let plane = 0; plane < 3; plane++) {
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) values.push(dither(x, y, plane));
  }
  assert.ok(values.every((d) => d > -0.5 && d < 0.5), 'every offset is under half a level');
  const mean = values.reduce((s, d) => s + d, 0) / values.length;
  assert.ok(Math.abs(mean) < 0.003, `mean ${mean}`);
  // Uniform: a tenth of the offsets in each tenth of the interval, within 3%.
  const bins = new Array(10).fill(0);
  for (const d of values) bins[Math.floor((d + 0.5) * 10)]++;
  assert.ok(bins.every((n) => Math.abs(n / values.length - 0.1) < 0.003), `bins ${bins}`);
  assert.equal(dither(17, 5, 0), dither(17, 5, 0), 'one sample, one offset');
  assert.notEqual(dither(17, 5, 0), dither(17, 5, 1), 'each plane has its own pattern');
  assert.notEqual(dither(17, 5, 0), dither(5, 17, 0), 'columns and rows are not interchangeable');
  // Neighbours are independent: the offsets of horizontally adjacent samples do not correlate.
  let s = 0;
  for (let i = 0; i + 1 < 65536; i++) if ((i & 255) !== 255) s += values[i] * values[i + 1];
  assert.ok(Math.abs(s / 65280 / (1 / 12)) < 0.02, 'adjacent offsets are uncorrelated');
  // A flat ramp of a fractional level decodes, on average, to that level
  // rather than to the level it rounds to: grey 128 is 125.929 in luma.
  const w = 64, h = 64;
  const grey = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => ((i & 3) === 3 ? 255 : 128));
  const luma = rgbaToNV12(grey, w, h).subarray(0, w * h);
  const average = luma.reduce((sum, v) => sum + v, 0) / luma.length;
  assert.ok(Math.abs(average - 125.929) < 0.02, `grey averages ${average}`);
  assert.deepEqual([...new Set(luma)].sort(), [125, 126], 'each sample rounds to one of the two nearest levels');
  // The pattern repeats every 128 samples, and a frame wider and taller than
  // that takes each sample's own offset.
  assert.equal(dither(3, 200, 1), dither(131, 72, 1));
  const big = 132;
  const wide = Uint8ClampedArray.from({ length: big * big * 4 }, (_, i) => ((i & 3) === 1 || (i & 3) === 3 ? 255 : 0));
  const uv = Array.from({ length: big * big / 2 }, (_, i) => (i & 1 ? 26.27 : 41.664));
  assertDithered(rgbaToNV12(wide, big, big), big, big, [...new Array(big * big).fill(172.629), ...uv], 'green, 132 square');
});

test('the dOps box is the OpusHead in big-endian with PreSkip 0, and the edit list skips the pre-skip', () => {
  // Every multi-byte field reads differently in the other byte order: a 44.1 kHz
  // source and -3.5 dB of output gain. The encoder's 312 samples of pre-skip
  // belong to the edit list, so a reader that trims by both, as Chromium does,
  // drops them once.
  const stereo = film({ opus: { head: opusHead({ preSkip: 312, rate: 44100, gain: -896 }), packets: celt(101) } });
  assert.deepEqual(boxBytes(stereo, 'dOps'), [0, 0, 0, 19, 0x64, 0x4f, 0x70, 0x73, 0, 2, 0, 0, 0, 0, 0xac, 0x44, 0xfc, 0x80, 0]);
  const track = readMp4(stereo).tracks[1];
  assert.equal(track.codec, 'Opus');
  assert.deepEqual([track.channels, track.sampleRate, track.timescale], [2, 48000, 48000], 'an Opus track runs at 48 kHz, whatever rate went in');
  assert.deepEqual(track.opus, { version: 0, channels: 2, preSkip: 0, inputSampleRate: 44100, outputGain: -896, mappingFamily: 0 });
  assert.deepEqual(track.edits, [{ duration: 48000, mediaTime: 312, rate: 1 }]);

  // 5.1 under mapping family 1: the stream counts and channel mapping pass through unchanged.
  const surround = film({ opus: { head: opusHead({ channels: 6, family: 1, table: [4, 2, 0, 4, 1, 2, 3, 5] }), packets: celt(101) } });
  assert.deepEqual(boxBytes(surround, 'dOps').slice(8), [0, 6, 0, 0, 0, 0, 0xbb, 0x80, 0, 0, 1, 4, 2, 0, 4, 1, 2, 3, 5]);
  assert.equal(readMp4(surround).tracks[1].channels, 6);

  assert.throws(() => film({ opus: { head: Uint8Array.of(1, 2, 3), packets: celt(1) } }), /something other than an OpusHead/);
  const cut = opusHead({ channels: 6, family: 1, table: [4, 2] });
  assert.throws(() => film({ opus: { head: cut, packets: celt(1) } }), /something other than an OpusHead/);
});

test('an Opus packet lasts what its TOC byte says, in 48 kHz samples', () => {
  // 20 and 10 ms CELT, 20 and 60 ms SILK, 20 ms hybrid, 2.5 ms CELT, then two
  // equal frames, two unequal frames and a counted three.
  const packets = [[0xfc], [0xf4], [0x08], [0x18], [0x68], [0x80], [0xfd, 0], [0xfe, 0], [0xff, 3]].map((p) => Uint8Array.from(p));
  const track = readMp4(film({ opus: { packets } })).tracks[1];
  assert.deepEqual(track.deltas, [[1, 960], [1, 480], [1, 960], [1, 2880], [1, 960], [1, 120], [2, 1920], [1, 2880]]);
  assert.equal(track.duration, 13080);
});

test('the film check hears an Opus soundtrack without its pre-skip', () => {
  // 101 packets of 20 ms less 312 samples of pre-skip: what Edge's encoder gives a two-second film.
  const report = filmCheck(OPUS, readMp4(film({ opus: { packets: celt(101) } })));
  assert.deepEqual(report.sound, { codec: 'Opus', seconds: (101 * 960 - 312) / 48000, channels: 2, sampleRate: 48000 });
  // Two seconds of packets, but 80 ms of them are pre-skip that no decoder plays.
  const late = film({ opus: { head: opusHead({ preSkip: 3840 }), packets: celt(100) } });
  assert.match(grab(() => filmCheck({ ...GRID, priming: 3840 }, readMp4(late))).message, /soundtrack lasts 1\.920 s against a 2\.000 s film/);
  // Without its dOps no decoder can open the track.
  const bytes = film({ opus: { packets: celt(101) } });
  bytes[bytes.findIndex((_, i) => String.fromCharCode(...bytes.subarray(i, i + 4)) === 'dOps') + 3] = 0x78;
  assert.match(grab(() => filmCheck(OPUS, readMp4(bytes))).message, /no playable soundtrack/);
});

test('the film check refuses a soundtrack that ends before its edit, however little', () => {
  // One AAC packet short: 93 packets hold 95232 of the 96000 samples the edit plays.
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ audio: 93 })))).message, /soundtrack lasts 1\.984 s against a 2\.000 s film/);
  // Opus packets that stop 312 samples short once the pre-skip is skipped.
  assert.match(grab(() => filmCheck(OPUS, readMp4(film({ opus: { packets: celt(100) } })))).message, /soundtrack lasts 1\.99\d s against a 2\.000 s film/);
  // Covered exactly or past: 94 AAC packets, 101 Opus packets.
  assert.equal(filmCheck(GRID, readMp4(film({ audio: 94 }))).frames, 48);
  assert.equal(filmCheck(OPUS, readMp4(film({ opus: { packets: celt(101) } }))).frames, 48);
});

test('the audio stand-ins emit as many packets as the Edge encoders do', async () => {
  const count = async (codec, frames) => {
    const { AudioEncoder, AudioData } = fakeCodecs();
    let n = 0;
    const encoder = new AudioEncoder({ output() { n++; }, error(e) { throw e; } });
    encoder.configure({ codec, sampleRate: 48000, numberOfChannels: 2 });
    for (let at = 0; at < frames; at += 4800) encoder.encode(new AudioData({ numberOfFrames: Math.min(4800, frames - at) }));
    await encoder.flush();
    return n;
  };
  // Edge 153's counts for 2, 6 and 7 s at 48 kHz: Opus packets cover its
  // 312-sample pre-skip as well as the input.
  const lengths = [96000, 288000, 336000];
  assert.deepEqual(await Promise.all(lengths.map((f) => count('opus', f))), [101, 301, 351]);
  assert.deepEqual(await Promise.all(lengths.map((f) => count('mp4a.40.2', f))), [94, 282, 329]);
});

test('every drawn frame is encoded once, at its own timestamp, however slowly it draws', async () => {
  const { p, solved } = piece();
  const { env: e, codecs } = env({ step: 250 });
  const { bytes, report } = await exportFilm(p, solved, e);
  const n = playheads(p).length;
  assert.equal(codecs.log.frames.length, n, 'one frame handed over per drawn frame');
  assert.deepEqual(codecs.log.frames.map((f) => f.timestamp), Array.from({ length: n }, (_, i) => Math.round((i * 1e6) / 24)));
  assert.ok(codecs.log.frames.every((f) => f.closed), 'every frame is released');
  assert.equal(report.frames, n);
  assert.equal(report.seconds, n / 24);
  assert.equal(report.keyframes, 1, 'one keyframe per two seconds');
  assert.ok(report.realtime < 1, 'a piece slower than real time is a slower export, not a shorter film');
  assert.equal(readMp4(bytes).tracks[0].samples, n);
});

test('an exported film names its piece, seed, parameters, frame grid and scale', async () => {
  const reach = { reach: { value: 0.5, min: 0, max: 1, meaning: 'how far the bar reaches' } };
  const draw = (g, s, t) => g.fillRect(0, 0, 64 * t * s.params.reach + 1, 48);
  const want = (loop, scale) => ({
    artifex: VERSION, piece: 'film-fixture', seed: 7, size: { w: 64, h: 48 }, outputs: ['raster'],
    params: { reach: 0.25 }, film: { frames: 48, hz: 24, loop, scale },
  });
  const { p } = piece({ params: reach, draw });
  const { bytes, report } = await exportFilm(p, solve(p, 7, { reach: 0.25 }), env().env);
  assert.deepEqual(readMp4(bytes).manifest, want(false, 1));
  assert.deepEqual(report.manifest, want(false, 1));
  // A looping timeline puts frame i at i / 48 instead of i / 47, so the grid
  // says which; a piece may draw finer detail at 2x, so the scale is named too.
  const { p: loop } = piece({ params: reach, draw, time: { duration: 2, hz: 24, loop: true } });
  const twice = await exportFilm(loop, solve(loop, 7, { reach: 0.25 }), env().env, { scale: 2 });
  assert.deepEqual(readMp4(twice.bytes).manifest, want(true, 2));
});

test('every frame reaches the encoder as BT.709 limited-range NV12, whatever the encoder reports', async () => {
  // A red frame, which this stand-in encoder reports as full-range sRGB; the film does not take its word.
  const { p, solved } = piece({ draw(g) { g.fillStyle = '#f00'; g.fillRect(0, 0, 64, 48); } });
  const { env: e, codecs, contexts, draws } = env({ draws: true });
  const { bytes, report } = await exportFilm(p, solved, e);
  const frames = codecs.log.frames;
  assert.equal(frames.length, playheads(p).length);
  assert.ok(frames.every((f) => f.format === 'NV12'), 'the encoder is handed video colour, not a canvas to convert');
  assert.ok(frames.every((f) => JSON.stringify(f.colorSpace) === JSON.stringify(BT709)), 'every frame says BT.709 limited range');
  const n = 64 * 48;
  assert.equal(frames[0].data.length, n * 1.5);
  // Red is 62.559, 102.336, 240 exactly, each rounded after its sample's dither.
  const round = (v, x, y, plane) => Math.floor(v + 0.5 + dither(x, y, plane));
  assert.deepEqual([...frames[0].data.subarray(n - 2, n + 2)],
    [round(62.559, 62, 47, 0), round(62.559, 63, 47, 0), round(102.336, 0, 0, 1), 240], 'red, in BT.709 limited range');
  assert.deepEqual(readMp4(bytes).tracks[0].colour, { primaries: 1, transfer: 1, matrix: 1, fullRange: false });
  assert.equal(report.conversion, 'cpu', 'no WebGL2 here, so the CPU converts');
  assert.deepEqual(contexts[0], { willReadFrequently: true }, 'a canvas read back every frame is kept where it is drawn from the first');
  assert.equal(contexts[1], undefined, 'a canvas of the GPU is drawn into it before the first frame, so a browser with a GPU draws there');
  assert.deepEqual(draws[0], [64, 48, 1, 1], 'the first image drawn into the film canvas is that one pixel');
  assert.deepEqual(contexts.slice(2, 4), [undefined, { willReadFrequently: true }],
    'a test pattern on the film canvas is compared with one on a default canvas and one kept in memory');
  assert.deepEqual(contexts.slice(4), [undefined, { willReadFrequently: true }],
    'the flash reader shrinks each frame onto a canvas of its own and reads only its copy, kept in memory');
  assert.equal(report.rasterizer, null, 'this stand-in draws every canvas alike, so the pattern cannot tell');
  const quiet = await exportFilm(p, solved, env({ colorSpace: null }).env);
  assert.deepEqual(readMp4(quiet.bytes).tracks[0].colour, { primaries: 1, transfer: 1, matrix: 1, fullRange: false },
    'an encoder that reports no colour space still makes a tagged film');
});

test('a CPU-route film whose canvas loses its GPU is drawn again on a canvas kept in memory', async () => {
  const { p, solved } = piece({ draw(g, s, t) { g.fillStyle = '#f00'; g.fillRect(0, 0, 64 * t + 1, 48); } });
  const kept = env();
  const clean = await exportFilm(p, solved, kept.env);
  assert.equal(clean.report.contextLost, false);
  const pictures = (log) => log.frames.slice(-48).map((f) => Buffer.from(f.data).toString('base64'));
  // As in installed Edge, the film canvas reads back transparent from frame
  // `blank`, and says so only at `fire`: by contextlost mid-film, on the last
  // frame, or only during the wait after the last frame; or by isContextLost
  // alone, with no event.
  for (const [blank, fire] of [[10, 12], [48, 48], [48, 'wait'], [48, 'flag']]) {
    const { env: e, draws, codecs } = env({ draws: true });
    const make = e.createCanvas;
    let film = null;
    let listeners = [];
    const say = () => listeners.forEach((f) => f());
    const pause = e.pause;
    e.pause = async (ms) => { if (ms && fire === 'wait' && film) say(); return pause(ms); };
    e.createCanvas = (w, h) => {
      const canvas = make(w, h);
      const getContext = canvas.getContext;
      canvas.getContext = (...args) => {
        const g = getContext.apply(canvas, args);
        if (film || w !== 64 || !(args[1] && args[1].willReadFrequently)) return g;
        film = canvas;
        canvas.addEventListener = (type, f) => { if (type === 'contextlost') listeners.push(f); };
        canvas.removeEventListener = (type, f) => { if (type === 'contextlost') listeners = listeners.filter((x) => x !== f); };
        const read = g.getImageData;
        let reads = 0;
        g.isContextLost = () => fire === 'flag' && reads >= blank;
        g.getImageData = function (...box) {
          const got = read.apply(this, box);
          // Frames only: the test pattern read before the first is not one.
          if (box[2] !== 64) return got;
          if (++reads >= blank) got.data.fill(0);
          if (reads === fire) say();
          return got;
        };
        return g;
      };
      return canvas;
    };
    const calls = [];
    const { bytes, report } = await exportFilm(p, solved, e, { onProgress: (...a) => calls.push(a) });
    assert.equal(report.conversion, 'cpu');
    assert.equal(report.contextLost, true, `lost at frame ${fire}`);
    const restartAt = calls.findIndex((c) => c[2] !== null);
    assert.deepEqual(calls[restartAt], [1, 48, 'starting over in memory: the canvas lost its GPU'], `lost at frame ${fire}: the progress that jumps back to frame 1 says why`);
    assert.ok(restartAt > 0 && calls.slice(0, restartAt).every((c) => c[2] === null), `lost at frame ${fire}: the lost pass reports no restart`);
    assert.equal(report.rasterizer, null, 'the pass drawn in memory on purpose is not tested for where it was drawn');
    assert.equal(codecs.log.frames.length, (typeof fire === 'number' ? fire : 48) + 48, 'the lost pass stops at the frame that says so');
    assert.equal(listeners.length, 0, 'the lost pass stops listening, so a later loss cannot touch it');
    assert.ok(Buffer.from(bytes).equals(Buffer.from(clean.bytes)), `lost at frame ${fire}: the same file`);
    assert.deepEqual(pictures(codecs.log), pictures(kept.codecs.log), `lost at frame ${fire}: the pictures a canvas that kept its GPU draws`);
    assert.equal(draws.filter(([w, , sw]) => w === 64 && sw === 1).length, 1, 'the canvas in memory is not drawn onto the GPU');
  }
});

test('a film drawn again after its canvas lost the GPU draws from a fresh solve, since the crash blanked the canvases kept with the old one', async () => {
  // As the finish keeps its grain tile with the solve: a canvas made once per
  // solve and drawn on every frame.
  const kept = [];
  const { p, solved } = piece({
    draw(g, s, t) {
      if (!s.stamp) {
        s.stamp = fakeCanvas({ width: 16, height: 16 }, nullSurface);
        const k = s.stamp.getContext('2d');
        k.fillStyle = '#0f0';
        k.fillRect(0, 0, 16, 16);
        kept.push(s.stamp);
      }
      g.fillStyle = '#f00';
      g.fillRect(0, 0, 64 * t + 1, 48);
      g.drawImage(s.stamp, 8, 8);
    },
  });
  const clean = env();
  const want = await exportFilm(p, solved, clean.env);
  // A GPU process crash at frame 10, as in installed Edge: the film canvas reads
  // back transparent from then on and says so, and every canvas made before
  // it, the one kept with the solve among them, is blanked with no error.
  const { env: e, codecs } = env();
  const make = e.createCanvas;
  let film = null;
  e.createCanvas = (w, h) => {
    const canvas = make(w, h);
    const getContext = canvas.getContext;
    canvas.getContext = (...args) => {
      const g = getContext.apply(canvas, args);
      if (film || w !== 64 || !(args[1] && args[1].willReadFrequently)) return g;
      film = canvas;
      const read = g.getImageData;
      let reads = 0;
      g.isContextLost = () => reads >= 10;
      g.getImageData = function (...box) {
        const got = read.apply(this, box);
        // Frames only: the test pattern read before the first is not one.
        if (box[2] !== 64) return got;
        if (++reads === 10) kept.forEach((c) => c.pixels.fill(0));
        if (reads >= 10) got.data.fill(0);
        return got;
      };
      return g;
    };
    return canvas;
  };
  const { bytes, report } = await exportFilm(p, solved, e);
  assert.equal(report.contextLost, true);
  const pictures = (log) => log.frames.slice(-48).map((f) => Buffer.from(f.data).toString('base64'));
  const drawn = pictures(codecs.log), clear = pictures(clean.codecs.log);
  assert.equal(drawn.findIndex((frame, i) => frame !== clear[i]), -1, 'the first frame drawn again that differs from a canvas that kept its GPU');
  assert.ok(Buffer.from(bytes).equals(Buffer.from(want.bytes)), 'the same file');
});

test('the report names where the browser drew the CPU route\'s film, by a test pattern that leaves no trace on it', async () => {
  // Drawn with the default fillStyle, so a style the pattern left set would show.
  const { p, solved } = piece({ draw(g) { g.fillRect(40, 0, 24, 48); } });
  // As installed Edge draws: a canvas asked to be read often, until a default
  // canvas is drawn into it, reads its translucent pixels a level apart from a
  // default canvas's. `promote` false is a browser that no longer moves it.
  const edge = (promote) => {
    const made = env();
    const make = made.env.createCanvas;
    made.env.createCanvas = (w, h) => {
      const canvas = make(w, h);
      const getContext = canvas.getContext;
      canvas.getContext = (type, attributes) => {
        const g = getContext.call(canvas, type, attributes);
        if (!(attributes && attributes.willReadFrequently) || g.modelled) return g;
        g.modelled = true;
        let memory = true;
        const drawImage = g.drawImage, read = g.getImageData;
        g.drawImage = function (src, ...rest) { if (promote && src.width === 1) memory = false; return drawImage.call(this, src, ...rest); };
        g.getImageData = function (...box) {
          const got = read.apply(this, box);
          if (memory) for (let i = 0; i < got.data.length; i += 4) if (got.data[i + 3] % 255) got.data[i] ^= 1;
          return got;
        };
        return g;
      };
      return canvas;
    };
    return made;
  };
  const gpu = edge(true);
  const promoted = await exportFilm(p, solved, gpu.env);
  assert.equal(promoted.report.conversion, 'cpu');
  assert.equal(promoted.report.rasterizer, 'gpu', 'the pattern comes out as on a default canvas');
  const moved = await exportFilm(p, solved, edge(false).env);
  assert.equal(moved.report.rasterizer, 'memory', 'the pattern comes out as on a canvas kept in memory');
  // A pooled film's workers are told the same, before they draw; these refuse, so the film is drawn here.
  for (const [made, drawnOn] of [[edge(true), 'gpu'], [edge(false), 'memory'], [env(), null]]) {
    const told = [];
    Object.assign(made.env, {
      Blob, URL: { createObjectURL: () => 'blob:told', revokeObjectURL: () => {} }, OffscreenCanvas: class {},
      Worker: class {
        postMessage(msg) { told.push(msg.rasterizer); setImmediate(() => this.onmessage({ data: { kind: 'fatal', message: 'refused' } })); }
        terminate() {}
      },
    });
    const pooled = await exportFilm(p, solved, made.env, { workers: 2, bundle: '/* told */' });
    assert.deepEqual([told, pooled.report.rasterizer, pooled.report.workers], [[drawnOn, drawnOn], drawnOn, 1]);
  }
  // Every frame is the frame a fresh canvas draws: the pattern, its style and its path are gone.
  const fresh = fakeCanvas({ width: 64, height: 48 }, nullSurface);
  const fg = fresh.getContext('2d');
  const want = playheads(p).map((head) => { fg.clearRect(0, 0, 64, 48); drawFrame(fg, p, solved, head, { scale: 1 }); return Buffer.from(rgbaToNV12(fg.getImageData(0, 0, 64, 48).data, 64, 48)).toString('base64'); });
  const got = gpu.codecs.log.frames.map((f) => Buffer.from(f.data).toString('base64'));
  assert.equal(got.length, want.length);
  assert.equal(got.findIndex((frame, i) => frame !== want[i]), -1, 'the first frame that differs from a fresh canvas\'s');
});

test('a CPU-route film drawn again in memory reports where the pass it replaced was drawn', async () => {
  const { p, solved } = piece({ draw(g, s, t) { g.fillStyle = '#f00'; g.fillRect(0, 0, 64 * t + 1, 48); } });
  // Installed Edge's drawing as in the test above, and a film canvas that
  // loses its GPU at frame 10 and says so at once.
  const lost = (promote) => {
    const made = env();
    const make = made.env.createCanvas;
    let film = null;
    made.env.createCanvas = (w, h) => {
      const canvas = make(w, h);
      const getContext = canvas.getContext;
      canvas.getContext = (type, attributes) => {
        const g = getContext.call(canvas, type, attributes);
        if (!(attributes && attributes.willReadFrequently) || g.modelled) return g;
        g.modelled = true;
        const watched = !film && w === 64;
        if (watched) film = canvas;
        let memory = true;
        let reads = 0;
        const drawImage = g.drawImage, read = g.getImageData;
        g.drawImage = function (src, ...rest) { if (promote && src.width === 1) memory = false; return drawImage.call(this, src, ...rest); };
        g.isContextLost = () => watched && reads >= 10;
        g.getImageData = function (...box) {
          const got = read.apply(this, box);
          if (memory) for (let i = 0; i < got.data.length; i += 4) if (got.data[i + 3] % 255) got.data[i] ^= 1;
          // Frames only: the test pattern read before the first is not one.
          if (watched && box[2] === 64 && ++reads >= 10) got.data.fill(0);
          return got;
        };
        return g;
      };
      return canvas;
    };
    return made;
  };
  const clean = await exportFilm(p, solved, env().env);
  assert.equal(clean.report.rasterizerBeforeRedraw, null, 'no pass was replaced');
  for (const [promote, drawn] of [[true, 'gpu'], [false, 'memory']]) {
    const { bytes, report } = await exportFilm(p, solved, lost(promote).env);
    assert.equal(report.contextLost, true);
    assert.equal(report.rasterizer, null, 'the pass drawn in memory on purpose is not tested for where it was drawn');
    assert.equal(report.rasterizerBeforeRedraw, drawn, `the lost pass was drawn ${drawn === 'gpu' ? 'on the GPU' : 'in memory'}`);
    assert.ok(Buffer.from(bytes).equals(Buffer.from(clean.bytes)), 'the same file');
  }
});

test('a film whose encoder fails is drawn once more in memory on a fresh encoder, and fails if that one fails too', async () => {
  const { p, solved } = piece({ draw(g, s, t) { g.fillStyle = '#f00'; g.fillRect(0, 0, 64 * t + 1, 48); } });
  const clean = await exportFilm(p, solved, env().env);
  assert.equal(clean.report.encoderError, null);
  // As a GPU process crash can kill a hardware encoder in installed Edge: the
  // first encoder reports an error at frame 10, and after it rejects its
  // flush and refuses every frame, as a closed WebCodecs encoder does.
  const failing = (times, options = {}, at = 10) => {
    const made = env({ draws: true, ...options });
    const { VideoEncoder } = made.env;
    made.made = 0;
    made.env.VideoEncoder = class extends VideoEncoder {
      constructor(init) {
        super(init);
        this.fails = made.made++ < times;
      }

      configure(config) {
        if (this.fails && at < 0) { this.state = 'closed'; this.error(new Error('EncodingError: Encoding error.')); return undefined; }
        return super.configure(config);
      }

      encode(frame, opts) {
        if (this.fails && this.sent === at && this.state !== 'closed') { this.state = 'closed'; this.error(new Error('EncodingError: Encoding error.')); return undefined; }
        if (this.state === 'closed') throw new Error('InvalidStateError: the encoder is closed');
        return super.encode(frame, opts);
      }

      async flush() { if (this.state === 'closed') throw new Error('EncodingError: flush after failure'); }
    };
    return made;
  };
  const once = failing(1);
  const calls = [];
  const { bytes, report } = await exportFilm(p, solved, once.env, { onProgress: (...a) => calls.push(a) });
  assert.equal(once.made, 2, 'one fresh encoder');
  const restartAt = calls.findIndex((c) => c[2] !== null);
  assert.deepEqual(calls[restartAt], [1, 48, 'starting over in memory: the encoder failed'], 'the progress that jumps back to frame 1 says why');
  assert.ok(restartAt > 0 && calls.slice(0, restartAt).every((c) => c[2] === null), 'the first pass reports no restart');
  assert.equal(report.encoderError, 'video: Error: EncodingError: Encoding error.', 'the report names the encoder and the error the film was drawn again after');
  assert.equal(report.contextLost, false);
  assert.equal(report.rasterizer, null, 'the pass drawn in memory on purpose is not tested for where it was drawn');
  assert.equal(readMp4(bytes).tracks[0].samples, 48);
  assert.ok(Buffer.from(bytes).equals(Buffer.from(clean.bytes)), 'the same file an encoder that never failed writes');
  assert.equal(once.draws.filter(([w, , sw]) => w === 64 && sw === 1).length, 1, 'the second pass draws on a canvas kept in memory');
  const gpu = await exportFilm(p, solved, failing(1, { webgl: true }).env);
  assert.equal(gpu.report.conversion, 'cpu', 'a GPU-route film drawn again in memory says the CPU converted it');
  assert.ok(Buffer.from(gpu.bytes).equals(Buffer.from(clean.bytes)));
  // An encoder that fails as it is configured dropped no reported progress, so
  // the pass drawn again is not a restart.
  const first = [];
  await exportFilm(p, solved, failing(1, {}, -1).env, { onProgress: (...a) => first.push(a) });
  assert.equal(first.length, 48, 'only the pass drawn again reports progress');
  assert.equal(first.filter((c) => c[2] !== null).length, 0, 'a pass that reported no frames is not a restart');
  const always = failing(Infinity);
  await assert.rejects(exportFilm(p, solved, always.env), /^Error: EncodingError: Encoding error\.$/);
  assert.equal(always.made, 2, 'one rerun, not a loop');
});

test('encodedSound gives, packet for packet, what the export writes of a soundtrack, and null where its codec cannot be encoded', async () => {
  const { encodedSound } = require('../core/film.js'), { renderSound } = require('../core/render.js');
  const { p, solved } = piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const rendered = async (codec) => {
    const buffer = await renderSound(p, solved, { OfflineAudioContext: fakeAudio().Context, sampleRate: 48000, channels: 2 });
    normalizeLoudness(buffer, codec);
    return buffer;
  };
  for (const [codec, options, priming, length] of [['mp4a', {}, 2112, 1024], ['Opus', { aac: false }, 312, 960]]) {
    const made = env(options);
    made.env.AudioEncoder = hearing(made.env.AudioEncoder);
    const { bytes } = await exportFilm(p, solved, made.env);
    const track = readMp4(bytes).tracks[1], buffer = await rendered(codec);
    const own = await encodedSound(made.env, buffer, codec);
    assert.deepEqual([own.priming, own.length], [priming, length]);
    assert.deepEqual([track.codec, track.edits[0].mediaTime, track.deltas], [codec, priming, [[track.samples, length]]], codec + ': as the film holds them');
    assert.deepEqual([...own.entry], [...track.entry], codec + ': the film\'s sample entry');
    assert.equal(own.packets.length, track.samples, codec);
    const other = own.packets.findIndex((b, i) => !Buffer.from(b).equals(Buffer.from(bytes.subarray(track.positions[i], track.positions[i] + track.sizes[i]))));
    assert.equal(other, -1, `${codec}: packet ${other} is the film's`);
    // A changed sample changes the packets from its own on.
    buffer.getChannelData(1)[60000] = 0.25;
    const changed = (await encodedSound(made.env, buffer, codec)).packets.findIndex((b, i) => !Buffer.from(b).equals(Buffer.from(own.packets[i])));
    assert.ok(changed > 0 && changed <= Math.floor((60000 + priming) / length), `${codec}: packet ${changed} is the first changed`);
  }
  for (const [codec, options] of [['mp4a', { aac: false }], ['Opus', { opus: false }]]) {
    assert.equal(await encodedSound(env(options).env, await rendered(codec), codec), null, codec + ': a browser that encodes only the other codec');
  }
  const failing = env();
  failing.env.AudioEncoder = class extends failing.env.AudioEncoder { encode() { this.error(new Error('EncodingError: Encoding error.')); } };
  assert.equal(await encodedSound(failing.env, await rendered('mp4a'), 'mp4a'), null, 'an encoder that fails');
});

test('a soundtrack whose encoder fails is encoded once more on a fresh encoder, and fails if that one fails too', async () => {
  let renders = 0;
  const { p, solved } = piece({ sound(ctx) { renders++; const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const clean = await exportFilm(p, solved, env().env);
  // As a GPU process crash killed Edge's AAC encoder: the first encoder reports
  // an error on its third input, and after it refuses every input and rejects
  // its flush, as a closed WebCodecs encoder does.
  const failing = (times) => {
    const made = env();
    const { AudioEncoder } = made.env;
    made.made = 0;
    made.env.AudioEncoder = class extends AudioEncoder {
      constructor(init) {
        super(init);
        this.fails = made.made++ < times;
        this.inputs = 0;
      }

      encode(data) {
        if (this.fails && this.inputs++ === 2) { this.closed = true; this.error(new Error('EncodingError: Encoding error.')); return undefined; }
        if (this.closed) throw new Error('InvalidStateError: the encoder is closed');
        return super.encode(data);
      }

      async flush() { if (this.closed) throw new Error('EncodingError: flush after failure'); return super.flush(); }
    };
    return made;
  };
  renders = 0;
  const once = failing(1);
  const { bytes, report } = await exportFilm(p, solved, once.env);
  assert.equal(once.made, 2, 'one fresh encoder');
  assert.equal(renders, 1, 'the soundtrack is rendered once and encoded twice');
  assert.equal(report.encoderError, 'sound: Error: EncodingError: Encoding error.', 'the report names the encoder and the error it failed with');
  assert.ok(Buffer.from(bytes).equals(Buffer.from(clean.bytes)), 'the same file an encoder that never failed writes');
  const always = failing(Infinity);
  await assert.rejects(exportFilm(p, solved, always.env), /^Error: EncodingError: Encoding error\.$/);
  assert.equal(always.made, 2, 'one retry, not a loop');
});

test('a soundtrack refused for a fault a fresh encoder repeats is not encoded again', async () => {
  const { p, solved } = piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const counted = (options) => {
    const made = env(options);
    const { AudioEncoder } = made.env;
    made.made = 0;
    made.env.AudioEncoder = class extends AudioEncoder { constructor(init) { super(init); made.made++; } };
    return made;
  };
  const blind = counted({ aac: false, describe: false });
  await assert.rejects(exportFilm(p, solved, blind.env), /gave no OpusHead/);
  assert.equal(blind.made, 1, 'an encoder that gives no OpusHead is not asked again');
  // A browser that refuses the soundtrack's AudioData, with no error from the encoder.
  const refused = counted({});
  const { AudioData } = refused.env;
  refused.env.AudioData = class extends AudioData {
    constructor(init) { if (init.timestamp > 0) throw new TypeError('fixture: AudioData refused'); super(init); }
  };
  await assert.rejects(exportFilm(p, solved, refused.env), /^TypeError: fixture: AudioData refused$/);
  assert.equal(refused.made, 1, 'an AudioData the browser refuses is not made again for a fresh encoder');
});

test('a video encoder that fails on the encoder route is named in the report of the film converted instead', async () => {
  const { p, solved } = piece();
  const made = env({ webgl: true, decode: true });
  const { VideoEncoder } = made.env;
  made.made = 0;
  made.env.VideoEncoder = class extends VideoEncoder {
    constructor(init) { super(init); this.fails = made.made++ === 0; }

    encode(frame, opts) {
      if (this.fails && this.sent === 10) { this.fails = false; this.error(new Error('EncodingError: Encoding error.')); return undefined; }
      return super.encode(frame, opts);
    }
  };
  const { report } = await exportFilm(p, solved, made.env);
  assert.equal(made.made, 2, 'the conversion runs on a fresh encoder');
  assert.equal(report.conversion, 'cpu');
  assert.equal(report.encoderError, 'encoder route: Error: EncodingError: Encoding error.', 'the report names the route and the error the film was converted after');
});

test('a draw that throws in a pass whose encoder has reported an error fails the export with its own error', async () => {
  // The piece throws once, on its first frame drawn again for the flash count.
  let drawn = 0;
  const { p, solved } = piece({ draw(g, s, t) { if (++drawn === 49) throw new Error('fixture draw failed'); g.fillRect(0, 0, 64 * t + 1, 48); } });
  const saved = { Worker: global.Worker, OffscreenCanvas: global.OffscreenCanvas, createImageBitmap: global.createImageBitmap };
  // A flash worker that fails, so the pass draws every frame again to count them.
  Object.assign(global, {
    OffscreenCanvas: class {},
    createImageBitmap: async () => ({ close() {} }),
    Worker: class {
      postMessage() { setImmediate(() => this.onerror({ message: 'worker lost', preventDefault() {} })); }
      terminate() {}
    },
  });
  // The first encoder reports an error on the last frame, and its flush still resolves.
  const made = env();
  const { VideoEncoder } = made.env;
  made.made = 0;
  made.env.VideoEncoder = class extends VideoEncoder {
    constructor(init) { super(init); this.fails = made.made++ === 0; }

    encode(frame, opts) {
      if (this.fails && this.sent === 47) { this.error(new Error('EncodingError: Encoding error.')); return undefined; }
      return super.encode(frame, opts);
    }
  };
  try {
    await assert.rejects(exportFilm(p, solved, made.env), /^Error: fixture draw failed$/);
  } finally { Object.assign(global, saved); }
  assert.equal(made.made, 1, 'not drawn again on a fresh encoder');
});

test('the film report counts the flashes in the frames it encodes', async () => {
  // White and black swapping 4 times a second, on every route.
  const draw = (g, s, t, clock) => { g.fillStyle = Math.floor(clock.frame / 3) % 2 ? '#fff' : '#000'; g.fillRect(0, 0, 64, 48); };
  const { p, solved } = piece({ draw });
  for (const options of [{}, { webgl: true, decode: true }]) {
    const { report } = await exportFilm(p, solved, env(options).env);
    assert.equal(report.flashes.worst.flashes, 4, report.conversion);
    assert.equal(report.flashes.general, 7);
    assert.deepEqual([report.flashes.worst.x, report.flashes.worst.y], [0, 0]);
    // Both seconds hold 4 flashes, past the limit of 3; the worst is one of them.
    assert.deepEqual(report.flashes.over.map((e) => [e.second, e.kind, e.flashes]), [[0, 'general', 4], [1, 'general', 4]]);
    assert.ok(report.flashes.over.some((e) => e.start === report.flashes.worst.start), 'the worst second is listed over the limit');
    assert.ok(Number.isInteger(report.flashMs));
  }
  const still = piece({ draw(g) { g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 48); } });
  assert.deepEqual((await exportFilm(still.p, still.solved, env().env)).report.flashes, { general: 0, red: 0, worst: null, over: [] });
});

test('an export whose flash worker fails still counts its flashes, and stops the worker of a pass it leaves', async () => {
  const draw = (g, s, t, clock) => { g.fillStyle = Math.floor(clock.frame / 3) % 2 ? '#fff' : '#000'; g.fillRect(0, 0, 64, 48); };
  const { p, solved } = piece({ draw });
  const saved = { Worker: global.Worker, OffscreenCanvas: global.OffscreenCanvas, createImageBitmap: global.createImageBitmap };
  const workers = { made: 0, stopped: 0 };
  // Workers that fail once sent a stack, so every count is lost with its worker.
  Object.assign(global, {
    OffscreenCanvas: class {},
    createImageBitmap: async () => ({ close() {} }),
    Worker: class {
      constructor() { workers.made++; }
      postMessage() { setImmediate(() => this.onerror({ message: 'worker lost', preventDefault() {} })); }
      terminate() { workers.stopped++; }
    },
  });
  try {
    // The encoder reports full range from frame 10, so the export leaves that pass and converts.
    const { report } = await exportFilm(p, solved, env({ webgl: true, decode: true, switchAt: 10 }).env);
    assert.equal(report.conversion, 'cpu');
    assert.equal(report.flashes.worst.flashes, 4);
    assert.equal(report.flashes.general, 7);
    assert.deepEqual(report.flashes.over.map((e) => e.second), [0, 1], 'the recount lists the seconds over the limit');
  } finally { Object.assign(global, saved); }
  assert.deepEqual(workers, { made: 2, stopped: 2 }, 'each pass made a worker and stopped it');
});

test('the encoder converts frames itself where both probes and every colour space it reports prove limited-range BT.709', async () => {
  // The piece fills in the colour it finds, then in translucent red.
  const found = [];
  const { p, solved } = piece({
    draw(g, s, t) { found.push(g.fillStyle); g.fillRect(0, 0, 64 * t + 2, 24); g.fillStyle = 'rgba(255,0,0,0.5)'; g.fillRect(0, 24, 64, 24); },
  });
  const { env: e, codecs } = env({ webgl: true, decode: true });
  const { bytes, report } = await exportFilm(p, solved, e);
  assert.equal(report.conversion, 'encoder');
  assert.deepEqual([...new Set(found)], ['#000'], 'the probes leave the canvas as they found it');
  const frames = codecs.log.frames;
  assert.ok(frames.every((f) => f.data.pixels && !f.format), 'every frame handed over as the WebGL2 copy, none converted');
  // A probe first, every frame one frame later than its own time, a probe last.
  const us = (i) => Math.round((i * 1e6) / 24);
  assert.deepEqual(frames.map((f) => f.timestamp), [0, ...Array.from({ length: 49 }, (_, i) => us(1) + us(i))]);
  const file = readMp4(bytes);
  assert.equal(file.tracks[0].samples, 48, 'the probes are left out of the film');
  assert.equal(file.tracks[0].reordered, false, 'and every frame is moved back to its own time');
  assert.equal(file.tracks[0].keys[0], 1);
});

test('an encoder that writes full range, changes range part-way or reports anything else gets its frames converted', async () => {
  const { p, solved } = piece();
  const run = async (options) => {
    const { env: e, codecs } = env({ webgl: true, decode: true, ...options });
    const { bytes, report } = await exportFilm(p, solved, e);
    const frames = codecs.log.frames;
    return {
      conversion: report.conversion, copied: frames.filter((f) => f.data.pixels).length,
      converted: frames.filter((f) => f.format === 'NV12' && JSON.stringify(f.colorSpace) === JSON.stringify(BT709)).length,
      samples: readMp4(bytes).tracks[0].samples,
    };
  };
  const converted = (copied) => ({ conversion: 'cpu', copied, converted: 48, samples: 48 });
  const said = (space) => ({ primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: false, ...space });
  // The first probe decodes full range, so nothing past it is copied.
  assert.deepEqual(await run({ canvasRange: 'full' }), converted(1), 'full range throughout');
  assert.deepEqual(await run({ canvasRange: 'full', claims: said() }), converted(1), 'full range reported as limited');
  // Every configuration it reports must say limited-range BT.709.
  assert.deepEqual(await run({ claims: said({ fullRange: true }) }), converted(1), 'limited range reported as full');
  assert.deepEqual(await run({ claims: said({ matrix: 'smpte170m' }) }), converted(1), 'the BT.601 matrix reported');
  assert.deepEqual(await run({ claims: null }), converted(1), 'no colour space reported');
  assert.deepEqual(await run({ refuseCanvas: true }), converted(0), 'no frame made of the copy');
  // Full range from the probe and nine frames on: the new colour space it
  // reports stops the copy at once; unreported, the last probe finds it.
  assert.deepEqual(await run({ switchAt: 10 }), converted(11), 'a change it reports');
  assert.deepEqual(await run({ switchAt: 10, announce: false }), converted(50), 'a change it keeps quiet');
});

test('without a decoder or WebGL2 every frame is converted', async () => {
  const { p, solved } = piece();
  for (const options of [{ webgl: true }, { decode: true }]) {
    const { env: e, codecs } = env(options);
    const { report } = await exportFilm(p, solved, e);
    assert.equal(report.conversion, 'cpu');
    assert.ok(codecs.log.frames.every((f) => f.format === 'NV12'), JSON.stringify(options));
  }
});

test('a piece with sound gets a soundtrack exactly as long as its film, or no film at all', async () => {
  const { p, solved } = piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const { env: e, codecs } = env();
  const { bytes, report } = await exportFilm(p, solved, e);
  assert.equal(codecs.log.audioFrames, 2112 + 2 * 48000, 'the rendered soundtrack, exactly frames / hz long, after the AAC lead');
  const audio = readMp4(bytes).tracks.find((x) => x.kind === 'soun');
  assert.equal(audio.samples, Math.ceil((2112 + 2 * 48000) / 1024));
  assert.ok(report.sound, 'and the report reads it from the file');

  const mute = env({ aac: false, opus: false });
  await assert.rejects(exportFilm(p, solved, mute.env), /encodes neither AAC nor Opus/);
  assert.equal(mute.codecs.log.frames.length, 0, 'the soundtrack fails before a single frame is drawn');
  const silent = env().env;
  delete silent.AudioEncoder;
  await assert.rejects(exportFilm(p, solved, silent), /no AudioEncoder/);
});

test('a piece with sound falls back to Opus where AAC is refused, and keeps AAC wherever it is offered', async () => {
  const { p, solved } = piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const both = await exportFilm(p, solved, env().env);
  assert.equal(readMp4(both.bytes).tracks[1].codec, 'mp4a', 'AAC stays the first choice');

  const { bytes, report } = await exportFilm(p, solved, env({ aac: false }).env);
  const audio = readMp4(bytes).tracks[1];
  assert.equal(audio.codec, 'Opus');
  assert.equal(audio.samples, Math.ceil((312 + 2 * 48000) / 960), 'packets covering the pre-skip and the soundtrack');
  assert.deepEqual(audio.opus, { version: 0, channels: 2, preSkip: 0, inputSampleRate: 48000, outputGain: 0, mappingFamily: 0 });
  assert.deepEqual(audio.edits, [{ duration: 48000, mediaTime: 312, rate: 1 }], "the encoder's pre-skip reaches the edit list");
  assert.equal(report.sound.codec, 'Opus');

  // An encoder shows it gives no OpusHead only once it encodes, alongside the frames.
  const blind = env({ aac: false, describe: false });
  await assert.rejects(exportFilm(p, solved, blind.env), /gave no OpusHead/);
  assert.ok(blind.codecs.log.frames.length < 48, 'refused before the film is finished');
});

test('an AAC soundtrack follows a 2112-sample silent lead, and its edit skips the lead and any priming the encoder reports', async () => {
  const { p, solved } = piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  // What reaches the encoder, in order.
  const fed = [];
  const watched = (e) => {
    const Base = e.AudioEncoder;
    e.AudioEncoder = class extends Base {
      encode(data) { fed.push({ frames: data.numberOfFrames, at: data.timestamp, silent: data.data.every((v) => v === 0) }); super.encode(data); }
    };
    return e;
  };
  const plain = await exportFilm(p, solved, watched(env().env));
  assert.deepEqual(fed[0], { frames: 2112, at: 0, silent: true }, '2112 samples of silence first');
  assert.deepEqual(fed.slice(1, 3).map((f) => f.at), [44000, 144000], 'then the soundtrack, 44 ms in');
  assert.equal(fed.slice(1).reduce((n, f) => n + f.frames, 0), 2 * 48000, 'all of it');
  assert.deepEqual(readMp4(plain.bytes).tracks[1].edits, [{ duration: 48000, mediaTime: 2112, rate: 1 }], 'stamped at zero, as Edge stamps it: the edit skips the lead alone');

  // Opus primes itself and names it in its pre-skip: no lead.
  fed.length = 0;
  await exportFilm(p, solved, watched(env({ aac: false }).env));
  assert.deepEqual([fed[0].frames, fed[0].at], [4800, 0]);

  // This encoder primes 1024 samples before its input and says so, stamping its
  // first packet 1024 samples before zero.
  const early = env().env;
  const Base = early.AudioEncoder;
  early.AudioEncoder = class extends Base {
    constructor({ output, error }) { super({ output: (chunk, meta) => output({ ...chunk, timestamp: chunk.timestamp - 21333 }, meta), error }); }
    configure(config) { super.configure(config); this.held += 1024; }
  };
  const primed = await exportFilm(p, solved, early);
  assert.deepEqual(readMp4(primed.bytes).tracks[1].edits, [{ duration: 48000, mediaTime: 2112 + 1024, rate: 1 }]);
});

// A soundtrack made alongside the frames: an OfflineAudioContext whose render
// finishes after `frames` of the export's pauses, or at the next turn of the
// event loop, so nothing waits for ever; and encoders that log, in order, a `v`
// for each frame and an `a` for each piece of sound they are handed.
function paced(frames, options = {}) {
  const made = env(options);
  const order = [];
  const waiting = [];
  const { Context } = fakeAudio();
  const { VideoEncoder, AudioEncoder } = made.env;
  Object.assign(made.env, {
    OfflineAudioContext: class extends Context {
      startRendering() {
        const rendered = super.startRendering();
        return new Promise((resolve) => {
          const done = () => resolve(rendered);
          waiting.push({ left: frames, done });
          setTimeout(done, 0);
        });
      }
    },
    VideoEncoder: class extends VideoEncoder { encode(...args) { order.push('v'); return super.encode(...args); } },
    AudioEncoder: class extends AudioEncoder { encode(...args) { order.push('a'); return super.encode(...args); } },
    pause: async () => { for (const w of waiting) if (--w.left <= 0) w.done(); },
  });
  return { ...made, order };
}

const voiced = () => piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });

test('a soundtrack made alongside the frames gives the same file whichever finishes first', async () => {
  const { p, solved } = voiced();
  const files = [];
  for (const frames of [0, 5, 1000]) files.push(Buffer.from((await exportFilm(p, solved, paced(frames).env)).bytes));
  assert.ok(files[1].equals(files[0]), 'the sound ready part-way through the frames');
  assert.ok(files[2].equals(files[0]), 'the sound ready only after the last frame');
});

test('the frames draw while the soundtrack renders and encodes, and do not wait for it', async () => {
  const { p, solved } = voiced();
  const { env: e, order } = paced(5);
  const { report } = await exportFilm(p, solved, e);
  const sound = order.indexOf('a');
  assert.ok(order.indexOf('v') < sound, 'the first frame is encoded before any sound');
  assert.ok(order.lastIndexOf('v') > sound, 'and frames are still encoded once the sound is');
  assert.equal(order.filter((x) => x === 'v').length, 48);
  assert.equal(report.sound.codec, 'mp4a');
});

test('a soundtrack that fails stops the frames and fails the export with its own message', async () => {
  const thrown = piece({ sound() { throw new Error('fixture soundtrack failed'); } });
  const early = env();
  await assert.rejects(exportFilm(thrown.p, thrown.solved, early.env), /fixture soundtrack failed/);
  assert.ok(early.codecs.log.frames.length < 48, `stopped after ${early.codecs.log.frames.length} of 48 frames`);
  // The render finishes at the fifth frame's pause, and only then can the
  // encoder show it gives no OpusHead.
  const { p, solved } = voiced();
  const late = paced(5, { aac: false, describe: false });
  await assert.rejects(exportFilm(p, solved, late.env), /gave no OpusHead/);
  assert.ok(late.codecs.log.frames.length < 48, `stopped after ${late.codecs.log.frames.length} of 48 frames`);
  // A soundtrack that fails after the last frame fails the export all the same.
  const last = paced(1000, { aac: false, describe: false });
  await assert.rejects(exportFilm(p, solved, last.env), /gave no OpusHead/);
});

// An encoder that returns nothing, and no error, for the frames `which(kind, n)`
// picks, where `kind` is 'canvas' or 'memory' and `n` counts the frames of that
// kind it was handed before. Chromium's Media Foundation encoder does this to a
// frame it is handed as a texture when it cannot take the texture's lock within
// 100 ms.
function withholding(which, options = {}) {
  const made = env(options);
  const { VideoEncoder } = made.env;
  const withheld = [];
  made.env.VideoEncoder = class extends VideoEncoder {
    constructor(init) {
      let drop = false;
      super({ ...init, output: (chunk, meta) => { if (drop) { drop = false; withheld.push(chunk.timestamp); } else init.output(chunk, meta); } });
      this.seen = { canvas: 0, memory: 0 };
      this.dropNext = () => { drop = true; };
    }

    encode(frame, opts) {
      const kind = frame.data && frame.data.pixels ? 'canvas' : 'memory';
      if (which(kind, this.seen[kind]++)) this.dropNext();
      return super.encode(frame, opts);
    }
  };
  return { ...made, withheld };
}

test('a film the encoder route returns frames short of is encoded again, converted, and keeps every frame', async () => {
  const { p, solved } = piece();
  // The encoder route's canvas frames are its first probe, the 48 frames and its last probe.
  const lossy = withholding((kind, n) => kind === 'canvas' && n >= 21 && n <= 23, { webgl: true, decode: true });
  const calls = [];
  const { bytes, report } = await exportFilm(p, solved, lossy.env, { onProgress: (...a) => calls.push(a) });
  assert.equal(lossy.withheld.length, 3, 'the encoder route lost three frames');
  assert.equal(calls.length, 96, 'both passes report every frame');
  assert.deepEqual(calls[48], [1, 48, 'starting over: converting each frame'], 'the progress that jumps back to frame 1 says why');
  assert.ok(calls.slice(0, 48).every((c) => c[2] === null), 'the encoder route reports no restart');
  assert.equal(report.conversion, 'cpu');
  assert.equal(readMp4(bytes).tracks[0].samples, 48);
  const converted = await exportFilm(p, solved, env({ webgl: true }).env);
  assert.ok(Buffer.from(bytes).equals(Buffer.from(converted.bytes)), 'the same film the conversion writes on its own');
  // A film the encoder route returns whole keeps that route and its bytes.
  const whole = await exportFilm(p, solved, withholding(() => false, { webgl: true, decode: true }).env);
  const plain = await exportFilm(p, solved, env({ webgl: true, decode: true }).env);
  assert.equal(whole.report.conversion, 'encoder');
  assert.ok(Buffer.from(whole.bytes).equals(Buffer.from(plain.bytes)));
});

test('an encoder route dropped after it drew frames is named in the report, and one never proven is not', async () => {
  const { p, solved } = piece();
  const route = async (made) => (await exportFilm(p, solved, made.env)).report.encoderError;
  const lossy = withholding((kind, n) => kind === 'canvas' && n >= 21 && n <= 23, { webgl: true, decode: true });
  const { report } = await exportFilm(p, solved, lossy.env);
  assert.equal(report.encoderError, 'encoder route: the encoder returned 45 of 48 frames');
  assert.match(filmSaved(report), / Drawn twice: /, 'the saved note says the film was drawn twice');
  assert.equal(await route(env({ webgl: true, decode: true, switchAt: 10 })),
    'encoder route: the encoder reported a colour space other than limited-range BT.709', 'a change it reports');
  assert.equal(await route(env({ webgl: true, decode: true, switchAt: 10, announce: false })),
    'encoder route: the test pattern after the last frame did not come back as drawn', 'a change it keeps quiet');
  // A route that throws part-way, here on the copy of the film's 11th frame.
  const throwing = env({ webgl: true, decode: true });
  const { VideoFrame } = throwing.env;
  let copies = 0;
  throwing.env.VideoFrame = class extends VideoFrame {
    constructor(data, init) { if (data && data.pixels && copies++ === 11) throw new Error('fixture: no frame of the copy'); super(data, init); }
  };
  const thrown = (await exportFilm(p, solved, throwing.env)).report;
  assert.equal(thrown.encoderError, 'encoder route: Error: fixture: no frame of the copy', 'a route that throws');
  assert.match(filmSaved(thrown), / Drawn twice: /, 'a thrown route draws the film twice');
  // A route whose first probe fails drew no frame of the film, so nothing was drawn twice.
  for (const options of [{ canvasRange: 'full' }, { claims: null }, { refuseCanvas: true }]) {
    assert.equal(await route(env({ webgl: true, decode: true, ...options })), null, JSON.stringify(options));
  }
  // Nor did one whose encoder failed on that probe: the failure is named as the probe's.
  const early = env({ webgl: true, decode: true });
  const { VideoEncoder } = early.env;
  let encoders = 0;
  early.env.VideoEncoder = class extends VideoEncoder {
    constructor(init) { super(init); this.fails = encoders++ === 0; }

    encode(frame, opts) {
      if (this.fails) { this.fails = false; this.error(new Error('EncodingError: Encoding error.')); return undefined; }
      return super.encode(frame, opts);
    }
  };
  const calls = [];
  const once = (await exportFilm(p, solved, early.env, { onProgress: (...a) => calls.push(a) })).report;
  assert.equal(calls.length, 48, 'the film is drawn once');
  assert.equal(once.encoderError, 'encoder probe: Error: EncodingError: Encoding error.', 'an encoder that failed on the first probe');
  assert.doesNotMatch(filmSaved(once), /Drawn twice|drawn again/i);
});

test('a probe that decodes to full range sends the converted film through a quantizer, and no other failure does', async () => {
  const { p, solved } = piece();
  const watched = (options, refuse = false) => {
    const made = env({ webgl: true, decode: true, ...options });
    const { VideoEncoder } = made.env;
    made.modes = [];
    made.quantizers = [];
    made.env.VideoEncoder = class extends VideoEncoder {
      static isConfigSupported(config) { return refuse && config.bitrateMode === 'quantizer' ? Promise.resolve({ supported: false, config }) : VideoEncoder.isConfigSupported(config); }

      configure(config) { made.modes.push(config.bitrateMode); return super.configure(config); }

      encode(frame, opts) { made.quantizers.push(opts.avc ? opts.avc.quantizer : null); return super.encode(frame, opts); }
    };
    return made;
  };
  const full = watched({ canvasRange: 'full' });
  const { bytes, report } = await exportFilm(p, solved, full.env);
  assert.equal(report.conversion, 'cpu', 'the stand-in WebGL2 runs no conversion shaders');
  assert.equal(report.quantizer, 18);
  assert.deepEqual(full.modes, ['variable', 'quantizer'], 'the probe on the bitrate, the film on the quantizer');
  assert.equal(full.quantizers[0], null, 'the probe carries no quantizer');
  assert.equal(full.quantizers.slice(1).length, 48);
  assert.ok(full.quantizers.slice(1).every((q) => q === 18), 'every frame of the film carries it');
  assert.equal(readMp4(bytes).tracks[0].samples, 48);
  // A bitrate the caller names is what every pass is asked for, or a smaller film could not be had.
  const named = watched({ canvasRange: 'full' });
  const small = (await exportFilm(p, solved, named.env, { bitrate: 4e6 })).report;
  assert.deepEqual([small.bitrate, small.quantizer, named.modes], [4e6, null, ['variable', 'variable']]);
  assert.ok(named.quantizers.every((q) => q === null));
  // An encoder that refuses the quantizer keeps the bitrate, and the report says so.
  const refused = watched({ canvasRange: 'full' }, true);
  assert.equal((await exportFilm(p, solved, refused.env)).report.quantizer, null);
  assert.deepEqual(refused.modes, ['variable', 'variable']);
  // A route that held, or fell back for another reason, stays on the bitrate.
  for (const options of [{}, { claims: null }, { refuseCanvas: true }]) {
    const other = watched(options);
    assert.equal((await exportFilm(p, solved, other.env)).report.quantizer, null, JSON.stringify(options));
    assert.ok(other.quantizers.every((q) => q === null), JSON.stringify(options));
  }
});

test('a GPU that loses the frame copy part-way drops the encoder route, and the report does not say nothing was saved', async () => {
  const { p, solved } = piece();
  const lossy = env({ webgl: true, decode: true });
  const { createCanvas } = lossy.env;
  let copies = 0;
  lossy.env.createCanvas = (w, h) => {
    const canvas = createCanvas(w, h);
    const { getContext } = canvas;
    // Only the encoder route's copy canvas is the first one to ask for WebGL2.
    canvas.getContext = function (type, attributes) {
      const g = getContext.call(this, type, attributes);
      if (type === 'webgl2' && g && !copies++) {
        const draw = g.drawArrays;
        let draws = 0;
        g.drawArrays = (...args) => { draws++; return draw.apply(g, args); };
        g.isContextLost = () => draws > 11;
      }
      return g;
    };
    return canvas;
  };
  const { report } = await exportFilm(p, solved, lossy.env);
  assert.equal(report.conversion, 'cpu', 'the film is converted after the route is dropped');
  assert.equal(report.encoderError, 'encoder route: Error: film: the GPU lost the frame copy part-way through the film.');
  assert.doesNotMatch(report.encoderError, /Nothing was saved/);
});

test('an encoder route whose encoder reported an error on the last frame, and still flushed, is named in the report', async () => {
  const { p, solved } = piece();
  // The first probe is the encoder's input 0, so its input 48 is the film's last frame.
  const { report } = await exportFilm(p, solved, env({ webgl: true, decode: true, failAt: 48 }).env);
  assert.equal(report.conversion, 'cpu');
  assert.equal(report.encoderError, 'encoder route: Error: fixture encoder failed', 'the failure is checked before the frames are counted');
});

test('a film saved after the encoder route is discarded reports the times of the pass that made it', async () => {
  const { p, solved } = piece();
  const lossy = await exportFilm(p, solved, withholding((kind, n) => kind === 'canvas' && n >= 21 && n <= 23, { webgl: true, decode: true }).env);
  const converted = await exportFilm(p, solved, env({ webgl: true }).env);
  assert.equal(lossy.report.conversion, 'cpu');
  for (const k of ['drawMs', 'convertMs', 'encodeWaitMs']) {
    assert.ok(Number.isFinite(lossy.report[k]), k);
    assert.equal(lossy.report[k], converted.report[k], k);
  }
  // The stand-in clock moves 250 ms a reading: one reading between each frame's start and its drawing's end.
  assert.equal(lossy.report.drawMs, 48 * 250, 'the 48 frames of one pass');
});

test('a probe the encoder returns nothing for fails the encoder route, and no frame is decoded in its place', async () => {
  const { p, solved } = piece();
  // The encoder route's canvas frames: its first probe (0), the 48 frames, its last probe (49).
  for (const [probe, decoded] of [[0, 0], [49, 1]]) {
    const made = withholding((kind, n) => kind === 'canvas' && n === probe, { webgl: true, decode: true });
    const { VideoDecoder } = made.env;
    let decoders = 0;
    made.env.VideoDecoder = class extends VideoDecoder { constructor(init) { super(init); decoders++; } };
    const { bytes, report } = await exportFilm(p, solved, made.env);
    assert.equal(made.withheld.length, 1, `probe ${probe} withheld`);
    assert.equal(decoders, decoded, `probe ${probe}: only probes that came back are decoded`);
    assert.equal(report.conversion, 'cpu');
    assert.equal(readMp4(bytes).tracks[0].samples, 48);
  }
});

test('a film refused for its frame count names the route and the frames its encoder returned nothing for', async () => {
  const { p, solved } = piece();
  const lossy = withholding((kind, n) => kind === 'memory' && n >= 5 && n <= 8);
  await assert.rejects(exportFilm(p, solved, lossy.env),
    /^Error: film: the file holds 44 of 48 frames, from the cpu route; its encoder returned nothing for the frames at 208333 µs, 250000 µs, 291667 µs and 1 more\. Nothing was saved\.$/);
  assert.match(grab(() => filmCheck(GRID, readMp4(film({ frames: 47 })))).message, /^film: the file holds 47 of 48 frames\. Nothing was saved\.$/,
    'a check given no route or missing frames says only the count');
});

test('a still, a browser without encoders, a failing or stalled encoder and a bad scale are refused by name', async () => {
  const still = validate({ name: 'still', size: { w: 8, h: 8 }, draw() {} });
  await assert.rejects(exportFilm(still, solve(still), env().env), /^Error: film: this piece is a still: it declares no timeline, so it has no film\. Export PNG, or give the piece a time field to make it a film\.$/);
  const drawn = validate({ name: 'still', size: { w: 8, h: 8 }, outputs: ['raster', 'vector'], draw() {} });
  await assert.rejects(exportFilm(drawn, solve(drawn), env().env), /^Error: film: this piece is a still: it declares no timeline, so it has no film\. Export PNG or SVG, or give the piece a time field to make it a film\.$/);

  const { p, solved } = piece();
  const bare = env().env;
  delete bare.VideoEncoder;
  await assert.rejects(exportFilm(p, solved, bare), /no VideoEncoder/);

  await assert.rejects(exportFilm(p, solved, env({ supported: () => false }).env), /no H\.264 encoder here accepts 64 x 48/);
  await assert.rejects(exportFilm(p, solved, env({ failAt: 5 }).env), /fixture encoder failed/);
  await assert.rejects(exportFilm(p, solved, env({ stall: true }).env), /encoder stopped accepting frames at frame 0 of 48/);
  await assert.rejects(exportFilm(p, solved, env().env, { scale: 0 }), /scale must be a positive finite number, got 0/);
});

test('the lowest H.264 level that fits is declared first, and the frame size is kept even', async () => {
  assert.deepEqual(avcCodecs(960, 640, 24).slice(0, 2), ['avc1.64001f', 'avc1.4d001f']);
  assert.equal(avcCodecs(2160, 2160, 24)[0], 'avc1.640032');
  assert.equal(avcCodecs(1920, 1080, 60)[0], 'avc1.64002a');
  assert.deepEqual(avcCodecs(20000, 20000, 24), [], 'nothing fits past the largest level');
  assert.deepEqual([...aacConfig(48000, 2)], [0x11, 0x90]);
  assert.deepEqual([...aacConfig(44100, 1)], [0x12, 0x08]);

  const odd = validate({ name: 'odd', size: { w: 33, h: 21 }, time: { duration: 0.5, hz: 8 }, draw() {} });
  const { report } = await exportFilm(odd, solve(odd), env().env);
  assert.deepEqual([report.width, report.height], [34, 22], '4:2:0 video needs even sides');
});

test('the page\'s scale takes the long edge to 1920 pixels, never below the design box', () => {
  const box = (w, h) => ({ size: { w, h } });
  assert.equal(filmScale(box(960, 540)), 2);
  assert.equal(filmScale(box(1280, 720)), 1.5);
  assert.equal(filmScale(box(540, 960)), 2, 'a portrait box by its height');
  assert.equal(filmScale(box(2400, 1350)), 1, 'a box past 1920 is never shrunk');
});

test('the default bitrate follows the frame size and rate within its floor and ceiling, and the level declared holds any bitrate', async () => {
  const asked = [];
  const VideoEncoder = { isConfigSupported: async (config) => { asked.push(config.codec); return { supported: true }; } };
  const timed = (w, h, hz) => ({ size: { w, h }, time: { hz } });
  const hd = await filmConfig(timed(960, 540, 24), VideoEncoder, { scale: 2 });
  // 0.45 bit per pixel: 22.4 Mbit/s, which High at level 4.0 holds and Main does not.
  assert.deepEqual([hd.width, hd.height, hd.bitrate, hd.codec], [1920, 1080, 22394880, 'avc1.640028']);
  assert.equal((await filmConfig(timed(64, 48, 24), VideoEncoder)).bitrate, 2e6, 'a small film gets the floor');
  assert.equal((await filmConfig(timed(3840, 2160, 60), VideoEncoder)).bitrate, 80e6, 'a large one the ceiling');
  const given = await filmConfig(timed(960, 540, 24), VideoEncoder, { scale: 2, bitrate: 22e6 });
  assert.deepEqual([given.bitrate, given.codec], [22e6, 'avc1.640028'], 'High at level 4.0 holds 25 Mbit/s');
  // Main at level 4.0 holds 20 Mbit/s, so the next Main is at 4.2.
  assert.deepEqual(avcCodecs(1920, 1080, 24, 22e6).slice(0, 3), ['avc1.640028', 'avc1.64002a', 'avc1.4d002a']);
  assert.deepEqual(avcCodecs(1920, 1080, 24, 1e9), ['avc1.64003e'], 'High at level 6.2 holds 1 Gbit/s exactly');
  assert.deepEqual(avcCodecs(1920, 1080, 24, 1e9 + 1), [], 'and nothing holds more');
});

test('a bitrate that is no whole positive number, or that no level holds, is refused by name', async () => {
  const { p, solved } = piece();
  for (const bad of [0, -1, 1.5, '8e6', NaN, Infinity]) {
    await assert.rejects(exportFilm(p, solved, env().env, { bitrate: bad }),
      new RegExp('^Error: film: bitrate must be a whole number of bits per second above zero, got ' + String(bad) + '$'));
  }
  await assert.rejects(exportFilm(p, solved, env().env, { bitrate: 2e9 }),
    /^Error: film: no H\.264 encoder here accepts 64 x 48 at 24 Hz and 2000000000 bit\/s; export at a smaller scale or bitrate$/);
  const asked = [];
  const { report } = await exportFilm(p, solved, env({ supported: (config) => asked.push(config) > 0 }).env, { bitrate: 3000000 });
  assert.equal(report.bitrate, 3000000);
  assert.deepEqual(asked.map((config) => config.bitrate), [3000000], 'the encoder is asked for it');
});

// ---------------------------------------------------------------------------
// Loudness to ITU-R BS.1770-4, against signals whose answers are known
// ---------------------------------------------------------------------------

const RATE = 48000;

/** Planar channels as the AudioBuffer shape the meter reads. */
const planar = (channels) => ({
  numberOfChannels: channels.length, sampleRate: RATE, length: channels[0].length, getChannelData: (c) => channels[c],
});

/** A sine of `hz` through [seconds, peak dBFS] parts, phase continuous. */
function tone(parts, hz = 997, phase = 0) {
  const x = new Float32Array(parts.reduce((n, [s]) => n + Math.round(s * RATE), 0));
  let i = 0;
  for (const [seconds, db] of parts) {
    const a = 10 ** (db / 20);
    for (const end = i + Math.round(seconds * RATE); i < end; i++) x[i] = a * Math.sin((2 * Math.PI * hz * i) / RATE + phase);
  }
  return x;
}

const stereo = (x) => planar([x, Float32Array.from(x)]);

/** Seeded noise in [-1, 1), the same every run. */
const noise = (seed) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 31) - 1;

// The first kick of drums(), in samples.
const DRUM_START = 12000;

/**
 * A drum-like soundtrack: from `start` a kick every half second, a sine
 * falling from 150 to 50 Hz under a 2 ms click of noise, with a noise snare
 * between kicks, over a quiet bass.
 */
function drums(seconds, start = DRUM_START) {
  const x = new Float32Array(Math.round(seconds * RATE)), rnd = noise(7);
  for (let i = 0; i < x.length; i++) x[i] = 0.02 * Math.sin((2 * Math.PI * 55 * i) / RATE);
  for (let at = start; at < x.length; at += RATE / 2) {
    for (let i = 0, phase = 0; i < 0.4 * RATE && at + i < x.length; i++) {
      phase += (2 * Math.PI * (50 + 100 * Math.exp(-i / RATE / 0.03))) / RATE;
      x[at + i] += 0.8 * Math.exp(-i / RATE / 0.05) * Math.sin(phase) + 0.7 * Math.exp(-i / RATE / 0.002) * rnd();
    }
    for (let i = 0, s = at + RATE / 4; i < 0.2 * RATE && s + i < x.length; i++) x[s + i] += 0.4 * Math.exp(-i / RATE / 0.02) * rnd();
  }
  return x;
}

/** Speech-like: every 0.3 s a plosive's click and a voiced syllable, over a quiet bed. */
function bursts(seconds) {
  const x = new Float32Array(Math.round(seconds * RATE)), rnd = noise(11);
  for (let i = 0; i < x.length; i++) x[i] = 0.01 * rnd() + 0.01 * Math.sin((2 * Math.PI * 100 * i) / RATE);
  for (let at = 0.2 * RATE; at + 0.15 * RATE < x.length; at += 0.3 * RATE) {
    for (let i = 0; i < 0.01 * RATE; i++) x[at + i] += 0.3 * Math.exp(-i / RATE / 0.003) * rnd();
    for (let i = 0; i < 0.15 * RATE; i++) x[at + i] += 0.1 * Math.sin((Math.PI * i) / (0.15 * RATE)) * Math.sin((2 * Math.PI * 140 * i) / RATE);
  }
  return x;
}

test('loudness follows BS.1770-4: K-weighting, 400 ms blocks, and gates of power at -70 LUFS and 10 LU down', () => {
  // The standard tabulates both K-weighting stages at 48 kHz.
  const [shelf, pass] = kWeighting(RATE);
  const table = [[1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
    [1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621]];
  [shelf, pass].forEach((stage, k) => [...stage.b, ...stage.a].forEach((v, i) => assert.ok(Math.abs(v - table[k][i]) < 1e-12,
    `K-weighting stage ${k + 1} coefficient ${i} is ${v}, not ${table[k][i]}`)));

  // EBU Tech 3341's cases, a quarter as long, each within its 0.1 LU: a sine of
  // peak A in both channels reads 20 log10 A, and in one channel 3.01 LU less.
  const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 0.1, `${what}: ${got.toFixed(3)} LUFS where ${want} is right`);
  near(measureLoudness(stereo(tone([[5, -23]]))).lufs, -23, 'a -23 dBFS stereo sine');
  near(measureLoudness(stereo(tone([[5, -33]]))).lufs, -33, 'a -33 dBFS stereo sine');
  near(measureLoudness(planar([tone([[5, -23]])])).lufs, -26.01, 'the same sine in one channel');
  near(measureLoudness(stereo(tone([[2.5, -36], [15, -23], [2.5, -36]]))).lufs, -23, 'quiet ends under the relative gate');
  near(measureLoudness(stereo(tone([[2.5, -72], [2.5, -36], [15, -23], [2.5, -36], [2.5, -72]]))).lufs, -23, 'and under the absolute gate');
  near(measureLoudness(stereo(tone([[5, -26], [5.025, -20], [5, -26]]))).lufs, -23, 'blocks averaged as power, not as decibels');

  // Below the absolute gate there is no loudness at all.
  assert.equal(measureLoudness(stereo(tone([[5, -75]]))).lufs, -Infinity, 'a -75 dBFS tone is silence to the gate');
  assert.equal(measureLoudness(stereo(new Float32Array(RATE))).lufs, -Infinity);
});

test('true peak finds the peaks between samples, oversampled four times as BS.1770-4 Annex 2 filters them', () => {
  // EBU Tech 3341 allows a true-peak meter +0.2 / -0.4 dB.
  const within = (got, want, what) => assert.ok(got - want <= 0.2 && want - got <= 0.4, `${what}: ${got.toFixed(3)} dBTP where ${want} is right`);
  // A quarter of the sample rate, 45 degrees off the samples: every sample sits
  // at 0.707 of the peak, 3 dB under it.
  const between = tone([[1, -6.02]], RATE / 4, Math.PI / 4);
  assert.ok(between.reduce((m, v) => Math.max(m, Math.abs(v)), 0) < 10 ** (-9 / 20), 'the samples miss the peak by 3 dB');
  within(measureLoudness(stereo(between)).dbtp, -6.02, 'a peak between samples');
  for (const hz of [997, 5000, 10000, 19000]) within(measureLoudness(stereo(tone([[1, -6.02]], hz, 0.3))).dbtp, -6.02, `a ${hz} Hz sine`);
  const broken = tone([[1, -20]]);
  broken[480] = NaN;
  assert.ok(Number.isNaN(measureLoudness(stereo(broken)).dbtp), 'a sample that is not a number has no true peak');
});

test('every film soundtrack reaches -14 LUFS, its peaks limited under -2 dBTP, AAC and Opus alike, by 12 dB at most', async () => {
  // Contexts that render a known soundtrack, and an encoder that keeps what it
  // is given, so the film's own samples are measured, not the report's word.
  const exported = async (fill, codecs = {}) => {
    const { p, solved } = piece({ sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
    const { env: e } = env(codecs);
    const Base = e.OfflineAudioContext;
    let rendered = null;
    e.OfflineAudioContext = class extends Base {
      async startRendering() {
        const b = await super.startRendering();
        for (let c = 0; c < b.numberOfChannels; c++) fill(b.getChannelData(c));
        rendered = [0, 1].map((c) => Float32Array.from(b.getChannelData(c)));
        return b;
      }
    };
    const kept = [[], []];
    const Encoder = e.AudioEncoder;
    e.AudioEncoder = class extends Encoder {
      encode(data) {
        for (let c = 0; c < 2; c++) kept[c].push(data.data.slice(c * data.numberOfFrames, (c + 1) * data.numberOfFrames));
        super.encode(data);
      }
    };
    const out = await exportFilm(p, solved, e);
    // The AAC encoder hears 2112 samples of silence first, the lead the film's
    // edit list skips; the soundtrack is what follows them. Opus has no lead.
    const lead = out.report.sound.codec === 'Opus' ? 0 : 2112;
    const encoded = kept.map((parts) => Float32Array.from(parts.flatMap((part) => [...part])).subarray(lead));
    return { report: out.report, rendered, encoded };
  };

  // A quiet steady tone is raised to the target and keeps its shape.
  const quiet = await exported((x) => x.set(tone([[2, -30]])));
  assert.deepEqual([quiet.report.sound.measured.lufs, quiet.report.sound.gain, quiet.report.sound.lufs], [-30, 16, -14]);
  assert.ok(Math.abs(measureLoudness(planar(quiet.encoded)).lufs + 14) < 0.01, 'the encoded soundtrack measures -14 LUFS');
  const ratio = quiet.encoded[0][1000] / quiet.rendered[0][1000];
  assert.ok(Math.abs(20 * Math.log10(ratio) - 16) < 1e-4, 'by the 16 dB it reports');
  let spread = 0;
  quiet.encoded.forEach((x, c) => x.forEach((v, i) => {
    if (Math.abs(quiet.rendered[c][i]) > 1e-3) spread = Math.max(spread, Math.abs(v / quiet.rendered[c][i] - ratio));
  }));
  assert.ok(spread < 1e-5, `one gain for every sample, and some differ from it by ${spread}`);

  // A quiet tone with loud one-sample clicks would pass -2 dBTP long before
  // -14 LUFS, and more than LOUDNESS.depth, 12 dB, of limiting would be needed:
  // the clicks are turned down by 12 dB, and the gain stops there, short.
  const peaky = await exported((x) => { x.set(tone([[2, -40]])); for (let i = 0; i < x.length; i += 12000) x[i] = 0.9; });
  const { measured, gain, lufs, dbtp, limited } = peaky.report.sound;
  assert.ok(Math.abs(gain - (-2 - measured.dbtp + 12)) <= 0.011 && limited === 12, `the gain ${gain} is the room left under -2 dBTP and 12 dB of limiting, which is ${limited} dB`);
  assert.ok(Math.abs(measureLoudness(planar(peaky.encoded)).dbtp + 2) < 0.01 && Math.abs(dbtp + 2) < 0.005, 'and the soundtrack peaks at -2 dBTP');
  assert.ok(lufs < -14, `short of -14 LUFS at ${lufs}`);

  // More than 3 LU under the target, the report says by how many; a soundtrack
  // at the target, or stopped within 3 LU of it by softer clicks, says nothing.
  assert.ok(lufs < -17 && peaky.report.sound.short === Math.round((-14 - lufs) * 100) / 100,
    `${lufs} LUFS is ${-14 - lufs} LU short, and the report says ${peaky.report.sound.short}`);
  assert.equal(quiet.report.sound.short, undefined, 'a soundtrack at -14 LUFS reports no shortfall');
  assert.equal(quiet.report.sound.limited, undefined, 'nor any limiting, where its peaks leave room');
  const near = (await exported((x) => { x.set(tone([[2, -30]])); for (let i = 0; i < x.length; i += 12000) x[i] = 0.55; })).report.sound;
  assert.ok(near.limited === 12 && near.lufs < -14 && near.lufs > -17 && near.short === undefined, `${near.lufs} LUFS reports a shortfall of ${near.short}`);

  // Kicks and a snare over a quiet bass would stop one gain about 4 LU short.
  // The limiter turns each hit down ahead of it and the soundtrack reaches -14
  // LUFS under the ceiling. Before the first kick's look-ahead every sample has the one
  // static gain, and at the kick less.
  const beat = await exported((x) => x.set(drums(2)));
  const hit = beat.report.sound;
  const alone = (sound) => -14 - (sound.measured.lufs - 2 - sound.measured.dbtp);
  assert.ok(alone(hit) > 3, `one gain alone would stop the drums ${alone(hit)} LU short`);
  assert.ok(Math.abs(hit.lufs + 14) <= 0.01 && hit.dbtp === -2 && hit.short === undefined, `the drums reach ${hit.lufs} LUFS at ${hit.dbtp} dBTP`);
  assert.ok(Math.abs(measureLoudness(planar(beat.encoded)).lufs + 14) < 0.01 && measureLoudness(planar(beat.encoded)).dbtp <= -2 + 1e-4, 'as the encoded soundtrack measures');
  assert.ok(hit.limited > 3 && hit.limited < 12 && hit.gain > -2 - hit.measured.dbtp + 3, `by ${hit.limited} dB of limiting, which lets the gain ${hit.gain} dB past the ${(-2 - hit.measured.dbtp).toFixed(2)} its peaks leave`);
  const curve = (i) => beat.encoded[0][i] / beat.rendered[0][i];
  const ahead = DRUM_START - Math.round(0.005 * RATE) - 12;
  let flat = 0;
  for (let i = 100; i < ahead; i++) if (Math.abs(beat.rendered[0][i]) > 1e-3) flat = Math.max(flat, Math.abs(curve(i) / curve(100) - 1));
  assert.ok(flat < 1e-5 && Math.abs(20 * Math.log10(curve(100)) - hit.gain) < 0.02, `one gain, ${20 * Math.log10(curve(100))} dB, before the look-ahead, and some differ from it by ${flat}`);
  let least = Infinity;
  for (let i = DRUM_START; i < DRUM_START + 480; i++) if (Math.abs(beat.rendered[0][i]) > 1e-2) least = Math.min(least, curve(i) / curve(100));
  assert.ok(20 * Math.log10(least) < -3, `the kick is turned down, by ${-20 * Math.log10(least)} dB`);
  // The deepest cut is what the loudest peak needs: nothing trimmed the whole
  // soundtrack after the limiter for a peak it missed.
  assert.ok(Math.abs(hit.limited - (hit.measured.dbtp + hit.gain + 2)) <= 0.02, `the deepest cut, ${hit.limited} dB, is what the loudest peak needs`);

  // Speech-like bursts over a quiet bed, about 7 LU short with one gain, reach
  // the target as well.
  const said = (await exported((x) => x.set(bursts(2)))).report.sound;
  assert.ok(alone(said) > 5, `where one gain alone would stop them ${alone(said)} LU short`);
  assert.ok(Math.abs(said.lufs + 14) <= 0.01 && said.dbtp === -2 && said.limited > 3 && said.short === undefined, `the bursts reach ${said.lufs} LUFS by ${said.limited} dB of limiting`);

  // An Opus soundtrack is levelled as an AAC one: the same clicks stop it at the
  // same gain and -2 dBTP, as short of -14 LUFS.
  const opus = await exported((x) => { x.set(tone([[2, -40]])); for (let i = 0; i < x.length; i += 12000) x[i] = 0.9; }, { aac: false });
  const heard = opus.report.sound;
  assert.equal(heard.codec, 'Opus');
  assert.ok(heard.gain === gain && heard.limited === 12, `the gain ${heard.gain} is AAC's ${gain}`);
  assert.ok(Math.abs(measureLoudness(planar(opus.encoded)).dbtp + 2) < 0.01 && Math.abs(heard.dbtp + 2) < 0.005, 'and the soundtrack peaks at -2 dBTP');
  assert.ok(heard.short === Math.round((-14 - heard.lufs) * 100) / 100 && heard.short === peaky.report.sound.short,
    `${heard.lufs} LUFS is ${-14 - heard.lufs} LU short, and the report says ${heard.short}`);
  const steady = (await exported((x) => x.set(tone([[2, -30]])), { aac: false })).report.sound;
  assert.deepEqual([steady.gain, steady.lufs, steady.short], [16, -14, undefined], 'a soundtrack its peaks do not stop reaches -14 LUFS as Opus too');
  const drumsOpus = (await exported((x) => x.set(drums(2)), { aac: false })).report.sound;
  assert.ok(Math.abs(drumsOpus.lufs + 14) <= 0.01 && drumsOpus.dbtp === -2, `Opus drums reach ${drumsOpus.lufs} LUFS at ${drumsOpus.dbtp} dBTP`);
  assert.throws(() => normalizeLoudness(stereo(tone([[1, -20]])), 'opus'), /levelled for AAC \('mp4a'\) or 'Opus', not "opus"/, 'a codec by another name is refused');

  // Silence has no loudness to set, nor any shortfall. A sample that is not a
  // finite number is refused wherever it falls: an infinite one early would
  // otherwise read as silence and be encoded, and one later would give a gain
  // of -Infinity.
  const silent = await exported(() => {});
  assert.deepEqual([silent.report.sound.gain, silent.report.sound.lufs, silent.report.sound.short], [0, null, undefined]);
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const at of [7, 90000]) {
      await assert.rejects(exported((x) => { x.set(tone([[2, -30]])); x[at] = bad; }), /not finite numbers/, `${bad} at sample ${at}`);
    }
  }
});

test('the limiter meets every peak on both channels from the first sample, ahead of it, and lets go over 50 ms', () => {
  // The deepest cut is what the loudest peak needs, so nothing trimmed the
  // whole soundtrack after the limiter for a peak it missed: a kick on the
  // first sample, and kicks on the left between kicks on the right.
  const copy = (channels) => planar(channels.map((x) => x.slice()));
  for (const [what, channels] of [['a kick on the first sample', [drums(2, 0), drums(2, 0)]], ['kicks on the left and later ones on the right', [drums(2), drums(2, 3000)]]]) {
    const levelled = copy(channels), r = normalizeLoudness(levelled, 'mp4a');
    assert.ok(r.limited > 3 && Math.abs(r.limited - (r.measured.dbtp + r.gain + 2)) <= 0.02 && r.dbtp === -2 && Math.abs(r.lufs + 14) <= 0.01,
      `${what}: the deepest cut, ${r.limited} dB, is what its loudest peak needs, at ${r.lufs} LUFS`);
    // Each channel alone, so the meter reads every channel whatever it does with two.
    for (let c = 0; c < 2; c++) {
      const peak = measureLoudness(planar([levelled.getChannelData(c)])).dbtp;
      assert.ok(peak <= -2 + 1e-4, `${what}: channel ${c} peaks at ${peak} dBTP`);
    }
  }
  // One click over a steady tone: every sample keeps one gain until 5 ms and
  // 12 samples before the click, the click is cut 12 dB, and 50 ms after its
  // filter's reach the gain has come back 1 - 1/e of the way.
  const at = 24000, x = tone([[1, -30]]);
  x[at] = 0.9;
  const out = x.slice(), r = normalizeLoudness(planar([out]), 'mp4a');
  const curve = (i) => out[i] / x[i] / (out[1000] / x[1000]);
  const ahead = at - Math.round(0.005 * RATE) - 12;
  assert.equal(r.limited, 12, 'the click is cut by the full depth');
  assert.ok(Math.abs(curve(ahead - 1) - 1) < 1e-6 && curve(ahead + 20) < 1 - 1e-3, `one gain until ${ahead}, ${curve(ahead - 1)}, and less after, ${curve(ahead + 20)}`);
  assert.ok(Math.abs(20 * Math.log10(out[at] / x[at] / (out[1000] / x[1000])) + 12) < 0.02, 'the click itself is cut 12 dB');
  const deepest = 10 ** (-12 / 20), back = (i) => (1 - curve(i)) / (1 - deepest);
  const later = at + 11 + Math.round(0.05 * RATE);
  const i = Math.abs(x[later]) > 1e-3 ? later : later + 1;
  assert.ok(Math.abs(back(i) - Math.exp(-1)) < 0.02, `50 ms on, ${back(i)} of the cut remains`);
  assert.ok(Math.abs(curve(at + 0.4 * RATE) - 1) < 1e-3, 'and 400 ms on, next to none');
  // The same soundtrack is levelled to the same bits every time.
  const again = x.slice();
  normalizeLoudness(planar([again]), 'mp4a');
  same(new Uint32Array(again.buffer), new Uint32Array(out.buffer), 'two levellings are the same bits');
});

test('the limiter reports its deepest cut per beat or 400 ms block, and each planned event its height over the bed before it', () => {
  // A steady tone with one loud 2 ms click at 1 s: only the span holding the click is cut deep.
  const at = RATE, x = tone([[2, -30]]);
  for (let i = 0; i < 0.002 * RATE; i++) x[at + i] = 0.9 * Math.sin((2 * Math.PI * 3000 * i) / RATE);
  const blocks = normalizeLoudness(planar([x.slice()]), 'mp4a');
  assert.equal(blocks.blocks.length, 5, 'five 400 ms blocks in 2 s');
  blocks.blocks.forEach((b, k) => {
    if (k === 2) assert.ok(b.from === 0.8 && b.to === 1.2 && b.limited === blocks.limited, `the click's block is cut ${b.limited} dB, the deepest ${blocks.limited}`);
    else assert.ok(b.limited < 0.5, `block ${k}, ${b.from} to ${b.to} s, is cut ${b.limited} dB`);
  });
  const levelled = x.slice(), r = normalizeLoudness(planar([levelled]), 'mp4a', { beats: [0, 0.9, 1.5], events: [0, 0.5, 1, 1.05] });
  assert.equal(r.blocks, undefined, 'a piece with beats reports beats, not blocks');
  assert.deepEqual(r.beats.map((b) => [b.from, b.to]), [[0, 0.9], [0.9, 1.5], [1.5, 2]]);
  assert.ok(r.beats[1].limited === r.limited && r.beats[0].limited < 0.01 && r.beats[2].limited < 0.5, `the beat holding the click is the deepest: ${JSON.stringify(r.beats)}`);
  // The click, cut 12 dB, still stands over the tone; a time on the tone alone
  // stands nowhere over its bed, and 50 ms after the click, with the tone still
  // ducked, under it: both buried. One at the first sample has no bed.
  const [first, flat, click, after] = r.events;
  assert.ok(first.prominence === null && click.prominence > 6 && Math.abs(flat.prominence) < 1 && after.prominence < 0, JSON.stringify(r.events));
  assert.deepEqual([r.buried, r.close], [2, 1], 'two buried, one 50 ms after the one before');
  // Measuring changes no sample.
  const plain = x.slice();
  normalizeLoudness(planar([plain]), 'mp4a');
  same(new Uint32Array(levelled.buffer), new Uint32Array(plain.buffer), 'the same bits with marks or without');
  // A quiet tone that needs no limiting reports no spans, and still its events.
  const quiet = normalizeLoudness(planar([tone([[2, -30]])]), 'mp4a', { beats: [], events: [1] });
  assert.ok(quiet.blocks === undefined && quiet.beats === undefined && quiet.events.length === 1 && quiet.buried === 1);
  assert.deepEqual(soundMarks({ cues: { beats: [{ frame: 48 }, { frame: 0 }], sounds: [{ frame: 24 }, { frame: 'x' }, null] } }, 24), { beats: [0, 2], events: [1] });
  assert.deepEqual(soundMarks({}, 24), { beats: [], events: [] });
});

test('a sparse soundtrack keeps its accents: cracks over a quiet bed are cut 6 dB at most and stop short of -14 LUFS', () => {
  // A crack every `every` seconds, a burst of noise and a short ring, over a
  // bed of quiet noise. Every 2 s they fill few of the film's 400 ms blocks;
  // reaching -14 LUFS would take the limiter's full 12 dB.
  const cracks = (every) => {
    const x = new Float32Array(8 * RATE), rnd = noise(5);
    for (let i = 0; i < x.length; i++) x[i] = 0.002 * rnd();
    for (let at = 0.5 * RATE; at < x.length; at += every * RATE) {
      for (let i = 0; i < 0.3 * RATE && at + i < x.length; i++) {
        x[at + i] += 0.8 * Math.exp(-i / RATE / 0.004) * rnd() + 0.1 * Math.exp(-i / RATE / 0.08) * Math.sin((2 * Math.PI * 900 * i) / RATE);
      }
    }
    return x;
  };
  const x = cracks(2), out = x.slice(), r = normalizeLoudness(planar([out, out.slice()]), 'mp4a');
  assert.ok(r.limited === 6 && r.dbtp === -2, `the cracks are cut by ${r.limited} dB, peaking at ${r.dbtp} dBTP`);
  assert.ok(r.lufs < -17 && r.short === Math.round((-14 - r.lufs) * 100) / 100, `short of -14 LUFS at ${r.lufs}, and the report says ${r.short}`);
  // As the samples measure: each crack against the gain the bed keeps.
  const scale = 10 ** (r.gain / 20);
  for (let at = 0.5 * RATE; at < x.length; at += 2 * RATE) {
    let least = Infinity;
    for (let i = at; i < at + 0.01 * RATE; i++) if (Math.abs(x[i]) > 0.01) least = Math.min(least, out[i] / x[i] / scale);
    assert.ok(-20 * Math.log10(least) <= 6.02, `the crack at ${at / RATE} s is cut ${-20 * Math.log10(least)} dB`);
  }
  // Cracks that fill the film are limited as drums are, by the full 12 dB, and
  // between, by a depth between the two.
  const dense = normalizeLoudness(stereo(cracks(0.3)), 'mp4a'), between = normalizeLoudness(stereo(cracks(0.5)), 'mp4a');
  assert.ok(dense.limited === 12 && between.limited > 6.5 && between.limited < 11.5, `every 0.3 s cut ${dense.limited} dB, every 0.5 s ${between.limited} dB`);
  // Silence counts as unfilled at the start and end too: drums with 2 of 8 s
  // silent are cut about 6.5 dB, not the 10.9 they need alone, and end near
  // -16 LUFS, within the 3 LU that `short` reports.
  const full = normalizeLoudness(stereo(drums(8)), 'mp4a');
  assert.ok(Math.abs(full.lufs + 14) <= 0.01 && full.limited > 10, `8 s of drums reach ${full.lufs} LUFS, cut ${full.limited} dB`);
  for (const [what, lead] of [['a silent start', 2], ['a silent end', 0]]) {
    const x = new Float32Array(8 * RATE);
    x.set(drums(6), lead * RATE);
    const r = normalizeLoudness(stereo(x), 'mp4a');
    assert.ok(r.limited < 7 && r.lufs < -15.5 && r.lufs > -17 && r.short === undefined, `drums with ${what} are cut ${r.limited} dB, end at ${r.lufs} LUFS, short ${r.short}`);
  }
});

test('levelling keeps its bits while making only the envelope, the output and the least need as long as the soundtrack', () => {
  // FNV-1a over every levelled bit and the report's text. Each value is what the
  // levelling gave before it reused its buffers across the secant tries, so a
  // film exported before and replayed after, or the other way, still matches.
  const bits = (channels, report) => {
    let h = 0x811c9dc5;
    for (const x of channels) for (const u of new Uint32Array(x.buffer)) h = Math.imul(h ^ u, 16777619);
    for (const ch of JSON.stringify(report)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  const clicked = () => { const x = tone([[3, -40]]); for (let i = 0; i < x.length; i += 12000) x[i] = 0.9; return x; };
  for (const [what, make, want] of [
    ['drums, the right kicks 3000 samples after the left', () => [drums(3), drums(3, DRUM_START + 3000)], '6ac0f9eb'],
    ['speech-like bursts', () => [bursts(3), bursts(3)], '28b47940'],
    ['clicks cut by the full 12 dB', () => [clicked(), clicked()], '2c6a49ac'],
    ['a kick on the first sample, in one channel', () => [drums(3, 0)], '61bacd09'],
  ]) {
    // The per-block cuts are a measure added later, left out of the report's text.
    const channels = make(), { blocks, ...report } = normalizeLoudness(planar(channels), 'mp4a');
    assert.ok(blocks.length === 8, `${what} reports its 8 blocks' cuts`);
    assert.equal(bits(channels, report), want, `${what} levels to the bits it always did`);
  }

  // Every typed array made while levelling, by kind and length: past 65536
  // points, the true peak's own block, only the envelope, one output per
  // channel and the limiter's least need, once for all the tries.
  const n = 10 * RATE, channels = [drums(10), drums(10, DRUM_START + 3000)], made = [];
  const kinds = { Float64Array, Float32Array, Int32Array };
  for (const [name, Kind] of Object.entries(kinds)) {
    globalThis[name] = new Proxy(Kind, { construct: (K, args) => { const a = Reflect.construct(K, args); made.push([name, a.length]); return a; } });
  }
  let r;
  try { r = normalizeLoudness(planar(channels), 'mp4a'); } finally { Object.assign(globalThis, kinds); }
  assert.ok(r.limited > 3, `the drums are limited, by ${r.limited} dB`);
  assert.deepEqual(made.filter(([, length]) => length > 65536 + 33),
    [['Float64Array', n + 11], ['Float32Array', n], ['Float32Array', n], ['Float64Array', n]]);
});

test('the loudness section of output-formats.md, and the pages that restate it, state the numbers of LOUDNESS in core/film.js', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const { LOUDNESS: L } = require('../core/film.js');
  const doc = fs.readFileSync(path.join(root, 'docs/knowledge/output-formats.md'), 'utf8');
  const start = doc.indexOf('### Soundtrack loudness');
  assert.ok(start >= 0, 'the section exists');
  const rest = doc.slice(start + 3);
  const next = rest.search(/^#{1,3} /m);
  const section = next < 0 ? rest : rest.slice(0, next);
  const has = (text) => assert.ok(section.includes(text), `the section says "${text}"`);
  const pct = (v) => Math.round(v * 100);
  assert.equal(L.ceiling.mp4a, L.ceiling.Opus, 'one ceiling for both codecs');
  has(`${L.target} LUFS`);
  has(`So the ceiling is ${L.ceiling.mp4a} dBTP for both codecs`);
  has(`So the ceiling is ${L.ceiling.Opus} dBTP for both codecs`);
  has(`cuts by ${L.depth} dB at most, or by as little as ${L.sparse.depth} dB`);
  has(`| ${pct(L.sparse.from)}% or fewer | ${L.sparse.depth} dB |`);
  has(`| between ${pct(L.sparse.from)}% and ${pct(L.sparse.to)}% |`);
  has(`in a straight line between ${L.sparse.depth} and ${L.depth} dB`);
  has(`| ${pct(L.sparse.to)}% or more | ${L.depth} dB |`);
  has(`more than ${L.short} LU under ${L.target} LUFS`);
  has(`within ${L.short} LU of the target`);
  has(`With the ${L.sparse.depth} dB depth`);
  has(`${L.depth} dB or as little as ${L.sparse.depth} dB for a sparse soundtrack`);
  has(`the ${Math.round(L.attack * 1000)} ms before them`);
  has(`${Math.round(L.release * 1000)} ms time constant`);
  has(`every ${Math.round(L.block * 1000)} ms block from the start`);
  has(`its loudest ${Math.round(L.window * 1000)} ms of mean power in the ${Math.round(L.after * 1000)} ms from its time`);
  has(`in the ${Math.round(L.before * 1000)} ms before it`);
  has(`under ${L.buried} dB over that bed`);
  has(`less than ${Math.round(L.close * 1000)} ms after the one before`);

  // The pages that restate the numbers outside the section.
  const states = (file, ...texts) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/\s+/g, ' ');
    for (const t of texts) assert.ok(text.includes(t), `${file} says "${t}"`);
  };
  // The decoded-peak bar the browser check holds: the ceiling plus the codec rise.
  const barPhrase = `decode under ${L.ceiling.mp4a + L.rise} dBTP, ${L.rise} dB above the ceiling`;
  states('docs/knowledge/output-formats.md', `more than ${L.short} LU under ${L.target} LUFS, by how many LU`,
    `measure ${L.target} LUFS within 0.1 once decoded`, `under the ${L.ceiling.mp4a} dBTP ceiling for AAC`, barPhrase);
  states('docs/knowledge/verification.md', barPhrase, `the limiter to ${L.target} LUFS under ${L.ceiling.mp4a} dBTP`, `to its ${L.depth} dB depth`,
    `measure ${L.target} LUFS within 0.1 once decoded`, `under the ${L.ceiling.mp4a} dBTP ceiling for AAC`,
    `more than ${L.short} LU under ${L.target} LUFS; at exactly ${(L.target - L.short).toFixed(2)} LUFS`);
  states('skills/artifex/reference/sound.md', `soundtrack to ${L.target} LUFS`, `would pass ${L.ceiling.mp4a} dBTP`, `quieter than ${L.target} LUFS`, `[${L.short} LU]`);
  states('docs/apis/piece-api.md', `brings it to ${L.target} LUFS`, `would pass ${L.ceiling.mp4a} dBTP`, `more than ${L.short} LU under ${L.target} LUFS`);
});

// One pixel, enough to read what a shutter averaged.
function pixelSurface() {
  const context = (canvas) => {
    const px = new Uint8ClampedArray(4);
    return {
      canvas, px,
      save() {}, restore() {}, scale() {}, setTransform() {},
      clearRect() { px.fill(0); },
      paint(v) { px.set([v, v, v, 255]); },
      getImageData: () => ({ data: px.slice() }),
      createImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData(image) { px.set(image.data); },
      drawImage(source) { px.set(source.context.px); },
    };
  };
  const make = () => {
    const canvas = { width: 1, height: 1, ownerDocument: { createElement: make }, getContext: () => canvas.context };
    canvas.context = context(canvas);
    return canvas;
  };
  return make().context;
}

test('shutter: absent, a frame is one instant', () => {
  const calls = [];
  const piece = { time: { duration: 1, hz: 4, loop: false }, draw: (g, _s, t) => { calls.push(t); g.paint(90); } };
  const g = pixelSurface();
  drawFrame(g, piece, { state: {} }, 1 / 3);
  assert.deepEqual(calls, [1 / 3]);
  assert.equal(g.px[0], 90);
});

test('shutter: sub-frames span half the frame interval and keep the frame number', () => {
  const calls = [];
  const piece = {
    time: { duration: 1, hz: 4, loop: false },
    draw: (g, _s, t, clock) => { calls.push({ t, seconds: clock.seconds, frame: clock.frame }); g.paint(90); },
  };
  const g = pixelSurface();
  assert.equal(drawFrame(g, piece, { state: {} }, 1 / 3, { shutter: 4 }), 1 / 3);
  assert.equal(calls.length, 4);
  calls.forEach((c, k) => {
    assert.ok(Math.abs(c.t - (1 / 3 + (k / 4) * 0.5 / 3)) < 1e-12, `sub-frame ${k} playhead`);
    assert.ok(Math.abs(c.seconds - (0.25 + (k / 4) * 0.5 / 4)) < 1e-12, `sub-frame ${k} seconds`);
    assert.equal(c.frame, 1);
  });
  assert.equal(g.px[0], 90, 'identical sub-frames average to their own level');
});

test('shutter: the object form takes centred strata over its angle, and its Halton offsets average to no shift', () => {
  const calls = [], moves = [];
  const piece = {
    time: { duration: 1, hz: 4, loop: false },
    draw: (g, _s, t, clock) => { calls.push({ t, seconds: clock.seconds }); g.paint(90); },
  };
  const g = pixelSurface();
  const make = g.canvas.ownerDocument.createElement;
  // Each exposure canvas records the sub-pixel offsets it is moved by.
  g.canvas.ownerDocument.createElement = () => {
    const c = make();
    c.context.translate = (x, y) => moves.push([x, y]);
    return c;
  };
  drawFrame(g, piece, { state: {} }, 1 / 3, { shutter: { samples: 4, angle: 270 } });
  assert.equal(calls.length, 4);
  calls.forEach((c, k) => {
    assert.ok(Math.abs(c.t - (1 / 3 + ((k + 0.5) / 4) * 0.75 / 3)) < 1e-12, `sub-frame ${k} playhead`);
    assert.ok(Math.abs(c.seconds - (0.25 + ((k + 0.5) / 4) * 0.75 / 4)) < 1e-12, `sub-frame ${k} seconds`);
  });
  assert.equal(moves.length, 4, 'every sub-frame moves by its own offset');
  for (const q of [0, 1]) {
    const mean = moves.reduce((a, m) => a + m[q], 0) / moves.length;
    assert.ok(Math.abs(mean) < 1e-12, `offsets ${q ? 'down' : 'across'} average to 0, got ${mean}`);
    assert.ok(moves.every((m) => Math.abs(m[q]) < 0.5), 'each offset stays within half a pixel');
  }
  assert.equal(g.px[0], 90, 'identical sub-frames average to their own level');
});

test('shutter: averages in linear light, so black and white make 188, not 128', () => {
  let k = 0;
  const piece = { time: { duration: 1, hz: 4, loop: false }, draw: (g) => g.paint(k++ % 2 ? 255 : 0) };
  const g = pixelSurface();
  drawFrame(g, piece, { state: {} }, 0, { shutter: 2 });
  assert.equal(g.px[0], 188);
  assert.equal(g.px[3], 255);
});

test('shutter: the last frame of a film that does not loop stays inside its timeline', () => {
  const calls = [];
  const piece = {
    time: { duration: 1, hz: 4, loop: false },
    draw: (g, _s, t, clock) => { calls.push([t, clock.seconds]); g.paint(1); },
  };
  drawFrame(pixelSurface(), piece, { state: {} }, 1, { shutter: 4 });
  for (const [t, seconds] of calls) {
    assert.equal(t, 1);
    assert.equal(seconds, 0.75);
  }
});

test('shutter: a bare count draws byte for byte what 0.1.0 (e24cff7) drew', () => {
  // e24cff7's expose, restated: n instants at (k / n) * 0.5 of the frame interval, no
  // sub-pixel offset, summed in linear light as float32 and encoded to the nearest level.
  const { toLinear } = require('../core/colour.js');
  const { frameT, frameDen, clockAt } = require('../core/piece.js');
  const W = 32, H = 4, n = 4;
  const piece = validate({
    name: 'legacy-shutter',
    size: { w: W, h: H },
    time: { duration: 1, hz: 24, loop: false },
    draw(g, _s, t, clock) {
      g.fillStyle = '#000000';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#ffffff';
      g.fillRect(2 + ((clock.seconds * 24 * 5) % 20) + t, 0, 3, H);
    },
  });
  const solved = { state: {}, seed: 1 };
  const LIN = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
  const level = (v) => { let b = 0; while (b < 255 && v > (LIN[b] + LIN[b + 1]) / 2) b++; return b; };
  const reference = (t) => {
    const tt = frameT(piece, t), clock = clockAt(piece, t, {});
    const den = frameDen(piece), last = (clock.frames - 1) / clock.hz;
    const sum = new Float32Array(W * H * 4);
    for (let k = 0; k < n; k++) {
      const open = (k / n) * 0.5;
      const g = rasterSurface(W, H);
      piece.draw(g, solved.state, Math.min(1, tt + open / den), { ...clock, seconds: Math.min(last, clock.seconds + open / clock.hz) });
      for (let i = 0; i < g.px.length; i += 4) {
        const a = g.px[i + 3] / 255;
        for (let q = 0; q < 3; q++) sum[i + q] += LIN[g.px[i + q]] * a;
        sum[i + 3] += a;
      }
    }
    const o = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < o.length; i += 4) {
      const a = sum[i + 3];
      if (a <= 0) continue;
      for (let q = 0; q < 3; q++) o[i + q] = level(sum[i + q] / a);
      o[i + 3] = Math.round((a / n) * 255);
    }
    return o;
  };
  let blurred = 0;
  for (const t of [0, playheads(piece)[7], 1]) {
    const g = rasterSurface(W, H);
    drawFrame(g, piece, solved, t, { shutter: n });
    const want = reference(t);
    assert.equal(g.px.findIndex((v, i) => v !== want[i]), -1, `frame at t=${t} matches e24cff7's shutter`);
    if (want.some((v, i) => i % 4 === 0 && v > 0 && v < 255)) blurred++;
  }
  // The last frame holds still (every instant clamps to its end); the others are blurred, so the comparison can fail.
  assert.equal(blurred, 2, 'the first and a middle frame are blurred');
});

test('shutter: an export refuses a count outside 1 to 16', async () => {
  const piece = validate(require('../examples/index.js').cues);
  const env = { VideoEncoder: function () {}, VideoFrame: function () {}, AudioEncoder: function () {}, AudioData: function () {} };
  for (const shutter of [0, 17, 2.5]) {
    await assert.rejects(exportFilm(piece, {}, env, { shutter }), { message: `film: shutter must be a whole number of sub-frames from 1 to 16, or { samples, angle, jitter }, got ${shutter}` });
  }
  await assert.rejects(exportFilm(piece, {}, env, { shutter: { samples: 4, angle: 400 } }), /film: shutter\.angle must be a shutter angle in degrees from 0 to 360/);
});

// Stand-in 2D raster surface that honours affine CTM (translate + scale) with
// pixel-centre box coverage so temporal strobe and sub-pixel thin-line aliasing
// can be measured deterministically against analytical ground truth in Node.
function rasterSurface(W, H) {
  const make = (cw = W, ch = H) => {
    const px = new Uint8ClampedArray(cw * ch * 4);
    let m = [1, 0, 0, 1, 0, 0];
    const stack = [];
    let fill = [0, 0, 0, 255];
    const parseColor = (s) => {
      if (s === '#000' || s === '#000000') return [0, 0, 0, 255];
      if (s === '#fff' || s === '#ffffff') return [255, 255, 255, 255];
      const hex = String(s).replace(/^#/, '');
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 255];
    };
    const ctx = {
      canvas: null,
      px,
      set fillStyle(v) { fill = parseColor(v); },
      get fillStyle() { return '#000000'; },
      save() { stack.push([m.slice(), fill.slice()]); },
      restore() { const s = stack.pop(); if (s) [m, fill] = s; },
      setTransform(a, b, c, d, e, f) { m = [a, b, c, d, e, f]; },
      getTransform() { return { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }; },
      translate(tx, ty) { m = [m[0], m[1], m[2], m[3], m[0] * tx + m[2] * ty + m[4], m[1] * tx + m[3] * ty + m[5]]; },
      scale(sx, sy) { m = [m[0] * sx, m[1] * sx, m[2] * sy, m[3] * sy, m[4], m[5]]; },
      clearRect() { px.fill(0); },
      // Point-sampled pixel-centre rasterisation of an axis-aligned or tilted band:
      // fillRect(x, y, w, h) tests pixel overlap on X/Y so opaque borders match Canvas2D,
      // while drawBand(yAtX, halfWidth) point-samples pixel centres (x + 0.5, y + 0.5)
      // to expose raw aliasing at S=1 and Halton supersampling at S>1.
      fillRect(rx, ry, rw, rh) {
        const x0 = m[0] * rx + m[4], x1 = m[0] * (rx + rw) + m[4];
        const y0 = m[3] * ry + m[5], y1 = m[3] * (ry + rh) + m[5];
        for (let py = 0; py < ch; py++) {
          const wy = Math.max(0, Math.min(py + 1, y1) - Math.max(py, y0));
          if (wy <= 0) continue;
          for (let px0 = 0; px0 < cw; px0++) {
            const wx = Math.max(0, Math.min(px0 + 1, x1) - Math.max(px0, x0));
            if (wx <= 0) continue;
            const cov = wx * wy, i = (py * cw + px0) * 4;
            const dstA = px[i + 3] / 255, outA = cov + dstA * (1 - cov);
            for (let c = 0; c < 3; c++) px[i + c] = Math.round((fill[c] * cov + px[i + c] * dstA * (1 - cov)) / outA);
            px[i + 3] = Math.round(outA * 255);
          }
        }
      },
      drawBand(slope, intercept, halfWidth) {
        for (let py = 0; py < ch; py++) {
          const uy = (py + 0.5 - m[5]) / m[3];
          for (let px0 = 0; px0 < cw; px0++) {
            const ux = (px0 + 0.5 - m[4]) / m[0];
            if (Math.abs(uy - (slope * ux + intercept)) <= halfWidth) {
              const i = (py * cw + px0) * 4;
              px[i] = fill[0]; px[i + 1] = fill[1]; px[i + 2] = fill[2]; px[i + 3] = 255;
            }
          }
        }
      },
      getImageData: () => ({ width: cw, height: ch, data: px.slice() }),
      createImageData: (iw, ih) => ({ width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }),
      putImageData(img) { px.set(img.data); },
      drawImage(src) { px.set(src.context.px); },
    };
    const canvas = {
      width: cw, height: ch, context: ctx,
      ownerDocument: { createElement: () => make(cw, ch).canvas },
      getContext: () => ctx,
    };
    ctx.canvas = canvas;
    return ctx;
  };
  return make(W, H);
}

test('shutter: live preview stays at S=1 while export integrates configurable shutter angle and preserves opaque borders', () => {
  const { toLinear } = require('../core/colour.js');
  const { exportShutter } = require('../core/render.js');

  let calls = 0;
  const seenSeconds = [];
  const piece = validate({
    name: 'shutter-live-vs-export',
    size: { w: 24, h: 12 },
    time: { duration: 1, hz: 24, loop: true },
    finish: { shutter: { samples: 8, angle: 270 } },
    draw(g, _s, _t, clock) {
      calls++;
      seenSeconds.push(clock.seconds);
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, 24, 12);
    },
  });
  const solved = { state: {}, seed: 1, manifest: {} };
  const live = rasterSurface(24, 12);
  drawFrame(live, piece, solved, 0);
  assert.equal(calls, 1, 'live preview without export/shutter stays strictly at S=1');

  calls = 0;
  seenSeconds.length = 0;
  const exported = rasterSurface(24, 12);
  drawFrame(exported, piece, solved, 0, { export: true });
  assert.equal(calls, 8, 'export evaluates draw() across all S=8 samples');
  // Stratified midpoints across 270 deg (duty = 0.75 of 1/24 s):
  for (let k = 0; k < 8; k++) {
    const want = (((k + 0.5) / 8) * 0.75) / 24;
    assert.ok(Math.abs(seenSeconds[k] - want) < 1e-12, `sample ${k} stratified across 270-deg shutter`);
  }
  // Every pixel including all 4 borders stays opaque white (alpha = 255, RGB = 255) despite Halton sub-pixel shifts:
  for (let i = 0; i < exported.px.length; i += 4) {
    if (exported.px[i] !== 255 || exported.px[i + 3] !== 255) {
      assert.fail(`border/interior pixel ${i / 4} lost opacity or brightness: [${exported.px.slice(i, i + 4)}]`);
    }
  }
  assert.deepEqual(exportShutter(piece), { samples: 8, angle: 270 });

  // 0-degree shutter on a still (`time: null`) still runs S Halton sub-pixel samples in linear light:
  let stillCalls = 0;
  const stillPiece = validate({
    name: 'still-aa',
    size: { w: 16, h: 16 },
    draw(g) {
      stillCalls++;
      g.fillStyle = '#000000';
      g.fillRect(0, 0, 16, 16);
      g.fillStyle = '#ffffff';
      g.drawBand(0.25, 6, 0.25);
    },
  });
  const stillOut = rasterSurface(16, 16);
  drawFrame(stillOut, stillPiece, { state: {}, seed: 1 }, 0, { shutter: { samples: 8, angle: 0 } });
  assert.equal(stillCalls, 8, 'still piece with explicit shutter runs S=8 spatial Halton samples');
  // Mid-coverage pixels encode in linear light (> 0), not binary 0/255 only:
  let greyCount = 0;
  for (let i = 0; i < stillOut.px.length; i += 4) {
    const lin = toLinear(stillOut.px[i] / 255);
    if (lin > 0.05 && lin < 0.95) greyCount++;
  }
  assert.ok(greyCount >= 8, `expected antialiased intermediate linear-light pixels on still, got ${greyCount}`);
});

test('shutter proof 1 (prediction first): S=8 180-deg linear-light shutter cuts 24 fps fast-motion strobe error >5x vs S=1 control', () => {
  // PREDICTION (written before measurement):
  // A 4-px bright bar (#ffffff, linear 1.0) on #000000 moving at v = 16 px/frame at 24 fps
  // jumps 4x its width per frame, leaving a 12-px dead strobe gap at S=1 (0-deg instant).
  // Over a continuous 180-deg shutter (duty = 0.5 -> 8-px sweep from x0 to x0 + 8), the
  // analytical linear luminance profile I_exact(x) spans [x0, x0 + 12] with plateau 0.5
  // (sRGB 188). We predict:
  //   1. Linear-light RMSE vs I_exact drops >= 5x under S=8 (180 deg) compared to S=1 control.
  //   2. Every swept interior column [x0 + 2 .. x0 + 9] is lit (> 0) under S=8 (0 strobe holes),
  //      whereas S=1 leaves >= 6 of those 8 columns completely black (0).
  //   3. The plateau mid-sweep column x0 + 6 encodes near linear half-light sRGB 188 (not sRGB 128).
  // REFUTATION CRITERION:
  // Refuted if RMSE_S1 / RMSE_S8 < 5, if any swept column in [x0 + 2 .. x0 + 9] is dark (0) at S=8,
  // or if plateau sRGB falls <= 150 (gamma-space averaging bug).
  const { toLinear } = require('../core/colour.js');
  const W = 48, H = 8, x0 = 8, barW = 4, speedPerFrame = 16;
  const piece = validate({
    name: 'fast-strobe-bar',
    size: { w: W, h: H },
    time: { duration: 1, hz: 24, loop: true },
    finish: { shutter: { samples: 8, angle: 180 } },
    draw(g, _s, _t, clock) {
      g.fillStyle = '#000000';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#ffffff';
      const x = x0 + clock.seconds * 24 * speedPerFrame;
      g.fillRect(x, 0, barW, H);
    },
  });
  const solved = { state: {}, seed: 1 };

  // Analytical continuous 180-deg shutter linear luminance for column px (pixel [px, px + 1]):
  // Bar occupies [x0 + 8*u, x0 + 8*u + 4] for u in [0, 1].
  const exactLinear = (px) => {
    const steps = 2000;
    let acc = 0;
    for (let i = 0; i < steps; i++) {
      const u = (i + 0.5) / steps;
      const a = x0 + 8 * u, b = a + barW;
      acc += Math.max(0, Math.min(px + 1, b) - Math.max(px, a));
    }
    return acc / steps;
  };

  // Control: S = 1 (live preview / 0-degree instant)
  const control = rasterSurface(W, H);
  drawFrame(control, piece, solved, 0);

  // Treatment: S = 8 (180-degree stratified shutter + Halton sub-pixel in linear light)
  const treatment = rasterSurface(W, H);
  drawFrame(treatment, piece, solved, 0, { export: true });

  const row = 4;
  let se1 = 0, se8 = 0, holes1 = 0, holes8 = 0;
  for (let px = x0; px < x0 + 12; px++) {
    const want = exactLinear(px);
    const got1 = toLinear(control.px[(row * W + px) * 4] / 255);
    const got8 = toLinear(treatment.px[(row * W + px) * 4] / 255);
    se1 += (got1 - want) ** 2;
    se8 += (got8 - want) ** 2;
    if (px >= x0 + 2 && px <= x0 + 9) {
      if (got1 === 0) holes1++;
      if (got8 === 0) holes8++;
    }
  }
  const rmse1 = Math.sqrt(se1 / 12);
  const rmse8 = Math.sqrt(se8 / 12);
  assert.ok(holes1 >= 4, `S=1 control exhibits strobe holes (${holes1})`);
  assert.equal(holes8, 0, 'S=8 eliminates all strobe holes across swept span');
  assert.ok(rmse1 / rmse8 >= 5, `expected >= 5x strobe RMSE reduction, got rmse1=${rmse1.toFixed(4)} vs rmse8=${rmse8.toFixed(4)} (${(rmse1 / rmse8).toFixed(2)}x)`);
  const plateauByte = treatment.px[(row * W + (x0 + 6)) * 4];
  assert.ok(plateauByte >= 175 && plateauByte <= 195, `expected linear half-light plateau (~177..188, far above gamma ~124), got ${plateauByte}`);
});

test('shutter proof 2 (prediction first): S=8 Halton sub-pixel supersampling cuts slow-pan thin-line shimmer >3x vs S=1 control', () => {
  // PREDICTION (written before measurement):
  // A 0.5-px tilted bright line (slope 0.25) pans vertically by 0.13 px/frame across 16 frames
  // at 24 fps (slow camera move: 3.12 px/s). At S=1 (pixel-centre sampling), total frame linear
  // luminance oscillates strongly between frames as the thin line crosses pixel centres, and
  // column-to-column energy along the tilted line stair-steps violently. Under S=8 stratified
  // (sub-time, Halton base-2/base-3 sub-pixel) linear-light integration, we predict:
  //   1. Frame-to-frame linear-luminance shimmer (std dev across 16 frames) drops >= 3x vs S=1.
  //   2. Column-to-column linear-energy std dev along the tilted line drops >= 2.5x vs S=1.
  // REFUTATION CRITERION:
  // Refuted if shimmerStd1 / shimmerStd8 < 3 or colStd1 / colStd8 < 2.5.
  const { toLinear } = require('../core/colour.js');
  const W = 32, H = 16, frames = 16;
  const piece = validate({
    name: 'slow-pan-thin-line',
    size: { w: W, h: H },
    time: { duration: frames / 24, hz: 24, loop: true },
    finish: { shutter: { samples: 8, angle: 180 } },
    draw(g, _s, _t, clock) {
      g.fillStyle = '#000000';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#ffffff';
      const panY = 3.1 + clock.seconds * 24 * 0.13;
      g.drawBand(0.22, panY, 0.24);
    },
  });
  const solved = { state: {}, seed: 1 };
  const std = (arr) => {
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    return Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length);
  };
  const measure = (exportMode) => {
    const totals = [];
    let frame0Cols = null;
    for (let f = 0; f < frames; f++) {
      const g = rasterSurface(W, H);
      drawFrame(g, piece, solved, f / frames, exportMode ? { export: true } : {});
      let sum = 0;
      const cols = new Float64Array(W - 4);
      for (let x = 2; x < W - 2; x++) {
        let col = 0;
        for (let y = 1; y < H - 1; y++) col += toLinear(g.px[(y * W + x) * 4] / 255);
        cols[x - 2] = col;
        sum += col;
      }
      totals.push(sum);
      if (f === 0) frame0Cols = Array.from(cols);
    }
    return { shimmerStd: std(totals), colStd: std(frame0Cols) };
  };

  const control = measure(false);
  const treatment = measure(true);
  assert.ok(control.shimmerStd / treatment.shimmerStd >= 3,
    `expected >= 3x shimmer reduction, got S=1 ${control.shimmerStd.toFixed(4)} vs S=8 ${treatment.shimmerStd.toFixed(4)}`);
  assert.ok(control.colStd / treatment.colStd >= 2.5,
    `expected >= 2.5x staircase column-variance reduction, got S=1 ${control.colStd.toFixed(4)} vs S=8 ${treatment.colStd.toFixed(4)}`);
});

test('exportFilm honours piece.finish.shutter by default and records custom shutter specs in the MP4 manifest', async () => {
  let draws = 0;
  const piece = validate({
    name: 'shutter-mp4',
    size: { w: 64, h: 48 },
    time: { duration: 0.25, hz: 12, loop: true },
    finish: { shutter: { samples: 4, angle: 270 } },
    draw(g) {
      draws++;
      g.fillStyle = '#204060';
      g.fillRect(0, 0, 64, 48);
    },
  });
  const solved = solve(piece, 3);
  const { env: e } = env();
  const { bytes, report } = await exportFilm(piece, solved, e, { scale: 1 });
  assert.equal(report.frames, 3);
  assert.equal(draws, 3 * 4, 'each exported MP4 frame evaluates draw() across all S=4 shutter samples');
  assert.deepEqual(readMp4(bytes).manifest.film.shutter, { samples: 4, angle: 270 });

  // A bare count records itself as the 0.1.0 shutter; 1 turns the declared shutter off.
  draws = 0;
  const legacy = await exportFilm(piece, solved, env().env, { scale: 1, shutter: 3 });
  assert.equal(draws, 3 * 3);
  assert.equal(readMp4(legacy.bytes).manifest.film.shutter, 3);
  draws = 0;
  const off = await exportFilm(piece, solved, env().env, { scale: 1, shutter: 1 });
  assert.equal(draws, 3, 'shutter 1 draws one instant per frame');
  assert.equal('shutter' in readMp4(off.bytes).manifest.film, false, 'and records no shutter');
});

test('worker pool proof (prediction first): out-of-order OffscreenCanvas workers produce bit-identical MP4 bytes and ordered frames on CPU and encoder routes', async () => {
  // PREDICTION (written before execution):
  // Given 4 workers whose batch completions are deliberately delayed in reverse worker order
  // ((3 - workerId) * 4 ms) so later frame batches finish ahead of earlier ones:
  //   1. Every frame 0..N-1 reaches VideoEncoder in strict chronological order with identical
  //      timestamps, keyframe flags, onProgress sequence and flash count as workers: 1 control.
  //   2. The muxed MP4 byte stream is bit-for-bit identical to single-thread workers: 1 control
  //      on both the CPU NV12 route and the encoder WebGL2 copy + ImageBitmap route, as well as
  //      when drawing a responsive piece at another declared box.
  //   3. Every transferred ImageBitmap, worker and object URL is closed/terminated/revoked.
  // REFUTATION CRITERION:
  // Refuted if any byte of `bytes` differs from `workers: 1` control, any frame timestamp or
  // progress step arrives out of order, or any bitmap/worker/URL remains open after exportFilm.
  const { resolveObjectURL } = require('node:buffer');
  const vm = require('node:vm');
  const { bundle } = require('../tools/build-page.js');
  const { atBox } = require('../core/piece.js');
  const bundleCode = bundle();

  function makeWorkerHarness(workerDelays = [12, 8, 4, 0]) {
    const stats = { created: 0, terminated: 0, urlsCreated: 0, urlsRevoked: 0, bitmaps: [], workerFrames: [] };
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const urlwrap = {
      createObjectURL(blob) { stats.urlsCreated++; return origCreate.call(URL, blob); },
      revokeObjectURL(u) { stats.urlsRevoked++; return origRevoke.call(URL, u); },
    };
    class OffscreenStandIn {
      constructor(w, h) {
        this.width = w;
        this.height = h;
        fakeCanvas(this, nullSurface);
      }
    }
    const makeBitmap = async (src) => {
      const bmp = {
        width: src.width,
        height: src.height,
        pixels: new Uint8ClampedArray(src.pixels),
        closed: false,
        close() { this.closed = true; },
      };
      stats.bitmaps.push(bmp);
      return bmp;
    };
    class FakePoolWorker {
      constructor(url) {
        const id = stats.created++;
        const delayMs = workerDelays[id % workerDelays.length];
        this._dead = false;
        this.onmessage = null;
        this.onerror = null;
        const blob = resolveObjectURL(url);
        if (!blob) throw new Error('missing blob URL');
        this._ready = blob.text().then((code) => {
          const scope = {
            OffscreenCanvas: OffscreenStandIn,
            createImageBitmap: makeBitmap,
            onmessage: null,
            postMessage: (data) => {
              if (this._dead) return;
              const wait = data && data.kind === 'batchDone' ? delayMs : 0;
              setTimeout(() => {
                if (!this._dead && this.onmessage) this.onmessage({ data });
              }, wait);
            },
          };
          scope.self = scope;
          vm.runInNewContext(code, scope);
          this._scope = scope;
        });
      }

      postMessage(msg) {
        if (msg && msg.kind === 'batch') stats.workerFrames.push([msg.start, msg.count]);
        this._ready.then(() => {
          if (this._dead) return;
          this._scope.onmessage({ data: structuredClone(msg) });
        }).catch((err) => {
          if (!this._dead && this.onerror) this.onerror({ message: err.message, preventDefault() {} });
        });
      }

      terminate() {
        this._dead = true;
        stats.terminated++;
      }
    }
    return { stats, urlwrap, OffscreenStandIn, makeBitmap, FakePoolWorker };
  }

  // Test 1: readout (48 frames with flashes/marks) on both CPU route and encoder WebGL2 route.
  const readout = validate(require('../examples/readout.js'));
  const readoutSolved = solve(readout, 5);
  for (const routeOpts of [{}, { webgl: true, decode: true }]) {
    const ctrlEnv = env(routeOpts);
    const ctrlProgress = [];
    const control = await exportFilm(readout, readoutSolved, ctrlEnv.env, {
      scale: 0.25,
      workers: 1,
      bundle: bundleCode,
      onProgress: (d, tot, r) => ctrlProgress.push([d, tot, r]),
    });
    assert.equal(control.report.workers, 1);

    const h = makeWorkerHarness([12, 8, 4, 0]);
    const parEnv = env(routeOpts);
    Object.assign(parEnv.env, {
      Worker: h.FakePoolWorker,
      OffscreenCanvas: h.OffscreenStandIn,
      createImageBitmap: h.makeBitmap,
      URL: h.urlwrap,
      Blob,
      hardwareConcurrency: 4,
    });
    const parProgress = [];
    const parallel = await exportFilm(readout, readoutSolved, parEnv.env, {
      scale: 0.25,
      workers: 4,
      bundle: bundleCode,
      onProgress: (d, tot, r) => parProgress.push([d, tot, r]),
    });
    assert.equal(parallel.report.workers, 4, `route ${parallel.report.conversion} used 4 workers`);
    assert.deepEqual([control.report.workerRedraws, parallel.report.workerRedraws], [0, 0], 'a healthy pool leaves no frame to draw again');
    assert.equal(parallel.report.oneThread, null, 'and no reason to say');
    // The page draws the first two frames, as a layer's copy rules need (POOL_LEAD).
    const handed = h.stats.workerFrames.flatMap(([start, count]) => Array.from({ length: count }, (_, k) => start + k));
    assert.deepEqual([Math.min(...handed), handed.length, new Set(handed).size], [2, control.report.frames - 2, control.report.frames - 2], 'the workers draw every frame from the third, once');
    assert.equal(parallel.report.conversion, control.report.conversion);
    assert.equal(h.stats.created, 4);
    assert.equal(h.stats.terminated, 4, 'every worker terminated');
    assert.equal(h.stats.urlsCreated, h.stats.urlsRevoked, 'every Blob URL revoked');
    assert.ok(h.stats.bitmaps.every((b) => b.closed), 'every ImageBitmap closed');
    assert.deepEqual(parProgress, ctrlProgress, 'onProgress fired in strict 1..N order');
    assert.deepEqual(
      parEnv.codecs.log.frames.map((f) => [f.timestamp, f.keyFrame]),
      ctrlEnv.codecs.log.frames.map((f) => [f.timestamp, f.keyFrame]),
      'VideoEncoder received frames in exact chronological timestamp and keyframe order',
    );
    assert.ok(Array.isArray(parallel.report.flashes.over), `route ${parallel.report.conversion} lists the seconds over the flash limit`);
    assert.deepEqual(parallel.report.flashes, control.report.flashes, 'flash counts match single-thread control');
    assert.equal(parallel.bytes.length, control.bytes.length, 'MP4 byte length matches');
    assert.equal(parallel.bytes.findIndex((b, i) => b !== control.bytes[i]), -1, `first differing MP4 byte on ${parallel.report.conversion} route`);
  }

  // Test 2: responsive box piece (`atBox` at 80x40 vs declared 64x48) matches single-thread control bit-for-bit.
  const boxRaw = {
    name: 'readout',
    size: { w: 64, h: 48 },
    boxes: { w: [40, 120], h: [40, 120] },
    time: { duration: 0.5, hz: 12, loop: false },
    draw(g, s, t) {
      g.fillStyle = '#112233';
      g.fillRect(0, 0, s.box.w, s.box.h);
      g.fillStyle = '#eeaa44';
      g.fillRect(Math.round(t * (s.box.w - 12)), 8, 12, s.box.h - 16);
    },
  };
  const boxed = atBox(validate(boxRaw), { w: 80, h: 40 });
  const boxedSolved = solve(boxed, 2);
  const customBundle = bundleCode + `\n__def("examples/index.js", function (module) { module.exports = { readout: {
    name: 'readout',
    size: { w: 64, h: 48 },
    boxes: { w: [40, 120], h: [40, 120] },
    time: { duration: 0.5, hz: 12, loop: false },
    draw(g, s, t) {
      g.fillStyle = '#112233';
      g.fillRect(0, 0, s.box.w, s.box.h);
      g.fillStyle = '#eeaa44';
      g.fillRect(Math.round(t * (s.box.w - 12)), 8, 12, s.box.h - 16);
    },
  } }; });\n`;
  const refitCtrl = await exportFilm(boxed, boxedSolved, env().env, { scale: 1, workers: 1, bundle: customBundle });
  const hBox = makeWorkerHarness([9, 3, 6, 0]);
  const refitParEnv = env();
  Object.assign(refitParEnv.env, {
    Worker: hBox.FakePoolWorker,
    OffscreenCanvas: hBox.OffscreenStandIn,
    createImageBitmap: hBox.makeBitmap,
    URL: hBox.urlwrap,
    Blob,
  });
  const refitPar = await exportFilm(boxed, boxedSolved, refitParEnv.env, { scale: 1, workers: 4, bundle: customBundle });
  assert.equal(refitPar.report.workers, 4);
  assert.equal(refitPar.bytes.length, refitCtrl.bytes.length);
  assert.equal(refitPar.bytes.findIndex((b, i) => b !== refitCtrl.bytes[i]), -1, 'atBox MP4 bytes match control');

  // Test 3: a draw that throws in a worker after a scale and a save leaves that scale on the worker's
  // canvas; its later frames are handed back and drawn here, so the film still matches one thread.
  const dirty = `{
    name: 'readout', size: { w: 64, h: 48 }, time: { duration: 0.5, hz: 12, loop: false },
    draw(g, s, t) {
      if (typeof OffscreenCanvas !== 'undefined' && t > 0.5 && t < 0.7) { g.scale(3, 3); g.save(); throw new Error('worker only'); }
      g.fillStyle = '#112233';
      g.fillRect(0, 0, 64, 48);
      g.fillStyle = '#eeaa44';
      g.fillRect(Math.round(t * 52), 8, 12, 32);
    },
  }`;
  const dirtyPiece = validate(new Function(`return ${dirty};`)());
  const dirtySolved = solve(dirtyPiece, 2);
  const dirtyBundle = bundleCode + `\n__def("examples/index.js", function (module) { module.exports = { readout: ${dirty} }; });\n`;
  const dirtyCtrl = await exportFilm(dirtyPiece, dirtySolved, env().env, { scale: 1, workers: 1, bundle: dirtyBundle });
  const hDirty = makeWorkerHarness([0, 0]);
  const dirtyEnv = env();
  Object.assign(dirtyEnv.env, { Worker: hDirty.FakePoolWorker, OffscreenCanvas: hDirty.OffscreenStandIn, createImageBitmap: hDirty.makeBitmap, URL: hDirty.urlwrap, Blob });
  const dirtyPar = await exportFilm(dirtyPiece, dirtySolved, dirtyEnv.env, { scale: 1, workers: 2, bundle: dirtyBundle });
  assert.equal(dirtyPar.report.workers, 2);
  assert.ok(dirtyPar.report.workerRedraws > 0, 'the report counts the frames drawn again here');
  assert.equal(dirtyPar.bytes.findIndex((b, i) => b !== dirtyCtrl.bytes[i]), -1, 'a worker that threw leaves no state on later frames');

  // Test 4: a difference planted in the last frame a worker draws, one pixel wide, changes the film's
  // bytes there and nowhere before, so the comparisons above would catch it.
  const late = `{
    name: 'readout', size: { w: 64, h: 48 }, time: { duration: 2, hz: 12, loop: false },
    draw(g, s, t) {
      g.fillStyle = '#112233';
      g.fillRect(0, 0, 64, 48);
      g.fillStyle = '#eeaa44';
      g.fillRect(Math.round(t * 52), 8, 12, 32);
      if (typeof OffscreenCanvas !== 'undefined' && t === 1) g.fillRect(0, 0, 1, 1);
    },
  }`;
  const latePiece = validate(new Function(`return ${late};`)());
  const lateSolved = solve(latePiece, 2);
  const lateBundle = bundleCode + `\n__def("examples/index.js", function (module) { module.exports = { readout: ${late} }; });\n`;
  const filmOf = async (workers) => {
    const h = makeWorkerHarness([0, 0]), e = env();
    Object.assign(e.env, { Worker: h.FakePoolWorker, OffscreenCanvas: h.OffscreenStandIn, createImageBitmap: h.makeBitmap, URL: h.urlwrap, Blob });
    const { bytes, report } = await exportFilm(latePiece, lateSolved, e.env, { scale: 1, workers, bundle: lateBundle });
    assert.equal(report.workers, workers);
    const { positions, sizes } = readMp4(bytes).tracks[0];
    return { samples: positions.map((at, i) => Buffer.from(bytes.subarray(at, at + sizes[i])).toString('base64')), frames: report.frames };
  };
  const [lone, pooled] = [await filmOf(1), await filmOf(2)];
  assert.deepEqual(pooled.samples.flatMap((s, i) => (s === lone.samples[i] ? [] : [i])), [lone.frames - 1], 'only the planted frame differs');
});

test('several workers are offered only for a film that drew slower than it plays and that they could draw', async () => {
  const offered = async (frames, { slow = true, session = false, without = {}, bundle = '/* unused */', state = () => ({}) } = {}) => {
    let clock = 0;
    const { p, solved } = piece({ state, time: { duration: frames / 12, hz: 12, loop: true }, draw(g) { clock += slow ? 84 : 83; g.fillRect(0, 0, 1, 1); } });
    const e = Object.assign(env().env, { now: () => clock, Worker: class {}, OffscreenCanvas: class {}, createImageBitmap: async () => ({ close() {} }) }, without);
    const { report } = await exportFilm(p, session ? { ...solved, manifest: { ...solved.manifest, session: { hz: 12, ticks: 4 } } } : solved, e, { bundle });
    assert.deepEqual([report.frames, report.workers, report.oneThread], [frames, 1, null]);
    return report.offerWorkers;
  };
  assert.equal(await offered(4), true);
  assert.equal(await offered(4, { state: () => ({ v: [new Date(0), new Map([[1, new Set([2])]]), new ArrayBuffer(2), new DataView(new ArrayBuffer(2)), new Uint8Array(65536), new Uint8Array(65537), /a/g] }) }), true, 'built-in values are copied');
  assert.equal(await offered(4, { slow: false }), false, 'it plays slower than it drew');
  assert.equal(await offered(3), false, 'the page draws two frames, which leaves one');
  assert.equal(await offered(4, { session: true }), false, 'a session is drawn on one thread');
  assert.equal(await offered(4, { bundle: null }), false);
  assert.equal(await offered(4, { state: () => ({ pen: () => 1 }) }), false, 'its state cannot be copied');
  let reads = 0;
  assert.equal(await offered(4, { state: () => ({ get pen() { return ++reads; } }) }), false, 'a getter could differ in each worker');
  assert.equal(reads, 0, 'and is never read only to offer workers');
  assert.equal(await offered(4, { state: () => ({ pen: new Proxy({}, { ownKeys() { throw new Error('unread'); } }) }) }), false, 'a value that throws when read does not stop its film');
  assert.equal(await offered(4, { without: { URL: {} } }), false, 'a browser that cannot hand workers their code');
});

test('the time before the film\'s own pass began is reported apart from its drawing, so a slow video encoder is not blamed on the piece', async () => {
  const { p, solved } = piece();
  const filmed = async (slowMs) => {
    let clock = 0;
    const e = env().env;
    class Slow extends e.VideoEncoder {
      static async isConfigSupported(c) { clock += slowMs; slowMs = 0; return super.isConfigSupported(c); }
    }
    return (await exportFilm(p, solved, { ...e, VideoEncoder: Slow, now: () => clock }, {})).report;
  };
  const busy = await filmed(9000), quick = await filmed(400);
  assert.deepEqual([busy.setupMs, busy.drawMs, busy.totalMs], [9000, 0, 9000]);
  assert.equal(quick.setupMs, 400);
  const { filmNote } = require('../core/export.js');
  assert.match(filmNote(busy), / Preparing the film took 9\.0 s before its frames; a busy computer can slow the start of the browser's video encoder\./);
  assert.doesNotMatch(filmNote(quick), /Preparing/);
});

test('exportFilm validates workers, falls back cleanly when state or Worker is unavailable, and redraws here a frame a worker failed', async () => {
  const { p, solved } = piece();
  for (const bad of [0, -1, 33, 1.5, '4', NaN]) {
    await assert.rejects(exportFilm(p, solved, env().env, { workers: bad }), /film: workers must be a whole number from 1 to 32/);
  }

  // The pool is asked for: with every worker capability present and a bundle, an export that names no
  // `workers` draws on one thread, which no pooled film is known to match in general.
  let unasked = 0;
  const e0 = env().env;
  Object.assign(e0, {
    Worker: class { constructor() { unasked++; } },
    OffscreenCanvas: class {},
    createImageBitmap: async () => ({ close() {} }),
  });
  const r0 = await exportFilm(p, solved, e0, { bundle: '/* unused */' });
  assert.equal(r0.report.workers, 1);
  assert.equal(unasked, 0, 'no frame workers spawned unless workers is given');
  assert.equal(r0.report.oneThread, null, 'a film nobody asked workers for gives no reason');

  // Fallback 1: non-cloneable function in solved.state falls back to single-thread without spawning workers.
  let spawned = 0;
  const fnPiece = piece({
    state: () => ({ helper: () => 1 }),
    draw(g, s) { g.fillRect(0, 0, 10 * s.helper(), 10); },
  });
  const e1 = env().env;
  Object.assign(e1, {
    Worker: class { constructor() { spawned++; } },
    OffscreenCanvas: class {},
    createImageBitmap: async () => ({ close() {} }),
  });
  const r1 = await exportFilm(fnPiece.p, fnPiece.solved, e1, { workers: 4, bundle: '/* unused */' });
  assert.equal(r1.report.workers, 1);
  assert.equal(spawned, 0, 'no frame workers spawned when state holds a function');
  assert.equal(r1.report.oneThread, 'state.helper (Function) cannot be copied to workers');
  // Whatever stops the pool is named where it is: nested, in a Map, or a canvas, as a kept layer is.
  let tagReads = 0;
  const hiding = (v, name) => Object.defineProperty(v, name, { get() { tagReads++; return new ArrayBuffer(8); } });
  class HTMLCanvasElement { get [Symbol.toStringTag]() { tagReads++; return 'other'; } }
  for (const [state, why] of [
    [{ a: [1, { layer: new HTMLCanvasElement() }] }, 'state.a.1.layer (HTMLCanvasElement) cannot be copied to workers'],
    [{ m: new Map([['k', () => 1]]) }, 'state.m (Function) cannot be copied to workers'],
    [{ pen: new (class {})() }, 'state.pen (object) cannot be copied to workers'],
    [{ pen: Symbol('p') }, 'state.pen (Symbol) cannot be copied to workers'],
    [{ a: Object.defineProperty({}, 'ink', { value: 1 }) }, 'state.a.ink (not enumerable) cannot be copied to workers'],
    [{ v: hiding(new Float32Array(new SharedArrayBuffer(8)), 'buffer') }, 'state.v (SharedArrayBuffer) cannot be copied to workers'],
    [{ v: hiding(new DataView(new SharedArrayBuffer(8)), 'buffer') }, 'state.v (SharedArrayBuffer) cannot be copied to workers'],
    ...[new Date(0), new Map(), new Set(), new ArrayBuffer(2), new DataView(new ArrayBuffer(2)), new Uint8Array(65536), /a/g]
      .map((v) => [{ v: hiding(v, 'ink') }, 'state.v.ink (added property) cannot be copied to workers']),
    [{ v: Object.assign(/a/g, { lastIndex: 1 }) }, 'state.v.lastIndex (not 0) cannot be copied to workers'],
    [{ m: new Float32Array(new SharedArrayBuffer(8)) }, 'state.m (SharedArrayBuffer) cannot be copied to workers'],
    [{ ['one\n\u001b[31mtwo\u2028' + 'x'.repeat(500)]: () => 1 }, 'state.one [31mtwo ' + 'x'.repeat(182) + '…'],
  ]) {
    const held = piece({ state: () => state });
    assert.equal((await exportFilm(held.p, held.solved, e1, { workers: 4, bundle: '/* unused */' })).report.oneThread, why);
  }
  assert.equal(tagReads, 0, 'naming what holds a film back runs none of the piece\'s code');
  assert.equal(spawned, 0);
  assert.equal((await exportFilm(p, solved, e1, { workers: 4 })).report.oneThread, 'its code cannot be handed to workers');
  assert.equal((await exportFilm(p, solved, env().env, { workers: 4, bundle: '/* unused */' })).report.oneThread, 'this browser cannot start frame workers');

  // Fallback 2: CSP / Worker constructor refusal cleans up URL and falls back to single-thread.
  let revoked = 0;
  const e2 = env().env;
  Object.assign(e2, {
    Worker: class { constructor() { throw new Error('SecurityError: blocked by CSP'); } },
    OffscreenCanvas: class {},
    createImageBitmap: async () => ({ close() {} }),
    Blob,
    URL: { createObjectURL: () => 'blob:csp-test', revokeObjectURL: () => { revoked++; } },
  });
  const r2 = await exportFilm(p, solved, e2, { workers: 4, bundle: '/* csp */' });
  assert.equal(r2.report.workers, 1);
  assert.equal(revoked, 1, 'blob URL revoked when Worker constructor throws');
  assert.equal(r2.report.oneThread, 'the frame workers failed to start: SecurityError: blocked by CSP');
  e2.Worker = class { constructor() { throw Object.create(null); } };
  const r2b = await exportFilm(p, solved, e2, { workers: 4, bundle: '/* csp */' });
  assert.deepEqual([r2b.report.workers, revoked, r2b.report.oneThread], [1, 2, 'the frame workers failed to start: an error with no text']);

  // A frame whose draw throws in its worker is drawn again here; only a throw here too fails the film.
  let stopped = 0, urlsRevoked = 0;
  const failing = () => {
    const e3 = env().env;
    Object.assign(e3, {
      Blob,
      URL: { createObjectURL: () => 'blob:err-test', revokeObjectURL: () => { urlsRevoked++; } },
      OffscreenCanvas: class {},
      Worker: class {
        postMessage(msg) {
          if (msg.kind === 'init') { setImmediate(() => this.onmessage({ data: { kind: 'ready' } })); return; }
          if (msg.kind === 'checkLost') { setImmediate(() => this.onmessage({ data: { kind: 'lostState', lost: false } })); return; }
          if (msg.kind === 'batch') {
            // The first dispatched frame's worker answers last, so later frames fail first.
            const items = Array.from({ length: msg.count }, (_, k) => ({ i: msg.start + k, error: `boom at frame ${msg.start + k}` }));
            setTimeout(() => { if (this.onmessage) this.onmessage({ data: { kind: 'batchDone', items } }); }, msg.start === 2 ? 10 : 1);
          }
        }
        terminate() { stopped++; }
      },
    });
    return e3;
  };
  let hereDraws = 0;
  const redrawn = piece({ draw(g, s, t) { hereDraws++; g.fillRect(0, 0, 64 * t + 1, 48); } });
  const control = await exportFilm(redrawn.p, redrawn.solved, env().env, { workers: 1 });
  hereDraws = 0;
  const recovered = await exportFilm(redrawn.p, redrawn.solved, failing(), { workers: 2, bundle: '/* err */' });
  assert.equal(recovered.report.workers, 2);
  assert.equal(recovered.report.oneThread, 'a frame worker failed: boom at frame 2', 'the first frame drawn again says why');
  assert.equal(recovered.report.frames, playheads(redrawn.p).length);
  assert.ok(hereDraws >= recovered.report.frames, `every frame a worker failed is drawn again here (${hereDraws} draws)`);
  assert.equal(recovered.report.workerRedraws, recovered.report.frames - 2, 'and counted, all but the two this thread draws in every pooled film');
  assert.equal(recovered.bytes.findIndex((b, i) => b !== control.bytes[i]), -1, 'the film redrawn here matches one drawn on one thread');
  assert.equal(stopped, 2, 'all workers terminated');
  assert.equal(urlsRevoked, 1, 'blob URL revoked');
  stopped = 0;
  urlsRevoked = 0;
  const broken = piece({ draw(g, s, t) { if (t > 0.5) throw new Error('drawn here too: boom'); g.fillRect(0, 0, 1, 1); } });
  await assert.rejects(exportFilm(broken.p, broken.solved, failing(), { workers: 2, bundle: '/* err */' }), /^Error: drawn here too: boom$/);
  assert.equal(stopped, 2, 'all workers terminated after the frame failed here too');
  assert.equal(urlsRevoked, 1, 'blob URL revoked after the frame failed here too');

  // A silent worker cannot hold the export open, and fails nothing: a boot that never answers drops
  // the pool, and batches that never answer leave their frames to this thread, each once STALL_MS
  // (30 s, on mocked timers) pass. A frame may take any time to draw, so silence is never an error.
  const silent = (answersInit) => {
    const e5 = env().env;
    Object.assign(e5, {
      Blob,
      URL: { createObjectURL: () => 'blob:silent', revokeObjectURL: () => {} },
      OffscreenCanvas: class {},
      Worker: class {
        postMessage(msg) {
          if (answersInit && msg.kind === 'init') setImmediate(() => this.onmessage({ data: { kind: 'ready' } }));
          if (answersInit && msg.kind === 'checkLost') setImmediate(() => this.onmessage({ data: { kind: 'lostState', lost: false } }));
        }
        terminate() {}
      },
    });
    return e5;
  };
  const oneThread = await exportFilm(p, solved, env().env, { workers: 1 });
  const ticking = async (promise) => {
    let settled = false;
    promise.then(() => { settled = true; }, () => { settled = true; });
    while (!settled) {
      await new Promise((r) => setImmediate(r));
      tick(5000);
    }
    return promise;
  };
  let tick = () => {};
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    tick = (ms) => mock.timers.tick(ms);
    const unbooted = await ticking(exportFilm(p, solved, silent(false), { workers: 2, bundle: '/* silent */' }));
    assert.deepEqual([unbooted.report.workers, unbooted.report.workerRedraws], [1, 0], 'workers that never start leave the film to this thread');
    assert.equal(unbooted.report.oneThread, 'the frame workers failed to start: the frame workers did not start within 30 s');
    const stalled = await ticking(exportFilm(p, solved, silent(true), { workers: 2, bundle: '/* silent */' }));
    assert.equal(stalled.report.frames, playheads(p).length, 'every frame of a film whose workers fell silent is drawn here');
    assert.equal(stalled.report.workerRedraws, stalled.report.frames - 2, 'and counted as drawn again');
    assert.equal(stalled.report.oneThread, 'no frame worker answered within 30 s');
    assert.equal(stalled.bytes.findIndex((b, i) => b !== oneThread.bytes[i]), -1, 'and the film matches one drawn on one thread');
  } finally {
    mock.timers.reset();
  }

  // Worker GPU context loss on watched CPU route triggers clean redraw in memory.
  const readout = validate(require('../examples/readout.js'));
  const readoutSolved = solve(readout, 1);
  const { bundle } = require('../tools/build-page.js');
  const bundleCode = bundle();
  let passAttempt = 0;
  const e4 = env().env;
  Object.assign(e4, {
    Blob,
    URL: { createObjectURL: () => 'blob:lost', revokeObjectURL: () => {} },
    OffscreenCanvas: class { constructor(w, h) { this.width = w; this.height = h; fakeCanvas(this, nullSurface); } },
    Worker: class {
      postMessage(msg) {
        if (msg.kind === 'init') {
          this.memory = msg.memory;
          this.w = msg.width;
          this.h = msg.height;
          this.fw = msg.fw;
          this.fh = msg.fh;
          if (!msg.memory) {
            passAttempt++;
            setImmediate(() => this.onmessage({ data: { kind: 'ready' } }));
          } else {
            this.scope = {
              OffscreenCanvas: e4.OffscreenCanvas,
              onmessage: null,
              postMessage: (data) => setImmediate(() => this.onmessage({ data })),
            };
            workerMain(this.scope, require('../core/piece.js'), require('../core/render.js'), require('../examples/index.js'), rgbaToNV12);
            setImmediate(() => this.scope.onmessage({ data: msg }));
          }
          return;
        }
        if (msg.kind === 'batch') {
          if (!this.memory && msg.start >= 4) {
            setImmediate(() => this.onmessage({ data: { kind: 'lost' } }));
            return;
          }
          if (!this.memory) {
            const items = Array.from({ length: msg.count }, (_, k) => ({
              i: msg.start + k,
              nv12: new Uint8Array(this.w * this.h * 1.5),
              flash: new Uint8Array(this.fw * this.fh * 4),
            }));
            setImmediate(() => this.onmessage({ data: { kind: 'batchDone', items } }));
            return;
          }
          setImmediate(() => this.scope.onmessage({ data: msg }));
          return;
        }
        if (msg.kind === 'checkLost') {
          if (this.scope) setImmediate(() => this.scope.onmessage({ data: msg }));
          else setImmediate(() => this.onmessage({ data: { kind: 'lostState', lost: false } }));
        }
      }
      terminate() {}
    },
  });
  const r4 = await exportFilm(readout, readoutSolved, e4, { scale: 0.25, workers: 2, bundle: bundleCode });
  assert.ok(passAttempt >= 1);
  assert.equal(r4.report.contextLost, true, 'worker context loss triggers memory redraw');
  assert.equal(r4.report.frames, playheads(readout).length);
  assert.equal(r4.report.workerRedraws, 0, 'frames of the pass that was dropped are not counted');
});

test('a frame worker that stops leaves its frames to the page and the rest to the others, and the film keeps its bytes', async () => {
  const { p, solved } = piece();
  const control = await exportFilm(p, solved, env().env, { workers: 1 });
  const frames = playheads(p).length;
  // Each worker draws for real until `stops(id, msg)` says how it ends: 'error' as a lost thread is told, 'fatal' as workerMain says it.
  const run = async (stops) => {
    const e = env().env, asked = [];
    let made = 0, ended = 0;
    e.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; fakeCanvas(this, nullSurface); } };
    Object.assign(e, {
      Blob, URL: { createObjectURL: () => 'blob:stops', revokeObjectURL: () => {} },
      Worker: class {
        constructor() {
          this.id = made++;
          this.scope = { OffscreenCanvas: e.OffscreenCanvas, postMessage: (data) => setImmediate(() => { if (!this.gone) this.onmessage({ data }); }) };
          workerMain(this.scope, require('../core/piece.js'), require('../core/render.js'), { [p.name]: p }, rgbaToNV12);
        }
        postMessage(msg) {
          asked.push([this.id, msg.kind]);
          const how = !this.gone && stops(this.id, msg);
          if (how) {
            this.gone = true;
            setImmediate(() => (how === 'fatal' ? this.onmessage({ data: { kind: 'fatal', message: 'out of memory' } }) : this.onerror({ message: 'out of memory', preventDefault() {} })));
          }
          if (!this.gone) setImmediate(() => this.scope.onmessage({ data: msg }));
        }
        terminate() { ended++; }
      },
    });
    const { bytes, report } = await exportFilm(p, solved, e, { workers: 2, bundle: '/* stops */' });
    assert.equal(ended, 2, 'every worker is terminated once');
    assert.equal(bytes.findIndex((b, i) => b !== control.bytes[i]), -1, 'the film is the one a single thread draws');
    assert.deepEqual([report.frames, report.contextLost, report.workers], [frames, false, 2]);
    return { report, asked };
  };

  const healthy = await run(() => null);
  assert.deepEqual([healthy.report.workerRedraws, healthy.report.oneThread], [0, null]);

  for (const how of ['error', 'fatal']) {
    let held = 0;
    const one = await run((id, msg) => { if (id === 0 && msg.kind === 'batch' && msg.start >= 6) { held = msg.count; return how; } return null; });
    assert.ok(held > 0);
    assert.deepEqual([one.report.workerRedraws, one.report.oneThread], [held, 'a frame worker failed: out of memory'], 'only the frames it held are drawn again');
    assert.equal(one.asked.some(([id, kind]) => id === 0 && kind === 'checkLost'), false, 'a stopped worker is not waited for');
    assert.equal(one.asked.some(([id, kind]) => id === 1 && kind === 'checkLost'), true);
  }

  // Stopped before it is handed a frame: the other draws every one.
  const early = await run((id, msg) => (id === 0 && msg.kind === 'sync' ? 'error' : null));
  assert.ok(early.report.workerRedraws <= 1, 'at most the batch handed over before the page heard of it');

  const none = await run((id, msg) => (msg.kind === 'batch' ? 'error' : null));
  assert.deepEqual([none.report.workerRedraws, none.report.oneThread], [frames - 2, 'a frame worker failed: out of memory'], 'with no worker left the page draws the rest');
});

test('a CPU-route frame worker asks for a GPU canvas only where the page\'s is drawn on the GPU', async () => {
  const frames = playheads(validate(require('../examples/readout.js')));
  // Not on the GPU, a watched canvas is asked for as the page's is, and the same cleared pixel is drawn into it;
  // the film drawn again after a loss is drawn in memory from the start.
  for (const [rasterizer, memory, willReadFrequently, pixel] of [['gpu', false, false, 0], ['memory', false, true, 1], [null, false, true, 1], [null, true, true, 0]]) {
    const made = [];
    const scope = {
      OffscreenCanvas: class {
        constructor(w, h) { Object.assign(this, { width: w, height: h, drawn: 0 }); made.push(this); }
        getContext(type, attrs) { this.attrs = attrs; return { clearRect() {}, drawImage: (src) => { this.drawn += src.width; } }; }
      },
      postMessage: (msg) => { scope.said = msg; },
    };
    workerMain(scope, require('../core/piece.js'), require('../core/render.js'), require('../examples/index.js'), rgbaToNV12);
    await scope.onmessage({ data: { kind: 'init', name: 'readout', seed: 1, state: {}, heads: frames, width: 96, height: 64, scale: 1, route: 'cpu', memory, rasterizer, fw: 24, fh: 16 } });
    assert.deepEqual(scope.said, { kind: 'ready' });
    assert.deepEqual([made[0].width, made[0].attrs, made[0].drawn], [96, { willReadFrequently }, pixel], `rasterizer: ${rasterizer}, memory: ${memory}`);
  }
});

test('a frame worker\'s sprites ask for the canvas the page\'s sprites do on every route', async () => {
  const { sprite } = require('../core/layer.js');
  const piece = {
    name: 'sprites', size: { w: 96, h: 64 }, time: { duration: 1, hz: 4 }, outputs: ['raster'],
    draw(g, s) { sprite(g, s, 'mark', [0, 0, 10, 10], (b) => { b.fillRect(0, 0, 10, 10); }); },
  };
  const had = globalThis.OffscreenCanvas;
  // What a watched, an in-memory and a GPU-route surface report, and so their sprites ask for.
  for (const [route, memory, rasterizer, baked] of [['cpu', false, 'gpu', true], ['cpu', false, 'memory', true], ['cpu', true, null, true], ['gpu', false, null, false]]) {
    const made = [];
    const scope = {
      OffscreenCanvas: class {
        constructor(w, h) { Object.assign(this, { width: w, height: h }); made.push(this); }
        getContext(type, attrs) {
          this.asked = attrs;
          const calls = { canvas: this, getContextAttributes: () => ({ colorSpace: 'srgb', willReadFrequently: !!(attrs && attrs.willReadFrequently) }), getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) };
          return new Proxy(calls, { get: (o, k) => (k in o ? o[k] : () => {}) });
        }
      },
      createImageBitmap: async () => ({ close() {} }),
      postMessage: (msg) => { scope.said = msg; },
    };
    globalThis.OffscreenCanvas = scope.OffscreenCanvas;
    try {
      workerMain(scope, require('../core/piece.js'), require('../core/render.js'), { sprites: piece }, rgbaToNV12);
      await scope.onmessage({ data: { kind: 'init', name: 'sprites', seed: 1, state: {}, heads: [0], width: 96, height: 64, scale: 1, route, memory, rasterizer, fw: 24, fh: 16 } });
      await scope.onmessage({ data: { kind: 'batch', start: 0, count: 1 } });
    } finally {
      if (had) globalThis.OffscreenCanvas = had; else delete globalThis.OffscreenCanvas;
    }
    const bake = made.find((c) => c.width === 10);
    assert.deepEqual(bake && bake.asked, { colorSpace: 'srgb', willReadFrequently: baked }, `route: ${route}, memory: ${memory}, rasterizer: ${rasterizer}`);
  }
});

test('a frame worker\'s layers show their copy from the first draw, on its frame and on an OffscreenCanvas the piece makes, and a library loaded elsewhere never does', async () => {
  const vm = require('node:vm');
  const { bundle } = require('../tools/build-page.js');
  // Each draw logs how often the layer on the frame and the layer on the piece's own canvas ran paint.
  const source = `${bundle()}
    __def("examples/index.js", function (module, exports, require) {
      const { layer } = require("../core/layer.js");
      module.exports = { own: {
        name: "own", size: { w: 64, h: 48 }, time: { duration: 1, hz: 4 }, outputs: ["raster"],
        draw(g, s) {
          s.own = s.own || new OffscreenCanvas(64, 48);
          painted.push([g, s.own.getContext("2d")].map((b) => {
            let n = 0;
            layer(b, s, "ground", [0, 0, 64, 48], (q) => { n++; q.fillStyle = "#e8e0d0"; q.fillRect(0, 0, 64, 48); });
            return n;
          }).join(" "));
        },
      } };
    });\n`;
  const realm = () => {
    const scope = {
      painted: [], createImageBitmap: async () => ({ close() {} }), postMessage: (msg) => { scope.said = msg; },
      OffscreenCanvas: class { constructor(w, h) { this.width = w; this.height = h; fakeCanvas(this, nullSurface); } },
    };
    return Object.assign(scope, { self: scope });
  };
  // The frame worker, started as exportFilm starts one.
  const worker = realm();
  vm.runInNewContext(`${source}(${workerMain.toString()})(self, __require("")("core/piece.js"), __require("")("core/render.js"), __require("")("examples/index.js"), __require("")("core/film.js").rgbaToNV12);`, worker);
  await worker.onmessage({ data: { kind: 'init', name: 'own', seed: 1, state: {}, heads: [0, 0.25, 0.5], width: 64, height: 48, scale: 1, route: 'gpu', memory: false, rasterizer: null, fw: 16, fh: 12 } });
  await worker.onmessage({ data: { kind: 'batch', start: 0, count: 3 } });
  assert.deepEqual([worker.said.kind, worker.said.items.some((item) => item.error)], ['batchDone', false]);
  assert.deepEqual(worker.painted, ['2 2', '0 0', '0 0'], 'painted and judged once, then put');
  // Any other realm without a document, such as a caller's own worker that draws the film on one thread.
  const other = realm();
  vm.runInNewContext(`${source}
    const piece = __require("")("core/piece.js").validate(__require("")("examples/index.js").own);
    const solved = { seed: 1, state: {} }, g = new OffscreenCanvas(64, 48).getContext("2d");
    for (const t of [0, 0.25, 0.5]) __require("")("core/render.js").drawFrame(g, piece, solved, t, { scale: 1, createCanvas: (w, h) => new OffscreenCanvas(w, h) });`, other);
  assert.deepEqual(other.painted, ['1 1', '2 2', '0 0'], 'two direct draws, then put');
});

test('a frame worker sets __artifexFrameWorkerGpu only for GPU-backed page-DOM passes and applies sync messages to shutter and layer state', async () => {
  const frames = playheads(validate(require('../examples/readout.js')));
  for (const [route, memory, pageDom, rasterizer, wantGpu] of [
    ['gpu', false, true, null, true],
    ['encoder', false, true, null, true],
    ['cpu', false, true, 'gpu', true],
    ['gpu', false, false, null, false],
    ['cpu', false, false, 'gpu', false],
    ['cpu', false, true, 'memory', false],
    ['cpu', false, true, null, false],
    ['cpu', true, true, null, false],
  ]) {
    const scope = {
      OffscreenCanvas: class {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext() { return { clearRect() {}, drawImage() {} }; }
      },
      postMessage: (msg) => { scope.said = msg; },
    };
    workerMain(scope, require('../core/piece.js'), require('../core/render.js'), require('../examples/index.js'), rgbaToNV12);
    await scope.onmessage({ data: { kind: 'init', name: 'readout', seed: 1, state: {}, heads: frames, width: 96, height: 64, scale: 1, route, memory, pageDom, rasterizer, fw: 24, fh: 16 } });
    assert.deepEqual(scope.said, { kind: 'ready' });
    assert.equal(scope.__artifexFrameWorkerGpu, wantGpu, `route=${route} memory=${memory} pageDom=${pageDom} rasterizer=${rasterizer}`);
    assert.equal(scope.__artifexWorkerShutterGpu, false);
    assert.equal(scope.__artifexWorkerLead, null);
    await scope.onmessage({ data: { kind: 'sync', shutterGpu: true, seen: ['f:ground'], copied: ['f:ground@1:0,0,96,64:96x64'] } });
    assert.equal(scope.__artifexWorkerShutterGpu, true);
    assert.deepEqual([...scope.__artifexWorkerLead.seen], ['f:ground']);
    assert.deepEqual([...scope.__artifexWorkerLead.copied], ['f:ground@1:0,0,96,64:96x64']);
    assert.ok(scope.__artifexWorkerLead.film instanceof scope.OffscreenCanvas);
  }

  // exportFilm sends sync with lead-frame seen keys and copied layer ids after POOL_LEAD frames and before the first batch.
  const { layer } = require('../core/layer.js');
  const p = validate({
    name: 'synced', size: { w: 32, h: 24 }, time: { duration: 0.5, hz: 12 }, outputs: ['raster'],
    draw(g, s) { layer(g, s, 'bg', [0, 0, 32, 24], (b) => { b.fillStyle = '#e0d8c8'; b.fillRect(0, 0, 32, 24); }); },
  });
  const solved = solve(p, 1);
  const events = [];
  const made = env();
  const doc = { createElement: () => fakeCanvas({ width: 0, height: 0, ownerDocument: doc }, nullSurface) };
  const origCreate = made.env.createCanvas;
  made.env.createCanvas = (w, h) => Object.assign(origCreate(w, h), { ownerDocument: doc });
  Object.assign(made.env, {
    Blob,
    URL: { createObjectURL: () => 'blob:sync-test', revokeObjectURL: () => {} },
    OffscreenCanvas: class { constructor(w, h) { this.width = w; this.height = h; fakeCanvas(this, nullSurface); } },
    Worker: class {
      postMessage(msg) {
        events.push(msg);
        if (msg.kind === 'init') setImmediate(() => this.onmessage({ data: { kind: 'ready' } }));
        else if (msg.kind === 'checkLost') setImmediate(() => this.onmessage({ data: { kind: 'lostState', lost: false } }));
        else if (msg.kind === 'batch') {
          const items = Array.from({ length: msg.count }, (_, k) => ({
            i: msg.start + k, nv12: new Uint8Array(32 * 24 * 1.5), flash: new Uint8Array(32 * 24 * 4),
          }));
          setImmediate(() => this.onmessage({ data: { kind: 'batchDone', items } }));
        }
      }
      terminate() {}
    },
  });
  await exportFilm(p, solved, made.env, { scale: 1, workers: 2, bundle: '/* sync */' });
  const initMsg = events.find((m) => m.kind === 'init');
  const syncIdx = events.findIndex((m) => m.kind === 'sync');
  const batchIdx = events.findIndex((m) => m.kind === 'batch');
  assert.equal(initMsg.pageDom, true, 'page canvas passes pageDom: true');
  assert.ok(syncIdx >= 0 && batchIdx > syncIdx, 'sync precedes the first batch');
  assert.deepEqual(events[syncIdx].seen, ['f:bg'], 'sync carries the role-tagged layer keys seen on the lead frames');
  assert.deepEqual(events[syncIdx].copied, ['f:bg@1:0,0,32,24:32x24'], 'sync carries the role-tagged layer id copied on the lead frames');
  assert.equal(events[syncIdx].shutterGpu, false);
});

test('normalizeLoudness, renderSound and exportFilm enforce maxBoostDb upward cap while keeping hot-mix limiting bit-exact', async () => {
  const { soundMarks, LOUDNESS } = require('../core/film.js');
  const { renderSound } = require('../core/render.js');
  const { validate, solve } = require('../core/piece.js');

  // 1. Quiet dry foley (~ -35 LUFS): uncapped boosts +21 dB, maxBoostDb: 6 caps boost to +6 dB
  const n = RATE * 2;
  const makeQuietFoley = () => {
    const ch = new Float32Array(n);
    for (const start of [0.2, 0.8, 1.4]) {
      const i0 = Math.floor(start * RATE);
      for (let k = 0; k < 2400 && i0 + k < n; k++) {
        ch[i0 + k] += 0.045 * Math.exp(-k / 420) * Math.sin((2 * Math.PI * 165 * k) / RATE);
      }
    }
    return [ch, new Float32Array(ch)];
  };
  const uncappedCh = makeQuietFoley();
  const uncappedRep = normalizeLoudness(planar(uncappedCh), 'mp4a');
  const cappedCh = makeQuietFoley();
  const cappedRep = normalizeLoudness(planar(cappedCh), 'mp4a', { maxBoostDb: 6 });
  assert.ok(uncappedRep.gain > 18, `uncapped quiet foley receives ${uncappedRep.gain} dB makeup gain`);
  assert.equal(cappedRep.gain, 6, 'maxBoostDb: 6 caps upward gain at +6 dB');
  assert.equal(cappedRep.maxBoostDb, 6);
  assert.ok(cappedRep.dbtp <= -18, `capped quiet foley peak ${cappedRep.dbtp} dBTP stays <= -18 dBTP`);
  assert.ok(cappedRep.short > LOUDNESS.short, 'capped quiet foley reports shortfall under -14 LUFS');

  // 2. Quiet integrated loudness with an over-ceiling spike (+2 dBTP) and maxBoostDb: 0 still limits peak <= -2 dBTP without boosting
  const spikeCh = makeQuietFoley();
  for (let k = 0; k < 48; k++) {
    spikeCh[0][12000 + k] = 1.26 * Math.sin((2 * Math.PI * 500 * k) / RATE);
    spikeCh[1][12000 + k] = spikeCh[0][12000 + k];
  }
  const spikeRep = normalizeLoudness(planar(spikeCh), 'mp4a', { maxBoostDb: 0 });
  assert.ok(spikeRep.gain <= 0, `maxBoostDb: 0 never applies positive boost (got ${spikeRep.gain})`);
  assert.ok(spikeRep.dbtp <= LOUDNESS.ceiling.mp4a + 0.01, `over-ceiling spike limited to ${spikeRep.dbtp} dBTP`);

  // 3. Hot mix (-7 LUFS, >0 dBTP): maxBoostDb: 6 and maxBoostDb: 0 produce bit-exact samples matching default normalizeLoudness
  const makeHot = () => {
    const l = new Float32Array(n), r = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = 0.55 * Math.sin((2 * Math.PI * 220 * i) / RATE) + ((i % 12000 < 200) ? 0.65 * Math.sin((2 * Math.PI * 880 * i) / RATE) : 0);
      l[i] = s; r[i] = s * 0.95;
    }
    return [l, r];
  };
  const hotRef = makeHot();
  normalizeLoudness(planar(hotRef), 'mp4a');
  for (const capVal of [6, 0]) {
    const hotTry = makeHot();
    const rep = normalizeLoudness(planar(hotTry), 'mp4a', { maxBoostDb: capVal });
    assert.ok(rep.gain < 0 && rep.dbtp <= LOUDNESS.ceiling.mp4a + 0.01);
    same(hotTry[0], hotRef[0], `hot mix L bit-identical under maxBoostDb: ${capVal}`);
    same(hotTry[1], hotRef[1], `hot mix R bit-identical under maxBoostDb: ${capVal}`);
  }

  // 4. renderSound propagates state.cues.maxBoostDb onto rendered buffer so api.level(rendered, codec) matches soundMarks levelling
  const quietPiece = validate({
    name: 'quiet-foley-cap',
    size: { w: 64, h: 64 },
    time: { duration: 1, hz: 10 },
    state: () => ({ cues: { beats: [], sounds: [], maxBoostDb: 4.5 } }),
    draw() {},
    sound(ctx) {
      const buf = ctx.createBuffer(2, ctx.length, ctx.sampleRate);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 2000; i < 4000; i++) d[i] = 0.04 * Math.exp(-(i - 2000) / 350) * Math.sin((2 * Math.PI * 180 * i) / ctx.sampleRate);
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    },
  });
  const solvedQuiet = solve(quietPiece, 1);
  assert.equal(soundMarks(solvedQuiet.state, 10).maxBoostDb, 4.5);
  class SimpleOfflineCtx {
    constructor(ch, len, sr) {
      this.numberOfChannels = ch; this.length = len; this.sampleRate = sr;
      this._src = null; this.destination = {};
    }
    createBuffer(ch, len, sr) {
      const arrs = Array.from({ length: ch }, () => new Float32Array(len));
      return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: (c) => arrs[c] };
    }
    createBufferSource() {
      const node = { buffer: null, connect: () => {}, start: () => { this._src = node.buffer; } };
      return node;
    }
    async startRendering() {
      return this._src || this.createBuffer(this.numberOfChannels, this.length, this.sampleRate);
    }
  }
  const renderedBuf = await renderSound(quietPiece, solvedQuiet, { OfflineAudioContext: SimpleOfflineCtx });
  assert.equal(renderedBuf.maxBoostDb, 4.5);
  const replayStyleRep = normalizeLoudness(renderedBuf, 'mp4a');
  assert.equal(replayStyleRep.gain, 4.5, 'normalizeLoudness(renderedBuf, codec) honors buffer.maxBoostDb automatically');

  // 5. Fail-closed refusals
  assert.throws(() => normalizeLoudness(planar(makeQuietFoley()), 'mp4a', { maxBoostDb: -1 }), /RangeError: film: maxBoostDb must be 0 or more, got -1/);
  assert.throws(() => normalizeLoudness(planar(makeQuietFoley()), 'mp4a', { maxBoostDb: NaN }), /RangeError: film: maxBoostDb must be 0 or more, got NaN/);
  assert.throws(() => normalizeLoudness(planar(makeQuietFoley()), 'mp4a', { maxBoostDb: '6' }), /RangeError: film: maxBoostDb must be 0 or more, got 6/);
});

test('core/film.js defaults to CPU export and lazy-loads core/webgpu-preview.js only when opt.gpu requests a WebGPU adapter', async () => {
  const filmPath = require.resolve('../core/film.js');
  const renderPath = require.resolve('../core/render.js');
  const previewPath = require.resolve('../core/webgpu-preview.js');
  const savedFilm = require.cache[filmPath];
  const savedRender = require.cache[renderPath];
  const savedPreview = require.cache[previewPath];
  const gpuPiece = validate({
    name: 'gpu-film',
    size: { w: 32, h: 16 },
    time: { duration: 0.25, hz: 8 },
    preview: {
      kind: 'webgpu-pixels',
      wgsl: 'fn artifexPixel(p: vec2f) -> vec3f { return vec3f(0.4, 0.5, 0.6); }',
      uniforms: () => [],
    },
    draw(g) { g.fillRect(0, 0, 32, 16); },
  });
  const solvedGpu = solve(gpuPiece, 2);

  try {
    delete require.cache[filmPath];
    delete require.cache[renderPath];
    delete require.cache[previewPath];
    const freshFilm = require(filmPath);
    assert.equal(previewPath in require.cache, false, 'requiring core/film.js does not eagerly load core/webgpu-preview.js');

    // Default export runs on CPU without loading core/webgpu-preview.js, even if env.webgpu is present.
    const envWithWebgpu = { ...env().env, webgpu: { requestAdapter: async () => { throw new Error('must not be called without opt.gpu'); } } };
    const cpuOut = await freshFilm.exportFilm(gpuPiece, solvedGpu, envWithWebgpu);
    assert.notEqual(cpuOut.report.rasterizer, 'webgpu-rgba16float');
    assert.equal(previewPath in require.cache, false, 'CPU-default exportFilm does not load core/webgpu-preview.js');

    // Invalid opt.gpu fails closed unless gpuFallback: 'cpu'.
    await assert.rejects(
      freshFilm.exportFilm(gpuPiece, solvedGpu, env().env, { gpu: {} }),
      /TypeError: film: opt\.gpu must be a createHeadlessGpu session or WebGPU navigator\.gpu/,
    );
    const fbOut = await freshFilm.exportFilm(gpuPiece, solvedGpu, env().env, { gpu: {}, gpuFallback: 'cpu' });
    assert.notEqual(fbOut.report.rasterizer, 'webgpu-rgba16float');
    assert.equal(previewPath in require.cache, false);

    // Explicit opt.gpu adapter lazily loads core/webgpu-preview.js and disposes the owned device.
    let destroyed = 0;
    const limits = { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxUniformBufferBindingSize: 65536 };
    const makeBuf = ({ size, usage }) => {
      const ab = new ArrayBuffer(size);
      if ((usage & 0x01) !== 0) new Uint8Array(ab).fill(128);
      return {
        size,
        mapAsync: async () => {},
        getMappedRange: (off = 0, len = size - off) => ab.slice(off, off + len),
        unmap() {},
        destroy() {},
      };
    };
    const fakeDevice = {
      limits,
      lost: new Promise(() => {}),
      addEventListener() {},
      destroy() { destroyed++; },
      pushErrorScope() {},
      popErrorScope: async () => null,
      createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
      createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
      createTexture: () => ({ createView: () => ({}), destroy() {} }),
      createBuffer: makeBuf,
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyBufferToBuffer() {},
        finish: () => ({}),
      }),
      queue: { writeBuffer() {}, submit() {} },
    };
    const fakeGpu = {
      requestAdapter: async () => ({ limits, info: { isFallbackAdapter: false }, requestDevice: async () => fakeDevice }),
    };
    const gpuOut = await freshFilm.exportFilm(gpuPiece, solvedGpu, env().env, { gpu: fakeGpu });
    assert.equal(previewPath in require.cache, true, 'opt.gpu adapter lazily loads core/webgpu-preview.js');
    assert.equal(gpuOut.report.rasterizer, 'webgpu-rgba16float');
    assert.equal(destroyed, 1, 'owned headless GPU session is disposed after export');
  } finally {
    if (savedFilm) require.cache[filmPath] = savedFilm; else delete require.cache[filmPath];
    if (savedRender) require.cache[renderPath] = savedRender; else delete require.cache[renderPath];
    if (savedPreview) require.cache[previewPath] = savedPreview; else delete require.cache[previewPath];
  }
});
