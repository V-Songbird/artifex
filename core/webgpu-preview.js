'use strict';

// Optional WebGPU execution: approximate interactive pixel previews
// (`createPreview`) and opt-in headless `rgba16float` piece rendering plus
// `core/medium.js` compute/optical passes (`createHeadlessGpu`). Default CPU
// drawing and exports never call this module unless opted in.
const { frameT, frameCount, frameDen, clockAt } = require('./piece.js');
const { developLinear, shutterSpec } = require('./finish.js');

const UNIFORM_BYTES = 96;
const MAX_SIDE = 4096;
const MAX_PIXELS = 3840 * 2160;

// Public shader ABI. Pixel positions are raster pixel centers. Colors returned
// by artPixel are encoded sRGB; the preview is always opaque.
const HEADER = `
struct ArtInputs {
  size: vec2u,
  seed: u32,
  frame: u32,
  time: vec4f,
  values: array<vec4f, 4>,
}
@group(0) @binding(0) var<uniform> art: ArtInputs;
`;

// WGSL without its comments, a space in place of each. Block comments nest.
function uncommented(wgsl) {
  let code = '', depth = 0, line = false;
  for (const part of wgsl.split(/(\/\*|\*\/|\/\/|\n)/)) {
    if (line) line = part !== '\n';
    else if (part === '/*') depth++;
    else if (depth) depth -= part === '*/' ? 1 : 0;
    else if (part === '//') line = true;
    else { code += part; continue; }
    code += ' ';
  }
  return code;
}

// A shader written before 0.8.0 defines artifexPixel and reads artifex.<field>, so its frame says those names.
const framed = (wgsl, frame) => (/\bfn\s+artifexPixel\s*\(/.test(uncommented(wgsl))
  ? frame.replace(/\b([Aa]rt)(?=Pixel\b|Inputs\b|:)/g, '$1ifex') : frame);

function shaderSource(wgsl) {
  return framed(wgsl, HEADER) + wgsl + framed(wgsl, `
@vertex fn artVertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let positions = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(positions[index], 0, 1);
}
@fragment fn artFragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return vec4f(clamp(artPixel(position.xy), vec3f(0), vec3f(1)), 1);
}
`);
}

function dimensions(width, height, limits) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error('GPU preview requires integer dimensions up to 4096 per side and 8294400 pixels');
  }
  if (limits && (width > limits.maxTextureDimension2D || height > limits.maxTextureDimension2D
    || limits.maxBufferSize < UNIFORM_BYTES || limits.maxUniformBufferBindingSize < UNIFORM_BYTES)) {
    throw new Error('GPU device limits cannot support this preview');
  }
}

function finiteFloat(value, name) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new Error('GPU preview ' + name + ' must be a finite float32 value');
  }
  return value;
}

function uniformData(piece, solved, t, width, height) {
  dimensions(width, height);
  const qt = frameT(piece, t), clock = clockAt(piece, t);
  if (!Number.isInteger(clock.frame) || clock.frame < 0 || clock.frame > 0xffffffff) {
    throw new Error('GPU preview frame must fit an unsigned 32-bit integer');
  }
  const values = piece.preview.uniforms(solved.state, qt, clock);
  if (!(Array.isArray(values) || values instanceof Float32Array) || values.length > 16) {
    throw new Error('GPU preview uniforms must return an array or Float32Array of at most 16 numbers');
  }
  const data = new ArrayBuffer(UNIFORM_BYTES);
  const uints = new Uint32Array(data), floats = new Float32Array(data);
  uints.set([width, height, solved.seed, clock.frame]);
  // solve() already normalizes explicit seed overrides with >>> 0. Reuse that
  // exact resolved seed: the GPU never applies a second author-facing mapping.
  floats.set([finiteFloat(qt, 'playhead'), finiteFloat(clock.seconds, 'seconds'),
    finiteFloat(piece.size.w, 'design width'), finiteFloat(piece.size.h, 'design height')], 4);
  for (let i = 0; i < values.length; i++) floats[8 + i] = finiteFloat(values[i], 'uniform ' + i);
  return { data, t: qt, clock };
}

/**
 * A session permits one render at a time. The caller coalesces interaction
 * requests and supplies isCurrent(), checked before submission and presentation.
 * Injection points are also useful to hosts with their own canvas lifecycle.
 */
function createPreview({ gpu, createCanvas, now = () => performance.now(), onLoss = () => {},
  timeoutMs = 10000 } = {}) {
  let device = null, canvas = null, context = null, buffer = null, pipeline = null, binding = null;
  let disposed = false, busy = false, initialized = false, descriptor = null, failure = null;
  let generation = 0, initializationMs = 0;
  const cancellations = new Set();

  function dispose() {
    if (disposed) return;
    disposed = true;
    generation++;
    for (const cancel of cancellations) cancel();
    cancellations.clear();
    if (context) context.unconfigure();
    if (buffer) buffer.destroy();
    if (device) device.destroy();
    if (canvas) { canvas.width = 1; canvas.height = 1; }
    pipeline = null; binding = null; buffer = null; context = null; canvas = null;
  }

  function lost(message) {
    if (disposed) return;
    failure = message;
    dispose();
    onLoss(message);
  }

  async function bounded(promise, label, late = () => {}) {
    let timer, cancel, expired = false;
    const guarded = Promise.resolve(promise).then((value) => {
      if (expired || disposed) { late(value); throw new Error('GPU preview session was disposed'); }
      return value;
    });
    try {
      return await Promise.race([guarded, new Promise((resolve, reject) => {
        cancel = () => reject(new Error(failure || 'GPU preview session was disposed'));
        cancellations.add(cancel);
        if (disposed) { cancel(); return; }
        timer = setTimeout(() => { expired = true; reject(new Error('GPU preview ' + label + ' timed out')); }, timeoutMs);
      })]);
    } finally { clearTimeout(timer); cancellations.delete(cancel); }
  }

  async function initialize(piece, width, height) {
    if (!gpu) throw new Error('WebGPU is unavailable in this browser or context');
    const start = now();
    const adapter = await bounded(gpu.requestAdapter(), 'adapter request');
    if (!adapter) throw new Error('No usable WebGPU adapter was found');
    if ((adapter.info && adapter.info.isFallbackAdapter) || adapter.isFallbackAdapter) {
      throw new Error('The WebGPU adapter is a software fallback');
    }
    dimensions(width, height, adapter.limits);
    device = await bounded(adapter.requestDevice(), 'device request', (lateDevice) => lateDevice.destroy());
    device.lost.then((info) => lost('GPU device lost: ' + (info.message || info.reason || 'unknown reason')));
    device.addEventListener('uncapturederror', (event) => {
      if (event.preventDefault) event.preventDefault();
      lost('GPU error: ' + event.error.message);
    });
    dimensions(width, height, device.limits);
    canvas = createCanvas();
    context = canvas.getContext('webgpu');
    if (!context) throw new Error('A WebGPU canvas context could not be created');
    const format = gpu.getPreferredCanvasFormat();
    device.pushErrorScope('validation');
    device.pushErrorScope('out-of-memory');
    try {
      const module = device.createShaderModule({ code: shaderSource(piece.preview.wgsl) });
      const info = await bounded(module.getCompilationInfo(), 'shader compilation');
      const errors = info.messages.filter((message) => message.type === 'error');
      if (errors.length) throw new Error('GPU shader: ' + errors.map((message) => message.message).join('; '));
      const bindLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2,
        buffer: { type: 'uniform', minBindingSize: UNIFORM_BYTES } }] });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [bindLayout] });
      pipeline = await bounded(device.createRenderPipelineAsync({
        layout, vertex: { module, entryPoint: 'artVertex' },
        fragment: { module, entryPoint: 'artFragment', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      }), 'pipeline creation');
      buffer = device.createBuffer({ size: UNIFORM_BYTES, usage: 0x40 | 0x08 });
      binding = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer } }] });
      context.configure({ device, format, alphaMode: 'opaque', colorSpace: 'srgb' });
    } finally {
      const memoryError = await bounded(device.popErrorScope(), 'allocation validation');
      const validationError = await bounded(device.popErrorScope(), 'pipeline validation');
      if (memoryError || validationError) throw new Error('GPU initialization: ' + (memoryError || validationError).message);
    }
    initialized = true;
    descriptor = piece.preview;
    initializationMs = now() - start;
  }

  async function draw(piece, solved, t, width, height, { isCurrent = () => true, present } = {}) {
    if (disposed) throw new Error(failure || 'GPU preview session was disposed');
    if (busy) throw new Error('GPU preview already has a frame in flight');
    if (!piece.preview) throw new Error('This piece has no GPU preview');
    if (initialized && descriptor !== piece.preview) throw new Error('GPU preview session belongs to another piece');
    dimensions(width, height);
    busy = true;
    const ticket = generation, start = now(), wasCold = !initialized;
    try {
      // Capture the authored uniforms before the first asynchronous boundary.
      const inputs = uniformData(piece, solved, t, width, height);
      if (!initialized) await initialize(piece, width, height);
      if (disposed || ticket !== generation || !isCurrent()) return { stale: true };
      dimensions(width, height, device.limits);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      device.pushErrorScope('validation');
      device.pushErrorScope('out-of-memory');
      let submitted, finished;
      try {
        device.queue.writeBuffer(buffer, 0, inputs.data);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [{
          view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        }] });
        pass.setPipeline(pipeline); pass.setBindGroup(0, binding); pass.draw(3); pass.end();
        device.queue.submit([encoder.finish()]);
        submitted = now();
        await bounded(device.queue.onSubmittedWorkDone(), 'frame completion');
        finished = now();
      } finally {
        const memoryError = await bounded(device.popErrorScope(), 'frame allocation validation');
        const validationError = await bounded(device.popErrorScope(), 'frame validation');
        if (memoryError || validationError) throw new Error('GPU frame: ' + (memoryError || validationError).message);
      }
      if (disposed || ticket !== generation || !isCurrent()) return { stale: true };
      const validated = now();
      if (present) present(canvas);
      const presented = now();
      return { stale: false, t: inputs.t, cold: wasCold, initializationMs: wasCold ? initializationMs : 0,
        totalMs: presented - start, submitMs: submitted - start - (wasCold ? initializationMs : 0),
        queueMs: finished - submitted, validationMs: validated - finished, presentMs: presented - validated,
        allocationProxyBytes: width * height * 4 + UNIFORM_BYTES };
    } catch (error) {
      dispose();
      throw error;
    } finally { busy = false; }
  }

  return { draw, dispose, get disposed() { return disposed; } };
}

function linearShaderSource(wgsl) {
  return framed(wgsl, HEADER) + `
@group(1) @binding(0) var<uniform> artSubpixel: vec4f;
` + wgsl + framed(wgsl, `
fn artToLinear1(c: f32) -> f32 {
  return select(pow((c + 0.055) / 1.055, 2.4), c / 12.92, c <= 0.04045);
}
@vertex fn artVertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let positions = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(positions[index], 0, 1);
}
@fragment fn artFragmentLinear(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let srgb = clamp(artPixel(position.xy + artSubpixel.xy), vec3f(0.0), vec3f(1.0));
  return vec4f(artToLinear1(srgb.r), artToLinear1(srgb.g), artToLinear1(srgb.b), 1.0);
}
`);
}

const HEADLESS_RESOLVE_WGSL = `
struct ResolveParams {
  width: u32,
  height: u32,
  invSamples: f32,
  clearFirst: u32,
};
@group(0) @binding(0) var<uniform> RP: ResolveParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> accumLin: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> outRgba: array<u32>;

fn toSrgb1(c: f32) -> f32 {
  let v = clamp(c, 0.0, 1.0);
  return select(1.055 * pow(v, 1.0 / 2.4) - 0.055, 12.92 * v, v <= 0.0031308);
}

@compute @workgroup_size(16, 16)
fn resolveDirectSrgb(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= RP.width || gid.y >= RP.height) { return; }
  let lin = textureLoad(hdrTex, vec2i(gid.xy), 0);
  let r = u32(round(toSrgb1(lin.r) * 255.0));
  let g = u32(round(toSrgb1(lin.g) * 255.0));
  let b = u32(round(toSrgb1(lin.b) * 255.0));
  let a = u32(round(clamp(lin.a, 0.0, 1.0) * 255.0));
  outRgba[gid.y * RP.width + gid.x] = r | (g << 8u) | (b << 16u) | (a << 24u);
}

@compute @workgroup_size(16, 16)
fn accumSample(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= RP.width || gid.y >= RP.height) { return; }
  let i = gid.y * RP.width + gid.x;
  let lin = textureLoad(hdrTex, vec2i(gid.xy), 0);
  if (RP.clearFirst != 0u) {
    accumLin[i] = lin;
  } else {
    accumLin[i] = accumLin[i] + lin;
  }
}

@compute @workgroup_size(16, 16)
fn finalizeAccum(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= RP.width || gid.y >= RP.height) { return; }
  let i = gid.y * RP.width + gid.x;
  let avg = accumLin[i] * RP.invSamples;
  accumLin[i] = avg;
  let r = u32(round(toSrgb1(avg.r) * 255.0));
  let g = u32(round(toSrgb1(avg.g) * 255.0));
  let b = u32(round(toSrgb1(avg.b) * 255.0));
  let a = u32(round(clamp(avg.a, 0.0, 1.0) * 255.0));
  outRgba[i] = r | (g << 8u) | (b << 16u) | (a << 24u);
}
`;

const MEDIUM_SOLVER_WGSL = `
struct Params {
  cols: u32,
  rows: u32,
  waterCount: u32,
  offX: u32,
  offY: u32,
  winW: u32,
  pad0: u32,
  pad1: u32,
  tiltEvap: vec4f,
  gran0: vec4f,
  gran1: vec4f,
  rho0: vec4f,
  rho1: vec4f,
  gamma0: vec4f,
  gamma1: vec4f,
  omega0: vec4f,
  omega1: vec4f,
  stain0: vec4f,
  stain1: vec4f,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> staticCell: array<f32>;
@group(0) @binding(2) var<storage, read_write> stateA: array<f32>;
@group(0) @binding(3) var<storage, read_write> stateB: array<f32>;
@group(0) @binding(4) var<storage, read_write> maskM: array<u32>;
@group(0) @binding(5) var<storage, read_write> pigGD: array<f32>;
@group(0) @binding(6) var<storage, read_write> pigTmp: array<f32>;

fn idx(x: u32, y: u32) -> u32 { return y * P.cols + x; }
fn inInterior(x: u32, y: u32) -> bool { return x >= 1u && y >= 1u && x + 1u < P.cols && y + 1u < P.rows; }
fn inWin(gid: vec3u) -> bool { return gid.x < P.winW && (P.offY + gid.y) < P.rows && (P.offX + gid.x) < P.cols; }
fn slotVal(v0: vec4f, v1: vec4f, k: u32) -> f32 { return select(v1[k - 4u], v0[k], k < 4u); }

@compute @workgroup_size(16, 16)
fn velocityPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let C = P.cols; let n = C * P.rows;
  let i = idx(x, y);
  if (!inInterior(x, y) || maskM[i] == 0u) {
    stateB[i] = 0.0; stateB[n + i] = 0.0;
    return;
  }
  let ui = stateA[i]; let vi = stateA[n + i];
  let px = (stateA[2u * n + i + 1u] - stateA[2u * n + i - 1u]) * 0.5;
  let py = (stateA[2u * n + i + C] - stateA[2u * n + i - C]) * 0.5;
  let hx = (staticCell[i + 1u] - staticCell[i - 1u]) * 0.5;
  let hy = (staticCell[i + C] - staticCell[i - C]) * 0.5;
  let lu = stateA[i + 1u] + stateA[i - 1u] + stateA[i + C] + stateA[i - C] - 4.0 * ui;
  let lv = stateA[n + i + 1u] + stateA[n + i - 1u] + stateA[n + i + C] + stateA[n + i - C] - 4.0 * vi;
  stateB[i] = (ui + 0.5 * (-px - 0.15 * hx + P.tiltEvap.x + 0.1 * lu)) * 0.97;
  stateB[n + i] = (vi + 0.5 * (-py - 0.15 * hy + P.tiltEvap.y + 0.1 * lv)) * 0.97;
}

@compute @workgroup_size(16, 16)
fn copyUV(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  if (!inInterior(x, y)) { return; }
  let n = P.cols * P.rows;
  let i = idx(x, y);
  stateA[i] = stateB[i];
  stateA[n + i] = stateB[n + i];
}

fn divQ(i: u32, n: u32) -> f32 {
  if (maskM[i] == 0u) { return 0.0; }
  let C = P.cols;
  return 0.05 * (stateA[i + 1u] - stateA[i - 1u] + stateA[n + i + C] - stateA[n + i - C]);
}

@compute @workgroup_size(16, 16)
fn relaxDivPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let C = P.cols; let n = C * P.rows;
  let i = idx(x, y);
  let ui = stateA[i]; let vi = stateA[n + i];
  if (!inInterior(x, y) || maskM[i] == 0u) {
    stateB[i] = ui; stateB[n + i] = vi;
    return;
  }
  var du = 0.0; var dv = 0.0;
  if (x >= 2u) { du -= divQ(i - 1u, n); }
  if (x + 2u < P.cols) { du += divQ(i + 1u, n); }
  if (y >= 2u) { dv -= divQ(i - C, n); }
  if (y + 2u < P.rows) { dv += divQ(i + C, n); }
  stateB[i] = ui + du;
  stateB[n + i] = vi + dv;
}

@compute @workgroup_size(16, 16)
fn clampAndBlurH(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let n = P.cols * P.rows;
  let i = idx(x, y);
  if (inInterior(x, y)) {
    let ui = stateA[i]; let vi = stateA[n + i];
    let m = sqrt(ui * ui + vi * vi) * 0.5;
    if (m > 0.5) { stateA[i] = ui * (0.5 / m); stateA[n + i] = vi * (0.5 / m); }
  }
  var s = 0.0;
  for (var dx: i32 = -5; dx <= 5; dx++) {
    let cx = u32(clamp(i32(x) + dx, 0, i32(P.cols) - 1));
    s += f32(maskM[y * P.cols + cx]);
  }
  stateB[i] = s / 11.0;
}

@compute @workgroup_size(16, 16)
fn blurVAndEdgeLoss(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let n = P.cols * P.rows;
  let i = idx(x, y);
  var s = 0.0;
  for (var dy: i32 = -5; dy <= 5; dy++) {
    let cy = u32(clamp(i32(y) + dy, 0, i32(P.rows) - 1));
    s += stateB[cy * P.cols + x];
  }
  let e = s / 11.0;
  stateB[2u * n + i] = e;
  if (inInterior(x, y) && maskM[i] != 0u) {
    stateA[2u * n + i] = max(0.0, stateA[2u * n + i] - 0.006 * (1.0 - e));
  }
}

@compute @workgroup_size(16, 16)
fn carryPigPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let C = P.cols; let n = C * P.rows;
  let i = idx(x, y);
  let interior = inInterior(x, y);
  let m0 = maskM[i];
  var hasL = false; var hasR = false; var hasT = false; var hasB = false;
  var fLv = 0.0; var fRv = 0.0; var fTv = 0.0; var fBv = 0.0;
  if (interior && m0 != 0u) {
    let u0 = stateA[i]; let v0 = stateA[n + i];
    hasL = maskM[i - 1u] != 0u; if (hasL) { fLv = (stateA[i - 1u] + u0) * 0.25; }
    hasR = maskM[i + 1u] != 0u; if (hasR) { fRv = (u0 + stateA[i + 1u]) * 0.25; }
    hasT = maskM[i - C] != 0u;  if (hasT) { fTv = (stateA[n + i - C] + v0) * 0.25; }
    hasB = maskM[i + C] != 0u;  if (hasB) { fBv = (v0 + stateA[n + i + C]) * 0.25; }
  }
  for (var k = 0u; k < P.waterCount; k++) {
    let base = k * n;
    let q0 = pigGD[base + i];
    if (!interior || m0 == 0u) { pigTmp[base + i] = q0; continue; }
    let fL = select(0.0, select(fLv * q0, fLv * pigGD[base + i - 1u], fLv > 0.0), hasL);
    let fR = select(0.0, select(fRv * pigGD[base + i + 1u], fRv * q0, fRv > 0.0), hasR);
    let fT = select(0.0, select(fTv * q0, fTv * pigGD[base + i - C], fTv > 0.0), hasT);
    let fB = select(0.0, select(fBv * pigGD[base + i + C], fBv * q0, fBv > 0.0), hasB);
    pigTmp[base + i] = max(0.0, q0 + fL - fR + fT - fB);
  }
}

@compute @workgroup_size(16, 16)
fn commitPig(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let i = idx(x, y);
  let n = P.cols * P.rows;
  for (var k = 0u; k < P.waterCount; k++) {
    pigGD[k * n + i] = pigTmp[k * n + i];
  }
}

@compute @workgroup_size(16, 16)
fn spreadPigPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let C = P.cols; let n = C * P.rows;
  let i = idx(x, y);
  let isWet = inInterior(x, y) && maskM[i] != 0u;
  let ks = 1.9 * 0.125;
  var wR = 0.0; var wL = 0.0; var wB = 0.0; var wT = 0.0;
  if (isWet) {
    let pOff = 2u * n;
    let pi0 = stateA[pOff + i];
    if (maskM[i + 1u] != 0u) { wR = ks * min(1.0, (pi0 + stateA[pOff + i + 1u]) * 2.0); }
    if (maskM[i - 1u] != 0u) { wL = ks * min(1.0, (stateA[pOff + i - 1u] + pi0) * 2.0); }
    if (maskM[i + C] != 0u)  { wB = ks * min(1.0, (pi0 + stateA[pOff + i + C]) * 2.0); }
    if (maskM[i - C] != 0u)  { wT = ks * min(1.0, (stateA[pOff + i - C] + pi0) * 2.0); }
  }
  for (var k = 0u; k < P.waterCount; k++) {
    let base = k * n;
    let qi = pigGD[base + i];
    if (!isWet) { pigTmp[base + i] = qi; continue; }
    var acc = qi;
    if (wR > 0.0) { acc -= wR * (qi - pigGD[base + i + 1u]); }
    if (wL > 0.0) { acc += wL * (pigGD[base + i - 1u] - qi); }
    if (wB > 0.0) { acc -= wB * (qi - pigGD[base + i + C]); }
    if (wT > 0.0) { acc += wT * (pigGD[base + i - C] - qi); }
    pigTmp[base + i] = acc;
  }
}

fn pot(i: u32, n: u32, gw: f32) -> f32 { return 1.3 * stateB[2u * n + i] + gw * staticCell[i]; }

fn driftPair(fromPot: f32, toPot: f32, qFrom: f32, pFrom: f32, qTo: f32, pTo: f32) -> f32 {
  let e = fromPot - toPot;
  if (e > 0.0) { return -min(0.2, abs(e)) * qFrom * pFrom; }
  return min(0.2, abs(e)) * qTo * pTo;
}

@compute @workgroup_size(16, 16)
fn driftPigPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let C = P.cols; let n = C * P.rows;
  let i = idx(x, y);
  let isWet = inInterior(x, y) && maskM[i] != 0u;
  var hasR = false; var hasL = false; var hasB = false; var hasT = false;
  var p0 = 0.0; var pR = 0.0; var pL = 0.0; var pB = 0.0; var pT = 0.0;
  if (isWet) {
    let pOff = 2u * n;
    p0 = min(1.0, stateA[pOff + i] * 4.0);
    hasR = maskM[i + 1u] != 0u; if (hasR) { pR = min(1.0, stateA[pOff + i + 1u] * 4.0); }
    hasL = maskM[i - 1u] != 0u; if (hasL) { pL = min(1.0, stateA[pOff + i - 1u] * 4.0); }
    hasB = maskM[i + C] != 0u;  if (hasB) { pB = min(1.0, stateA[pOff + i + C] * 4.0); }
    hasT = maskM[i - C] != 0u;  if (hasT) { pT = min(1.0, stateA[pOff + i - C] * 4.0); }
  }
  for (var k = 0u; k < P.waterCount; k++) {
    let base = k * n;
    let qi = pigGD[base + i];
    if (!isWet) { pigTmp[base + i] = qi; continue; }
    let gw = 0.8 * slotVal(P.gran0, P.gran1, k);
    let pi0 = pot(i, n, gw);
    var acc = qi;
    if (hasR) { acc += driftPair(pi0, pot(i + 1u, n, gw), qi, p0, pigGD[base + i + 1u], pR); }
    if (hasL) { acc += driftPair(pi0, pot(i - 1u, n, gw), qi, p0, pigGD[base + i - 1u], pL); }
    if (hasB) { acc += driftPair(pi0, pot(i + C, n, gw),  qi, p0, pigGD[base + i + C],  pB); }
    if (hasT) { acc += driftPair(pi0, pot(i - C, n, gw),  qi, p0, pigGD[base + i - C],  pT); }
    pigTmp[base + i] = acc;
  }
}

@compute @workgroup_size(16, 16)
fn carryPressurePass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let C = P.cols; let n = C * P.rows;
  let i = idx(x, y);
  let pOff = 2u * n;
  let p0 = stateA[pOff + i];
  if (!inInterior(x, y)) { stateB[i] = p0; return; }
  let m0 = maskM[i];
  let u0 = stateA[i]; let v0 = stateA[n + i];
  var fL = 0.0;
  if (m0 != 0u && maskM[i - 1u] != 0u) { let f = (stateA[i - 1u] + u0) * 0.25; fL = select(f * p0, f * stateA[pOff + i - 1u], f > 0.0); }
  var fR = 0.0;
  if (m0 != 0u && maskM[i + 1u] != 0u) { let f = (u0 + stateA[i + 1u]) * 0.25; fR = select(f * stateA[pOff + i + 1u], f * p0, f > 0.0); }
  var fT = 0.0;
  if (m0 != 0u && maskM[i - C] != 0u)  { let f = (stateA[n + i - C] + v0) * 0.25; fT = select(f * p0, f * stateA[pOff + i - C], f > 0.0); }
  var fB = 0.0;
  if (m0 != 0u && maskM[i + C] != 0u)  { let f = (v0 + stateA[n + i + C]) * 0.25; fB = select(f * stateA[pOff + i + C], f * p0, f > 0.0); }
  stateB[i] = max(0.0, p0 + fL - fR + fT - fB);
}

@compute @workgroup_size(16, 16)
fn settlePigPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let i = idx(x, y);
  if (!inInterior(x, y) || maskM[i] == 0u) { return; }
  let n = P.cols * P.rows;
  let dBase = 8u * n;
  let hh = staticCell[i];
  for (var k = 0u; k < P.waterCount; k++) {
    let gIdx = k * n + i;
    let dIdx = dBase + gIdx;
    let g0 = pigGD[gIdx];
    let d0 = pigGD[dIdx];
    let rho = slotVal(P.rho0, P.rho1, k);
    let gamma = slotVal(P.gamma0, P.gamma1, k);
    let omega = slotVal(P.omega0, P.omega1, k);
    let t = g0 * (1.0 - hh * gamma) * rho - d0 * (1.0 + (hh - 1.0) * gamma) * rho / omega;
    var gi = g0 - t;
    var di = d0 + t;
    if (gi < 0.0) { di += gi; gi = 0.0; }
    if (di < 0.0) { gi += di; di = 0.0; }
    pigGD[gIdx] = gi;
    pigGD[dIdx] = di;
  }
}

@compute @workgroup_size(16, 16)
fn soakPrepPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let n = P.cols * P.rows;
  let i = idx(x, y);
  var pi = stateB[i];
  var si = stateA[3u * n + i];
  if (inInterior(x, y) && maskM[i] != 0u && pi > 0.0) {
    let a = min(0.006, min(pi, max(0.0, staticCell[n + i] - si)));
    si += a;
    pi -= a;
  }
  stateA[2u * n + i] = pi;
  stateA[3u * n + i] = si;
  stateB[n + i] = si;
}

fn soakFlux(sFrom: f32, sTo: f32, capTo: f32) -> f32 {
  if (sFrom < 0.25 || sFrom <= sTo) { return 0.0; }
  return max(0.0, min(sFrom - sTo, capTo - sTo)) * 0.24;
}

@compute @workgroup_size(16, 16)
fn soakAndEvapPass(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  if (!inInterior(x, y)) { return; }
  let C = P.cols;
  let n = C * P.rows;
  let dBase = 8u * n;
  let i = idx(x, y);
  let sOff = 3u * n;
  let s0 = stateA[sOff + i];
  var tmpS = stateB[n + i];
  let nbs = array<u32, 4>(i + 1u, i - 1u, i + C, i - C);
  for (var dIdx = 0u; dIdx < 4u; dIdx++) {
    let j = nbs[dIdx];
    let sj = stateA[sOff + j];
    tmpS -= soakFlux(s0, sj, staticCell[n + j]);
    let jx = j % C; let jy = j / C;
    if (inInterior(jx, jy)) {
      tmpS += soakFlux(sj, s0, staticCell[n + i]);
    }
  }
  let soaked = tmpS - P.tiltEvap.w;
  var mNow = maskM[i];
  var nextSat = select(0.0, soaked, soaked > 0.0 && (mNow != 0u || soaked > 0.01));
  var pi = stateA[2u * n + i];
  if (mNow == 0u && nextSat > 0.5) {
    mNow = 1u;
    let back = (nextSat - 0.5) * 0.5;
    pi += back;
    nextSat -= back;
    for (var k = 0u; k < P.waterCount; k++) {
      let st = slotVal(P.stain0, P.stain1, k);
      let gIdx = k * n + i;
      let dIdx = dBase + gIdx;
      let loose = pigGD[dIdx] * 0.5 * (1.0 - st);
      pigGD[dIdx] -= loose;
      pigGD[gIdx] += loose;
    }
  }
  if (mNow != 0u) {
    pi = max(0.0, pi - P.tiltEvap.z);
    if (pi <= 1e-4) {
      mNow = 0u;
      stateA[i] = 0.0;
      stateA[n + i] = 0.0;
      for (var k = 0u; k < P.waterCount; k++) {
        let gIdx = k * n + i;
        let dIdx = dBase + gIdx;
        pigGD[dIdx] += pigGD[gIdx];
        pigGD[gIdx] = 0.0;
      }
    }
  }
  maskM[i] = mNow;
  stateA[2u * n + i] = pi;
  stateB[n + i] = nextSat;
}

@compute @workgroup_size(16, 16)
fn copySat(@builtin(global_invocation_id) gid: vec3u) {
  if (!inWin(gid)) { return; }
  let x = P.offX + gid.x; let y = P.offY + gid.y;
  let n = P.cols * P.rows;
  let i = idx(x, y);
  stateA[3u * n + i] = stateB[n + i];
}
`;

const MEDIUM_RENDER_WGSL = `
struct MediumRenderParams {
  cols: u32,
  rows: u32,
  waterCount: u32,
  paintCount: u32,
  lightDir: vec4f,
  paperLin: vec4f,
  scales: vec4f,
  optics: vec4f,
  waterK: array<vec4f, 8>,
  waterS: array<vec4f, 8>,
  paintK: array<vec4f, 8>,
  paintS: array<vec4f, 8>,
};

@group(0) @binding(0) var<uniform> MRP: MediumRenderParams;
@group(0) @binding(1) var<storage, read> cellSurf: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> zBuf: array<f32>;
@group(0) @binding(3) var<storage, read> waterSum: array<f32>;
@group(0) @binding(4) var<storage, read> dryPig: array<f32>;
@group(0) @binding(5) var<storage, read> wetPig: array<f32>;
@group(0) @binding(6) var<storage, read_write> outLin: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> outRgba: array<u32>;

fn composeKM1(K: f32, S: f32, x: f32, Rr: f32) -> f32 {
  if (x <= 0.0 || K + S <= 0.0) { return Rr; }
  let bS = sqrt(K * K + 2.0 * K * S);
  let q = bS * x;
  if (q > 30.0) { return S / (S + K + bS); }
  let sh = sinh(q);
  let ch = cosh(q);
  let c = (S + K) * sh + bS * ch;
  let r = (S * sh) / c;
  let t = bS / c;
  return r + (t * t * Rr) / max(1e-6, 1.0 - r * Rr);
}

fn toSrgbCh(c: f32) -> u32 {
  let v = clamp(c, 0.0, 1.0);
  let s = select(1.055 * pow(v, 1.0 / 2.4) - 0.055, 12.92 * v, v <= 0.0031308);
  return u32(round(s * 255.0));
}

@compute @workgroup_size(16, 16)
fn heightPass(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= MRP.cols || gid.y >= MRP.rows) { return; }
  let i = gid.y * MRP.cols + gid.x;
  let cs = cellSurf[i];
  let body = cs.y + cs.z;
  zBuf[i] = body * MRP.scales.x + cs.x * MRP.scales.y * max(0.0, 1.0 - body * 12.0);
}

@compute @workgroup_size(16, 16)
fn opticalPass(@builtin(global_invocation_id) gid: vec3u) {
  let x = gid.x; let y = gid.y;
  if (x >= MRP.cols || y >= MRP.rows) { return; }
  let cols = MRP.cols; let rows = MRP.rows;
  let n = cols * rows;
  let i = y * cols + x;
  let cs = cellSurf[i];
  let hh = cs.x; let hw = cs.y; let hd = cs.z; let wetNow = cs.w;
  let body = hw + hd;
  let xm = select(i, i - 1u, x > 0u);
  let xp = select(i, i + 1u, x + 1u < cols);
  let ym = select(i, i - cols, y > 0u);
  let yp = select(i, i + cols, y + 1u < rows);
  let nrm = normalize(vec3f(-(zBuf[xp] - zBuf[xm]) * 0.5, -(zBuf[yp] - zBuf[ym]) * 0.5, 1.0));
  let L = MRP.lightDir.xyz;
  let lam = max(0.0, dot(nrm, L));

  let shadows = MRP.optics.x;
  let gloss = MRP.optics.y;
  let flat = MRP.scales.z;
  let rise = MRP.scales.w;
  var lit = 1.0;
  if (shadows > 0.0 && body > 0.002) {
    let lx = -L.x; let ly = -L.y;
    let zi = zBuf[i];
    for (var s: i32 = 1; s <= 16; s++) {
      let fs = f32(s) * 1.5;
      let qx = i32(round(f32(x) - lx * fs));
      let qy = i32(round(f32(y) - ly * fs));
      if (qx < 0 || qy < 0 || qx >= i32(cols) || qy >= i32(rows)) { break; }
      let over = zBuf[u32(qy) * cols + u32(qx)] - (zi + fs * rise);
      if (over > 0.0) { lit = min(lit, 1.0 - min(1.0, over * 0.6)); }
    }
    lit = 1.0 - shadows * (1.0 - lit);
  }
  let Hvec = vec3f(L.x, L.y, L.z + 1.0);
  let Hl = length(Hvec);
  var spec = 0.0;
  if (body > 0.002) {
    spec = gloss * 0.6 * pow(max(0.0, dot(nrm, Hvec) / Hl), 8.0 + 72.0 * gloss);
  }
  let shade = (0.35 + 0.75 * lam * lit) / flat;
  let shadeMod = select(0.92 + 0.08 * shade, 1.0, body > 0.002);

  var Rr = MRP.paperLin.xyz * (0.94 + 0.06 * hh);
  var Kw = vec3f(0.0); var Sw = vec3f(0.0);
  for (var k = 0u; k < MRP.waterCount; k++) {
    let a = waterSum[k * n + i];
    if (a > 0.0) {
      Kw += a * MRP.waterK[k].xyz;
      Sw += a * MRP.waterS[k].xyz;
    }
  }
  Rr = vec3f(
    composeKM1(Kw.x * 2.5, Sw.x * 2.5, 1.0, Rr.x),
    composeKM1(Kw.y * 2.5, Sw.y * 2.5, 1.0, Rr.y),
    composeKM1(Kw.z * 2.5, Sw.z * 2.5, 1.0, Rr.z),
  );
  if (hd > 1e-6) {
    var Kd = vec3f(0.0); var Sd = vec3f(0.0);
    let invHd = 1.0 / hd;
    for (var k = 0u; k < MRP.paintCount; k++) {
      let a = dryPig[k * n + i] * invHd;
      Kd += a * MRP.paintK[k].xyz;
      Sd += a * MRP.paintS[k].xyz;
    }
    Rr = vec3f(
      composeKM1(Kd.x, Sd.x, hd * 60.0, Rr.x),
      composeKM1(Kd.y, Sd.y, hd * 60.0, Rr.y),
      composeKM1(Kd.z, Sd.z, hd * 60.0, Rr.z),
    );
  }
  if (hw > 1e-6) {
    var Kp = vec3f(0.0); var Sp = vec3f(0.0);
    let invHw = 1.0 / hw;
    for (var k = 0u; k < MRP.paintCount; k++) {
      let a = wetPig[k * n + i] * invHw;
      Kp += a * MRP.paintK[k].xyz;
      Sp += a * MRP.paintS[k].xyz;
    }
    Rr = vec3f(
      composeKM1(Kp.x, Sp.x, hw * 60.0, Rr.x),
      composeKM1(Kp.y, Sp.y, hw * 60.0, Rr.y),
      composeKM1(Kp.z, Sp.z, hw * 60.0, Rr.z),
    );
  }
  Rr = Rr * (1.0 - 0.12 * wetNow);
  let vLin = max(vec3f(0.0), Rr * shade * shadeMod + vec3f(spec * lit + wetNow * 0.03));
  outLin[i] = vec4f(vLin, 1.0);
  outRgba[i] = toSrgbCh(vLin.x) | (toSrgbCh(vLin.y) << 8u) | (toSrgbCh(vLin.z) << 16u) | (255u << 24u);
}
`;

function haltonCoord(i, base) {
  let f = 1, r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) {
    f /= base;
    r += f * (n % base);
  }
  return r;
}

/**
 * Authoritative headless WebGPU session rendering into linear `rgba16float`
 * offscreen targets and accelerating `medium` capillary water + Kubelka-Munk
 * optical passes with deterministic readback.
 */
async function createHeadlessGpu({
  gpu = typeof navigator !== 'undefined' ? navigator.gpu : null,
  now = () => performance.now(),
  timeoutMs = 10000,
  allowFallback = false,
} = {}) {
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    throw new Error('WebGPU is unavailable in this browser or context');
  }
  let disposed = false, busy = false, failure = null;
  let device = null;
  const cancellations = new Set();

  // Cached piece pipeline + offscreen rgba16float targets
  let pieceDesc = null, piecePipe = null, pieceUbo = null, subpixelUbo = null, pieceBg0 = null, pieceBg1 = null;
  let resolvePipes = null, resolveUbo = null;
  let hdrTex = null, hdrW = 0, hdrH = 0, accumBuf = null, rgbaBuf = null, stageRgba = null, stageLin = null;

  // Cached medium compute solver + optical renderer pipelines & buffers
  let medSolver = null, medBuffers = null;
  let medRender = null, medRenderBufs = null;

  const USAGE_UNIFORM_DST = 0x40 | 0x08;
  const USAGE_STORAGE_RW = 0x80 | 0x08 | 0x04;
  const USAGE_STORAGE_RO = 0x80 | 0x08;
  const USAGE_STAGE_READ = 0x01 | 0x08;
  const TEX_RENDER_BIND = 0x10 | 0x04;

  function destroyFrameBuffers() {
    for (const r of [hdrTex, accumBuf, rgbaBuf, stageRgba, stageLin]) if (r) r.destroy();
    hdrTex = null; accumBuf = null; rgbaBuf = null; stageRgba = null; stageLin = null;
    hdrW = 0; hdrH = 0;
  }

  function destroyMediumBuffers() {
    if (medBuffers) {
      for (const b of Object.values(medBuffers.bufs)) if (b) b.destroy();
      medBuffers = null;
    }
    if (medRenderBufs) {
      for (const b of Object.values(medRenderBufs.bufs)) if (b) b.destroy();
      medRenderBufs = null;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const cancel of cancellations) cancel();
    cancellations.clear();
    destroyFrameBuffers();
    destroyMediumBuffers();
    for (const b of [pieceUbo, subpixelUbo, resolveUbo]) if (b) b.destroy();
    pieceUbo = null; subpixelUbo = null; resolveUbo = null;
    if (device) device.destroy();
    device = null;
  }

  function lost(msg) {
    if (disposed) return;
    failure = msg;
    dispose();
  }

  async function bounded(promise, label, late = () => {}) {
    let timer, cancel, expired = false;
    const guarded = Promise.resolve(promise).then((val) => {
      if (expired || disposed) { late(val); throw new Error(failure || 'Headless GPU session was disposed'); }
      return val;
    });
    try {
      return await Promise.race([guarded, new Promise((_res, reject) => {
        cancel = () => reject(new Error(failure || 'Headless GPU session was disposed'));
        cancellations.add(cancel);
        if (disposed) { cancel(); return; }
        timer = setTimeout(() => { expired = true; reject(new Error('Headless GPU ' + label + ' timed out')); }, timeoutMs);
      })]);
    } finally {
      clearTimeout(timer);
      cancellations.delete(cancel);
    }
  }

  const adapter = await bounded(gpu.requestAdapter(), 'adapter request');
  if (!adapter) throw new Error('No usable WebGPU adapter was found');
  if (!allowFallback && ((adapter.info && adapter.info.isFallbackAdapter) || adapter.isFallbackAdapter)) {
    throw new Error('The WebGPU adapter is a software fallback');
  }
  device = await bounded(adapter.requestDevice(), 'device request', (lateDev) => lateDev.destroy());
  if (device.lost && typeof device.lost.then === 'function') {
    device.lost.then((info) => lost('GPU device lost: ' + ((info && (info.message || info.reason)) || 'unknown reason')));
  }
  if (typeof device.addEventListener === 'function') {
    device.addEventListener('uncapturederror', (ev) => {
      if (ev && ev.preventDefault) ev.preventDefault();
      lost('GPU error: ' + (ev && ev.error ? ev.error.message : 'uncaptured error'));
    });
  }

  async function compileChecked(code, label) {
    const mod = device.createShaderModule({ code });
    if (typeof mod.getCompilationInfo === 'function') {
      const info = await bounded(mod.getCompilationInfo(), label + ' compilation');
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) throw new Error('GPU shader (' + label + '): ' + errs.map((m) => m.message).join('; '));
    }
    return mod;
  }

  async function ensurePiecePipeline(preview) {
    if (piecePipe && pieceDesc === preview) return;
    const mod = await compileChecked(linearShaderSource(preview.wgsl), 'piece');
    const bgl0 = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: 2, buffer: { type: 'uniform', minBindingSize: UNIFORM_BYTES } }],
    });
    const bgl1 = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: 2, buffer: { type: 'uniform', minBindingSize: 16 } }],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
    piecePipe = await bounded(device.createRenderPipelineAsync({
      layout,
      vertex: { module: mod, entryPoint: 'artVertex' },
      fragment: { module: mod, entryPoint: 'artFragmentLinear', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    }), 'piece pipeline');
    if (!pieceUbo) pieceUbo = device.createBuffer({ size: UNIFORM_BYTES, usage: USAGE_UNIFORM_DST });
    if (!subpixelUbo) subpixelUbo = device.createBuffer({ size: 16, usage: USAGE_UNIFORM_DST });
    pieceBg0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: pieceUbo } }] });
    pieceBg1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: subpixelUbo } }] });
    pieceDesc = preview;
  }

  async function ensureResolvePipelines() {
    if (resolvePipes) return;
    const mod = await compileChecked(HEADLESS_RESOLVE_WGSL, 'resolve');
    const bgl = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: 4, buffer: { type: 'uniform', minBindingSize: 16 } },
        { binding: 1, visibility: 4, texture: { sampleType: 'unfilterable-float' } },
        { binding: 2, visibility: 4, buffer: { type: 'storage' } },
        { binding: 3, visibility: 4, buffer: { type: 'storage' } },
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const [direct, accum, finalize] = await Promise.all([
      bounded(device.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: 'resolveDirectSrgb' } }), 'resolveDirectSrgb'),
      bounded(device.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: 'accumSample' } }), 'accumSample'),
      bounded(device.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: 'finalizeAccum' } }), 'finalizeAccum'),
    ]);
    resolveUbo = device.createBuffer({ size: 16, usage: USAGE_UNIFORM_DST });
    resolvePipes = { bgl, direct, accum, finalize };
  }

  function ensureFrameTargets(width, height) {
    if (hdrTex && hdrW === width && hdrH === height) return;
    destroyFrameBuffers();
    const n = width * height;
    hdrTex = device.createTexture({ size: [width, height], format: 'rgba16float', usage: TEX_RENDER_BIND });
    accumBuf = device.createBuffer({ size: n * 16, usage: USAGE_STORAGE_RW });
    rgbaBuf = device.createBuffer({ size: n * 4, usage: USAGE_STORAGE_RW });
    stageRgba = device.createBuffer({ size: n * 4, usage: USAGE_STAGE_READ });
    stageLin = device.createBuffer({ size: n * 16, usage: USAGE_STAGE_READ });
    hdrW = width; hdrH = height;
  }

  async function renderPiece(piece, solved, t, width, height, opt = {}) {
    if (disposed) throw new Error(failure || 'Headless GPU session was disposed');
    if (busy) throw new Error('Headless GPU session already has an operation in flight');
    if (!piece || !piece.preview) throw new Error('This piece has no GPU preview');
    dimensions(width, height, device.limits);
    busy = true;
    const t0 = now();
    try {
      const qt = frameT(piece, t);
      const clock = clockAt(piece, t, opt);
      const useFinish = Boolean(piece.finish && opt.finish !== false && !piece.play);
      const rawShutter = opt.shutter !== undefined ? opt.shutter : (useFinish && piece.finish ? piece.finish.shutter : null);
      const shutter = rawShutter !== null && rawShutter !== undefined ? shutterSpec(rawShutter, 'gpu: shutter', true) : null;
      const samples = shutter && !piece.play && (piece.time || !shutter.legacy) ? shutter.samples : 1;
      const needLinear = Boolean(useFinish || opt.readLinear);

      device.pushErrorScope('validation');
      device.pushErrorScope('out-of-memory');
      let data, linear = null;
      try {
        await ensurePiecePipeline(piece.preview);
        await ensureResolvePipelines();
        ensureFrameTargets(width, height);
        const resolveBg = device.createBindGroup({
          layout: resolvePipes.bgl,
          entries: [
            { binding: 0, resource: { buffer: resolveUbo } },
            { binding: 1, resource: hdrTex.createView() },
            { binding: 2, resource: { buffer: accumBuf } },
            { binding: 3, resource: { buffer: rgbaBuf } },
          ],
        });
        const wgX = Math.ceil(width / 16), wgY = Math.ceil(height / 16);

        if (samples === 1 && !needLinear) {
          const inp = uniformData(piece, solved, qt, width, height);
          device.queue.writeBuffer(pieceUbo, 0, inp.data);
          device.queue.writeBuffer(subpixelUbo, 0, new Float32Array([0, 0, 0, 0]));
          const rp = new ArrayBuffer(16);
          new Uint32Array(rp).set([width, height, 0, 1]);
          new Float32Array(rp)[2] = 1;
          device.queue.writeBuffer(resolveUbo, 0, rp);

          const enc = device.createCommandEncoder();
          const rpass = enc.beginRenderPass({
            colorAttachments: [{ view: hdrTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          });
          rpass.setPipeline(piecePipe); rpass.setBindGroup(0, pieceBg0); rpass.setBindGroup(1, pieceBg1); rpass.draw(3); rpass.end();
          const cpass = enc.beginComputePass();
          cpass.setPipeline(resolvePipes.direct); cpass.setBindGroup(0, resolveBg); cpass.dispatchWorkgroups(wgX, wgY); cpass.end();
          enc.copyBufferToBuffer(rgbaBuf, 0, stageRgba, 0, width * height * 4);
          device.queue.submit([enc.finish()]);
          await bounded(stageRgba.mapAsync(1), 'frame readback');
          data = new Uint8ClampedArray(stageRgba.getMappedRange().slice(0));
          stageRgba.unmap();
        } else {
          const duty = shutter ? shutter.angle / 360 : 0;
          const timed = shutter ? (shutter.legacy || Boolean(piece.time && duty > 0 && (piece.time.loop || frameCount(piece) > 1))) : false;
          const den = timed ? frameDen(piece) : 1;
          const hx = new Float64Array(samples), hy = new Float64Array(samples);
          if (shutter && !shutter.legacy && shutter.jitter > 0) {
            for (let k = 0; k < samples; k++) { hx[k] = haltonCoord(k + 1, 2); hy[k] = haltonCoord(k + 1, 3); }
            const mx = hx.reduce((a, v) => a + v, 0) / samples, my = hy.reduce((a, v) => a + v, 0) / samples;
            for (let k = 0; k < samples; k++) { hx[k] = shutter.jitter * (hx[k] - mx); hy[k] = shutter.jitter * (hy[k] - my); }
          }
          for (let k = 0; k < samples; k++) {
            const open = !shutter ? 0 : shutter.legacy ? (k / samples) * 0.5 : timed ? ((k + 0.5) / samples) * duty : 0;
            const subT = timed ? Math.min(1, qt + open / den) : qt;
            const inp = uniformData(piece, solved, subT, width, height);
            // Hold clock.frame on the frame's own integer index while advancing sub-time seconds
            new Uint32Array(inp.data)[3] = clock.frame;
            if (timed && piece.time) {
              const lastSec = !piece.time.loop ? (clock.frames - 1) / clock.hz : Infinity;
              new Float32Array(inp.data)[5] = Math.fround(Math.min(lastSec, clock.seconds + open / clock.hz));
            }
            device.queue.writeBuffer(pieceUbo, 0, inp.data);
            device.queue.writeBuffer(subpixelUbo, 0, new Float32Array([hx[k], hy[k], 0, 0]));
            const rp = new ArrayBuffer(16);
            new Uint32Array(rp).set([width, height, 0, k === 0 ? 1 : 0]);
            new Float32Array(rp)[2] = 1 / samples;
            device.queue.writeBuffer(resolveUbo, 0, rp);

            const enc = device.createCommandEncoder();
            const rpass = enc.beginRenderPass({
              colorAttachments: [{ view: hdrTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
            });
            rpass.setPipeline(piecePipe); rpass.setBindGroup(0, pieceBg0); rpass.setBindGroup(1, pieceBg1); rpass.draw(3); rpass.end();
            const cpass = enc.beginComputePass();
            cpass.setPipeline(resolvePipes.accum); cpass.setBindGroup(0, resolveBg); cpass.dispatchWorkgroups(wgX, wgY);
            if (k === samples - 1) {
              cpass.setPipeline(resolvePipes.finalize); cpass.setBindGroup(0, resolveBg); cpass.dispatchWorkgroups(wgX, wgY);
            }
            cpass.end();
            if (k === samples - 1) {
              if (needLinear) enc.copyBufferToBuffer(accumBuf, 0, stageLin, 0, width * height * 16);
              else enc.copyBufferToBuffer(rgbaBuf, 0, stageRgba, 0, width * height * 4);
            }
            device.queue.submit([enc.finish()]);
          }
          if (needLinear) {
            await bounded(stageLin.mapAsync(1), 'linear frame readback');
            linear = new Float32Array(stageLin.getMappedRange().slice(0));
            stageLin.unmap();
            data = developLinear(linear, width, height, useFinish ? piece.finish : null, solved, clock.frame);
          } else {
            await bounded(stageRgba.mapAsync(1), 'shutter frame readback');
            data = new Uint8ClampedArray(stageRgba.getMappedRange().slice(0));
            stageRgba.unmap();
          }
        }
      } finally {
        const memErr = await bounded(device.popErrorScope(), 'piece memory check');
        const valErr = await bounded(device.popErrorScope(), 'piece validation check');
        if (memErr || valErr) throw new Error('GPU frame: ' + (memErr || valErr).message);
      }
      const out = { width, height, t: qt, format: 'rgba16float', data, totalMs: now() - t0 };
      if (opt.readLinear && linear) out.linear = linear;
      return out;
    } catch (err) {
      dispose();
      throw err;
    } finally {
      busy = false;
    }
  }

  async function ensureMediumSolver() {
    if (medSolver) return;
    device.pushErrorScope('validation');
    device.pushErrorScope('out-of-memory');
    try {
      const mod = await compileChecked(MEDIUM_SOLVER_WGSL, 'medium-solver');
      const bgl = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: 4, buffer: { type: 'uniform', minBindingSize: 208 } },
          { binding: 1, visibility: 4, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: 4, buffer: { type: 'storage' } },
          { binding: 3, visibility: 4, buffer: { type: 'storage' } },
          { binding: 4, visibility: 4, buffer: { type: 'storage' } },
          { binding: 5, visibility: 4, buffer: { type: 'storage' } },
          { binding: 6, visibility: 4, buffer: { type: 'storage' } },
        ],
      });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
      const names = [
        'velocityPass', 'copyUV', 'relaxDivPass', 'clampAndBlurH', 'blurVAndEdgeLoss',
        'carryPigPass', 'commitPig', 'spreadPigPass', 'driftPigPass',
        'carryPressurePass', 'settlePigPass', 'soakPrepPass', 'soakAndEvapPass', 'copySat',
      ];
      const pipes = {};
      await Promise.all(names.map(async (ep) => {
        pipes[ep] = await bounded(device.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: ep } }), ep);
      }));
      medSolver = { bgl, pipes };
    } finally {
      const memErr = await bounded(device.popErrorScope(), 'medium solver init memory');
      const valErr = await bounded(device.popErrorScope(), 'medium solver init validation');
      if (memErr || valErr) throw new Error('GPU medium solver: ' + (memErr || valErr).message);
    }
  }

  function ensureMediumBuffers(n) {
    const allocSlots = 8;
    if (medBuffers && medBuffers.n === n) return medBuffers;
    if (medBuffers) {
      for (const b of Object.values(medBuffers.bufs)) if (b) b.destroy();
      medBuffers = null;
    }
    const maxStageBytes = n * (16 + 4 + 8 * allocSlots);
    const bufs = {
      ubo: device.createBuffer({ size: 256, usage: USAGE_UNIFORM_DST }),
      staticCell: device.createBuffer({ size: n * 8, usage: USAGE_STORAGE_RO }),
      stateA: device.createBuffer({ size: n * 16, usage: USAGE_STORAGE_RW }),
      stateB: device.createBuffer({ size: n * 12, usage: USAGE_STORAGE_RW }),
      maskM: device.createBuffer({ size: n * 4, usage: USAGE_STORAGE_RW }),
      pigGD: device.createBuffer({ size: n * 8 * allocSlots, usage: USAGE_STORAGE_RW }),
      pigTmp: device.createBuffer({ size: n * 4 * allocSlots, usage: USAGE_STORAGE_RW }),
      stageAll: device.createBuffer({ size: maxStageBytes, usage: USAGE_STAGE_READ }),
    };
    const bg = device.createBindGroup({
      layout: medSolver.bgl,
      entries: [
        { binding: 0, resource: { buffer: bufs.ubo, offset: 0, size: 208 } },
        { binding: 1, resource: { buffer: bufs.staticCell } },
        { binding: 2, resource: { buffer: bufs.stateA } },
        { binding: 3, resource: { buffer: bufs.stateB } },
        { binding: 4, resource: { buffer: bufs.maskM } },
        { binding: 5, resource: { buffer: bufs.pigGD } },
        { binding: 6, resource: { buffer: bufs.pigTmp } },
      ],
    });
    medBuffers = {
      n,
      slots: allocSlots,
      bufs,
      bg,
      scratchMask: new Uint32Array(n),
      lastH: null,
    };
    return medBuffers;
  }

  async function stepMedium(snap, times) {
    if (disposed) throw new Error(failure || 'Headless GPU session was disposed');
    if (busy) throw new Error('Headless GPU session already has an operation in flight');
    busy = true;
    const t0 = now();
    try {
      const { cols, rows, water, h, cap, M, u, v, p, sat, g, d, tilt, evap, marks, tcols, trows } = snap;
      const n = cols * rows, wCount = water.length;
      await ensureMediumSolver();
      const mb = ensureMediumBuffers(n);
      if (mb.lastH !== h) {
        device.queue.writeBuffer(mb.bufs.staticCell, 0, h);
        device.queue.writeBuffer(mb.bufs.staticCell, n * 4, cap);
        mb.lastH = h;
      }
      let minX = cols, minY = rows, maxX = -1, maxY = -1;
      if (marks && tcols && trows) {
        for (let ty = 0; ty < trows; ty++) {
          const tOff = ty * tcols;
          for (let tx = 0; tx < tcols; tx++) {
            if (marks[tOff + tx]) {
              const x0 = tx << 4, y0 = ty << 4;
              const x1 = Math.min(cols - 1, x0 + 15), y1 = Math.min(rows - 1, y0 + 15);
              if (x0 < minX) minX = x0;
              if (x1 > maxX) maxX = x1;
              if (y0 < minY) minY = y0;
              if (y1 > maxY) maxY = y1;
            }
          }
        }
      } else {
        for (let y = 0; y < rows; y++) {
          const rOff = y * cols;
          for (let x = 0; x < cols; x++) {
            const i = rOff + x;
            if (M[i] || sat[i] > 0) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
      }
      if (maxX < 0) return { totalMs: now() - t0 };
      const pad = times + 8;
      const rx0 = Math.max(0, minX - pad), rx1 = Math.min(cols - 1, maxX + pad);
      const ry0 = Math.max(0, minY - pad), ry1 = Math.min(rows - 1, maxY + pad);
      const winW = rx1 - rx0 + 1, winH = ry1 - ry0 + 1;
      const cellStart = (ry0 * cols) & ~1;
      const cellEnd = Math.min(n, ((ry1 + 1) * cols + 1) & ~1);
      const cellSpan = cellEnd - cellStart;

      // Zero-JS-loop Struct-of-Arrays upload via direct TypedArray subranges
      device.queue.writeBuffer(mb.bufs.stateA, cellStart * 4, u, cellStart, cellSpan);
      device.queue.writeBuffer(mb.bufs.stateA, (n + cellStart) * 4, v, cellStart, cellSpan);
      device.queue.writeBuffer(mb.bufs.stateA, (2 * n + cellStart) * 4, p, cellStart, cellSpan);
      device.queue.writeBuffer(mb.bufs.stateA, (3 * n + cellStart) * 4, sat, cellStart, cellSpan);
      mb.scratchMask.set(M.subarray(cellStart, cellEnd), cellStart);
      device.queue.writeBuffer(mb.bufs.maskM, cellStart * 4, mb.scratchMask, cellStart, cellSpan);
      for (let k = 0; k < wCount; k++) {
        device.queue.writeBuffer(mb.bufs.pigGD, (k * n + cellStart) * 4, g[k], cellStart, cellSpan);
        device.queue.writeBuffer(mb.bufs.pigGD, ((8 + k) * n + cellStart) * 4, d[k], cellStart, cellSpan);
      }

      const ab = new ArrayBuffer(208);
      const u32 = new Uint32Array(ab), f32 = new Float32Array(ab);
      u32[0] = cols; u32[1] = rows; u32[2] = wCount; u32[3] = rx0;
      u32[4] = ry0; u32[5] = winW; u32[6] = 0; u32[7] = 0;
      f32[8] = tilt[0]; f32[9] = tilt[1]; f32[10] = evap[0]; f32[11] = evap[1];
      for (let k = 0; k < wCount; k++) {
        const pg = water[k];
        f32[12 + k] = pg.granulation;
        f32[20 + k] = 0.003 + 0.02 * pg.density;
        f32[28 + k] = 0.35 * pg.granulation;
        f32[36 + k] = 0.4 + 4 * pg.staining;
        f32[44 + k] = pg.staining;
      }
      device.queue.writeBuffer(mb.bufs.ubo, 0, ab);

      const wgX = Math.ceil(winW / 16), wgY = Math.ceil(winH / 16);
      const P = medSolver.pipes;
      const enc = device.createCommandEncoder();
      const cpass = enc.beginComputePass();
      cpass.setBindGroup(0, mb.bg);
      for (let step = 0; step < times; step++) {
        cpass.setPipeline(P.velocityPass); cpass.dispatchWorkgroups(wgX, wgY);
        cpass.setPipeline(P.copyUV); cpass.dispatchWorkgroups(wgX, wgY);
        for (let it = 0; it < 8; it++) {
          cpass.setPipeline(P.relaxDivPass); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.copyUV); cpass.dispatchWorkgroups(wgX, wgY);
        }
        cpass.setPipeline(P.clampAndBlurH); cpass.dispatchWorkgroups(wgX, wgY);
        cpass.setPipeline(P.blurVAndEdgeLoss); cpass.dispatchWorkgroups(wgX, wgY);
        if (wCount > 0) {
          cpass.setPipeline(P.carryPigPass); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.commitPig); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.spreadPigPass); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.commitPig); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.spreadPigPass); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.commitPig); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.driftPigPass); cpass.dispatchWorkgroups(wgX, wgY);
          cpass.setPipeline(P.commitPig); cpass.dispatchWorkgroups(wgX, wgY);
        }
        cpass.setPipeline(P.carryPressurePass); cpass.dispatchWorkgroups(wgX, wgY);
        if (wCount > 0) {
          cpass.setPipeline(P.settlePigPass); cpass.dispatchWorkgroups(wgX, wgY);
        }
        cpass.setPipeline(P.soakPrepPass); cpass.dispatchWorkgroups(wgX, wgY);
        cpass.setPipeline(P.soakAndEvapPass); cpass.dispatchWorkgroups(wgX, wgY);
        cpass.setPipeline(P.copySat); cpass.dispatchWorkgroups(wgX, wgY);
      }
      cpass.end();
      const spanBytes4 = cellSpan * 4;
      let stageOff = 0;
      const copyPlane = (srcBuf, srcByteOff) => {
        const dstOff = stageOff;
        enc.copyBufferToBuffer(srcBuf, srcByteOff, mb.bufs.stageAll, dstOff, spanBytes4);
        stageOff += spanBytes4;
        return dstOff;
      };
      const offU = copyPlane(mb.bufs.stateA, cellStart * 4);
      const offV = copyPlane(mb.bufs.stateA, (n + cellStart) * 4);
      const offP = copyPlane(mb.bufs.stateA, (2 * n + cellStart) * 4);
      const offS = copyPlane(mb.bufs.stateA, (3 * n + cellStart) * 4);
      const offM = copyPlane(mb.bufs.maskM, cellStart * 4);
      const offG = [], offD = [];
      for (let k = 0; k < wCount; k++) offG.push(copyPlane(mb.bufs.pigGD, (k * n + cellStart) * 4));
      for (let k = 0; k < wCount; k++) offD.push(copyPlane(mb.bufs.pigGD, ((8 + k) * n + cellStart) * 4));
      device.queue.submit([enc.finish()]);
      await bounded(mb.bufs.stageAll.mapAsync(1, 0, stageOff), 'medium solver readback');

      const mapped = mb.bufs.stageAll.getMappedRange(0, stageOff);
      u.set(new Float32Array(mapped, offU, cellSpan), cellStart);
      v.set(new Float32Array(mapped, offV, cellSpan), cellStart);
      p.set(new Float32Array(mapped, offP, cellSpan), cellStart);
      sat.set(new Float32Array(mapped, offS, cellSpan), cellStart);
      M.set(new Uint32Array(mapped, offM, cellSpan), cellStart);
      for (let k = 0; k < wCount; k++) {
        g[k].set(new Float32Array(mapped, offG[k], cellSpan), cellStart);
        d[k].set(new Float32Array(mapped, offD[k], cellSpan), cellStart);
      }
      mb.bufs.stageAll.unmap();
      return { totalMs: now() - t0 };
    } catch (err) {
      dispose();
      throw err;
    } finally {
      busy = false;
    }
  }

  async function ensureMediumRenderer() {
    if (medRender) return;
    device.pushErrorScope('validation');
    device.pushErrorScope('out-of-memory');
    try {
      const mod = await compileChecked(MEDIUM_RENDER_WGSL, 'medium-render');
      const bgl = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: 4, buffer: { type: 'uniform', minBindingSize: 592 } },
          { binding: 1, visibility: 4, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: 4, buffer: { type: 'storage' } },
          { binding: 3, visibility: 4, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: 4, buffer: { type: 'read-only-storage' } },
          { binding: 5, visibility: 4, buffer: { type: 'read-only-storage' } },
          { binding: 6, visibility: 4, buffer: { type: 'storage' } },
          { binding: 7, visibility: 4, buffer: { type: 'storage' } },
        ],
      });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
      const [heightPass, opticalPass] = await Promise.all([
        bounded(device.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: 'heightPass' } }), 'heightPass'),
        bounded(device.createComputePipelineAsync({ layout, compute: { module: mod, entryPoint: 'opticalPass' } }), 'opticalPass'),
      ]);
      medRender = { bgl, heightPass, opticalPass };
    } finally {
      const memErr = await bounded(device.popErrorScope(), 'medium render init memory');
      const valErr = await bounded(device.popErrorScope(), 'medium render init validation');
      if (memErr || valErr) throw new Error('GPU medium render: ' + (memErr || valErr).message);
    }
  }

  function ensureMediumRenderBuffers(n, wSlots, pSlots) {
    const ws = Math.max(1, wSlots), ps = Math.max(1, pSlots);
    if (medRenderBufs && medRenderBufs.n === n && medRenderBufs.ws >= ws && medRenderBufs.ps >= ps) return medRenderBufs;
    if (medRenderBufs) {
      for (const b of Object.values(medRenderBufs.bufs)) if (b) b.destroy();
      medRenderBufs = null;
    }
    const bufs = {
      ubo: device.createBuffer({ size: 640, usage: USAGE_UNIFORM_DST }),
      cellSurf: device.createBuffer({ size: n * 16, usage: USAGE_STORAGE_RO }),
      zBuf: device.createBuffer({ size: n * 4, usage: USAGE_STORAGE_RW }),
      waterSum: device.createBuffer({ size: n * 4 * ws, usage: USAGE_STORAGE_RO }),
      dryPig: device.createBuffer({ size: n * 4 * ps, usage: USAGE_STORAGE_RO }),
      wetPig: device.createBuffer({ size: n * 4 * ps, usage: USAGE_STORAGE_RO }),
      outLin: device.createBuffer({ size: n * 16, usage: USAGE_STORAGE_RW }),
      outRgba: device.createBuffer({ size: n * 4, usage: USAGE_STORAGE_RW }),
      stageLin: device.createBuffer({ size: n * 16, usage: USAGE_STAGE_READ }),
      stageRgba: device.createBuffer({ size: n * 4, usage: USAGE_STAGE_READ }),
    };
    const bg = device.createBindGroup({
      layout: medRender.bgl,
      entries: [
        { binding: 0, resource: { buffer: bufs.ubo } },
        { binding: 1, resource: { buffer: bufs.cellSurf } },
        { binding: 2, resource: { buffer: bufs.zBuf } },
        { binding: 3, resource: { buffer: bufs.waterSum } },
        { binding: 4, resource: { buffer: bufs.dryPig } },
        { binding: 5, resource: { buffer: bufs.wetPig } },
        { binding: 6, resource: { buffer: bufs.outLin } },
        { binding: 7, resource: { buffer: bufs.outRgba } },
      ],
    });
    medRenderBufs = {
      n,
      ws,
      ps,
      bufs,
      bg,
      scratchSurf: new Float32Array(n * 4),
      scratchWaterSum: new Float32Array(n * ws),
    };
    return medRenderBufs;
  }

  async function renderMedium(snap, opt = {}) {
    if (disposed) throw new Error(failure || 'Headless GPU session was disposed');
    if (busy) throw new Error('Headless GPU session already has an operation in flight');
    busy = true;
    const t0 = now();
    try {
      const { cols, rows, paperLin, tooth, water, paints, h, Hw, Hd, M, p, g, d, wet, dry } = snap;
      const { L, relief, gloss, shadows, sheen, finish = null, solved = null, frame = 0, readLinear = false } = opt;
      const n = cols * rows, wCount = water.length, pCount = paints.length;
      const needLinear = Boolean(finish || readLinear);

      let data, linear = null;
      await ensureMediumRenderer();
      const rb = ensureMediumRenderBuffers(n, wCount, pCount);
        const surf = rb.scratchSurf;
        for (let i = 0; i < n; i++) {
          const o = i << 2;
          surf[o] = h[i];
          surf[o + 1] = Hw[i];
          surf[o + 2] = Hd[i];
          surf[o + 3] = M[i] ? Math.min(1, p[i] * 3) * sheen : 0;
        }
        device.queue.writeBuffer(rb.bufs.cellSurf, 0, surf);
        if (wCount > 0) {
          const wsArr = rb.scratchWaterSum;
          for (let k = 0; k < wCount; k++) {
            const gk = g[k], dk = d[k], base = k * n;
            for (let i = 0; i < n; i++) wsArr[base + i] = dk[i] + gk[i];
          }
          device.queue.writeBuffer(rb.bufs.waterSum, 0, wsArr, 0, n * wCount);
        }
        for (let k = 0; k < pCount; k++) {
          device.queue.writeBuffer(rb.bufs.dryPig, k * n * 4, dry[k]);
          device.queue.writeBuffer(rb.bufs.wetPig, k * n * 4, wet[k]);
        }

        const ab = new ArrayBuffer(640);
        const u32 = new Uint32Array(ab), f32 = new Float32Array(ab);
        u32[0] = cols; u32[1] = rows; u32[2] = wCount; u32[3] = pCount;
        f32[4] = L[0]; f32[5] = L[1]; f32[6] = L[2]; f32[7] = 0;
        f32[8] = paperLin[0]; f32[9] = paperLin[1]; f32[10] = paperLin[2]; f32[11] = 1;
        const paintScale = 40 * relief, toothScale = 0.6 * (0.3 + tooth);
        const flat = 0.35 + 0.75 * L[2];
        const rise = L[2] / Math.hypot(L[0], L[1]) || 1e9;
        f32[12] = paintScale; f32[13] = toothScale; f32[14] = flat; f32[15] = rise;
        f32[16] = shadows; f32[17] = gloss; f32[18] = sheen; f32[19] = 0;
        for (let k = 0; k < wCount; k++) {
          const oK = 20 + k * 4, oS = 52 + k * 4;
          f32[oK] = water[k].K[0]; f32[oK + 1] = water[k].K[1]; f32[oK + 2] = water[k].K[2];
          f32[oS] = water[k].S[0]; f32[oS + 1] = water[k].S[1]; f32[oS + 2] = water[k].S[2];
        }
        for (let k = 0; k < pCount; k++) {
          const oK = 84 + k * 4, oS = 116 + k * 4;
          f32[oK] = paints[k].K[0]; f32[oK + 1] = paints[k].K[1]; f32[oK + 2] = paints[k].K[2];
          f32[oS] = paints[k].S[0]; f32[oS + 1] = paints[k].S[1]; f32[oS + 2] = paints[k].S[2];
        }
        device.queue.writeBuffer(rb.bufs.ubo, 0, ab);

        const wgX = Math.ceil(cols / 16), wgY = Math.ceil(rows / 16);
        const enc = device.createCommandEncoder();
        const cpass = enc.beginComputePass();
        cpass.setBindGroup(0, rb.bg);
        cpass.setPipeline(medRender.heightPass); cpass.dispatchWorkgroups(wgX, wgY);
        cpass.setPipeline(medRender.opticalPass); cpass.dispatchWorkgroups(wgX, wgY);
        cpass.end();
        if (needLinear) enc.copyBufferToBuffer(rb.bufs.outLin, 0, rb.bufs.stageLin, 0, n * 16);
        else enc.copyBufferToBuffer(rb.bufs.outRgba, 0, rb.bufs.stageRgba, 0, n * 4);
        device.queue.submit([enc.finish()]);

        if (needLinear) {
          await bounded(rb.bufs.stageLin.mapAsync(1), 'medium linear readback');
          linear = new Float32Array(rb.bufs.stageLin.getMappedRange().slice(0));
          rb.bufs.stageLin.unmap();
          data = developLinear(linear, cols, rows, finish, solved, frame);
        } else {
          await bounded(rb.bufs.stageRgba.mapAsync(1), 'medium srgb readback');
          data = new Uint8ClampedArray(rb.bufs.stageRgba.getMappedRange().slice(0));
          rb.bufs.stageRgba.unmap();
        }
      const out = { width: cols, height: rows, format: 'rgba16float', data, totalMs: now() - t0 };
      if (readLinear && linear) out.linear = linear;
      return out;
    } catch (err) {
      dispose();
      throw err;
    } finally {
      busy = false;
    }
  }

  return {
    renderPiece,
    stepMedium,
    renderMedium,
    dispose,
    get disposed() { return disposed; },
  };
}

module.exports = {
  HEADER, UNIFORM_BYTES, MAX_SIDE, MAX_PIXELS,
  shaderSource, linearShaderSource, dimensions, uniformData, createPreview, createHeadlessGpu,
};
