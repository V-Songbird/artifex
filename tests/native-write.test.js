'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { png, wav, view } = require('artifex-engine');

function decode(t, name, bytes) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(tmpdir()), 'artifex-write-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  return view(file);
}

test('PNG keeps RGB, straight alpha and invisible colour across rows', async t => {
  const rgb = Buffer.from([99, 0, 1, 2, 255, 254, 253, 99]).subarray(1, 7);
  const bytes = png(1, 2, { rgb });
  assert.equal(bytes[25], 2);
  rgb.fill(0);
  assert.deepEqual([...(await decode(t, 'rgb.png', bytes)).rgba()], [0, 1, 2, 255, 255, 254, 253, 255]);
  const rgba = Uint8ClampedArray.of(23, 255, 1, 0, 44, 2, 199, 64, 100, 10, 255, 1, 0, 255, 0, 255);
  const image = await decode(t, 'rgba.png', png(2, 2, { rgba }));
  assert.deepEqual([...image.rgba()], [...rgba]);
});

test('PNG keeps foreign byte views and gives each image its own storage', async t => {
  const { runInNewContext } = require('node:vm');
  const rgb = runInNewContext('Uint8Array.of(0, 4, 5, 6, 0).subarray(1, 4)');
  const rgba = runInNewContext('Uint8ClampedArray.of(0, 7, 8, 9, 0, 0).subarray(1, 5)');
  Object.defineProperty(rgb, 'length', { value: 1 });
  const first = png(1, 1, { rgb });
  const second = png(1, 1, { rgba });
  assert.notEqual(first.buffer, second.buffer);
  for (const bytes of [first, second]) assert.equal(bytes.buffer.byteLength, bytes.length);
  assert.deepEqual([...(await decode(t, 'rgb.png', first)).rgba()], [4, 5, 6, 255]);
  assert.deepEqual([...(await decode(t, 'rgba.png', second)).rgba()], [7, 8, 9, 0]);
});

test('PNG refuses lookalikes and incorrectly sized views despite a matching length property', () => {
  for (const rgb of [Object.create(Uint8Array.prototype), new Uint8Array(2), new Uint8ClampedArray(4)]) {
    Object.defineProperty(rgb, 'length', { value: 3 });
    assert.throws(() => png(1, 1, { rgb }), /png: supply exactly 3 bytes/);
  }
});

test('WAV interleaves signed PCM16 and preserves the low bit of PCM24 with odd padding', async t => {
  const left = Float32Array.of(-1, 0.5);
  const stereo = wav(48000, [left, [1, -0.5]]);
  left.fill(0);
  assert.equal(stereo.subarray(44).toString('hex'), '0080ff7f004000c0');
  const audio = await decode(t, 'stereo.wav', stereo);
  assert.equal(audio.sampleRate, 48000);
  assert.deepEqual(audio.samples(), [Float64Array.of(-1, 0.5), Float64Array.of(32767 / 32768, -0.5)]);
  const mono = Float64Array.of(-1, 1 / 8388608, 8388607 / 8388608);
  const bytes = wav(44100, [mono], { bits: 24 });
  assert.equal(bytes.readUInt32LE(4), 46);
  assert.equal(bytes.readUInt32LE(40), 9);
  assert.equal(bytes.subarray(44).toString('hex'), '000080010000ffff7f00');
  const decoded = await decode(t, 'mono.wav', bytes);
  assert.equal(decoded.bits, 24);
  assert.deepEqual(decoded.samples(), [mono]);
});

test('peak scales both channels together, including extreme finite input and silence', () => {
  let reads = 0;
  const varying = [0];
  Object.defineProperty(varying, 0, { get: () => ++reads === 1 ? 0.25 : 3 });
  assert.equal(wav(8000, [varying]).readInt16LE(44), 8192);
  assert.equal(reads, 1);
  const max = Number.MAX_VALUE;
  const bytes = wav(8000, [[-max], [max / 2]], { peak: 0.5 });
  assert.equal(bytes.subarray(44).toString('hex'), '01c00020');
  assert.equal(wav(1, [[Number.MIN_VALUE]], { peak: 1 }).readInt16LE(44), 32767);
  assert.equal(wav(1, [[0]], { peak: 1 }).readInt16LE(44), 0);
  assert.equal(wav(1, [[2]], { peak: 0 }).readInt16LE(44), 0);
});

test('WAV keeps validated left samples when the right channel changes their storage', () => {
  for (const Type of [Float32Array, Float64Array]) {
    for (const options of [{}, { bits: 24, peak: 0.5 }]) {
      const left = Type.of(99, 0.125, 1 / 8388608).subarray(1);
      const right = [-0.5, 0];
      let reads = 0;
      Object.defineProperty(right, 1, { get() {
        reads++;
        left.fill(NaN);
        return 0.125;
      } });
      const bytes = wav(8000, [left, right], options);
      assert.equal(reads, 1);
      assert.equal(bytes.subarray(44).toString('hex'), options.bits === 24
        ? '0000100100c0010000000010' : '001000c000000010');
    }
  }
});

test('WAV uses actual float storage across realms and refuses disguised channels', () => {
  const channels = require('node:vm').runInNewContext('[Float32Array.of(0, 0.5), Float64Array.of(-1, 0)]');
  for (const channel of channels) Object.defineProperty(channel, 'length', { value: 1 });
  assert.equal(wav(8000, channels).subarray(44).toString('hex'), '0000008000400000');
  assert.throws(() => wav(8000, [channels[0], [0]]), /equal length/);
  const fake = Object.create(Float32Array.prototype, { length: { value: 1 }, 0: { value: 0 } });
  const hideLast = { get: (array, key) => key === 'length' ? 1 : array[key] };
  assert.throws(() => wav(8000, [fake]), /wav: /);
  assert.throws(() => wav(8000, [new Proxy([0, 1], hideLast)]), /wav: /);
  assert.throws(() => wav(8000, new Proxy([[0], [1]], hideLast)), /wav: /);
});

test('WAV rejects size changes to current, earlier and later channels during capture', () => {
  for (const [reader, target] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    for (const change of [channel => channel.push(0), channel => { channel.length = 0; }]) {
      const channels = [[0], [0]];
      Object.defineProperty(channels[reader], 0, { configurable: true, get() {
        change(channels[target]);
        return 0;
      } });
      assert.throws(() => wav(8000, channels), /length/);
    }
  }
});

test('WAV checks host limits on padded files and snapshots before reading samples', () => {
  const source = fs.readFileSync(require.resolve('../tools/lib/native-write.js'), 'utf8');
  const mod = { exports: {} };
  require('node:vm').runInNewContext(source, {
    module: mod, Buffer,
    require: name => name === 'node:buffer' ? { constants: { MAX_LENGTH: 63 } } : require(name),
  });
  for (const length of [7, 8]) {
    const channel = new Array(length);
    Object.defineProperty(channel, 0, { get() { assert.fail('read before size check'); } });
    assert.throws(() => mod.exports.wav(1, [channel], Object.assign(Object.create(null), { bits: length === 7 ? 24 : 16 })), /host/);
  }
});

test('WAV refuses a channel shortened or detached before its samples are captured', () => {
  for (const right of [[0, 0], new Float64Array(2)]) {
    const left = [0, 0];
    Object.defineProperty(left, 1, { get() {
      if (Array.isArray(right)) right.pop();
      else right.buffer.transfer();
      return 0;
    } });
    assert.throws(() => wav(8000, [left, right], { peak: 1 }), /finite/);
  }
});

test('refuse ambiguous pixels, incomplete channels, overflow and invalid levels', () => {
  const rgb = new Uint8Array(3);
  for (const pixels of [{}, { rgb, rgba: undefined }, { rgb: [1, 2, 3] }, { rgba: rgb }, { rgb: new Uint16Array(3) }, { rgb, out: 'x' }]) {
    assert.throws(() => png(1, 1, pixels), /png:/);
  }
  for (const width of [0, -1, 1.5, 50000001]) assert.throws(() => png(width, 1, { rgb }), /dimensions/);
  for (const channels of [[], [[]], [[0], [0, 1]], [[1], [1], [1]], [new Int16Array(1)], [[,]], [['0']], [[-1.01]], [[1.01]]]) {
    assert.throws(() => wav(1, channels), /wav: /);
  }
  for (const options of [{ bits: 8 }, { peak: -1 }, { peak: 1.1 }, { peak: undefined }, { peak: NaN }, { gain: 1 }]) {
    assert.throws(() => wav(1, [[0]], options), /wav: /);
  }
  for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => wav(1, [[value]], { peak: 0 }), /finite/);
  for (const rate of [0, 1.5, 2 ** 31]) assert.throws(() => wav(rate, [[0]]), /rate/);
  assert.throws(() => wav(1, [new Array(2 ** 31)]), /RIFF/);
});
