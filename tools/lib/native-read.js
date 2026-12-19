'use strict';

const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const MAX_PIXELS = 50000000;

function fail(message) { throw new Error('view: ' + message); }

// Check the container and expand samples to RGBA8 in a single inflate pass
// so low bits, extra frames, colour transforms or excess scanlines are never discarded.
function readPng(b, name) {
  const bad = (why) => fail(name + ' PNG: ' + why);
  if (!Buffer.isBuffer(b) || b.length < 33 || b.toString('hex', 0, 8) !== '89504e470d0a1a0a') bad('expected PNG bytes');
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), depth = b[24], type = b[25];
  const seen = new Set(), parts = [];
  let previous, colours = 0, plte = null, trns = null;
  for (let at = 8; at < b.length;) {
    if (at + 12 > b.length) bad('incomplete chunk');
    const size = b.readUInt32BE(at), end = at + 8 + size;
    const tag = b.toString('latin1', at + 4, at + 8);
    if (end + 4 > b.length || !/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(tag)) bad('invalid chunk');
    if (zlib.crc32(b.subarray(at + 4, end)) !== b.readUInt32BE(end)) bad(tag + ' checksum mismatch');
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
      plte = data;
    } else if (tag === 'tRNS') {
      if (type === 3 ? !size || size > colours : size !== ({ 0: 2, 2: 6 })[type]) bad('invalid transparency');
      if (type !== 3) for (let i = 0; i < size; i += 2) if (data.readUInt16BE(i) >= 2 ** depth) bad('invalid transparency key');
      trns = data;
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
  if (type === 3 && !plte) bad('missing palette');
  const channels = [1, 0, 3, 1, 2, 0, 4][type];
  const stride = Math.ceil(w * channels * depth / 8);
  const expected = h * (1 + stride);
  const compressed = Buffer.concat(parts);
  let inflated;
  try { inflated = zlib.inflateSync(compressed, { maxOutputLength: expected, info: true }); }
  catch { bad('invalid or oversized image data'); }
  if (inflated.buffer.length !== expected || inflated.engine.bytesWritten !== compressed.length) bad('image data length mismatch');
  const raw = inflated.buffer;
  const bpp = Math.max(1, (channels * depth) >> 3);
  const data = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) bad(`row ${y} has invalid filter ${filter}`);
    const src = y * (stride + 1) + 1, row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? data[row + i - bpp] : 0;
      const u = y ? data[row - stride + i] : 0;
      let v = raw[src + i];
      if (filter === 1) v += a;
      else if (filter === 2) v += u;
      else if (filter === 3) v += (a + u) >> 1;
      else if (filter === 4) {
        const c = i >= bpp && y ? data[row - stride + i - bpp] : 0;
        const pa = Math.abs(u - c), pb = Math.abs(a - c), pc = Math.abs(a + u - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c;
      }
      data[row + i] = v;
    }
  }
  const sample = depth === 8 ? (row, i) => data[row + i]
    : (row, i) => (data[row + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1);
  const to8 = depth === 8 ? (v) => v : (v) => Math.round(v * 255 / ((1 << depth) - 1));
  const key = trns && type === 0 ? [trns.readUInt16BE(0)]
    : trns && type === 2 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0, o = 0; y < h; y++) {
    const row = y * stride;
    for (let x = 0; x < w; x++, o += 4) {
      const s = x * channels;
      if (type === 3) {
        const i = sample(row, s);
        if (i >= colours) bad(`pixel ${x}, ${y} uses palette index ${i} outside ${colours}`);
        rgba[o] = plte[3 * i]; rgba[o + 1] = plte[3 * i + 1]; rgba[o + 2] = plte[3 * i + 2];
        rgba[o + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (type === 0 || type === 4) {
        const g = sample(row, s);
        rgba[o] = rgba[o + 1] = rgba[o + 2] = to8(g);
        rgba[o + 3] = type === 4 ? to8(sample(row, s + 1)) : key && g === key[0] ? 0 : 255;
      } else {
        const r = sample(row, s), g = sample(row, s + 1), bl = sample(row, s + 2);
        rgba[o] = to8(r); rgba[o + 1] = to8(g); rgba[o + 2] = to8(bl);
        rgba[o + 3] = type === 6 ? to8(sample(row, s + 3)) : key && r === key[0] && g === key[1] && bl === key[2] ? 0 : 255;
      }
    }
  }
  return { w, h, rgba };
}

function extend(bounds, x, y) {
  if (!bounds) return [x, y, x, y];
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x);
  bounds[3] = Math.max(bounds[3], y);
  return bounds;
}

function comparePixel(difference, rgba, reference, i, x, y) {
  let delta = 0;
  for (let c = i; c < i + 4; c++) delta = Math.max(delta, Math.abs(rgba[c] - reference[c]));
  if (delta) {
    difference.pixels++;
    difference.max = Math.max(difference.max, delta);
    difference.bounds = extend(difference.bounds, x, y);
  }
}

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

// Keep only private encoded bytes alive between steps. A pooled copy would
// expose unrelated bytes through the returned Buffer's backing store.
function copyBytes(bytes) {
  const copy = Buffer.alloc(bytes.length);
  copy.set(bytes);
  return copy;
}

function frameRecord({ bytes, width, height, sha256, pixelSha256, difference }) {
  return Object.defineProperties({ width, height, sha256, pixelSha256, difference: structuredClone(difference) }, {
    png: { value: () => copyBytes(bytes) },
    rgba: { value: () => readPng(bytes, 'frame').rgba },
  });
}

function compareFrames(rows) {
  if (!Array.isArray(rows) || !rows.length) fail('expected at least one draft');
  const steps = rows[0]?.length;
  const result = Array.from(rows, (row, draft) => {
    if (!Array.isArray(row) || !row.length) fail(`draft ${draft} step 0: expected a nonempty array of PNGs`);
    if (row.length !== steps) fail(`draft ${draft} step ${Math.min(row.length, steps)}: step counts must match`);
    return [];
  });
  for (let step = 0; step < steps; step++) {
    let reference;
    const seen = new Map();
    for (let draft = 0; draft < rows.length; draft++) {
      const name = `draft ${draft} step ${step}`;
      const input = rows[draft][step];
      if (!Buffer.isBuffer(input)) fail(name + ' PNG: expected PNG bytes');
      const bytes = copyBytes(input);
      const digest = sha256(bytes);
      let frame = seen.get(digest);
      if (!frame || !frame.bytes.equals(bytes)) {
        const decoded = readPng(bytes, name);
        const { w: width, h: height, rgba } = decoded;
        const difference = { pixels: 0, max: 0, bounds: null };
        if (!reference) reference = decoded;
        else {
          if (width !== reference.w || height !== reference.h) fail(name + ' PNG dimensions must match draft 0');
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            comparePixel(difference, rgba, reference.rgba, 4 * (y * width + x), x, y);
          }
        }
        frame = { bytes, width, height, sha256: digest, pixelSha256: sha256(rgba), difference };
        seen.set(digest, frame);
      }
      result[draft].push(frameRecord(frame));
    }
  }
  return result;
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
      if (ref) comparePixel(difference, rgba, ref.rgba, i, x, y);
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
  return Object.defineProperty(result, 'rgba', { value: copyPixels.bind(null, rgba) });
}

function copyPixels(rgba) { return new Uint8Array(rgba); }

function readWav(b, name) {
  const bad = (why) => fail(name + ' WAV: ' + why);
  if (!Buffer.isBuffer(b) || b.length < 12 || b.toString('latin1', 0, 4) !== 'RIFF' ||
      b.toString('latin1', 8, 12) !== 'WAVE' || b.readUInt32LE(4) !== b.length - 8) bad('expected a complete RIFF WAVE file');
  let channels, sampleRate, bits, frameSize, data;
  for (let at = 12; at < b.length;) {
    if (at + 8 > b.length) bad('incomplete chunk header');
    const tag = b.toString('latin1', at, at + 4), size = b.readUInt32LE(at + 4);
    const chunk = b.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size & 1);
    if (at > b.length) bad('incomplete chunk or missing padding');
    if (tag === 'fmt ') {
      const extended = size === 40;
      if (channels || !(extended || size === 16 || (size === 18 && chunk.readUInt16LE(16) === 0))) bad('duplicate or unsupported format chunk');
      channels = chunk.readUInt16LE(2);
      sampleRate = chunk.readUInt32LE(4);
      bits = chunk.readUInt16LE(14);
      frameSize = channels * bits / 8;
      if (chunk.readUInt16LE() !== (extended ? 0xfffe : 1) || ![1, 2].includes(channels) || ![16, 24].includes(bits)) bad('expected mono or stereo PCM16 or PCM24');
      if (extended && (chunk.readUInt16LE(16) !== 22 || chunk.readUInt16LE(18) !== bits ||
          chunk.readUInt32LE(20) !== (channels === 1 ? 4 : 3) ||
          chunk.toString('hex', 24) !== '0100000000001000800000aa00389b71')) bad('unsupported extensible PCM format');
      if (!sampleRate || chunk.readUInt16LE(12) !== frameSize || chunk.readUInt32LE(8) !== sampleRate * frameSize) bad('inconsistent rate or frame size');
    } else if (tag === 'data') {
      if (data || !channels || !size || size % frameSize) bad('expected one data chunk with complete frames after the format');
      data = chunk;
    } else if (tag === 'LIST' && chunk.toString('latin1', 0, 4) === 'wavl') bad('multiple audio segments are unsupported');
  }
  if (!data) bad('missing sample data');
  return { frames: data.length / frameSize, channels, sampleRate, bits, data };
}

function samples({ frames, channels, bits, data }, Channel) {
  const bytes = bits / 8, scale = 2 ** (bits - 1);
  return Array.from({ length: channels }, (_, c) => {
    const channel = new Channel(frames);
    for (let i = 0; i < frames; i++) {
      const value = data.readIntLE((i * channels + c) * bytes, bytes);
      channel[i] = Channel === Float64Array ? value / scale : value;
    }
    return channel;
  });
}

function wav(bytes, { against, ranges } = {}) {
  const input = readWav(bytes, 'input');
  const { frames, channels, sampleRate, bits, data } = input;
  const size = bits / 8;
  const ref = against === undefined ? null : readWav(against, 'reference');
  if (ref && (ref.frames !== frames || ref.channels !== channels || ref.sampleRate !== sampleRate)) fail('WAV frames, channels and sample rate must match');
  if (ref && ref.bits !== bits) fail('WAV bit depths must match');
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
      const offset = (frame * channels + c) * size;
      const value = data.readIntLE(offset, size), level = levels[c];
      level.peak = Math.max(level.peak, Math.abs(value));
      level.rms += value * value;
      if (ref) {
        const delta = Math.abs(value - ref.data.readIntLE(offset, size));
        if (delta) {
          difference.samples++;
          difference.max = Math.max(difference.max, delta);
          difference.first ??= [frame, c];
        }
      }
    }
    levels.forEach((level, c) => {
      level.rms = Math.sqrt(level.rms / (end - start));
      level.loopStep = Math.abs(data.readIntLE((start * channels + c) * size, size) -
        data.readIntLE(((end - 1) * channels + c) * size, size));
    });
    const result = { range, channels: levels };
    if (ref) result.difference = difference;
    return result;
  });
  return Object.defineProperties({ frames, sampleRate, seconds, channels, ranges: results }, {
    bits: { value: bits },
    samples: { value: samples.bind(null, input, Float64Array) },
    pcm: { value: samples.bind(null, input, bits === 16 ? Int16Array : Int32Array) },
  });
}

module.exports = { png, preparePng, compareFrames, wav };
