// Rendering: one piece, several outputs.
//
// The design box never changes. Aspect ratio, device scale and output medium are
// render-time choices -- which is the whole reason one piece can serve a page, a
// video, a print and a plotter without being written four times.
//
// `draw(surface, state, t)` receives a surface, not a canvas context, so the
// SAME drawing code reaches a screen, an offscreen buffer at print scale, a
// deterministic frame sequence and an SVG document. Every surface here is
// Canvas2D-shaped, because the platform already has a drawing vocabulary and
// inventing a second one would buy nothing.

'use strict';

const { validate, frameT, frameCount, frameDen, clockAt, solve } = require('./piece.js');
const { VectorSurface } = require('./surface-vector.js');
const { weave, develop, shutterSpec, shutterValue } = require('./finish.js');
const { toLinear } = require('./colour.js');
const { sibling } = require('./layer.js');
// Lazy-loaded on GPU render paths so default reach() callers omit it automatically.
function loadHeadlessGpu() {
  const mod = './webgpu-preview.js';
  return require(mod).createHeadlessGpu;
}

// An 8-bit sRGB level in linear light, and the first level to try for a linear
// value, so an average encodes to its nearest level without a power per pixel.
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
const STEPS = 4096;
const LEVEL = new Uint8Array(STEPS);
for (let i = 0, b = 0; i < STEPS; i++) {
  while (b < 255 && LINEAR[b + 1] <= i / (STEPS - 1)) b++;
  LEVEL[i] = b;
}
const encoded = (v) => {
  let b = LEVEL[Math.min(STEPS - 1, Math.floor(v * (STEPS - 1)))];
  while (b < 255 && v > (LINEAR[b] + LINEAR[b + 1]) / 2) b++;
  return b;
};

// One scratch canvas and sum per solve and size, as the finish keeps its tile.
const EXPOSURES = new WeakMap();

/** Radical-inverse Halton coordinate in (0, 1) for 1-based sample index `i` in `base`. */
function halton(i, base) {
  let f = 1, r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) {
    f /= base;
    r += f * (n % base);
  }
  return r;
}

/** Compact manifest encoding of the shutter used when exporting `piece`, or undefined at S=1. */
function exportShutter(piece, override) {
  if (piece && piece.play) return undefined;
  const raw = override !== undefined ? override : (piece && piece.finish && piece.finish.shutter);
  return raw !== undefined && raw !== null ? shutterValue(shutterSpec(raw, 'render: shutter', true)) : undefined;
}

/**
 * Evaluate `draw` across `spec.samples` stratified (sub-time, Halton sub-pixel)
 * samples over `spec.angle` degrees and lay their average in linear light on `g`.
 * `clock.frame`, the weave and a box timeline's box stay the frame's own, so a
 * piece stepped by frame holds temporally still while still gaining spatial AA.
 */
function expose(g, piece, solved, tt, clock, scale, spec, createCanvas) {
  const { width: W, height: H } = g.canvas;
  let x = EXPOSURES.get(solved);
  if (!x || x.W !== W || x.H !== H || x.doc !== (createCanvas || g.canvas.ownerDocument)) {
    const canvas = createCanvas ? createCanvas(W, H) : sibling(g.canvas, W, H);
    if (!canvas) throw new Error('render: this environment has no canvas to expose a shutter on');
    // A frame worker whose page shutter canvas was promoted to the GPU during the
    // lead frames (core/film.js) asks for willReadFrequently: false so its
    // OffscreenCanvas rasterises on the GPU too; plain shutters stay in memory.
    x = { W, H, doc: createCanvas || g.canvas.ownerDocument, canvas, g: canvas.getContext('2d', { willReadFrequently: globalThis.__artifexWorkerShutterGpu !== true }), sum: new Float32Array(W * H * 4) };
    EXPOSURES.set(solved, x);
  }
  if (globalThis.__artifexLeadExposure) globalThis.__artifexLeadExposure.g = x.g;
  const { sum } = x;
  sum.fill(0);
  const n = spec.samples, duty = spec.angle / 360;
  // The bare count keeps 0.1.0's sampling: n instants from the frame's own, k / n of a half-frame apart.
  const timed = spec.legacy || !!(piece.time && duty > 0 && (piece.time.loop || clock.frames > 1));
  const den = timed ? frameDen(piece) : 1;
  const last = piece.time && !piece.time.loop ? (clock.frames - 1) / clock.hz : Infinity;
  const canJitter = !spec.legacy && spec.jitter > 0 && typeof x.g.translate === 'function';
  // Halton offsets less their mean, so the picture does not shift against S=1.
  const hx = new Float64Array(n), hy = new Float64Array(n);
  if (canJitter) {
    for (let k = 0; k < n; k++) { hx[k] = halton(k + 1, 2); hy[k] = halton(k + 1, 3); }
    const mx = hx.reduce((a, v) => a + v, 0) / n, my = hy.reduce((a, v) => a + v, 0) / n;
    for (let k = 0; k < n; k++) { hx[k] = spec.jitter * (hx[k] - mx); hy[k] = spec.jitter * (hy[k] - my); }
  }
  const den9 = new Float64Array(9), around = globalThis.__artifexShutterShift;
  for (let k = 0; k < n; k++) {
    const open = spec.legacy ? (k / n) * 0.5 : timed ? ((k + 0.5) / n) * duty : 0;
    const sx = hx[k], sy = hy[k];
    const wx = [Math.max(0, Math.min(1, W + sx) - Math.max(0, sx)), 1, Math.max(0, Math.min(W, W + sx) - Math.max(W - 1, sx))];
    const wy = [Math.max(0, Math.min(1, H + sy) - Math.max(0, sy)), 1, Math.max(0, Math.min(H, H + sy) - Math.max(H - 1, sy))];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) den9[r * 3 + c] += wx[c] * wy[r];
    x.g.setTransform(1, 0, 0, 1, 0, 0);
    x.g.clearRect(0, 0, W, H);
    x.g.save();
    if (sx !== 0 || sy !== 0) x.g.translate(sx, sy);
    x.g.scale(scale, scale);
    try {
      if (piece.finish) weave(x.g, piece, solved, clock.frame);
      const subT = timed ? Math.min(1, tt + open / den) : tt;
      const subClock = timed ? { ...clock, seconds: Math.min(last, clock.seconds + open / clock.hz) } : clock;
      // A picture made of pixels lands on whole ones, so filled solids (core/raster3d.js) shift inside their own frame.
      globalThis.__artifexShutterShift = [sx, sy];
      piece.draw(x.g, solved.state, subT, subClock);
    } finally {
      // A frame exposed inside another one's draw gives that one its shift back.
      if (around === undefined) delete globalThis.__artifexShutterShift; else globalThis.__artifexShutterShift = around;
      x.g.restore();
    }
    const d = x.g.getImageData(0, 0, W, H).data;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255;
      sum[i] += LINEAR[d[i]] * a;
      sum[i + 1] += LINEAR[d[i + 1]] * a;
      sum[i + 2] += LINEAR[d[i + 2]] * a;
      sum[i + 3] += a;
    }
  }
  const out = x.g.createImageData(W, H), o = out.data;
  for (let py = 0, i = 0; py < H; py++) {
    const ry = (py === 0 ? 0 : py === H - 1 ? 2 : 1) * 3;
    for (let px = 0; px < W; px++, i += 4) {
      const a = sum[i + 3];
      if (a <= 0) continue;
      o[i] = encoded(sum[i] / a);
      o[i + 1] = encoded(sum[i + 1] / a);
      o[i + 2] = encoded(sum[i + 2] / a);
      o[i + 3] = Math.min(255, Math.round((a / den9[ry + (px === 0 ? 0 : px === W - 1 ? 2 : 1)]) * 255));
    }
  }
  x.g.setTransform(1, 0, 0, 1, 0, 0);
  x.g.putImageData(out, 0, 0);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(x.canvas, 0, 0);
  g.restore();
}

/**
 * Draw one frame onto any Canvas2D-shaped surface.
 *
 * `scale` is device units per design unit. Any positive finite scale is valid;
 * the destination surface determines the available output resolution.
 * `reducedMotion` tells a piece with play, through its clock, that idle motion
 * should hold still.
 *
 * Note for authors: do not multiply every stochastic frequency by `scale`.
 * Macro composition must be invariant under resolution; only micro-detail
 * bandwidth may rise with it.
 */
function drawFrame(surface, piece, solved, t, opt = {}) {
  const scale = opt.scale === undefined ? 1 : opt.scale;
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('render: scale must be a positive finite number');
  const tt = frameT(piece, t);
  const clock = clockAt(piece, t, opt);
  // A declared finish needs pixels; live interactive play skips it so the live page stays fast.
  const film = !!(piece.finish && surface.canvas && (!piece.play || opt.export));
  // Export supersampling (`opt.shutter`, or `piece.finish.shutter` under `opt.export`); live preview stays at S=1.
  const rawShutter = opt.shutter !== undefined ? opt.shutter : (opt.export && piece.finish ? piece.finish.shutter : null);
  const shutter = rawShutter !== null && rawShutter !== undefined ? shutterSpec(rawShutter, 'render: shutter', true) : null;
  // As in 0.1.0, a bare count blurs only a piece with a timeline.
  if (shutter && surface.canvas && !piece.play && (piece.time || !shutter.legacy)) {
    expose(surface, piece, solved, tt, clock, scale, shutter, opt.createCanvas);
    if (film) develop(surface, piece, solved, clock.frame, scale);
    return tt;
  }
  if (surface.save) surface.save();
  if (scale !== 1 && surface.scale) surface.scale(scale, scale);
  try {
    if (film) weave(surface, piece, solved, clock.frame);
    piece.draw(surface, solved.state, tt, clock);
  } finally {
    if (surface.restore) surface.restore();
  }
  if (film) develop(surface, piece, solved, clock.frame, scale);
  return tt;
}

drawFrame.gpu = async function drawFrameGpu(surface, piece, solved, t, opt = {}) {
  const renderScale = opt.scale ?? 1;
  if (!Number.isFinite(renderScale) || renderScale <= 0) throw new Error('render: scale must be a positive finite number');
  const dims = () => {
    const width = surface && surface.canvas && Number.isInteger(surface.canvas.width) && surface.canvas.width > 0
      ? surface.canvas.width
      : Math.max(1, Math.round(piece.size.w * renderScale));
    const height = surface && surface.canvas && Number.isInteger(surface.canvas.height) && surface.canvas.height > 0
      ? surface.canvas.height
      : Math.max(1, Math.round(piece.size.h * renderScale));
    return { width, height };
  };
  const cpuFrame = () => {
    const { width, height } = dims();
    const qt = drawFrame(surface, piece, solved, t, opt);
    const data = surface && typeof surface.getImageData === 'function'
      ? surface.getImageData(0, 0, width, height).data
      : null;
    return { width, height, t: qt, format: 'canvas2d', data };
  };
  if (!piece || !piece.preview) {
    if (opt.requireGpu) throw new Error('render: piece has no GPU preview');
    return cpuFrame();
  }
  const { width, height } = dims();
  const gpuArg = opt.gpuSession || opt.gpu;
  let session = null, owned = false;
  if (gpuArg && typeof gpuArg.renderPiece === 'function') {
    session = gpuArg;
  } else if (gpuArg && typeof gpuArg.requestAdapter === 'function') {
    try {
      const createHeadlessGpu = loadHeadlessGpu();
      session = await createHeadlessGpu({ gpu: gpuArg, timeoutMs: opt.timeoutMs, allowFallback: Boolean(opt.allowFallback) });
      owned = true;
    } catch (err) {
      if (opt.fallback === 'cpu') return cpuFrame();
      throw err;
    }
  } else if (opt.fallback === 'cpu') {
    return cpuFrame();
  } else {
    throw new TypeError('render: drawFrame.gpu requires opt.gpu (createHeadlessGpu session or navigator.gpu)');
  }
  try {
    const useFinish = Boolean(piece.finish && (!piece.play || opt.export));
    const rawShutter = opt.shutter !== undefined ? opt.shutter : (opt.export && piece.finish ? piece.finish.shutter : null);
    const res = await session.renderPiece(piece, solved, t, width, height, {
      finish: useFinish,
      shutter: rawShutter,
      readLinear: Boolean(opt.readLinear),
      reducedMotion: opt.reducedMotion,
      focus: opt.focus,
    });
    if (surface && typeof surface.putImageData === 'function') {
      const img = typeof surface.createImageData === 'function'
        ? surface.createImageData(width, height)
        : new ImageData(width, height);
      img.data.set(res.data);
      surface.putImageData(img, 0, 0);
    }
    return res;
  } finally {
    if (owned && session) session.dispose();
  }
};

/**
 * Render one frame as an SVG document.
 *
 * Refuses a piece that has not declared `vector`, by name. A piece may be
 * perfectly drawable as vector and still not have said so -- declaring it is
 * what makes the claim checkable, and a silently-wrong file is the failure this
 * whole design exists to avoid.
 */
function renderVector(piece, opt = {}) {
  const p = validate(piece);
  if (!p.outputs.includes('vector')) {
    throw new Error(
      `render: piece "${p.name}" has not declared vector output. Add outputs: `
      + `["raster", "vector"] if it draws only paths -- the vector surface will `
      + `then refuse any raster operation by name rather than dropping it.`,
    );
  }
  const solved = solve(p, opt.seed, opt.params);
  if (solved.stages.error) {
    const e = solved.stages.error;
    throw new Error(`render: build stage "${e.stage}" (${e.at + 1} of ${e.of}) threw: ${e.message}`);
  }
  // The playhead is only known here, so the recipe is completed here: solve()
  // has no idea which frame anyone is going to draw. `t` is the QUANTISED one
  // drawFrame returns, not the one that was asked for -- the recipe has to name
  // the frame that was actually drawn, or replaying it lands somewhere else.
  const g = new VectorSurface(p.size, { background: opt.background });
  const t = drawFrame(g, p, solved, opt.t === undefined ? 1 : opt.t);
  const manifest = { ...solved.manifest, t };
  g.setManifest(manifest);
  return { svg: g.toSVG(), marks: g.markCount, t, seed: solved.seed, stages: solved.stages, manifest };
}

/**
 * The playheads of every drawn frame, in order. One entry for a still.
 * A video export walks exactly this list: the frames are a property of the
 * piece, never of how fast the machine happened to be.
 *
 * Walk the shared frame lattice directly so export visits each drawn frame
 * once, using the same loop and endpoint conventions as drawing.
 */
function playheads(piece) {
  const p = validate(piece);
  const n = frameCount(p);
  if (n === 1) return [0];
  const den = frameDen(p);
  return Array.from({ length: n }, (_, i) => i / den);
}

/**
 * Render a validated piece's soundtrack offline, sample-exact against its frames.
 *
 * The soundtrack lasts `frames / hz` seconds: the frame grid, not the declared
 * duration, because a film holds whole frames and a soundtrack one frame longer
 * or shorter ends out of step with its picture. Resolves to the rendered
 * AudioBuffer, or to null when the piece declares no sound.
 *
 * `opt.OfflineAudioContext` defaults to the global one. Node has none, so a
 * caller outside a browser hands one in. `opt.sampleRate` defaults to 48000 and
 * `opt.channels` to 2.
 */
async function renderSound(piece, solved, opt = {}) {
  if (!piece.sound) return null;
  const Context = opt.OfflineAudioContext || globalThis.OfflineAudioContext;
  if (typeof Context !== 'function') {
    throw new Error('render: this environment has no OfflineAudioContext, so the soundtrack cannot be rendered');
  }
  const rate = opt.sampleRate || 48000;
  const frames = frameCount(piece);
  const duration = frames / piece.time.hz;
  const length = Math.round(duration * rate), loop = !!piece.time.loop;
  // A loop either folds its tail onto the start or warms the same graph for
  // a full cycle. Align the second start to the rounded sample boundary.
  const offset = piece.time.soundPreroll ? length : 0;
  const over = loop && !offset ? Math.min(length, Math.round(LOOP_TAIL * rate)) : 0;
  const ctx = new Context(opt.channels || 2, offset + length + over, rate);
  const timeline = { duration, frames, hz: piece.time.hz, loop };
  if (offset) timeline.cycleStarts = [0, offset / rate];
  await piece.sound(ctx, solved.state, timeline);
  const maxBoostDb = solved && solved.state && solved.state.cues && solved.state.cues.maxBoostDb !== undefined
    ? solved.state.cues.maxBoostDb
    : undefined;
  const tag = (b) => {
    if (b && maxBoostDb !== undefined) b.maxBoostDb = maxBoostDb;
    return b;
  };
  const rendered = await ctx.startRendering();
  if (!offset && !over) return tag(rendered);
  const channels = rendered.numberOfChannels;
  let buffer;
  if (typeof ctx.createBuffer === 'function') {
    buffer = ctx.createBuffer(channels, length, rate);
  } else {
    const planes = Array.from({ length: channels }, () => new Float32Array(length));
    buffer = { length, duration: length / rate, sampleRate: rate, numberOfChannels: channels, getChannelData: (c) => planes[c] };
  }
  for (let c = 0; c < channels; c++) {
    const all = rendered.getChannelData(c), data = buffer.getChannelData(c);
    data.set(all.subarray(offset, offset + length));
    for (let i = 0; i < over; i++) data[i] += all[length + i];
  }
  return tag(buffer);
}

// How much of a looping film's ring past its end is kept and laid over its
// start, in seconds; never more than the film's own length.
const LOOP_TAIL = 6;

module.exports = { drawFrame, renderVector, playheads, renderSound, exportShutter };
