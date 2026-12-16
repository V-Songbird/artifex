// Images a piece draws over, from or after.
//
// A piece declares each image as decoded pixels (`images` in core/piece.js):
// { w, h, channels, pixels, source, rights }, where `pixels` is base64 text of
// w x h x channels bytes, row by row, 8 bits per channel in sRGB, as
// `npm run image` writes it. Decoded bytes rather than PNG or JPEG, because
// base64 decodes the same way, synchronously, in Node and in every browser, so
// build and draw read the same numbers on every route, replay included.
//
// Nothing here knows what an image depicts. It reads pixels: a colour, a tone,
// a rectangle to fit, and the pixels themselves shown on a raster surface. It
// also reads the image as a whole, for a piece drawn after it: its dominant
// colours, its values, the way its structure runs and its blocks of colour.
// It sharpens an image (`sharpen`), and it cuts the ink map of a line drawing
// into the areas its lines enclose.
//
// STRAIGHT ALPHA. RGBA bytes are straight, not premultiplied: a transparent
// pixel still stores a colour, which means nothing and is often black. To
// resample such an image, weight each neighbour's colour, in linear light, by
// its filter weight times its alpha and divide by the sum of those weights;
// filter alpha on its own, by the filter weights; and where no neighbour is
// visible, keep alpha 0. Resize first and sharpen after.

'use strict';

const { sibling } = require('./layer.js');
const { hex, toLinear, toSRGB, oklabOfLinear } = require('./colour.js');
const { distance, inpaintMask } = require('./maps.js');

const KEYS = ['w', 'h', 'channels', 'pixels', 'source', 'rights'];
const OPTIONAL = ['encoding', 'trim'];
const KNOWN = [...KEYS, ...OPTIONAL];
// A name `state.images.<name>` can be written with a dot.
const NAME = /^[a-z][a-zA-Z0-9]*$/;
// The most pixels one image may hold: 2^24, 64 MB as RGBA on a canvas, the
// budget one canvas keeps for sprites.
const MAX_PIXELS = 2 ** 24;
// The longest `source` or `rights`, so a manifest stays small.
const TEXT = 200;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const named = (s) => typeof s === 'string' && s.trim() !== '' && s.length <= TEXT;

/** Why a declared `images` is invalid, or null. The validator for FIELDS.images. */
function check(v) {
  if (v === null) return null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.keys(v).length) {
    return `must be null or { name: { ${KEYS.join(', ')} } }`;
  }
  for (const [name, img] of Object.entries(v)) {
    if (name === 'prototype' || Object.hasOwn(Object.prototype, name)) return `images.${name} is a reserved prototype key`;
    if (!NAME.test(name)) return `${JSON.stringify(name)} must be a name of letters and digits that starts with a lowercase letter, such as photo or ground2`;
    const at = `images.${name}`;
    if (!img || typeof img !== 'object' || Array.isArray(img)) return `${at} must be { ${KEYS.join(', ')} }`;
    const extra = Object.keys(img).filter((k) => !KNOWN.includes(k));
    if (extra.length) return `${at}: unknown key(s): ${extra.join(', ')}; known: ${KNOWN.join(', ')}`;
    for (const k of ['w', 'h']) {
      if (!(Number.isInteger(img[k]) && img[k] > 0)) return `${at}.${k} must be a positive whole number of pixels`;
    }
    if (img.w * img.h > MAX_PIXELS) return `${at} is ${img.w} x ${img.h} = ${img.w * img.h} pixels, over the ${MAX_PIXELS} one image may hold`;
    if (![1, 3, 4].includes(img.channels)) return `${at}.channels must be 1 (grey), 3 (RGB) or 4 (RGBA)`;
    let tx = 0, ty = 0, tw = img.w, th = img.h;
    if (img.trim !== undefined) {
      if (img.channels !== 4) return `${at}.trim applies only to 4-channel RGBA images, got channels ${img.channels}`;
      if (!Array.isArray(img.trim) || img.trim.length !== 4 || !img.trim.every((q) => Number.isInteger(q) && q >= 0)) {
        return `${at}.trim must be [x, y, w, h] of non-negative whole numbers`;
      }
      [tx, ty, tw, th] = img.trim;
      const emptyTrim = tx === 0 && ty === 0 && tw === 0 && th === 0;
      if (!emptyTrim && !(tw > 0 && th > 0 && tx + tw <= img.w && ty + th <= img.h)) {
        return `${at}.trim [${tx}, ${ty}, ${tw}, ${th}] must lie inside ${img.w} x ${img.h}`;
      }
    }
    if (img.encoding !== undefined && img.encoding !== 'raw' && img.encoding !== 'deflate') {
      return `${at}.encoding must be 'raw' or 'deflate', got ${JSON.stringify(img.encoding)}`;
    }
    const n = tw * th * img.channels;
    if (typeof img.pixels !== 'string' || img.pixels.length % 4 || !BASE64.test(img.pixels)) {
      return `${at}.pixels is not base64 text; npm run image writes it`;
    }
    // The bytes the text holds, from its length and padding, so a wrong size is refused without decoding it.
    const holds = img.pixels.length / 4 * 3 - (img.pixels.endsWith('==') ? 2 : img.pixels.endsWith('=') ? 1 : 0);
    if (img.encoding === undefined || img.encoding === 'raw') {
      if (holds !== n) return `${at}.pixels must be base64 text of ${tw} x ${th} x ${img.channels} = ${n} bytes; it holds ${holds}`;
    } else if (holds > n + 65536) {
      return `${at}.pixels holds ${holds} compressed bytes, over the ${n + 65536} allowed for ${n} raw bytes`;
    }
    if (!named(img.source)) return `${at}.source must name where the image came from, such as the user's own photo or a URL, in at most ${TEXT} characters`;
    if (!named(img.rights)) return `${at}.rights must say whose the image is and on what terms, as the user gave them, in at most ${TEXT} characters; the library grants none`;
    if (img.encoding === 'deflate') {
      try { entry(img); } catch (err) { return `${at}.pixels is not valid deflate data: ${err.message}`; }
    }
  }
  return null;
}

// Pure-JS synchronous RFC 1951 raw DEFLATE decoder for Node and browser solves.
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
let FIXED_LIT = null, FIXED_DIST = null;

function buildHuff(lengths) {
  let maxBits = 0;
  const blCount = new Int32Array(16);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (l > 0) { blCount[l]++; if (l > maxBits) maxBits = l; }
  }
  if (maxBits === 0) return { table: new Int32Array(1).fill(-1), maxBits: 0, mask: 0 };
  let left = 1;
  for (let b = 1; b <= maxBits; b++) {
    left = (left << 1) - blCount[b];
    if (left < 0) throw new Error('oversubscribed Huffman tree');
  }
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let b = 1; b <= maxBits; b++) {
    code = (code + blCount[b - 1]) << 1;
    nextCode[b] = code;
  }
  const size = 1 << maxBits, table = new Int32Array(size).fill(-1);
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym];
    if (!len) continue;
    const c = nextCode[len]++;
    let rev = 0;
    for (let b = 0; b < len; b++) rev = (rev << 1) | ((c >>> b) & 1);
    const val = (sym << 5) | len, step = 1 << len;
    for (let idx = rev; idx < size; idx += step) table[idx] = val;
  }
  return { table, maxBits, mask: size - 1 };
}

function inflateRaw(src, expectedLen) {
  if (!(src instanceof Uint8Array)) throw new TypeError('inflateRaw: expected a Uint8Array');
  const hasExpected = expectedLen !== undefined;
  if (hasExpected && (!Number.isInteger(expectedLen) || expectedLen < 0)) {
    throw new RangeError(`inflateRaw: expectedLen must be a non-negative integer, got ${expectedLen}`);
  }
  const fail = (msg) => new RangeError(`inflateRaw: ${msg}`);
  let out = new Uint8Array(hasExpected ? expectedLen : Math.min(MAX_PIXELS * 4, Math.max(64, src.length * 3)));
  const ensure = (need) => {
    if (hasExpected) {
      if (need > expectedLen) throw fail(`output exceeds expected ${expectedLen} bytes`);
      return;
    }
    if (need > MAX_PIXELS * 4) throw fail(`output exceeds ${MAX_PIXELS * 4} bytes without expectedLen`);
    if (need <= out.length) return;
    let nextLen = Math.max(64, out.length * 2);
    while (nextLen < need) nextLen *= 2;
    nextLen = Math.min(MAX_PIXELS * 4, nextLen);
    const next = new Uint8Array(nextLen);
    next.set(out.subarray(0, outPos));
    out = next;
  };
  let pos = 0, bitBuf = 0, bitCount = 0, outPos = 0, final = 0;
  const pull = (need) => {
    while (bitCount < need && pos < src.length) {
      bitBuf |= src[pos++] << bitCount;
      bitCount += 8;
    }
  };
  const bits = (k) => {
    if (k === 0) return 0;
    pull(k);
    if (bitCount < k) throw fail('truncated deflate stream');
    const v = bitBuf & ((1 << k) - 1);
    bitBuf >>>= k;
    bitCount -= k;
    return v;
  };
  const decodeSym = (tree) => {
    if (tree.maxBits === 0) throw fail('empty Huffman tree');
    pull(tree.maxBits);
    const e = tree.table[bitBuf & tree.mask];
    const len = e & 31;
    if (e < 0 || len > bitCount) throw fail('invalid Huffman code');
    bitBuf >>>= len;
    bitCount -= len;
    return e >>> 5;
  };
  while (!final) {
    final = bits(1);
    const btype = bits(2);
    if (btype === 0) {
      bitBuf = 0; bitCount = 0;
      if (pos + 4 > src.length) throw fail('truncated stored block');
      const len = src[pos] | (src[pos + 1] << 8), nlen = src[pos + 2] | (src[pos + 3] << 8);
      pos += 4;
      if (((len ^ 0xffff) & 0xffff) !== nlen) throw fail('stored block length complement mismatch');
      if (pos + len > src.length) throw fail('truncated stored block payload');
      ensure(outPos + len);
      out.set(src.subarray(pos, pos + len), outPos);
      pos += len; outPos += len;
    } else if (btype === 1 || btype === 2) {
      let litTree, distTree;
      if (btype === 1) {
        if (!FIXED_LIT) {
          const ll = new Uint8Array(288), dl = new Uint8Array(32).fill(5);
          ll.fill(8, 0, 144); ll.fill(9, 144, 256); ll.fill(7, 256, 280); ll.fill(8, 280, 288);
          FIXED_LIT = buildHuff(ll); FIXED_DIST = buildHuff(dl);
        }
        litTree = FIXED_LIT; distTree = FIXED_DIST;
      } else {
        const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        const clLens = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = bits(3);
        let clTree;
        try { clTree = buildHuff(clLens); } catch (err) { throw fail(err.message); }
        const total = hlit + hdist, lens = new Uint8Array(total);
        for (let i = 0; i < total;) {
          const s = decodeSym(clTree);
          if (s < 16) { lens[i++] = s; }
          else {
            let rep = 0, val = 0;
            if (s === 16) { if (i === 0) throw fail('invalid repeat at start of Huffman lengths'); rep = 3 + bits(2); val = lens[i - 1]; }
            else if (s === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > total) throw fail('Huffman length repeat overflows table');
            lens.fill(val, i, i + rep);
            i += rep;
          }
        }
        if (lens[256] === 0) throw fail('dynamic block missing end-of-block symbol');
        try {
          litTree = buildHuff(lens.subarray(0, hlit));
          distTree = buildHuff(lens.subarray(hlit));
        } catch (err) {
          throw fail(err.message);
        }
      }
      for (;;) {
        const sym = decodeSym(litTree);
        if (sym === 256) break;
        if (sym < 256) {
          ensure(outPos + 1);
          out[outPos++] = sym;
        } else {
          if (sym > 285) throw fail('invalid deflate length symbol');
          const li = sym - 257, len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
          const dsym = decodeSym(distTree);
          if (dsym > 29) throw fail('invalid deflate distance symbol');
          const dist = DIST_BASE[dsym] + bits(DIST_EXTRA[dsym]);
          if (dist > outPos) throw fail('invalid deflate distance');
          ensure(outPos + len);
          for (let k = 0; k < len; k++) { out[outPos] = out[outPos - dist]; outPos++; }
        }
      }
    } else {
      throw fail('invalid deflate block type 3');
    }
  }
  if (hasExpected && outPos !== expectedLen) throw fail(`decoded ${outPos} bytes, expected ${expectedLen} bytes`);
  return hasExpected ? out : out.subarray(0, outPos);
}

// Per declaration: its base64 text, the bytes it decodes to and their digest,
// each made once and kept while the declaration lives.
const decoded = new WeakMap();

function entry(img) {
  const trimKey = img.trim ? img.trim.join(',') : '';
  let e = decoded.get(img);
  if (!e || e.pixels !== img.pixels || e.encoding !== img.encoding || e.trimKey !== trimKey) {
    const text = atob(img.pixels);
    const raw = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) raw[i] = text.charCodeAt(i);
    const [tx, ty, tw, th] = img.trim || [0, 0, img.w, img.h];
    const payloadLen = tw * th * img.channels;
    const payload = img.encoding === 'deflate' ? inflateRaw(raw, payloadLen) : raw;
    let data = payload;
    if (img.trim) {
      data = new Uint8Array(img.w * img.h * 4);
      const rowBytes = tw * 4;
      for (let r = 0; r < th; r++) {
        data.set(payload.subarray(r * rowBytes, (r + 1) * rowBytes), ((ty + r) * img.w + tx) * 4);
      }
    }
    decoded.set(img, e = { pixels: img.pixels, encoding: img.encoding, trimKey, data, digest: null });
  }
  return e;
}

/** FNV-1a, 32 bits, over `bytes`, as 'fnv1a32:' and 8 hex digits. It tells one image from another; it proves nothing about forgery. */
function digest(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return 'fnv1a32:' + (h >>> 0).toString(16).padStart(8, '0');
}

/** The validated `images` as a solve hands them to build and draw: each with a fresh copy of its bytes as `data`. */
function solved(images) {
  const out = {};
  for (const [name, img] of Object.entries(images)) {
    out[name] = { w: img.w, h: img.h, channels: img.channels, data: entry(img).data.slice(), source: img.source, rights: img.rights };
  }
  return out;
}

/** The validated `images` as a manifest records them: size, channels, digest, source and rights, never the pixels. */
function describe(images) {
  const out = {};
  for (const [name, img] of Object.entries(images)) {
    const e = entry(img);
    if (e.digest === null) e.digest = digest(e.data);
    out[name] = { w: img.w, h: img.h, channels: img.channels, digest: e.digest, source: img.source, rights: img.rights };
  }
  return out;
}

function pixelsOf(img, who) {
  if (!img || !(img.data instanceof Uint8Array)) throw new TypeError(`${who}: takes an image of the solved state, such as state.images.photo`);
}

/**
 * The colour at (u, v), each in [0, 1] across the image, as [r, g, b, a] in
 * 0-255: read bilinearly between pixel centres and clamped at the edges. A grey
 * image gives r = g = b, and one with no alpha channel a = 255. It reads the
 * four channels apart, so beside a transparent pixel that pixel's stored
 * colour bleeds in: to resample an image with alpha, see STRAIGHT ALPHA above.
 */
function sample(img, u, v) {
  pixelsOf(img, 'sample');
  if (!Number.isFinite(u) || !Number.isFinite(v)) throw new RangeError(`sample: u and v must be finite numbers, got ${u}, ${v}`);
  const { w, h, channels: n, data } = img;
  const x = Math.min(w - 1, Math.max(0, u * w - 0.5));
  const y = Math.min(h - 1, Math.max(0, v * h - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = (y0 * w + x0) * n, b = (y0 * w + x1) * n, c = (y1 * w + x0) * n, d = (y1 * w + x1) * n;
  const at = (k) => {
    const top = data[a + k] + (data[b + k] - data[a + k]) * fx;
    const low = data[c + k] + (data[d + k] - data[c + k]) * fx;
    return top + (low - top) * fy;
  };
  if (n === 1) { const g = at(0); return [g, g, g, 255]; }
  return [at(0), at(1), at(2), n === 4 ? at(3) : 255];
}

/** The tone at (u, v) in [0, 1]: luma with Rec. 709 weights on the sRGB values, read as `sample` reads. */
function tone(img, u, v) {
  const [r, g, b] = sample(img, u, v);
  return img.channels === 1 ? r / 255 : Math.min(1, (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255);
}

/**
 * The tone as a field (x, y) => [0, 1] in design units, with the image laid on
 * `rect`, [x, y, w, h] (default [0, 0, 1, 1]): what core/field.js takes, so
 * sampleGrid and isolines give contours, gradient edges, and streamlines
 * strokes that follow the image. Outside `rect` it holds the edge's tone.
 */
function toneField(img, rect = [0, 0, 1, 1]) {
  pixelsOf(img, 'toneField');
  const [rx, ry, rw, rh] = rect;
  return (x, y) => tone(img, (x - rx) / rw, (y - ry) / rh);
}

/**
 * Where the image lies to 'cover' `box`, [x, y, w, h] in design units, cut on
 * one axis, or to sit whole inside it ('contain'), centred either way, as
 * [x, y, w, h]. It takes a declared image or a solved one.
 */
function fit(img, box, mode = 'cover') {
  if (!(img && Number.isInteger(img.w) && img.w > 0 && Number.isInteger(img.h) && img.h > 0)) {
    throw new TypeError('fit: takes an image of the solved state, such as state.images.photo, or a declared one');
  }
  if (mode !== 'cover' && mode !== 'contain') throw new TypeError(`fit: mode must be 'cover' or 'contain', got ${JSON.stringify(mode)}`);
  if (!(Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)) {
    throw new RangeError('fit: box must be [x, y, w, h] with a positive size');
  }
  const [x, y, w, h] = box;
  const k = (mode === 'cover' ? Math.max : Math.min)(w / img.w, h / img.h);
  return [x + (w - img.w * k) / 2, y + (h - img.h * k) / 2, img.w * k, img.h * k];
}

// Per solved image's bytes, then per target canvas: a canvas holding its
// pixels. Keyed by the solved bytes, so a build that changed them shows them
// changed, and each solve has its own.
const shown = new WeakMap();

/**
 * Draw the image's pixels on a raster surface at [x, y, w, h] in its current
 * units, smoothed at high quality, with the caller's alpha, blend and clip.
 * The pixels are put on a canvas of their own once per solve and target
 * canvas. A vector surface refuses by name: an SVG has no pixels, so a piece
 * that claims 'vector' calls show under `if (g.canvas)` and its SVG keeps the
 * marks alone. A vector surface that takes drawImage, such as the one
 * recordMarks (tools/contact-sheet.js) records paint order on, gets one
 * drawImage of the image's size there. On another surface without a canvas,
 * such as the benchmark's null surface, it draws nothing, as the film finish does.
 */
function show(g, img, x, y, w, h) {
  pixelsOf(img, 'show');
  if (![x, y, w, h].every(Number.isFinite)) throw new RangeError(`show: x, y, w and h must be finite numbers, got ${x}, ${y}, ${w}, ${h}`);
  const canvas = g.canvas;
  if (!canvas || typeof g.drawImage !== 'function') {
    if (g.kind !== 'vector') return;
    try {
      g.drawImage({ width: img.w, height: img.h }, x, y, w, h);
      return;
    } catch {
      throw new Error('show: a vector surface has no pixels, so it cannot show an image. Call show under if (g.canvas) so the SVG keeps the marks alone, or declare outputs: ["raster"]');
    }
  }
  let copies = shown.get(img.data);
  if (!copies) shown.set(img.data, copies = new WeakMap());
  let copy = copies.get(canvas);
  if (!copy) copies.set(canvas, copy = pixelCanvas(g, img));
  g.save();
  try {
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(copy, x, y, w, h);
  } finally {
    g.restore();
  }
}

/** A canvas of the target's kind holding the image's pixels as RGBA. */
function pixelCanvas(g, img) {
  const c = sibling(g.canvas, img.w, img.h);
  if (!c) throw new Error('show: this surface\'s canvas has no document and there is no OffscreenCanvas, so the image has no canvas to go on');
  // Backed as the target is: a copy between a CPU-backed and a GPU-backed canvas can shift a colour by a few levels.
  const attrs = typeof g.getContextAttributes === 'function' ? g.getContextAttributes() : {};
  const cg = c.getContext('2d', { willReadFrequently: attrs.willReadFrequently });
  const out = cg.createImageData(img.w, img.h);
  const px = out.data, src = img.data, n = img.channels;
  for (let i = 0, j = 0; i < px.length; i += 4, j += n) {
    px[i] = src[j];
    px[i + 1] = src[n === 1 ? j : j + 1];
    px[i + 2] = src[n === 1 ? j : j + 2];
    px[i + 3] = n === 4 ? src[j + 3] : 255;
  }
  cg.putImageData(out, 0, 0);
  return c;
}

/**
 * A sharper copy of the image, as `{ w, h, channels, data }` that show can
 * draw: `img` is a solved image, or one toImage or over made, and does not
 * change. `amount`, from 0 (the same bytes) to 1, is how strongly.
 *
 * Each colour channel of each pixel moves away from its four side neighbours,
 * less where its 3 x 3 neighbourhood already comes near black or white, and is
 * then held within that neighbourhood's lowest and highest value: so an edge
 * gets steeper and no halo lies beside it. Values are sRGB, and the edge pixel
 * is held outside the image. Alpha is copied, and a pixel of alpha 0 is copied
 * whole. In every step a neighbour's value is taken its alpha's share of the
 * way from the pixel's own value to the neighbour's: opaque it counts in full,
 * nearly invisible it changes almost nothing, and at alpha 0 its colour never
 * shows.
 *
 * The weighting follows AMD's FidelityFX CAS (contrast adaptive sharpening),
 * written here from its formula without its code; the hold within the
 * neighbourhood's range and the alpha rule are added. The weight and the hold
 * both read the range, so the alpha rule applies to the range too: otherwise
 * one nearly invisible pixel would set them.
 */
function sharpen(img, amount = 0.5) {
  pixelsOf(img, 'sharpen');
  if (!(Number.isFinite(amount) && amount >= 0 && amount <= 1)) throw new RangeError(`sharpen: amount must be a number in [0, 1], got ${amount}`);
  const { w, h, channels: n, data: src } = img, data = src.slice(), colours = n === 4 ? 3 : n;
  const beside = (o, q, centre) => centre + (src[o + q] - centre) * (n === 4 ? src[o + 3] / 255 : 1);
  for (let y = 0, i = 0; amount > 0 && y < h; y++) {
    const up = n * w * Math.max(0, y - 1), row = n * w * y, down = n * w * Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++, i += n) {
      if (n === 4 && src[i + 3] === 0) continue;
      const left = n * Math.max(0, x - 1), mid = n * x, right = n * Math.min(w - 1, x + 1);
      for (let q = 0; q < colours; q++) {
        const centre = src[i + q];
        let lo = centre, hi = centre, sum = 0;
        for (const r of [up, row, down]) {
          for (const c of [left, mid, right]) {
            const v = beside(r + c, q, centre);
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        for (const o of [up + mid, down + mid, row + left, row + right]) sum += beside(o, q, centre);
        const weight = hi > 0 ? (-amount / 5) * Math.sqrt(Math.min(lo, 255 - hi) / hi) : 0;
        let value = (centre + weight * sum) / (1 + 4 * weight);
        value = Math.min(hi, Math.max(lo, value));
        data[i + q] = Math.round(value);
      }
    }
  }
  return { w, h, channels: n, data };
}

// A colour seeds a cluster only when its neighbourhood of bins holds this share
// of the opaque pixels, so anti-aliased edge colours never become clusters of
// their own; a seed nearer than SAME (sRGB units) to another is not taken.
const SEED_SHARE = 0.001;
const SAME = 16;

/**
 * Up to `k` dominant colours of the opaque pixels (alpha 128 or more) of
 * `data`, w x h x channels bytes, largest first: `{ transparent, clusters:
 * [{ rgb, pixels }], label }`, where `label` gives each pixel its cluster's
 * index, or 255 for a transparent pixel. Deterministic: 5-bit-per-channel bins
 * seeded farthest-first, then k-means.
 */
function clusters(data, w, h, k, channels = 4) {
  const n = w * h, label = new Uint8Array(n).fill(255);
  const count = new Float64Array(32768), sum = new Float64Array(32768 * 3);
  const green = channels === 1 ? 0 : 1, blue = channels === 1 ? 0 : 2;
  const binOf = (o) => (data[o] >> 3) << 10 | (data[o + green] >> 3) << 5 | data[o + blue] >> 3;
  const seen = (o) => channels !== 4 || data[o + 3] >= 128;
  let opaque = 0;
  for (let o = 0; o < n * channels; o += channels) {
    if (!seen(o)) continue;
    const bin = binOf(o);
    count[bin]++; sum[bin * 3] += data[o]; sum[bin * 3 + 1] += data[o + green]; sum[bin * 3 + 2] += data[o + blue];
    opaque++;
  }
  const bins = [];
  for (let i = 0; i < 32768; i++) if (count[i]) bins.push(i);
  const mean = (i) => [sum[i * 3] / count[i], sum[i * 3 + 1] / count[i], sum[i * 3 + 2] / count[i]];
  const means = new Map(bins.map((i) => [i, mean(i)]));
  const d2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  // Pixels in a bin and its 26 neighbours, about 24 levels a channel.
  const near = (i) => {
    let total = 0;
    const r = i >> 10, g = (i >> 5) & 31, b = i & 31;
    for (let dr = Math.max(0, r - 1); dr <= Math.min(31, r + 1); dr++) {
      for (let dg = Math.max(0, g - 1); dg <= Math.min(31, g + 1); dg++) {
        for (let db = Math.max(0, b - 1); db <= Math.min(31, b + 1); db++) total += count[dr << 10 | dg << 5 | db];
      }
    }
    return total;
  };

  const centres = [];
  if (bins.length) {
    let first = bins[0];
    for (const i of bins) if (count[i] > count[first]) first = i;
    centres.push(means.get(first));
    const eligible = bins.filter((i) => near(i) >= SEED_SHARE * opaque);
    while (centres.length < k) {
      let best = -1, far = -1;
      for (const i of eligible) {
        let d = Infinity;
        for (const c of centres) d = Math.min(d, d2(means.get(i), c));
        if (d > far) { far = d; best = i; }
      }
      if (far < SAME * SAME) break;
      centres.push(means.get(best));
    }
  }

  const cluster = new Int32Array(32768).fill(-1);
  for (let round = 0; round < 32; round++) {
    let changed = false;
    for (const i of bins) {
      let best = 0, d = Infinity;
      centres.forEach((c, j) => { const e = d2(means.get(i), c); if (e < d) { d = e; best = j; } });
      if (cluster[i] !== best) { cluster[i] = best; changed = true; }
    }
    if (!changed) break;
    const acc = centres.map(() => [0, 0, 0, 0]);
    for (const i of bins) {
      const a = acc[cluster[i]];
      a[0] += sum[i * 3]; a[1] += sum[i * 3 + 1]; a[2] += sum[i * 3 + 2]; a[3] += count[i];
    }
    acc.forEach((a, j) => { if (a[3]) centres[j] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
  }

  const acc = centres.map((c, j) => ({ j, centre: c, r: 0, g: 0, b: 0, pixels: 0 }));
  for (const i of bins) {
    const a = acc[cluster[i]];
    a.r += sum[i * 3]; a.g += sum[i * 3 + 1]; a.b += sum[i * 3 + 2]; a.pixels += count[i];
  }
  const kept = acc.filter((a) => a.pixels).sort((p, q) => q.pixels - p.pixels
    || p.centre[0] - q.centre[0] || p.centre[1] - q.centre[1] || p.centre[2] - q.centre[2]);
  const relabel = new Int32Array(centres.length);
  kept.forEach((a, index) => { relabel[a.j] = index; });
  for (let p = 0, o = 0; p < n; p++, o += channels) if (seen(o)) label[p] = relabel[cluster[binOf(o)]];
  return {
    transparent: n - opaque,
    clusters: kept.map((a) => ({ rgb: [a.r, a.g, a.b].map((v) => Math.round(v / a.pixels)), pixels: a.pixels })),
    label,
  };
}

/**
 * The image's dominant colours, at most `k` (default 8), largest first, as
 * [{ colour: '#rrggbb', share }], where the shares of the opaque pixels (alpha
 * 128 or more) add up to 1. It keeps no position: two images of the same
 * colours in other places give the same palette. An image with no opaque
 * pixel gives [].
 */
function palette(img, k = 8) {
  pixelsOf(img, 'palette');
  if (!(Number.isInteger(k) && k >= 1 && k <= 64)) throw new RangeError(`palette: k must be a whole number from 1 to 64, got ${k}`);
  const found = clusters(img.data, img.w, img.h, k, img.channels);
  const opaque = img.w * img.h - found.transparent;
  return found.clusters.map((c) => ({ colour: hex(c.rgb.map((v) => v / 255)), share: c.pixels / opaque }));
}

// A byte of sRGB as linear light.
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
// The most pixels `values` reads: a larger image is read on an even grid.
const SAMPLES = 2 ** 18;

/**
 * The image's values: its OKLab lightness, 0 to 1, at each share in `at`
 * (default [0.05, 0.25, 0.5, 0.75, 0.95]) of its opaque pixels sorted from
 * dark to light. So [0.05, 0.95] is the range a picture after it keeps, and
 * 0.5 its middle value. It keeps no position. An image over 2^18 pixels is
 * read on an even grid of at most that many.
 */
function values(img, at = [0.05, 0.25, 0.5, 0.75, 0.95]) {
  pixelsOf(img, 'values');
  if (!(Array.isArray(at) && at.length && at.every((q) => Number.isFinite(q) && q >= 0 && q <= 1))) {
    throw new RangeError('values: at must be a list of shares from 0 to 1, such as [0.05, 0.5, 0.95]');
  }
  const { w, h, channels: n, data } = img;
  const step = Math.max(1, Math.ceil(Math.sqrt(w * h / SAMPLES)));
  const green = n === 1 ? 0 : 1, blue = n === 1 ? 0 : 2, found = [];
  for (let y = step >> 1; y < h; y += step) {
    for (let x = step >> 1; x < w; x += step) {
      const o = (y * w + x) * n;
      if (n === 4 && data[o + 3] < 128) continue;
      found.push(oklabOfLinear([LINEAR[data[o]], LINEAR[data[o + green]], LINEAR[data[o + blue]]])[0]);
    }
  }
  if (!found.length) throw new RangeError('values: the image has no opaque pixel to read');
  const sorted = Float64Array.from(found).sort();
  return at.map((q) => {
    const p = q * (sorted.length - 1), i = Math.floor(p);
    return sorted[i] + (sorted[Math.min(sorted.length - 1, i + 1)] - sorted[i]) * (p - i);
  });
}

// Per solved image's bytes, then per size: the image averaged in linear light
// onto a grid whose longer side is `size` cells, as linear RGB and as OKLab.
// The fields below read this grid, not the pixels, so their cost does not grow
// with the image. Bytes changed after the first read are not read again.
const reductions = new WeakMap();
// The grids one image keeps, and the tensors one grid keeps: the last few
// asked for, so a piece that varies `size` or `smooth` by the frame holds no more.
const KEPT = 4;

/** `map`'s value for `key`, made by `make` when it holds none, dropping its oldest past KEPT. */
function kept(map, key, make) {
  let value = map.get(key);
  if (value === undefined) {
    if (map.size >= KEPT) map.delete(map.keys().next().value);
    map.set(key, value = make());
  }
  return value;
}

function reduced(img, size, who) {
  if (!(Number.isInteger(size) && size >= 16 && size <= 512)) throw new RangeError(`${who}: size must be a whole number of cells from 16 to 512, got ${size}`);
  let sizes = reductions.get(img.data);
  if (!sizes) reductions.set(img.data, sizes = new Map());
  return kept(sizes, size, () => reduce(img, size));
}

function reduce(img, size) {
  const { w, h, channels: n, data } = img;
  const k = Math.min(1, size / Math.max(w, h));
  const cols = Math.max(1, Math.round(w * k)), rows = Math.max(1, Math.round(h * k));
  const lin = new Float32Array(cols * rows * 3), lab = new Float32Array(cols * rows * 3);
  const green = n === 1 ? 0 : 1, blue = n === 1 ? 0 : 2;
  for (let j = 0; j < rows; j++) {
    const y0 = Math.floor(j * h / rows), y1 = Math.max(y0 + 1, Math.floor((j + 1) * h / rows));
    for (let i = 0; i < cols; i++) {
      const x0 = Math.floor(i * w / cols), x1 = Math.max(x0 + 1, Math.floor((i + 1) * w / cols));
      let r = 0, g = 0, b = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0, o = (y * w + x0) * n; x < x1; x++, o += n) { r += LINEAR[data[o]]; g += LINEAR[data[o + green]]; b += LINEAR[data[o + blue]]; }
      }
      const area = (y1 - y0) * (x1 - x0), c = (j * cols + i) * 3;
      lin[c] = r / area; lin[c + 1] = g / area; lin[c + 2] = b / area;
      lab.set(oklabOfLinear([lin[c], lin[c + 1], lin[c + 2]]), c);
    }
  }
  return { cols, rows, lin, lab, tensors: new Map() };
}

/** `a`, cols x rows, blurred by a Gaussian of `sigma` cells, its edges held. */
function blur(a, cols, rows, sigma) {
  if (!(sigma > 0)) return a;
  const radius = Math.ceil(sigma * 3), kernel = new Float32Array(radius * 2 + 1);
  let total = 0;
  for (let i = -radius; i <= radius; i++) total += kernel[i + radius] = Math.exp(-(i * i) / (2 * sigma * sigma));
  const across = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let s = 0;
      for (let i = -radius; i <= radius; i++) s += kernel[i + radius] * a[y * cols + Math.min(cols - 1, Math.max(0, x + i))];
      across[y * cols + x] = s / total;
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let s = 0;
      for (let i = -radius; i <= radius; i++) s += kernel[i + radius] * across[Math.min(rows - 1, Math.max(0, y + i)) * cols + x];
      out[y * cols + x] = s / total;
    }
  }
  return out;
}

// The structure tensor of a colour image: per cell, the sums
// over the three OKLab channels of gx*gx, gx*gy and gy*gy, each then blurred,
// so a cell knows how its neighbourhood changes and along which line.
function tensor(grid, smooth) {
  return kept(grid.tensors, smooth, () => tensorOf(grid, smooth));
}

function tensorOf(grid, smooth) {
  const { cols, rows, lab } = grid, n = cols * rows;
  const jxx = new Float32Array(n), jxy = new Float32Array(n), jyy = new Float32Array(n);
  for (let y = 0; y < rows; y++) {
    const up = Math.max(0, y - 1), down = Math.min(rows - 1, y + 1);
    for (let x = 0; x < cols; x++) {
      const left = Math.max(0, x - 1), right = Math.min(cols - 1, x + 1), p = y * cols + x;
      for (let c = 0; c < 3; c++) {
        const gx = (lab[(y * cols + right) * 3 + c] - lab[(y * cols + left) * 3 + c]) / 2;
        const gy = (lab[(down * cols + x) * 3 + c] - lab[(up * cols + x) * 3 + c]) / 2;
        jxx[p] += gx * gx; jxy[p] += gx * gy; jyy[p] += gy * gy;
      }
    }
  }
  const sigma = smooth * Math.max(cols, rows);
  return { jxx: blur(jxx, cols, rows, sigma), jxy: blur(jxy, cols, rows, sigma), jyy: blur(jyy, cols, rows, sigma) };
}

// Under this much change, summed over a neighbourhood, a cell is flat.
const FLAT = 1e-7;

/**
 * The way the image's structure runs, as a field (x, y) => [vx, vy] in design
 * units with the image laid on `rect`, [x, y, w, h] (default [0, 0, 1, 1]). The
 * vector lies along the line of least change, so along an edge, a grain or a
 * fold, never across it. Its length is the coherence, 0 to 1: near 1 where the
 * neighbourhood runs one way, near 0 where it runs every way, and [0, 0] where
 * the image is flat. It is an orientation: a vector and its opposite mean the
 * same line, so walk it with `axial: true`. `opt.smooth` (default 0.015, at
 * most 0.1) is the neighbourhood's size as a share of the image's longer
 * side: a feature much smaller than it is averaged into what surrounds it.
 * `opt.size` (default 384) is the cells along that side the image is read on.
 * Alpha is not read. Outside `rect` it holds the edge's value.
 */
function structureField(img, rect = [0, 0, 1, 1], opt = {}) {
  pixelsOf(img, 'structureField');
  const { smooth = 0.015, size = 384 } = opt;
  if (!(Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) && rect[2] > 0 && rect[3] > 0)) {
    throw new RangeError('structureField: rect must be [x, y, w, h] with a positive size');
  }
  if (!(Number.isFinite(smooth) && smooth >= 0 && smooth <= 0.1)) throw new RangeError(`structureField: smooth must be a share from 0 to 0.1 of the image's longer side, got ${smooth}`);
  const grid = reduced(img, size, 'structureField'), { cols, rows } = grid, { jxx, jxy, jyy } = tensor(grid, smooth);
  const [rx, ry, rw, rh] = rect, kx = rw / cols, ky = rh / rows;
  return (x, y) => {
    const px = Math.min(cols - 1, Math.max(0, (x - rx) / rw * cols - 0.5)), py = Math.min(rows - 1, Math.max(0, (y - ry) / rh * rows - 0.5));
    const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(cols - 1, x0 + 1), y1 = Math.min(rows - 1, y0 + 1), fx = px - x0, fy = py - y0;
    const at = (a) => {
      const top = a[y0 * cols + x0] + (a[y0 * cols + x1] - a[y0 * cols + x0]) * fx;
      const low = a[y1 * cols + x0] + (a[y1 * cols + x1] - a[y1 * cols + x0]) * fx;
      return top + (low - top) * fy;
    };
    const a = at(jxx), b = at(jxy), c = at(jyy), trace = a + c;
    if (!(trace > FLAT)) return [0, 0];
    // The tensor's main axis is the line of most change; the structure runs square to it.
    const coherence = Math.min(1, Math.hypot(a - c, 2 * b) / trace), angle = 0.5 * Math.atan2(2 * b, a - c) + Math.PI / 2;
    const vx = Math.cos(angle) * kx, vy = Math.sin(angle) * ky, length = Math.hypot(vx, vy);
    return [coherence * vx / length, coherence * vy / length];
  };
}

/** How far, root mean square in OKLab, the grid's cells lie from their mean colour. */
function spread(lab, cells) {
  const mean = [0, 0, 0];
  for (let p = 0; p < cells * 3; p++) mean[p % 3] += lab[p] / cells;
  let total = 0;
  for (let p = 0; p < cells * 3; p++) total += (lab[p] - mean[p % 3]) ** 2;
  return Math.sqrt(total / cells);
}

/**
 * The image cut into about `n` (default 64) blocks of like colour that hold
 * together, by growing them all at once from an even grid of seeds, nearest
 * first in colour and place (SNIC). Returns
 * `{ cols, rows, label, regions, at }`: `label` gives each cell of the cols x
 * rows grid its block's index, `at(u, v)` the block at a point of the image,
 * and `regions` each block's `{ colour, share, centre: [u, v], box: [u0, v0,
 * u1, v1] }`, in seed order, row by row. `opt.compactness` weighs place
 * against colour, in OKLab units: higher gives squarer blocks, lower ones that
 * follow the colour. By default it is half the image's colour spread, so a
 * quiet image and a loud one are both cut along their colours. `opt.size`
 * (default 192) is the grid's longer side; there is at most one block a cell.
 * Alpha is not read.
 */
function regions(img, n = 64, opt = {}) {
  pixelsOf(img, 'regions');
  const { size = 192 } = opt;
  if (!(Number.isInteger(n) && n >= 1 && n <= 4096)) throw new RangeError(`regions: n must be a whole number from 1 to 4096, got ${n}`);
  const { cols, rows, lin, lab } = reduced(img, size, 'regions'), cells = cols * rows;
  const compactness = opt.compactness === undefined ? Math.max(0.01, spread(lab, cells) / 2) : opt.compactness;
  if (!(Number.isFinite(compactness) && compactness > 0)) throw new RangeError(`regions: compactness must be positive and finite, got ${compactness}`);
  // Seeds on an even grid of about n: rows first from the shape, then columns from the rows that fit.
  const down = Math.min(rows, Math.max(1, Math.round(n / Math.min(cols, Math.max(1, Math.round(Math.sqrt(n * cols / rows)))))));
  const across = Math.min(cols, Math.max(1, Math.round(n / down)));
  const count = across * down, spacing2 = cells / count, colour2 = compactness * compactness;
  const label = new Int32Array(cells).fill(-1);
  // Per block: sums of OKLab, of linear RGB and of place, its cells and its box.
  const sum = new Float64Array(count * 8), held = new Int32Array(count), box = new Int32Array(count * 4);
  // A min-heap on distance; equal distances leave in the order they came.
  const hd = [], hp = [], hk = [], hs = [];
  let pushed = 0;
  const less = (i, j) => hd[i] < hd[j] || (hd[i] === hd[j] && hs[i] < hs[j]);
  const swap = (i, j) => {
    let t = hd[i]; hd[i] = hd[j]; hd[j] = t;
    t = hp[i]; hp[i] = hp[j]; hp[j] = t;
    t = hk[i]; hk[i] = hk[j]; hk[j] = t;
    t = hs[i]; hs[i] = hs[j]; hs[j] = t;
  };
  const push = (d, p, k) => {
    let i = hd.length;
    hd.push(d); hp.push(p); hk.push(k); hs.push(pushed++);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!less(i, up)) break;
      swap(i, up); i = up;
    }
  };
  const pop = () => {
    const last = hd.length - 1;
    swap(0, last);
    hd.pop(); hp.pop(); hk.pop(); hs.pop();
    for (let i = 0; ;) {
      const a = i * 2 + 1, b = a + 1;
      let least = i;
      if (a < last && less(a, least)) least = a;
      if (b < last && less(b, least)) least = b;
      if (least === i) break;
      swap(i, least); i = least;
    }
  };
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) push(0, Math.floor((j + 0.5) * rows / down) * cols + Math.floor((i + 0.5) * cols / across), j * across + i);
  }
  while (hd.length) {
    const p = hp[0], k = hk[0];
    pop();
    if (label[p] !== -1) continue;
    label[p] = k;
    const x = p % cols, y = (p - x) / cols, s = k * 8;
    for (let c = 0; c < 3; c++) { sum[s + c] += lab[p * 3 + c]; sum[s + 3 + c] += lin[p * 3 + c]; }
    sum[s + 6] += x; sum[s + 7] += y;
    if (!held[k]++) { box[k * 4] = box[k * 4 + 2] = x; box[k * 4 + 1] = box[k * 4 + 3] = y; }
    box[k * 4] = Math.min(box[k * 4], x); box[k * 4 + 1] = Math.min(box[k * 4 + 1], y);
    box[k * 4 + 2] = Math.max(box[k * 4 + 2], x); box[k * 4 + 3] = Math.max(box[k * 4 + 3], y);
    const m = held[k];
    for (const [qx, qy] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (qx < 0 || qy < 0 || qx >= cols || qy >= rows) continue;
      const q = qy * cols + qx;
      if (label[q] !== -1) continue;
      const dl = lab[q * 3] - sum[s] / m, da = lab[q * 3 + 1] - sum[s + 1] / m, db = lab[q * 3 + 2] - sum[s + 2] / m;
      const dx = qx - sum[s + 6] / m, dy = qy - sum[s + 7] / m;
      push((dl * dl + da * da + db * db) / colour2 + (dx * dx + dy * dy) / spacing2, q, k);
    }
  }
  const found = [];
  for (let k = 0; k < count; k++) {
    const s = k * 8, m = held[k];
    found.push({
      colour: hex([toSRGB(sum[s + 3] / m), toSRGB(sum[s + 4] / m), toSRGB(sum[s + 5] / m)]),
      share: m / cells,
      centre: [(sum[s + 6] / m + 0.5) / cols, (sum[s + 7] / m + 0.5) / rows],
      box: [box[k * 4] / cols, box[k * 4 + 1] / rows, (box[k * 4 + 2] + 1) / cols, (box[k * 4 + 3] + 1) / rows],
    });
  }
  const at = (u, v) => label[Math.min(rows - 1, Math.max(0, Math.floor(v * rows))) * cols + Math.min(cols - 1, Math.max(0, Math.floor(u * cols)))];
  return { cols, rows, label, regions: found, at };
}

/**
 * The areas a line drawing encloses, across its gaps and up to the middle of
 * its lines. `inkMap` is a map of core/maps.js; a cell of 0.5 or more is ink,
 * any other is paper. Returns `{ cols, rows, label, regions, at }` as
 * `regions` does, on the map's own cells and without colour, numbered by
 * first cell, row by row. Each region is one 4-connected piece. A cell in no
 * region is -1: every cell of a map that is all ink, and with
 * `opt.expandToSpine: false` every ink cell. By default (true) areas grow
 * under the ink until they meet, on its spine where a line parts two.
 *
 * `opt.gap` (default 4, 0 or more) is the widest opening to close, in empty
 * cells between ink. A ball of radius r = gap / 2 finds the areas, by its
 * reach in the signed distance from the ink (the trapped ball): an opening up
 * to `gap` closes, one of `gap` + 2 or more stays open, and one between may
 * do either. It closes only between areas that each reach a signed distance
 * over r + max(1.25, r / 2), so a band of about one width holds together
 * where it slants or curves. `opt.pyramid` (default 4, from 1 to 8) is how many balls are
 * tried, each half the size of the one before, none under a radius of 0.5:
 * the smaller ones close smaller openings into smaller areas by the same
 * rule. Paper no ball marks is one region for each enclosed area. A neck in a
 * shape is an opening too and is cut by the same rule. The map's border is
 * not ink: between it and a line that points straight at it, only up to
 * floor((gap + 1) / 2) empty cells close. The rest is flooded widest first,
 * paper before ink (a watershed), so areas meet where an opening is
 * narrowest. Cost: w x h for each ball.
 */
function inkRegions(inkMap, opt = {}) {
  const { w, h, data } = inkMap || {};
  if (!(Number.isInteger(w) && w >= 1 && Number.isInteger(h) && h >= 1 && data instanceof Float32Array && data.length === w * h)) {
    throw new TypeError('inkRegions: inkMap must be a map, such as fill(w, h, 0) of core/maps.js makes');
  }
  const { gap = 4, expandToSpine = true, pyramid = 4 } = opt;
  if (!(Number.isFinite(gap) && gap >= 0)) throw new RangeError(`inkRegions: gap must be a finite number of cells, 0 or more, got ${gap}`);
  if (typeof expandToSpine !== 'boolean') throw new TypeError(`inkRegions: expandToSpine must be true or false, got ${typeof expandToSpine}`);
  if (!(Number.isInteger(pyramid) && pyramid >= 1 && pyramid <= 8)) throw new RangeError(`inkRegions: pyramid must be a whole number from 1 to 8, got ${pyramid}`);
  const n = w * h;
  for (let p = 0; p < n; p++) if (!Number.isFinite(data[p])) throw new RangeError(`inkRegions: cell (${p % w}, ${Math.floor(p / w)}) must be finite, got ${data[p]}`);
  const s = distance(inkMap, { signed: true }).data, label = new Int32Array(n).fill(-1);
  let count = 0;
  // With one kind of cell every distance is infinite, and nothing is left to cut.
  if (s[0] === Infinity) { label.fill(0); count = 1; }
  else if (s[0] !== -Infinity) count = floodInk(s, label, w, h, gap, expandToSpine, pyramid);
  const order = new Int32Array(count).fill(-1), held = [];
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      if (label[p] === -1) continue;
      let k = order[label[p]];
      if (k === -1) { k = order[label[p]] = held.length; held.push({ cells: 0, x: 0, y: 0, x0: x, y0: y, x1: x, y1: y }); }
      label[p] = k;
      const r = held[k];
      r.cells++; r.x += x; r.y += y; r.y1 = y;
      if (x < r.x0) r.x0 = x;
      if (x > r.x1) r.x1 = x;
    }
  }
  const found = held.map((r) => ({
    share: r.cells / n,
    centre: [(r.x / r.cells + 0.5) / w, (r.y / r.cells + 0.5) / h],
    box: [r.x0 / w, r.y0 / h, (r.x1 + 1) / w, (r.y1 + 1) / h],
  }));
  const at = (u, v) => label[Math.min(h - 1, Math.max(0, Math.floor(v * h))) * w + Math.min(w - 1, Math.max(0, Math.floor(u * w)))];
  return { cols: w, rows: h, label, regions: found, at };
}

/** Write inkRegions' areas into `label` (-1 at every cell) from the finite signed distance `s`, and return how many there are. */
function floodInk(s, label, w, h, gap, expandToSpine, pyramid) {
  const n = w * h, queue = new Int32Array(n), seen = new Uint8Array(n);
  let count = 0, pass = 0;
  // Mark the pieces of {s > r} that hold no area yet and reach past `peak`:
  // on the grid, s wavers by over 1 along a slanted or curved band of one
  // width, which must not cut it. Cells join through their sides: corners leak through diagonal lines.
  const mark = (r, peak) => {
    pass++;
    for (let first = 0; first < n; first++) {
      if (seen[first] === pass || !(s[first] > r)) continue;
      let end = 0, top = 0, marked = false;
      const add = (q) => { if (seen[q] !== pass && s[q] > r) { seen[q] = pass; queue[end++] = q; } };
      add(first);
      for (let i = 0; i < end; i++) {
        const p = queue[i], x = p % w;
        if (s[p] > top) top = s[p];
        if (label[p] !== -1) marked = true;
        if (x > 0) add(p - 1);
        if (x < w - 1) add(p + 1);
        if (p >= w) add(p - w);
        if (p < n - w) add(p + w);
      }
      if (marked || !(top > peak)) continue;
      for (let i = 0; i < end; i++) label[queue[i]] = count;
      count++;
    }
  };
  for (let k = 0, r = gap / 2; k < pyramid && r >= 0.5; k++, r /= 2) mark(r, r + Math.max(1.25, r / 2));
  mark(0, 0);

  // Grow the areas through one queue for each level of distance, first in
  // first out. Levels only rise and a cell enters once, so the cost is linear.
  let top = -Infinity, low = Infinity;
  for (let p = 0; p < n; p++) { if (s[p] > top) top = s[p]; if (s[p] < low) low = s[p]; }
  const scale = Math.min(8, 2 * n / Math.max(1, top - low));
  const levelOf = (p) => Math.floor((top - s[p]) * scale);
  const last = Math.floor((top - low) * scale), head = new Int32Array(last + 1).fill(-1), tail = new Int32Array(last + 1), next = queue;
  const push = (p, level) => {
    next[p] = -1;
    if (head[level] === -1) head[level] = p; else next[tail[level]] = p;
    tail[level] = p;
  };
  for (let p = 0; p < n; p++) if (label[p] !== -1) push(p, levelOf(p));
  let level = 0;
  const grow = (p, q) => {
    if (label[q] !== -1 || (!expandToSpine && s[q] < 0)) return;
    label[q] = label[p];
    push(q, Math.max(level, levelOf(q)));
  };
  for (; level <= last; level++) {
    for (let p = head[level]; p !== -1; p = next[p]) {
      const x = p % w;
      if (x > 0) grow(p, p - 1);
      if (x < w - 1) grow(p, p + 1);
      if (p >= w) grow(p, p - w);
      if (p < n - w) grow(p, p + w);
    }
  }
  return count;
}

/**
 * Seam-free per-triangle 2.5D raster warping of `source` (a solved image,
 * `{ w, h, channels, data }`, or a 2D `OffscreenCanvas`/`HTMLCanvasElement`
 * such as a `medium.js` sprite) from `restMesh` (`{ points, triangles }`) to
 * deformed `points`. Shared interior edges follow an exact top-left ownership
 * rule over continuous UV interpolation (zero interior seams), while exterior
 * boundary edges apply analytical half-pixel anti-aliased coverage and
 * straight-alpha-weighted bilinear sampling.
 */
function drawMesh(g, source, restMesh, points, opt = {}) {
  if (opt !== undefined && (!opt || typeof opt !== 'object' || Array.isArray(opt))) {
    throw new TypeError('drawMesh: opt must be an options object');
  }
  if (!restMesh || !Array.isArray(restMesh.points) || restMesh.points.length < 3 || !Array.isArray(restMesh.triangles) || restMesh.triangles.length === 0) {
    throw new TypeError('drawMesh: restMesh must be { points, triangles } with at least 3 points and 1 triangle');
  }
  const rest = restMesh.points, V = rest.length;
  for (let i = 0; i < V; i++) {
    const p = rest[i];
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new TypeError('drawMesh: restMesh.points must be finite [x, y] pairs');
    }
  }
  if (!Array.isArray(points) || points.length !== V) {
    throw new TypeError('drawMesh: points must have one finite [x, y] per restMesh point');
  }
  for (let i = 0; i < V; i++) {
    const p = points[i];
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new TypeError('drawMesh: points must be finite [x, y] pairs');
    }
  }
  for (const tri of restMesh.triangles) {
    if (!Array.isArray(tri) || tri.length !== 3 || !tri.every((k) => Number.isInteger(k) && k >= 0 && k < V)) {
      throw new TypeError('drawMesh: each triangle must be three valid indices into restMesh.points');
    }
  }
  const isImg = Boolean(source && source.data instanceof Uint8Array && Number.isInteger(source.w) && source.w > 0 && Number.isInteger(source.h) && source.h > 0 && [1, 3, 4].includes(source.channels) && source.data.length === source.w * source.h * source.channels);
  const isCanvas = Boolean(!isImg && source && Number.isInteger(source.width) && source.width > 0 && Number.isInteger(source.height) && source.height > 0 && typeof source.getContext === 'function');
  if (!isImg && !isCanvas) {
    throw new TypeError('drawMesh: source must be a solved image, { w, h, channels, data }, or a 2D canvas/OffscreenCanvas');
  }
  const sw = isImg ? source.w : source.width, sh = isImg ? source.h : source.height;
  const { box = [0, 0, sw, sh], uvs = null, smoothing = true, filter, alpha = 1 } = opt;
  if (!(Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)) {
    throw new RangeError('drawMesh: box must be [x, y, w, h] with positive width and height');
  }
  if (uvs !== null) {
    if (!Array.isArray(uvs) || uvs.length !== V || !uvs.every((u) => Array.isArray(u) && u.length === 2 && Number.isFinite(u[0]) && Number.isFinite(u[1]))) {
      throw new TypeError('drawMesh: uvs must be one finite [u, v] pair per restMesh point');
    }
  }
  if (typeof smoothing !== 'boolean') throw new TypeError('drawMesh: smoothing must be true or false');
  if (filter !== undefined && filter !== 'bilinear' && filter !== 'nearest') {
    throw new RangeError(`drawMesh: filter must be 'bilinear' or 'nearest', got ${JSON.stringify(filter)}`);
  }
  if (!(Number.isFinite(alpha) && alpha >= 0 && alpha <= 1)) {
    throw new RangeError(`drawMesh: alpha must be in [0, 1], got ${alpha}`);
  }
  const useSmooth = filter !== undefined ? filter === 'bilinear' : smoothing;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [a, b, c] of restMesh.triangles) {
    for (const k of [a, b, c]) {
      const px = points[k][0], py = points[k][1];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }

  const canvas = g && g.canvas;
  if (!canvas || typeof g.drawImage !== 'function') {
    if (!g || g.kind !== 'vector') return;
    try {
      if (maxX > minX && maxY > minY) g.drawImage({ width: sw, height: sh }, minX, minY, maxX - minX, maxY - minY);
      else g.drawImage({ width: sw, height: sh }, 0, 0, 0, 0);
      return;
    } catch {
      throw new Error('drawMesh: a vector surface has no pixels, so it cannot warp an image. Call drawMesh under if (g.canvas) so the SVG keeps the marks alone, or declare outputs: ["raster"]');
    }
  }
  if (!(maxX > minX && maxY > minY) || alpha === 0) return;

  let sn = 4, sdata;
  if (isImg) {
    sn = source.channels;
    sdata = source.data;
  } else {
    const sctx = source.getContext('2d');
    if (!sctx || typeof sctx.getImageData !== 'function') {
      throw new Error('drawMesh: source canvas 2d context does not support getImageData');
    }
    sdata = sctx.getImageData(0, 0, sw, sh).data;
  }

  const su = new Float64Array(V), sv = new Float64Array(V);
  const [bx, by, bw, bh] = box;
  for (let i = 0; i < V; i++) {
    su[i] = (uvs ? uvs[i][0] : (rest[i][0] - bx) / bw) * sw;
    sv[i] = (uvs ? uvs[i][1] : (rest[i][1] - by) / bh) * sh;
  }

  const hasMatrix = typeof g.getTransform === 'function' && typeof g.setTransform === 'function';
  const M = hasMatrix ? g.getTransform() : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const dx = new Float64Array(V), dy = new Float64Array(V);
  let dMinX = Infinity, dMinY = Infinity, dMaxX = -Infinity, dMaxY = -Infinity;
  for (let i = 0; i < V; i++) {
    const px = points[i][0], py = points[i][1];
    const tx = M.a * px + M.c * py + M.e, ty = M.b * px + M.d * py + M.f;
    dx[i] = tx; dy[i] = ty;
    if (tx < dMinX) dMinX = tx;
    if (tx > dMaxX) dMaxX = tx;
    if (ty < dMinY) dMinY = ty;
    if (ty > dMaxY) dMaxY = ty;
  }

  const x0 = hasMatrix ? Math.max(0, Math.floor(dMinX - 1)) : Math.floor(dMinX - 1);
  const y0 = hasMatrix ? Math.max(0, Math.floor(dMinY - 1)) : Math.floor(dMinY - 1);
  const x1 = hasMatrix ? Math.min(canvas.width, Math.ceil(dMaxX + 1)) : Math.ceil(dMaxX + 1);
  const y1 = hasMatrix ? Math.min(canvas.height, Math.ceil(dMaxY + 1)) : Math.ceil(dMaxY + 1);
  const pw = x1 - x0, ph = y1 - y0;
  if (pw <= 0 || ph <= 0) return;

  const edgeCounts = new Map();
  const edgeKey = (i, j) => (i < j ? i * V + j : j * V + i);
  for (const [a, b, c] of restMesh.triangles) {
    for (const [i, j] of [[a, b], [b, c], [c, a]]) {
      const k = edgeKey(i, j);
      edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
    }
  }
  const topLeft = (xA, yA, xB, yB) => {
    const ey = yB - yA, ex = xB - xA;
    return ey < 0 || (ey === 0 && ex > 0);
  };

  const patch = sibling(canvas, pw, ph);
  if (!patch) throw new Error('drawMesh: this surface\'s canvas has no document and there is no OffscreenCanvas');
  const attrs = typeof g.getContextAttributes === 'function' ? g.getContextAttributes() : {};
  const pg = patch.getContext('2d', { willReadFrequently: attrs.willReadFrequently });
  const imgData = pg.createImageData(pw, ph);
  const dst = imgData.data;

  const sampleTex = (u, v) => {
    const sx = Math.min(sw - 1, Math.max(0, u - 0.5));
    const sy = Math.min(sh - 1, Math.max(0, v - 0.5));
    if (!useSmooth) {
      const ix = Math.round(sx), iy = Math.round(sy), o = (iy * sw + ix) * sn;
      if (sn === 1) { const g0 = sdata[o]; return [g0, g0, g0, 255]; }
      return [sdata[o], sdata[o + 1], sdata[o + 2], sn === 4 ? sdata[o + 3] : 255];
    }
    const ix0 = Math.floor(sx), iy0 = Math.floor(sy);
    const ix1 = Math.min(sw - 1, ix0 + 1), iy1 = Math.min(sh - 1, iy0 + 1);
    const fx = sx - ix0, fy = sy - iy0;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    const o00 = (iy0 * sw + ix0) * sn, o10 = (iy0 * sw + ix1) * sn, o01 = (iy1 * sw + ix0) * sn, o11 = (iy1 * sw + ix1) * sn;
    if (sn === 1) {
      const gVal = sdata[o00] * w00 + sdata[o10] * w10 + sdata[o01] * w01 + sdata[o11] * w11;
      return [gVal, gVal, gVal, 255];
    }
    if (sn === 3) {
      return [
        sdata[o00] * w00 + sdata[o10] * w10 + sdata[o01] * w01 + sdata[o11] * w11,
        sdata[o00 + 1] * w00 + sdata[o10 + 1] * w10 + sdata[o01 + 1] * w01 + sdata[o11 + 1] * w11,
        sdata[o00 + 2] * w00 + sdata[o10 + 2] * w10 + sdata[o01 + 2] * w01 + sdata[o11 + 2] * w11,
        255,
      ];
    }
    // Straight-alpha weighted bilinear interpolation so transparent pixels never bleed dark halos.
    const a00 = sdata[o00 + 3] * w00, a10 = sdata[o10 + 3] * w10, a01 = sdata[o01 + 3] * w01, a11 = sdata[o11 + 3] * w11;
    const aSum = a00 + a10 + a01 + a11;
    if (aSum <= 0) return [0, 0, 0, 0];
    return [
      (sdata[o00] * a00 + sdata[o10] * a10 + sdata[o01] * a01 + sdata[o11] * a11) / aSum,
      (sdata[o00 + 1] * a00 + sdata[o10 + 1] * a10 + sdata[o01 + 1] * a01 + sdata[o11 + 1] * a11) / aSum,
      (sdata[o00 + 2] * a00 + sdata[o10 + 2] * a10 + sdata[o01 + 2] * a01 + sdata[o11 + 2] * a11) / aSum,
      aSum,
    ];
  };

  for (const tri of restMesh.triangles) {
    let [ia, ib, ic] = tri;
    let ax = dx[ia] - x0, ay = dy[ia] - y0, bx1 = dx[ib] - x0, by1 = dy[ib] - y0, cx = dx[ic] - x0, cy = dy[ic] - y0;
    let det = (bx1 - ax) * (cy - ay) - (cx - ax) * (by1 - ay);
    if (Math.abs(det) < 1e-9) continue;
    if (det < 0) {
      [ib, ic] = [ic, ib];
      [bx1, by1, cx, cy] = [cx, cy, bx1, by1];
      det = -det;
    }
    const invDet = 1 / det;
    const ext0 = edgeCounts.get(edgeKey(ib, ic)) === 1;
    const ext1 = edgeCounts.get(edgeKey(ic, ia)) === 1;
    const ext2 = edgeCounts.get(edgeKey(ia, ib)) === 1;
    const len0 = ext0 ? Math.hypot(cx - bx1, cy - by1) : 1;
    const len1 = ext1 ? Math.hypot(ax - cx, ay - cy) : 1;
    const len2 = ext2 ? Math.hypot(bx1 - ax, by1 - ay) : 1;
    const tl0 = topLeft(bx1, by1, cx, cy), tl1 = topLeft(cx, cy, ax, ay), tl2 = topLeft(ax, ay, bx1, by1);
    const pad = ext0 || ext1 || ext2 ? 1 : 0;
    const tx0 = Math.max(0, Math.floor(Math.min(ax, bx1, cx) - pad));
    const ty0 = Math.max(0, Math.floor(Math.min(ay, by1, cy) - pad));
    const tx1 = Math.min(pw - 1, Math.ceil(Math.max(ax, bx1, cx) + pad));
    const ty1 = Math.min(ph - 1, Math.ceil(Math.max(ay, by1, cy) + pad));
    const uA = su[ia], vA = sv[ia], uB = su[ib], vB = sv[ib], uC = su[ic], vC = sv[ic];
    const dw0x = by1 - cy, dw0y = cx - bx1;
    const dw1x = cy - ay, dw1y = ax - cx;

    for (let py = ty0; py <= ty1; py++) {
      const sy = py + 0.5;
      let w0 = dw0x * (tx0 + 0.5 - cx) + dw0y * (sy - cy);
      let w1 = dw1x * (tx0 + 0.5 - cx) + dw1y * (sy - cy);
      for (let px = tx0; px <= tx1; px++, w0 += dw0x, w1 += dw1x) {
        const w2 = det - w0 - w1;
        let cov = 1;
        if (ext0) { const d = w0 / len0 + 0.5; if (d <= 0) continue; if (d < cov) cov = d; }
        else if (!(w0 > 0 || (w0 === 0 && tl0))) continue;
        if (ext1) { const d = w1 / len1 + 0.5; if (d <= 0) continue; if (d < cov) cov = d; }
        else if (!(w1 > 0 || (w1 === 0 && tl1))) continue;
        if (ext2) { const d = w2 / len2 + 0.5; if (d <= 0) continue; if (d < cov) cov = d; }
        else if (!(w2 > 0 || (w2 === 0 && tl2))) continue;

        const b0 = w0 * invDet, b1 = w1 * invDet, b2 = 1 - b0 - b1;
        const [r, gCol, b, a] = sampleTex(b0 * uA + b1 * uB + b2 * uC, b0 * vA + b1 * vB + b2 * vC);
        const srcA = (a * cov) / 255;
        if (srcA <= 0) continue;
        const o = (py * pw + px) * 4;
        const dstA = dst[o + 3] / 255;
        if (dstA <= 0 || srcA >= 1) {
          dst[o] = Math.round(r);
          dst[o + 1] = Math.round(gCol);
          dst[o + 2] = Math.round(b);
          dst[o + 3] = Math.round(srcA * 255);
        } else {
          const outA = srcA + dstA * (1 - srcA);
          dst[o] = Math.round((r * srcA + dst[o] * dstA * (1 - srcA)) / outA);
          dst[o + 1] = Math.round((gCol * srcA + dst[o + 1] * dstA * (1 - srcA)) / outA);
          dst[o + 2] = Math.round((b * srcA + dst[o + 2] * dstA * (1 - srcA)) / outA);
          dst[o + 3] = Math.round(outA * 255);
        }
      }
    }
  }

  pg.putImageData(imgData, 0, 0);
  g.save();
  try {
    if (alpha < 1) g.globalAlpha = (typeof g.globalAlpha === 'number' ? g.globalAlpha : 1) * alpha;
    if (hasMatrix) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.imageSmoothingEnabled = false;
      g.drawImage(patch, x0, y0);
    } else {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(patch, x0, y0, pw, ph);
    }
  } finally {
    g.restore();
  }
}

module.exports = { check, digest, inflateRaw, solved, describe, sample, tone, toneField, fit, show, drawMesh, sharpen, inpaintMask, clusters, palette, values, structureField, regions, inkRegions, MAX_PIXELS };
