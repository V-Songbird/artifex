'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { crc32, deflateSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { png, preparePng, compareFrames, wav } = require('../tools/lib/native-read.js');
const { png: writePng } = require('../tools/lib/native-write.js');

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

test('frames compare each step with draft zero and distinguish encoded and pixel digests', () => {
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const still = image(), pixels = png(still).rgba();
  const other = writePng(3, 2, { rgba: pixels });
  const small = writePng(1, 1, { rgba: Uint8Array.of(1, 2, 3, 4) });
  const changed = writePng(1, 1, { rgba: Uint8Array.of(0, 2, 3, 5) });
  const [base, second, third] = compareFrames([
    [still, small], [other, changed], [image({ hidden: 1, alpha: 250 }), small],
  ]);
  const zero = { pixels: 0, max: 0, bounds: null };
  assert.deepEqual(base[0], {
    width: 3, height: 2, sha256: digest(still), pixelSha256: digest(pixels), difference: zero,
  });
  assert.notEqual(second[0].sha256, base[0].sha256);
  assert.deepEqual(second[0], { ...base[0], sha256: digest(other) });
  assert.deepEqual(second[0].png(), other);
  assert.deepEqual(base[1].difference, zero);
  assert.deepEqual(second[1].difference, { pixels: 1, max: 1, bounds: [0, 0, 0, 0] });
  assert.deepEqual(third[0].difference, { pixels: 2, max: 5, bounds: [0, 0, 2, 1] });
  assert.deepEqual(third[1], base[1]);
});

test('duplicate frame records own their differences and expose only fresh exact copies', () => {
  const input = image({ alpha: 254 }), expected = Buffer.from(input);
  const [, [a], [b]] = compareFrames([[image()], [input], [Buffer.from(input)]]);
  input.fill(0);
  const bytes = a.png();
  assert.ok(Buffer.isBuffer(bytes));
  assert.equal(bytes.buffer.byteLength, expected.length);
  bytes.fill(0);
  const pixels = a.rgba();
  assert.equal(pixels.constructor, Uint8Array);
  pixels.fill(0);
  a.difference.bounds.fill(0);
  a.difference.max = 0;
  assert.deepEqual(b.difference, { pixels: 1, max: 1, bounds: [2, 1, 2, 1] });
  for (const frame of [a, b]) {
    assert.deepEqual(frame.png(), expected);
    assert.deepEqual(frame.rgba(), png(expected).rgba());
  }
});

test('frame comparison identifies gaps, mismatched dimensions and corrupt lookalikes', () => {
  const good = image(), corrupt = Buffer.from(good);
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws(() => compareFrames([]), /draft/);
  assert.throws(() => compareFrames([[]]), /draft 0 step 0/);
  assert.throws(() => compareFrames(Array(1)), /draft 0 step 0/);
  for (const row of [[good], [good, ,], [good, null], [good, good, good]]) {
    assert.throws(() => compareFrames([[good, good], row]), /draft 1 step [12]/);
  }
  const swapped = writePng(2, 3, { rgba: new Uint8Array(24) });
  for (const [bad, reason] of [[corrupt, /draft 2 step 1.*checksum/], [swapped, /draft 2 step 1.*dimensions/],
    [image({ extra: [chunk('acTL')] }), /draft 2 step 1.*animated/]]) {
    assert.throws(() => compareFrames([[good, good], [good, good], [good, bad]]), reason);
  }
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

function audio(values, channels = 2, rate = 8000, bits = 16) {
  const size = bits / 8, length = values.length * size;
  const b = Buffer.alloc(54 + length + (length & 1));
  b.write('RIFF');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * size, 28);
  b.writeUInt16LE(channels * size, 32);
  b.writeUInt16LE(bits, 34);
  b.write('JUNK', 36);
  b.writeUInt32LE(1, 40);
  b.write('data', 46);
  b.writeUInt32LE(length, 50);
  values.forEach((v, i) => b.writeIntLE(v, 54 + i * size, size));
  return b;
}

function extensible(classic) {
  const b = Buffer.concat([classic.subarray(0, 36), Buffer.from('16001800030000000100000000001000800000aa00389b71', 'hex'), classic.subarray(36)]);
  b.writeUInt32LE(b.length - 8, 4);
  b.writeUInt32LE(40, 16);
  b.writeUInt16LE(0xfffe, 20);
  b.writeUInt16LE(b.readUInt16LE(34), 38);
  b.writeUInt32LE(b.readUInt16LE(22) === 1 ? 4 : 3, 40);
  return b;
}

test('packed extensible PCM compares exactly with classic PCM in either direction', () => {
  for (const bits of [16, 24]) for (const channels of [1, 2]) {
    const min = -(2 ** (bits - 1)), max = -min - 1;
    const values = channels === 1 ? [min, max, 1] : [min, 0, 0, max, 1, -1];
    const classic = audio(values, channels, 48000, bits);
    const input = extensible(classic);
    const report = wav(input, { against: classic });
    assert.equal(report.bits, bits);
    assert.equal(report.frames, 3);
    assert.equal(report.sampleRate, 48000);
    assert.equal(report.channels, channels);
    assert.deepEqual(report.pcm().map(c => Array.from(c)), channels === 1 ? [values] : [[min, 0, 1], [0, max, -1]]);
    assert.deepEqual(report.ranges[0].difference, { samples: 0, max: 0, first: null });
    values[2 * channels - 1]--;
    const changed = audio(values, channels, 48000, bits);
    for (const [source, against] of [[input, changed], [changed, input]]) {
      assert.deepEqual(wav(source, { against }).ranges[0].difference, { samples: 1, max: 1, first: [1, channels - 1] });
    }
  }
});

test('extensible PCM rejects invalid format fields, layouts, subtypes and truncation', () => {
  const input = extensible(audio([1, -1], 2, 48000, 24));
  for (const [offset, value] of [[16, 38], [16, 42], [20, 1], [28, 1], [32, 8], [36, 20], [38, 20],
    [40, 0], [40, 4], [43, 1], [44, 3], [59, 0]]) {
    const invalid = Buffer.from(input);
    invalid[offset] = value;
    assert.throws(() => wav(invalid), /input WAV: (duplicate|expected mono|inconsistent|unsupported)/);
  }
  const mono = extensible(audio([1], 1, 48000, 24));
  for (const length of [59, mono.length - 1]) {
    const short = Buffer.from(mono.subarray(0, length));
    short.writeUInt32LE(length - 8, 4);
    assert.throws(() => wav(short), /incomplete chunk or missing padding/);
  }
  mono[40] = 3;
  assert.throws(() => wav(input, { against: mono }), /reference WAV: unsupported extensible/);
});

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

test('PCM16 returns fresh integer channels for the whole recording', () => {
  const report = wav(audio([-32768, 32767, -1, 1]), { ranges: [[0, 1 / 8000]] });
  const channels = report.pcm();
  channels[0].fill(0);
  channels.pop();
  assert.deepEqual(report.pcm(), [new Int16Array([-32768, -1]), new Int16Array([32767, 1])]);
  assert.ok(!Object.keys(report).includes('pcm'));
});

test('PCM24 retains both signed extremes and a single low bit in stereo ranges', () => {
  const min = -8388608, max = 8388607;
  const input = audio([5, 6, 1, min, -1, max], 2, 8000, 24);
  const against = audio([0, 0, 0, max, -1, max], 2, 8000, 24);
  const range = [1 / 8000, 3 / 8000];
  const report = wav(input, { against, ranges: [range] });
  assert.deepEqual(report.ranges[0], {
    range,
    channels: [{ peak: 1, rms: 1, loopStep: 2 },
      { peak: -min, rms: Math.sqrt((min ** 2 + max ** 2) / 2), loopStep: 16777215 }],
    difference: { samples: 2, max: 16777215, first: [1, 0] },
  });
  assert.deepEqual(report.pcm(), [new Int32Array([5, 1, -1]), new Int32Array([6, min, max])]);
  const expected = [new Float64Array([5, 1, -1]), new Float64Array([6, min, max])];
  const channels = report.samples();
  channels[0].fill(0);
  channels.pop();
  assert.deepEqual(report.samples().map(channel => channel.map(v => v * 8388608)), expected);
  assert.throws(() => wav(input, { against: audio([0, 0, 0, 0, 0, 0]) }), /bit depth/);
});

test('PCM24 mono counts only complete samples and requires odd chunk padding', () => {
  const input = audio([-1, 0, 1], 1, 8000, 24);
  assert.equal(wav(input).frames, 3);
  const short = input.subarray(0, -1);
  short.writeUInt32LE(short.length - 8, 4);
  assert.throws(() => wav(short), /padding/);
  assert.throws(() => wav(audio([1], 2, 8000, 24)), /complete frames/);
  for (const offset of [28, 32]) {
    const invalid = audio([1], 1, 8000, 24);
    invalid[offset]++;
    assert.throws(() => wav(invalid), /rate or frame size/);
  }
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

test('png inflates image data in a single zlib pass and decodes indexed and low-bit PNGs', (t) => {
  const zlib = require('node:zlib');
  const spy = t.mock.method(zlib, 'inflateSync');
  const sample = image();
  const report = png(sample);
  assert.equal(report.width, 3);
  assert.equal(spy.mock.callCount(), 1, 'single zlib inflate pass per png() read');

  // 2-bit indexed PNG (colour type 3, depth 2) with Sub/Up/Paeth filters and tRNS.
  const plte = Buffer.from([10, 20, 30, 200, 100, 50, 0, 0, 0, 255, 255, 255]);
  const trns = Buffer.from([255, 128]);
  const row0 = [0, 0b00_01_10_11]; // indices 0, 1, 2, 3
  const row1 = [1, 0b01_00_00_00]; // filter=1 (Sub): byte = 0x40 + 0x1b = 0x5b -> indices 1, 1, 2, 3
  const indexed = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from([0, 0, 0, 4, 0, 0, 0, 2, 2, 3, 0, 0, 0])),
    chunk('PLTE', plte),
    chunk('tRNS', trns),
    chunk('IDAT', deflateSync(Buffer.from([...row0, ...row1]))),
    chunk('IEND'),
  ]);
  spy.mock.resetCalls();
  const out = png(indexed);
  assert.equal(spy.mock.callCount(), 1);
  assert.deepEqual([...out.rgba().subarray(0, 8)], [10, 20, 30, 255, 200, 100, 50, 128]);
  assert.deepEqual([...out.rgba().subarray(16, 20)], [200, 100, 50, 128]);
});
