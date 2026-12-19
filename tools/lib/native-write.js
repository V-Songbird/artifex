'use strict';

const { crc32, deflateSync } = require('node:zlib');
const { constants: { MAX_LENGTH } } = require('node:buffer');
const { isFloat32Array, isFloat64Array, isProxy, isUint8Array, isUint8ClampedArray } = require('node:util/types');

const typedLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'length').get;

function keys(value, allowed, label) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(key => !allowed.includes(key))) {
    throw new TypeError(label + ': use an object with only ' + allowed.join(' or '));
  }
}

function chunk(tag, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  header.write(tag, 4);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(data, crc32(header.subarray(4))));
  return [header, data, checksum];
}

function png(width, height, pixels) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 50000000) {
    throw new RangeError('png: use positive integer dimensions up to 50 million pixels');
  }
  keys(pixels, ['rgb', 'rgba'], 'png');
  const alpha = Object.hasOwn(pixels, 'rgba');
  if (alpha === Object.hasOwn(pixels, 'rgb')) throw new TypeError('png: supply exactly one of rgb or rgba');
  const bytes = alpha ? pixels.rgba : pixels.rgb;
  const channels = alpha ? 4 : 3;
  const stride = width * channels;
  if (!(isUint8Array(bytes) || isUint8ClampedArray(bytes)) || typedLength.call(bytes) !== stride * height) {
    throw new TypeError('png: supply exactly ' + stride * height + ' bytes in a Uint8Array or Uint8ClampedArray');
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = alpha ? 6 : 2;
  const rows = Buffer.allocUnsafe((stride + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    rows[offset++] = 3; // Average of the corresponding bytes to the left and above.
    for (let x = 0, i = y * stride; x < stride; x++, i++) {
      const left = x < channels ? 0 : bytes[i - channels];
      const above = y ? bytes[i - stride] : 0;
      rows[offset++] = bytes[i] - ((left + above) >> 1);
    }
  }
  const parts = [
    Buffer.from('89504e470d0a1a0a', 'hex'), ...chunk('IHDR', header),
    ...chunk('IDAT', deflateSync(rows, { level: 2 })), ...chunk('IEND', Buffer.alloc(0)),
  ];
  // Buffer.concat can put small images in a shared pool.
  const out = Buffer.allocUnsafeSlow(parts.reduce((size, part) => size + part.length, 0));
  offset = 0;
  for (const part of parts) offset += part.copy(out, offset);
  return out;
}

function channelLength(channel) {
  if (isFloat32Array(channel) || isFloat64Array(channel)) return typedLength.call(channel);
  if (!isProxy(channel) && Array.isArray(channel)) return channel.length;
  throw new TypeError('wav: supply numeric arrays, Float32Array or Float64Array channels');
}

function wav(sampleRate, channels, options = {}) {
  keys(options, ['bits', 'peak'], 'wav');
  const bits = Object.hasOwn(options, 'bits') ? options.bits : 16;
  const normalize = Object.hasOwn(options, 'peak');
  const peak = options.peak;
  if (bits !== 16 && bits !== 24) throw new RangeError('wav: use 16 or 24 bits');
  if (normalize && (!Number.isFinite(peak) || peak < 0 || peak > 1)) throw new RangeError('wav: use a peak from 0 to 1');
  if (isProxy(channels) || !Array.isArray(channels) || ![1, 2].includes(channels.length)) {
    throw new TypeError('wav: supply one or two channels');
  }
  const sources = channels.length === 1 ? [channels[0]] : [channels[0], channels[1]];
  const frames = channelLength(sources[0]);
  if (!frames || sources.some(channel => channelLength(channel) !== frames)) {
    throw new TypeError('wav: supply nonempty numeric channels of equal length');
  }
  const bytes = bits / 8;
  const stride = sources.length * bytes;
  const size = frames * stride;
  const riffSize = 36 + size + (size & 1);
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || stride * sampleRate > 0xffffffff || riffSize > 0xffffffff) {
    throw new RangeError('wav: use a positive integer sample rate and a byte rate and file size that fit classic RIFF');
  }

  const types = sources.map(channel => isFloat32Array(channel) ? Float32Array : Float64Array);
  if (8 + riffSize > MAX_LENGTH || types.some(Type => frames * Type.BYTES_PER_ELEMENT > MAX_LENGTH)) {
    throw new RangeError('wav: file or channel exceeds the host buffer size limit');
  }

  function checkLengths() {
    if (channels.length !== sources.length || sources.some(channel => channelLength(channel) !== frames)) {
      throw new TypeError('wav: supply finite samples and keep channel lengths unchanged during capture');
    }
  }

  let maximum = 0;
  const captured = sources.map((channel, c) => {
    checkLengths();
    // A later sample getter can change even an unshared typed channel.
    const samples = new types[c](frames);
    for (let i = 0; i < frames; i++) {
      const value = channel[i];
      if (!Number.isFinite(value)) throw new TypeError('wav: supply finite samples');
      samples[i] = value;
      maximum = Math.max(maximum, Math.abs(value));
    }
    return samples;
  });
  checkLengths();
  if (!normalize && maximum > 1) throw new RangeError('wav: keep samples in [-1, 1] or specify peak');

  const out = Buffer.alloc(8 + riffSize);
  out.write('RIFF');
  out.writeUInt32LE(riffSize, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(captured.length, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * stride, 28);
  out.writeUInt16LE(stride, 32);
  out.writeUInt16LE(bits, 34);
  out.write('data', 36);
  out.writeUInt32LE(size, 40);
  const scale = 2 ** (bits - 1);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (const channel of captured) {
      const value = channel[i];
      const sample = normalize ? (maximum ? value / maximum * peak * (scale - 1) : 0) : value * scale;
      out.writeIntLE(Math.max(-scale, Math.min(scale - 1, Math.round(sample))), offset, bytes);
      offset += bytes;
    }
  }
  return out;
}

module.exports = { png, wav };
