'use strict';

const { crc32, inflateSync } = require('node:zlib');
const { decodePng } = require('../measure-reference.js');
const MAX_PIXELS = 50000000;

function fail(message) { throw new Error('view: ' + message); }

// decodePng expands samples to RGBA8. Check the container first so it never
// discards low bits, extra frames, colour transforms or excess scanlines.
function readPng(b, name) {
  const bad = (why) => fail(name + ' PNG: ' + why);
  if (!Buffer.isBuffer(b) || b.length < 33 || b.toString('hex', 0, 8) !== '89504e470d0a1a0a') bad('expected PNG bytes');
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), depth = b[24], type = b[25];
  const seen = new Set(), parts = [];
  let previous, colours = 0;
  for (let at = 8; at < b.length;) {
    if (at + 12 > b.length) bad('incomplete chunk');
    const size = b.readUInt32BE(at), end = at + 8 + size;
    const tag = b.toString('latin1', at + 4, at + 8);
    if (end + 4 > b.length || !/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(tag)) bad('invalid chunk');
    if (crc32(b.subarray(at + 4, end)) !== b.readUInt32BE(end)) bad(tag + ' checksum mismatch');
    const data = b.subarray(at + 8, end);
    if (at === 8 && tag !== 'IHDR') bad('missing header');
    if (['acTL', 'fcTL', 'fdAT'].includes(tag)) bad('animated PNG is unsupported');
    if (['iCCP', 'cICP'].includes(tag)) bad('convert the colour profile to plain sRGB first');
    if (['IHDR', 'PLTE', 'tRNS', 'sRGB', 'gAMA', 'cHRM'].includes(tag) &&
        (seen.has(tag) || parts.length)) bad('duplicate or misplaced ' + tag);
    if (tag === 'IHDR') {
      if (size !== 13 || !w || !h || w * h > MAX_PIXELS || data[10] || data[11]) bad('invalid or oversized header');
      if (data[12]) bad('interlaced PNG is unsupported');
      if (![0, 2, 3, 4, 6].includes(type) || !(depth === 8 || ([0, 3].includes(type) && [1, 2, 4].includes(depth)))) {
        bad('unsupported colour type or bit depth, save as 8-bit RGBA');
      }
    } else if (tag === 'PLTE') {
      colours = size / 3;
      if (!size || size % 3 || colours > 2 ** depth || [0, 4].includes(type) || seen.has('tRNS')) bad('invalid palette');
    } else if (tag === 'tRNS') {
      if (type === 3 ? !size || size > colours : size !== ({ 0: 2, 2: 6 })[type]) bad('invalid transparency');
      if (type !== 3) for (let i = 0; i < size; i += 2) if (data.readUInt16BE(i) >= 2 ** depth) bad('invalid transparency key');
    } else if (tag === 'IDAT') {
      if (parts.length && previous !== tag) bad('interrupted image data');
      parts.push(data);
    } else if (tag === 'IEND') {
      if (size || end + 4 !== b.length) bad('invalid end of image');
    } else if (/^[A-Z]/.test(tag)) bad('unknown critical chunk ' + tag);
    if (['sRGB', 'gAMA', 'cHRM'].includes(tag) && (colours ||
        (tag === 'sRGB' && (size !== 1 || data[0] > 3)) ||
        (tag === 'gAMA' && (size !== 4 || data.readUInt32BE() !== 45455)) ||
        (tag === 'cHRM' && (size !== 32 || [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000].some((v, i) => data.readUInt32BE(i * 4) !== v))))) {
      bad('expected plain sRGB colour information');
    }
    previous = tag;
    seen.add(tag);
    at = end + 4;
  }
  if (!parts.length || previous !== 'IEND') bad('missing image data or end');
  const channels = [1, 0, 3, 1, 2, 0, 4][type];
  const expected = h * (1 + Math.ceil(w * depth * channels / 8));
  const compressed = Buffer.concat(parts);
  let raw;
  try { raw = inflateSync(compressed, { maxOutputLength: expected, info: true }); }
  catch { bad('invalid or oversized image data'); }
  if (raw.buffer.length !== expected || raw.engine.bytesWritten !== compressed.length) bad('image data length mismatch');
  try { return decodePng(b, name); }
  catch (e) { fail(e.message.replace(/^measure: /, '')); }
}

function extend(bounds, x, y) {
  if (!bounds) return [x, y, x, y];
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x);
  bounds[3] = Math.max(bounds[3], y);
  return bounds;
}

function preparePng({ against, regions, width, height } = {}) {
  if ((width !== undefined || height !== undefined) &&
      (![width, height].every(Number.isSafeInteger) || width <= 0 || height <= 0 || width * height > MAX_PIXELS)) {
    fail('invalid or oversized PNG dimensions');
  }
  const ref = against === undefined ? null : readPng(against, 'reference');
  function checkSize({ w, h }) {
    if (width !== undefined && (w !== width || h !== height)) fail('PNG dimensions must match');
  }
  if (ref) {
    checkSize(ref);
    width = ref.w;
    height = ref.h;
  }
  function checkBounds([x, y, w, h], maxWidth, maxHeight) {
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > maxWidth || y + h > maxHeight) fail('each region must cover pixels inside the PNG');
  }
  if (regions !== undefined) {
    if (!Array.isArray(regions)) fail('regions must be an array');
    regions = Array.from(regions, region => {
      const copy = Array.isArray(region) ? Array.from(region) : [];
      if (copy.length !== 4 || !copy.every(Number.isSafeInteger)) fail('each region needs [x, y, width, height] in whole pixels');
      checkBounds(copy, width ?? MAX_PIXELS, height ?? MAX_PIXELS);
      return copy;
    });
  }
  return bytes => {
    const input = readPng(bytes, 'input');
    checkSize(input);
    if (width === undefined && regions) for (const region of regions) checkBounds(region, input.w, input.h);
    return measurePng(input, ref, regions);
  };
}

function png(bytes, options = {}) {
  return preparePng(options)(bytes);
}

function measurePng({ w: width, h: height, rgba }, ref, regions) {
  // Page the RGB histogram to bound storage even for millions of distinct inks.
  const pages = new Map();
  function measure([left, top, w, h]) {
    let bounds = null, nontransparent = 0, opaque = 0;
    const difference = { pixels: 0, max: 0, bounds: null };
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) {
      const i = 4 * (y * width + x);
      if (rgba[i + 3]) {
        nontransparent++;
        bounds = extend(bounds, x, y);
      }
      if (rgba[i + 3] === 255) {
        opaque++;
        const rgb = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
        const page = rgb >> 12;
        if (!pages.has(page)) pages.set(page, new Uint32Array(4096));
        pages.get(page)[rgb & 4095]++;
      }
      if (ref) {
        let delta = 0;
        for (let c = i; c < i + 4; c++) delta = Math.max(delta, Math.abs(rgba[c] - ref.rgba[c]));
        if (delta) {
          difference.pixels++;
          difference.max = Math.max(difference.max, delta);
          difference.bounds = extend(difference.bounds, x, y);
        }
      }
    }
    const inks = [];
    for (const page of [...pages.keys()].sort((a, b) => a - b)) {
      const counts = pages.get(page);
      for (let i = 0; i < counts.length; i++) {
        const pixels = counts[i];
        if (!pixels || (inks.length === 8 && pixels <= inks[7].pixels)) continue;
        inks.push({ colour: '#' + (page * 4096 + i).toString(16).padStart(6, '0'), pixels });
        inks.sort((a, b) => b.pixels - a.pixels);
        if (inks.length > 8) inks.pop();
      }
    }
    pages.clear();
    const result = { bounds, nontransparent, opaque, inks };
    if (ref) result.difference = difference;
    return result;
  }
  const result = { width, height, ...measure([0, 0, width, height]) };
  if (regions) result.regions = regions.map(region => ({ region: [...region], ...measure(region) }));
  return result;
}

function readWav(b, name) {
  const bad = (why) => fail(name + ' WAV: ' + why);
  if (!Buffer.isBuffer(b) || b.length < 12 || b.toString('latin1', 0, 4) !== 'RIFF' ||
      b.toString('latin1', 8, 12) !== 'WAVE' || b.readUInt32LE(4) !== b.length - 8) bad('expected a complete RIFF WAVE file');
  let channels, sampleRate, data;
  for (let at = 12; at < b.length;) {
    if (at + 8 > b.length) bad('incomplete chunk header');
    const tag = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4);
    const chunk = b.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size & 1);
    if (at > b.length) bad('incomplete chunk or missing padding');
    if (tag === 'fmt ') {
      if (channels || !(size === 16 || (size === 18 && chunk.readUInt16LE(16) === 0))) bad('duplicate or unsupported format chunk');
      channels = chunk.readUInt16LE(2);
      sampleRate = chunk.readUInt32LE(4);
      if (chunk.readUInt16LE() !== 1 || ![1, 2].includes(channels) || chunk.readUInt16LE(14) !== 16) bad('expected mono or stereo PCM16');
      if (!sampleRate || chunk.readUInt16LE(12) !== channels * 2 || chunk.readUInt32LE(8) !== sampleRate * channels * 2) bad('inconsistent rate or frame size');
    } else if (tag === 'data') {
      if (data || !channels || !size || size % (channels * 2)) bad('expected one data chunk with complete frames after the format');
      data = chunk;
    } else if (tag === 'LIST' && chunk.toString('latin1', 0, 4) === 'wavl') bad('multiple audio segments are unsupported');
  }
  if (!data) bad('missing sample data');
  return { frames: data.length / (channels * 2), channels, sampleRate, data };
}

function wav(bytes, { against, ranges } = {}) {
  const { frames, channels, sampleRate, data } = readWav(bytes, 'input');
  const ref = against === undefined ? null : readWav(against, 'reference');
  if (ref && (ref.frames !== frames || ref.channels !== channels || ref.sampleRate !== sampleRate)) fail('WAV frames, channels and sample rate must match');
  const seconds = frames / sampleRate;
  if (ranges === undefined) ranges = [[0, seconds]];
  if (!Array.isArray(ranges) || !ranges.length) fail('ranges must be a nonempty array');
  // First frame whose timestamp is >= t, including exact frame/rate boundaries.
  const boundary = t => {
    const frame = Math.floor(t * sampleRate);
    return frame / sampleRate < t ? frame + 1 : frame;
  };
  const results = Array.from(ranges, range => {
    if (!Array.isArray(range) || range.length !== 2 || !Array.from(range).every(Number.isFinite) ||
        range[0] < 0 || range[1] > seconds || range[0] >= range[1]) fail('each range needs increasing [start, end] seconds within the WAV');
    const start = boundary(range[0]), end = boundary(range[1]);
    if (start >= end) fail('each range must contain at least one sample frame');
    const difference = { samples: 0, max: 0, first: null };
    const levels = Array.from({ length: channels }, () => ({ peak: 0, rms: 0, loopStep: 0 }));
    for (let frame = start; frame < end; frame++) for (let c = 0; c < channels; c++) {
      const offset = (frame * channels + c) * 2;
      const value = data.readInt16LE(offset), level = levels[c];
      level.peak = Math.max(level.peak, Math.abs(value));
      level.rms += value * value;
      if (ref) {
        const delta = Math.abs(value - ref.data.readInt16LE(offset));
        if (delta) {
          difference.samples++;
          difference.max = Math.max(difference.max, delta);
          difference.first ??= [frame, c];
        }
      }
    }
    levels.forEach((level, c) => {
      level.rms = Math.sqrt(level.rms / (end - start));
      level.loopStep = Math.abs(data.readInt16LE((start * channels + c) * 2) - data.readInt16LE(((end - 1) * channels + c) * 2));
    });
    const result = { range, channels: levels };
    if (ref) result.difference = difference;
    return result;
  });
  return { frames, sampleRate, seconds, channels, ranges: results };
}

module.exports = { png, preparePng, wav };
