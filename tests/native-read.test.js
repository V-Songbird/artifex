'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { crc32, deflateSync } = require('node:zlib');
const { png, preparePng, wav } = require('../tools/lib/native-read.js');

function chunk(tag, data = Buffer.alloc(0)) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length);
  b.write(tag, 4);
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
  return b;
}

function image({ alpha = 255, hidden = 0, depth = 8, interlace = 0, extra = [], tail = [] } = {}) {
  const header = Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, depth, 6, 0, 0, interlace]);
  const rows = [
    0, hidden, 0, 0, 0, 1, 2, 3, 127, 1, 2, 3, 255,
    0, 0, 0, 0, 0, 1, 2, 3, 255, 255, 0, 0, alpha,
  ];
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...extra,
    chunk('IDAT', deflateSync(Buffer.from([...rows, ...tail]))), chunk('IEND')]);
}

test('visible bounds include translucent pixels, inks count only opaque ones', () => {
  const report = png(image(), { regions: [[0, 0, 1, 2], [1, 0, 1, 1]] });
  assert.deepEqual(report, {
    width: 3, height: 2, bounds: [1, 0, 2, 1], nontransparent: 4, opaque: 3,
    inks: [{ colour: '#010203', pixels: 2 }, { colour: '#ff0000', pixels: 1 }],
    regions: [
      { region: [0, 0, 1, 2], bounds: null, nontransparent: 0, opaque: 0, inks: [] },
      { region: [1, 0, 1, 1], bounds: [1, 0, 1, 0], nontransparent: 1, opaque: 0, inks: [] },
    ],
  });
});

test('one changed alpha at the last pixel is counted only in regions that include it', () => {
  const report = png(image(), { against: image({ alpha: 252 }), regions: [[1, 0, 1, 2], [2, 1, 1, 1]] });
  assert.deepEqual(report.difference, { pixels: 1, max: 3, bounds: [2, 1, 2, 1] });
  assert.deepEqual(report.regions[0].difference, { pixels: 0, max: 0, bounds: null });
  assert.deepEqual(report.regions[1].difference, report.difference);
  assert.deepEqual(png(image(), { against: image({ hidden: 4 }) }).difference, { pixels: 1, max: 4, bounds: [0, 0, 0, 0] });
});

test('prepared PNG comparisons own their reference and return fresh regions per frame', () => {
  const against = image({ alpha: 252 }), regions = [[2, 1, 1, 1]];
  const measure = preparePng({ against, regions, width: 3, height: 2 });
  against.fill(0);
  regions[0][0] = 0;
  regions.length = 0;
  const first = measure(image());
  assert.deepEqual(first.regions[0].difference, { pixels: 1, max: 3, bounds: [2, 1, 2, 1] });
  first.regions[0].region.fill(0);
  const second = measure(image({ alpha: 252 }));
  assert.deepEqual(second.regions[0].region, [2, 1, 1, 1]);
  assert.deepEqual(second.regions[0].difference, { pixels: 0, max: 0, bounds: null });
});

test('PNG preparation rejects invalid settings before a frame and checks unknown bounds on input', () => {
  assert.throws(() => preparePng({ against: Buffer.alloc(0) }), /reference PNG/);
  for (const regions of [null, Array(1), [Array(4)], [[NaN, 0, 1, 1]], [[-1, 0, 1, 1]],
    [[0, 0, 1, 0]], [[Number.MAX_SAFE_INTEGER, 0, 1, 1]]]) {
    assert.throws(() => preparePng({ regions }), /region/);
  }
  const regions = [[2, 1, 2, 1]];
  assert.throws(() => preparePng({ regions, against: image() }), /region/);
  assert.throws(() => preparePng({ regions, width: 3, height: 2 }), /region/);
  const measure = preparePng({ regions });
  assert.throws(() => measure(image()), /region/);
  for (const size of [{ width: 3 }, { width: NaN, height: 2 }, { width: 3, height: -1 }]) {
    assert.throws(() => preparePng(size), /dimensions/);
  }
  const size = { width: 2, height: 3 };
  assert.throws(() => preparePng({ ...size, against: image() }), /dimensions must match/);
  assert.throws(() => preparePng(size)(image()), /dimensions must match/);
});

test('PNG rejects ambiguous encodings, corrupt bytes and invalid rectangles', () => {
  const corrupt = image();
  corrupt[30] ^= 1;
  for (const [bytes, reason] of [
    [image({ interlace: 1 }), /interlaced/], [image({ depth: 16 }), /bit depth/],
    [image({ extra: [chunk('acTL')] }), /animated/], [image({ extra: [chunk('iCCP')] }), /profile/],
    [image({ tail: [0] }), /oversized/], [corrupt, /checksum/], [image().subarray(0, -1), /chunk/],
  ]) assert.throws(() => png(bytes), reason);
  for (const regions of [null, Array(1), [Array(4)], [[0.5, 0, 1, 1]], [[2, 0, 2, 1]], [[0, 0, 0, 1]]]) {
    assert.throws(() => png(image(), { regions }), /region/);
  }
});

function audio(values, channels = 2, rate = 8000) {
  const b = Buffer.alloc(54 + values.length * 2);
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28);
  b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write('JUNK', 36);
  b.writeUInt32LE(1, 40);
  b.write('data', 46);
  b.writeUInt32LE(values.length * 2, 50);
  values.forEach((v, i) => b.writeInt16LE(v, 54 + i * 2));
  return b;
}

test('one altered right sample has an absolute frame number and a full unsigned delta', () => {
  const against = audio([0, 0, 3, 32767, -3, 0]);
  const ranges = [[0, 1 / 8000], [0.5 / 8000, 3 / 8000]];
  const report = wav(audio([0, 0, 3, -32768, -3, 0]), { against, ranges });
  assert.deepEqual(report.ranges[0].difference, { samples: 0, max: 0, first: null });
  assert.deepEqual(report.ranges[1], {
    range: ranges[1],
    channels: [{ peak: 3, rms: 3, loopStep: 6 }, { peak: 32768, rms: Math.sqrt(32768 ** 2 / 2), loopStep: 32768 }],
    difference: { samples: 1, max: 65535, first: [1, 1] },
  });
});

test('mono defaults to the whole file and respects exact frame boundaries', () => {
  const bytes = audio([5, -5], 1);
  assert.deepEqual(wav(bytes), {
    frames: 2, channels: 1, sampleRate: 8000, seconds: 2 / 8000,
    ranges: [{ range: [0, 2 / 8000], channels: [{ peak: 5, rms: 5, loopStep: 10 }] }],
  });
  const samples = Array(102).fill(0);
  samples[100] = 20;
  const report = wav(audio(samples, 1, 44100), { ranges: [[100 / 44100, 101 / 44100]] });
  assert.equal(report.ranges[0].channels[0].rms, 20);
});

test('WAV rejects incomplete frames, wrong formats, mismatches and empty intervals', () => {
  const bytes = audio([1, 2]);
  const wrong = Buffer.from(bytes);
  wrong[20] = 3;
  assert.throws(() => wav(wrong), /PCM16/);
  assert.throws(() => wav(bytes.subarray(0, -1)), /RIFF/);
  assert.throws(() => wav(audio([1])), /complete frames/);
  for (const against of [audio([1], 1), audio([1, 2], 2, 48000), audio([1, 2, 3, 4])]) {
    assert.throws(() => wav(bytes, { against }), /must match/);
  }
  for (const ranges of [null, [], Array(1), [Array(2)], [[0, Infinity]], [[0, 1]], [[0.1 / 8000, 0.9 / 8000]]]) {
    assert.throws(() => wav(bytes, { ranges }), /range/);
  }
});
