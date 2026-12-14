'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validate, solve, frameT, clockAt } = require('../core/piece.js');
const { UNIFORM_BYTES, uniformData, createPreview, createHeadlessGpu, linearShaderSource, dimensions } = require('../core/webgpu-preview.js');
const { drawFrame } = require('../core/render.js');

function fixture(overrides = {}) {
  return validate({ name: 'pixels', size: { w: 80, h: 40 }, draw() {},
    time: { duration: 2, hz: 10 },
    preview: { kind: 'webgpu-pixels', wgsl: 'fn artifexPixel(p: vec2f) -> vec3f { return vec3f(p, 0); }', uniforms: () => [0.25] },
    ...overrides });
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Every awaited GPU step races the session's deadline. A test about something
// else gets one no machine load reaches: a process descheduled for a moment
// after arming a 100 ms deadline once failed the stale-frame test. The two
// tests about deadlines set theirs explicitly.
const FAR = 60000;

function hardware(options = {}) {
  const events = [], loss = deferred(), handlers = {};
  const limits = { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxUniformBufferBindingSize: 65536 };
  const canvas = { width: 1, height: 1, getContext: () => context };
  const context = {
    configure() { events.push('configure'); }, unconfigure() { events.push('unconfigure'); },
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  const pipeline = { getBindGroupLayout: () => ({}) };
  const device = {
    limits: { ...limits, ...options.deviceLimits }, lost: loss.promise,
    addEventListener(name, handler) { handlers[name] = handler; },
    destroy() { events.push('destroy device'); },
    pushErrorScope() {}, popErrorScope: async () => options.scopeError || null,
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: options.messages || [] }) }),
    createRenderPipelineAsync: (descriptor) => {
      events.push(['pipeline', descriptor]);
      return options.pipeline || Promise.resolve(pipeline);
    },
    createBindGroupLayout: (descriptor) => { events.push(['bindings', descriptor]); return {}; },
    createPipelineLayout: () => ({}),
    createBuffer: () => ({ destroy() { events.push('destroy buffer'); } }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw(count) { events.push('draw ' + count); }, end() {} }),
      finish: () => ({}),
    }),
    queue: {
      writeBuffer(buffer, offset, data) { events.push(['upload', new Uint32Array(data).slice()]); },
      submit() { events.push('submit'); },
      onSubmittedWorkDone: () => options.completion || Promise.resolve(),
    },
  };
  const adapter = { limits, info: { isFallbackAdapter: !!options.software }, isFallbackAdapter: !!options.legacySoftware,
    requestDevice: () => { events.push('request device'); return options.devicePromise || Promise.resolve(device); } };
  const gpu = { requestAdapter: () => options.adapterPromise || Promise.resolve(options.missing ? null : adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm' };
  const session = createPreview({ gpu, createCanvas: () => canvas, timeoutMs: options.timeoutMs || FAR,
    onLoss: options.onLoss || (() => {}) });
  return { session, device, canvas, events, loss, handlers };
}

test('GPU uniforms preserve resolved seeds and the shared quantized frame clock', () => {
  const p = fixture();
  for (const seed of [0, 1, 0xffffffff, -1, -1.9, 1.9, 4294967298]) {
    const solved = solve(p, seed);
    const { data, t, clock } = uniformData(p, solved, 0.47, 1920, 1080);
    assert.equal(data.byteLength, UNIFORM_BYTES);
    assert.deepEqual([...new Uint32Array(data).slice(0, 4)], [1920, 1080, solved.seed, clockAt(p, 0.47).frame]);
    assert.equal(t, frameT(p, 0.47));
    assert.equal(clock.seconds, clockAt(p, t).seconds);
    assert.deepEqual([...new Float32Array(data).slice(4, 10)], [Math.fround(t), Math.fround(clock.seconds), 80, 40, 0.25, 0]);
  }
});

test('GPU uniforms reject non-float32 inputs before submission and cap dimensions', () => {
  for (const value of [NaN, Infinity, 1e40, '1', undefined]) {
    const p = fixture({ preview: { ...fixture().preview, uniforms: () => [value] } });
    assert.throws(() => uniformData(p, solve(p), 0, 80, 40), /finite float32/);
  }
  for (const values of [new Float64Array(1), new Array(17).fill(1), Promise.resolve([]), null]) {
    const p = fixture({ preview: { ...fixture().preview, uniforms: () => values } });
    assert.throws(() => uniformData(p, solve(p), 0, 80, 40), /at most 16/);
  }
  for (const [w, h] of [[4097, 1], [4096, 4096], [1.5, 10], [0, 1]]) assert.throws(() => dimensions(w, h), /dimensions/);
  dimensions(3840, 2160);
  const p = fixture({ size: { w: 1e40, h: 1 } });
  assert.throws(() => uniformData(p, solve(p), 0, 10, 10), /design width/);
});

test('GPU preview completes submission before presentation and disposes owned resources', async () => {
  const h = hardware(), p = fixture();
  const result = await h.session.draw(p, solve(p), 0.47, 80, 40, { present: () => h.events.push('present') });
  assert.equal(result.stale, false);
  assert.equal(result.cold, true);
  assert.equal(result.allocationProxyBytes, 80 * 40 * 4 + UNIFORM_BYTES);
  assert.ok(h.events.indexOf('present') > h.events.indexOf('submit'));
  assert.equal(typeof h.events.find((e) => e[0] === 'pipeline')[1].layout, 'object', 'uniform-free shaders keep an explicit layout');
  assert.equal(h.events.find((e) => e[0] === 'bindings')[1].entries[0].buffer.minBindingSize, UNIFORM_BYTES);
  assert.equal((await h.session.draw(p, solve(p), 1, 80, 40)).cold, false);
  h.session.dispose(); h.session.dispose();
  assert.equal(h.events.filter((e) => e === 'destroy device').length, 1);
  assert.equal(h.events.filter((e) => e === 'destroy buffer').length, 1);
  assert.equal(h.canvas.width, 1);
});

test('GPU preview rejects unavailable adapters, device limits and shader failures', async () => {
  const p = fixture();
  const unavailable = createPreview({ gpu: null });
  await assert.rejects(unavailable.draw(p, solve(p), 0, 80, 40), /unavailable/);
  for (const [options, error] of [
    [{ missing: true }, /No usable/],
    [{ software: true }, /software fallback/],
    [{ legacySoftware: true }, /software fallback/],
    [{ deviceLimits: { maxTextureDimension2D: 32 } }, /device limits/],
    [{ deviceLimits: { maxUniformBufferBindingSize: 64 } }, /device limits/],
    [{ messages: [{ type: 'error', message: 'bad shader' }] }, /bad shader/],
    [{ scopeError: { message: 'allocation failed' } }, /allocation failed/],
  ]) {
    const h = hardware(options);
    await assert.rejects(h.session.draw(p, solve(p), 0, 80, 40), error);
    assert.equal(h.events.includes('submit'), false);
    assert.equal(h.session.disposed, true);
    if (options.software || options.legacySoftware) assert.equal(h.events.includes('request device'), false);
  }
});

test('GPU preview discards stale initialization and stale queued frames', async () => {
  const p = fixture(), compile = deferred();
  const h = hardware({ pipeline: compile.promise });
  let current = true, presented = 0;
  const pending = h.session.draw(p, solve(p), 0, 80, 40, { isCurrent: () => current, present: () => presented++ });
  current = false;
  compile.resolve({ getBindGroupLayout: () => ({}) });
  assert.equal((await pending).stale, true);
  assert.equal(h.events.includes('submit'), false);
  h.session.dispose();
  const complete = deferred(), next = hardware({ completion: complete.promise });
  current = true;
  const frame = next.session.draw(p, solve(p), 0, 80, 40, { isCurrent: () => current, present: () => presented++ });
  await new Promise(setImmediate);
  current = false; complete.resolve();
  assert.equal((await frame).stale, true);
  assert.equal(presented, 0);
  next.session.dispose();
});

test('GPU preview is single-flight and reports real loss only for a live session', async () => {
  const complete = deferred(), messages = [], p = fixture();
  const h = hardware({ completion: complete.promise, onLoss: (message) => messages.push(message) });
  const pending = h.session.draw(p, solve(p), 0, 80, 40);
  const rejected = assert.rejects(pending, /disposed|fixture loss/);
  await assert.rejects(h.session.draw(p, solve(p), 1, 80, 40), /in flight/);
  h.loss.resolve({ reason: 'destroyed', message: 'fixture loss' });
  await new Promise(setImmediate);
  complete.resolve();
  await rejected;
  assert.equal(messages.length, 1);
  assert.match(messages[0], /fixture loss/);
  const old = hardware({ onLoss: (message) => messages.push(message) });
  await old.session.draw(p, solve(p), 0, 80, 40);
  old.session.dispose(); old.loss.resolve({ message: 'late loss' });
  await new Promise(setImmediate);
  assert.equal(messages.length, 1);
});

test('GPU preview times out and destroys a device delivered after the deadline', async () => {
  const late = deferred(), p = fixture();
  const h = hardware({ devicePromise: late.promise, timeoutMs: 5 });
  // A deadline that never fires would leave nothing pending but this promise,
  // and Node would cancel the test instead of failing it; a guard far past the
  // deadline makes that a failure that names the cause.
  let guard;
  const never = new Promise((resolve, reject) => { guard = setTimeout(() => reject(new Error('the deadline never fired')), 5000); });
  await assert.rejects(Promise.race([h.session.draw(p, solve(p), 0, 80, 40), never]), /timed out/);
  clearTimeout(guard);
  late.resolve(h.device);
  await new Promise(setImmediate);
  assert.equal(h.events.filter((e) => e === 'destroy device').length, 1);
  assert.equal(h.events.includes('submit'), false);
});

test('disposing GPU initialization cancels promptly and releases a late device', async () => {
  const late = deferred(), p = fixture(), h = hardware({ devicePromise: late.promise, timeoutMs: 10000 });
  const pending = h.session.draw(p, solve(p), 0, 80, 40);
  const rejected = assert.rejects(pending, /disposed/);
  await new Promise(setImmediate);
  h.session.dispose();
  await rejected;
  late.resolve(h.device);
  await new Promise(setImmediate);
  assert.equal(h.events.filter((e) => e === 'destroy device').length, 1);
});

function headlessHardware(options = {}) {
  const events = [], loss = deferred(), buffers = [], dispatches = [], writes = [];
  const limits = { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxUniformBufferBindingSize: 65536 };
  const makeBuf = ({ size, usage }) => {
    const ab = new ArrayBuffer(size);
    if (!options.realCopy && (usage & 0x01) !== 0 && options.fillLinear) {
      const f = new Float32Array(ab);
      for (let i = 0; i < f.length; i += 4) { f[i] = 1.6; f[i + 1] = 0.25; f[i + 2] = 0.05; f[i + 3] = 1; }
    } else if (!options.realCopy && (usage & 0x01) !== 0) {
      const u = new Uint8Array(ab);
      for (let i = 0; i < u.length; i += 4) { u[i] = 180; u[i + 1] = 120; u[i + 2] = 64; u[i + 3] = 255; }
    }
    const buf = {
      size,
      usage,
      _ab: ab,
      mapAsync: async () => {
        events.push('map');
        if (options.mapPromise) await options.mapPromise;
      },
      getMappedRange: (off = 0, len = size - off) => ab.slice(off, off + len),
      unmap() { events.push('unmap'); },
      destroy() { events.push('destroy buffer'); },
    };
    buffers.push(buf);
    return buf;
  };
  const device = {
    limits: { ...limits, ...options.deviceLimits },
    lost: loss.promise,
    addEventListener() {},
    destroy() { events.push('destroy device'); },
    pushErrorScope() {},
    popErrorScope: async () => options.scopeError || null,
    createShaderModule: ({ code }) => {
      const kind = code.includes('artifexFragmentLinear')
        ? 'linear'
        : code.includes('velocityPass')
          ? 'medium-solver'
          : code.includes('opticalPass')
            ? 'medium-render'
            : 'other';
      events.push(['shader', kind]);
      return { getCompilationInfo: async () => ({ messages: options.messages || [] }) };
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async (desc) => {
      events.push(['renderFormat', desc.fragment.targets[0].format]);
      return { getBindGroupLayout: () => ({}) };
    },
    createComputePipelineAsync: async (desc) => {
      events.push(['compute', desc.compute.entryPoint]);
      return { entryPoint: desc.compute.entryPoint, getBindGroupLayout: () => ({}) };
    },
    createTexture: (desc) => {
      events.push(['texture', desc.format, desc.size]);
      return { createView: () => ({}), destroy() { events.push('destroy texture'); } };
    },
    createBuffer: makeBuf,
    createBindGroup: () => ({}),
    createCommandEncoder: () => {
      const ops = [];
      let curPipe = null;
      return {
        beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw(n) { events.push('draw ' + n); }, end() {} }),
        beginComputePass: () => ({
          setPipeline(pipe) { curPipe = pipe; },
          setBindGroup() {},
          dispatchWorkgroups(x, y) {
            events.push(['dispatch', x, y]);
            const ep = curPipe && curPipe.entryPoint ? curPipe.entryPoint : null;
            dispatches.push([ep, x, y]);
            ops.push({ kind: 'dispatch', ep, x, y });
          },
          end() {},
        }),
        copyBufferToBuffer(src, srcOff, dst, dstOff, copySize) {
          events.push('copyBuf');
          ops.push({ kind: 'copy', src, srcOff, dst, dstOff, copySize });
        },
        finish: () => ({ ops }),
      };
    },
    queue: {
      writeBuffer(buf, offset, data, dataOffset, size) {
        events.push('writeBuf');
        if (buf && buf._ab && data) {
          const isView = ArrayBuffer.isView(data);
          const bpe = isView ? (data.BYTES_PER_ELEMENT || 1) : 1;
          const srcBuf = isView ? data.buffer : data;
          const byteStart = (isView ? data.byteOffset : 0) + (dataOffset || 0) * bpe;
          const byteLen = size !== undefined ? size * bpe : data.byteLength - (dataOffset || 0) * bpe;
          const slice = new Uint8Array(srcBuf, byteStart, byteLen);
          new Uint8Array(buf._ab, offset, byteLen).set(slice);
          writes.push({ buf, offset, bytes: slice.slice() });
        }
      },
      submit(cmdBufs) {
        events.push('submit');
        if (Array.isArray(cmdBufs)) {
          for (const cb of cmdBufs) {
            for (const op of (cb && cb.ops) || []) {
              if (op.kind === 'dispatch' && options.onDispatch) {
                options.onDispatch(op.ep, op.x, op.y, buffers);
              } else if (op.kind === 'copy' && options.realCopy && op.src && op.src._ab && op.dst && op.dst._ab) {
                new Uint8Array(op.dst._ab, op.dstOff, op.copySize)
                  .set(new Uint8Array(op.src._ab, op.srcOff, op.copySize));
              }
            }
          }
        }
      },
    },
  };
  const adapter = {
    limits,
    info: { isFallbackAdapter: Boolean(options.software) },
    isFallbackAdapter: Boolean(options.legacySoftware),
    requestDevice: () => Promise.resolve(device),
  };
  const gpu = {
    requestAdapter: () => Promise.resolve(options.missing ? null : adapter),
  };
  return { gpu, events, loss, buffers, dispatches, writes };
}

test('createHeadlessGpu renders into linear rgba16float targets, fuses developLinear on finish, and fails closed on missing or software adapters', async () => {
  await assert.rejects(createHeadlessGpu({ gpu: null }), /unavailable/);
  await assert.rejects(createHeadlessGpu({ gpu: headlessHardware({ missing: true }).gpu }), /No usable/);
  await assert.rejects(createHeadlessGpu({ gpu: headlessHardware({ software: true }).gpu }), /software fallback/);

  const wgsl = linearShaderSource('fn artifexPixel(p: vec2f) -> vec3f { return vec3f(0.5); }');
  assert.ok(wgsl.includes('artifexFragmentLinear') && wgsl.includes('artifexToLinear1'));

  const h = headlessHardware();
  const session = await createHeadlessGpu({ gpu: h.gpu, timeoutMs: FAR });
  const p = fixture();
  const res = await session.renderPiece(p, solve(p, 7), 0, 16, 8);
  assert.equal(res.format, 'rgba16float');
  assert.equal(res.width, 16);
  assert.equal(res.height, 8);
  assert.equal(res.data.length, 16 * 8 * 4);
  assert.ok(h.events.some((e) => Array.isArray(e) && e[0] === 'renderFormat' && e[1] === 'rgba16float'));
  assert.ok(h.events.some((e) => Array.isArray(e) && e[0] === 'texture' && e[1] === 'rgba16float'));

  // Fused HDR finish + shutter path via drawFrame.gpu
  const hHdr = headlessHardware({ fillLinear: true });
  const hdrPiece = fixture({
    finish: { bloom: 0.3, halation: 0.2, vignette: 0.15, dither: 1, shutter: { samples: 2, angle: 180, jitter: 0.5 } },
  });
  let painted = null;
  const surface = {
    canvas: { width: 16, height: 8 },
    createImageData: (w, ht) => ({ width: w, height: ht, data: new Uint8ClampedArray(w * ht * 4) }),
    putImageData(img) { painted = img.data; },
  };
  const gpuOut = await drawFrame.gpu(surface, hdrPiece, solve(hdrPiece, 3), 0, { gpu: hHdr.gpu, export: true, readLinear: true });
  assert.equal(gpuOut.format, 'rgba16float');
  assert.equal(gpuOut.linear.length, 16 * 8 * 4);
  assert.ok(painted instanceof Uint8ClampedArray && painted.length === 16 * 8 * 4);
  assert.equal(painted[3], 255);

  // CPU fallback when fallback === 'cpu' and WebGPU is unavailable
  let cpuDrawn = 0;
  const cpuPiece = validate({ name: 'no-preview', size: { w: 16, h: 8 }, draw() { cpuDrawn++; } });
  await assert.rejects(drawFrame.gpu(surface, cpuPiece, solve(cpuPiece, 1), 0, { requireGpu: true }), /no GPU preview/);
  await assert.rejects(drawFrame.gpu({}, null, null, 0, { requireGpu: true }), /no GPU preview/);
  const fb = await drawFrame.gpu({}, p, solve(p, 1), 0, { gpu: null, fallback: 'cpu' });
  assert.equal(fb.format, 'canvas2d');
  assert.equal(cpuDrawn, 0);

  session.dispose();
  assert.equal(session.disposed, true);
  await assert.rejects(session.renderPiece(p, solve(p, 1), 0, 16, 8), /disposed/);
});

test('core/render.js lazy-loads core/webgpu-preview.js only on GPU adapter paths and default reach() bundles omit it', async () => {
  const vm = require('node:vm');
  const { reach, bundle } = require('../tools/build-page.js');
  const renderPath = require.resolve('../core/render.js');
  const previewPath = require.resolve('../core/webgpu-preview.js');
  const savedRender = require.cache[renderPath];
  const savedPreview = require.cache[previewPath];
  try {
    delete require.cache[renderPath];
    delete require.cache[previewPath];
    const freshRender = require(renderPath);
    assert.equal(previewPath in require.cache, false, 'requiring core/render.js does not eagerly load core/webgpu-preview.js');
    const p = fixture();
    const solved = solve(p, 5);
    freshRender.drawFrame({ save() {}, restore() {}, scale() {} }, p, solved, 0);
    assert.equal(previewPath in require.cache, false, 'CPU drawFrame does not load core/webgpu-preview.js');
    const fb = await freshRender.drawFrame.gpu({}, p, solved, 0, { gpu: null, fallback: 'cpu' });
    assert.equal(fb.format, 'canvas2d');
    assert.equal(previewPath in require.cache, false, 'drawFrame.gpu CPU fallback without adapter does not load core/webgpu-preview.js');
    const h = headlessHardware();
    const res = await freshRender.drawFrame.gpu({}, p, solved, 0, { gpu: h.gpu });
    assert.equal(previewPath in require.cache, true, 'drawFrame.gpu with navigator.gpu lazily loads core/webgpu-preview.js');
    assert.equal(res.format, 'rgba16float');
  } finally {
    if (savedRender) require.cache[renderPath] = savedRender; else delete require.cache[renderPath];
    if (savedPreview) require.cache[previewPath] = savedPreview; else delete require.cache[previewPath];
  }

  // Default reach(['core/render.js']) bundle omits core/webgpu-preview.js and runs CPU/fallback cleanly.
  const ids = reach(['core/render.js']);
  assert.equal(ids.includes('core/webgpu-preview.js'), false);
  const src = bundle(null, ids);
  const ctx = vm.createContext({});
  vm.runInContext(src, ctx);
  const out = await vm.runInContext(`(async () => {
    const req = __require('');
    const { validate, solve } = req('core/piece.js');
    const { drawFrame } = req('core/render.js');
    const p = validate({
      name: 'gpu-lazy', size: { w: 16, h: 8 }, draw() {},
      preview: { kind: 'webgpu-pixels', wgsl: 'fn artifexPixel(p: vec2f) -> vec3f { return vec3f(0.5); }', uniforms: () => [] },
    });
    const s = solve(p, 1);
    const tCpu = drawFrame({ save() {}, restore() {}, scale() {} }, p, s, 0);
    let errMsg = '';
    try {
      await drawFrame.gpu({}, p, s, 0, { gpu: { requestAdapter: async () => null } });
    } catch (e) {
      errMsg = e.message;
    }
    const fb = await drawFrame.gpu({}, p, s, 0, { gpu: { requestAdapter: async () => null }, fallback: 'cpu' });
    return { tCpu, errMsg, fallbackFormat: fb.format };
  })()`, ctx);
  assert.equal(out.tCpu, 0);
  assert.match(out.errMsg, /module not bundled: core\/webgpu-preview\.js/);
  assert.equal(out.fallbackFormat, 'canvas2d');
});

function makeMediumSnap({ cols = 20, rows = 18, waterCount = 1, paintCount = 0, wet = true } = {}) {
  const n = cols * rows;
  const tcols = Math.ceil(cols / 16), trows = Math.ceil(rows / 16);
  const h = Float32Array.from({ length: n }, (_, i) => (i % 7) * 0.1);
  const cap = new Float32Array(n).fill(0.5);
  const Hw = new Float32Array(n);
  const Hd = new Float32Array(n);
  const M = new Uint8Array(n);
  const u = new Float32Array(n);
  const v = new Float32Array(n);
  const p = new Float32Array(n);
  const sat = new Float32Array(n);
  const marks = new Uint8Array(tcols * trows);
  const water = Array.from({ length: waterCount }, (_, k) => ({
    K: [0.2 + k * 0.1, 0.3, 0.5],
    S: [0.1, 0.2, 0.3 + k * 0.05],
    granulation: 0.7,
    staining: 0.25,
    density: 0.6,
  }));
  const paints = Array.from({ length: paintCount }, (_, k) => ({
    K: [0.4 + k * 0.1, 0.2, 0.1],
    S: [0.6, 0.5, 0.3],
  }));
  const g = water.map(() => new Float32Array(n));
  const d = water.map(() => new Float32Array(n));
  const wetPig = paints.map(() => new Float32Array(n));
  const dryPig = paints.map(() => new Float32Array(n));
  if (wet) {
    const idx = 2 * cols + 3;
    M[idx] = 1; p[idx] = 0.75; u[idx] = 0.25; v[idx] = -0.15; sat[idx] = 0.4;
    marks[0] = 1;
    if (waterCount > 0) { g[0][idx] = 0.9; d[0][idx] = 0.35; }
  }
  if (paintCount > 0) {
    Hw[1] = 0.2; Hd[1] = 0.3; wetPig[0][1] = 0.2; dryPig[0][1] = 0.3;
  }
  return {
    cols, rows, tcols, trows, paperLin: [0.9, 0.85, 0.75], tooth: 0.4,
    water, paints, h, cap, Hw, Hd, M, u, v, p, sat, g, d, wet: wetPig, dry: dryPig,
    tilt: [0.1, -0.2], evap: [0.002, 0.0005], marks,
  };
}

test('createHeadlessGpu stepMedium uploads bounded subranges, dispatches solver passes, reads back state, and enforces lifecycle guards', async () => {
  // Empty sheet short-circuits before any compute dispatch or mapAsync.
  const emptyHw = headlessHardware({ realCopy: true });
  const emptySession = await createHeadlessGpu({ gpu: emptyHw.gpu, timeoutMs: FAR });
  const emptySnap = makeMediumSnap({ wet: false });
  const emptyRes = await emptySession.stepMedium(emptySnap, 2);
  assert.equal(typeof emptyRes.totalMs, 'number');
  assert.equal(emptyHw.dispatches.length, 0, 'empty sheet dispatches zero compute passes');
  assert.equal(emptyHw.events.includes('map'), false, 'empty sheet skips readback');
  emptySession.dispose();

  // Active sheet with 1 water pigment: verify shader compilation, UBO, dispatches, readback and subrange isolation.
  const bigSnap = makeMediumSnap({ cols: 20, rows: 40, waterCount: 1, wet: true });
  const untouched = 39 * 20 + 5;
  bigSnap.u[untouched] = 7.25;
  bigSnap.d[0][untouched] = 3.5;

  const hw = headlessHardware({
    realCopy: true,
    onDispatch(ep, _x, _y, bufs) {
      // Buffer order in ensureMediumBuffers: 0:ubo, 1:staticCell, 2:stateA, 3:stateB, 4:maskM, 5:pigGD, 6:pigTmp, 7:stageAll
      const stateA = new Float32Array(bufs[2]._ab);
      const stateB = new Float32Array(bufs[3]._ab);
      const maskM = new Uint32Array(bufs[4]._ab);
      const pigGD = new Float32Array(bufs[5]._ab);
      const cells = bigSnap.cols * bigSnap.rows;
      const idx = 2 * bigSnap.cols + 3;
      if (ep === 'soakAndEvapPass') {
        stateA[idx] = 1.5;              // u
        stateA[cells + idx] = -0.75;    // v
        stateA[2 * cells + idx] = 0.625;// p
        stateB[cells + idx] = 0.5;      // nextSat written to stateB[n + i] (no read/write race with stateA[3n + j])
        maskM[idx] = 1;
        pigGD[idx] = 0.4;               // g[0]
        pigGD[8 * cells + idx] = 0.85;  // d[0]
      } else if (ep === 'copySat') {
        stateA[3 * cells + idx] = stateB[cells + idx];
      }
    },
  });
  const session = await createHeadlessGpu({ gpu: hw.gpu, timeoutMs: FAR });
  const r1 = await session.stepMedium(bigSnap, 2);
  assert.equal(typeof r1.totalMs, 'number');

  // All 14 compute entry points compiled once (including copySat double-buffer commit).
  const compiled = hw.events.filter((e) => Array.isArray(e) && e[0] === 'compute').map((e) => e[1]);
  assert.equal(compiled.length, 14);
  for (const name of ['velocityPass', 'copyUV', 'relaxDivPass', 'clampAndBlurH', 'blurVAndEdgeLoss',
    'carryPigPass', 'commitPig', 'spreadPigPass', 'driftPigPass', 'carryPressurePass',
    'settlePigPass', 'soakPrepPass', 'soakAndEvapPass', 'copySat']) {
    assert.ok(compiled.includes(name), `compiled ${name}`);
  }
  // UBO fields match snap parameters.
  const uboAb = hw.buffers[0]._ab;
  const u32 = new Uint32Array(uboAb), f32 = new Float32Array(uboAb);
  assert.deepEqual([...u32.slice(0, 6)], [20, 40, 1, 0, 0, 20]);
  assert.equal(f32[8], Math.fround(0.1));
  assert.equal(f32[9], Math.fround(-0.2));
  assert.equal(f32[10], Math.fround(0.002));
  assert.equal(f32[11], Math.fround(0.0005));
  assert.equal(f32[12], Math.fround(0.7));
  assert.equal(f32[20], Math.fround(0.003 + 0.02 * 0.6));
  assert.equal(f32[44], Math.fround(0.25));

  // Verify 2 steps x (2 + 16 relax + 2 blur + 8 pigment + 1 pressure + 1 settle + 3 soak/copySat) = 66 dispatches.
  assert.equal(hw.dispatches.length, 66);
  assert.equal(hw.dispatches.filter(([ep]) => ep === 'relaxDivPass').length, 16);
  assert.equal(hw.dispatches.filter(([ep]) => ep === 'settlePigPass').length, 2);
  assert.equal(hw.dispatches.filter(([ep]) => ep === 'copySat').length, 2);

  // Verify readback updated active cell and kept out-of-window cells untouched.
  const activeIdx = 2 * 20 + 3;
  assert.equal(bigSnap.u[activeIdx], 1.5);
  assert.equal(bigSnap.v[activeIdx], -0.75);
  assert.equal(bigSnap.p[activeIdx], 0.625);
  assert.equal(bigSnap.sat[activeIdx], 0.5);
  assert.equal(bigSnap.M[activeIdx], 1);
  assert.equal(bigSnap.g[0][activeIdx], Math.fround(0.4));
  assert.equal(bigSnap.d[0][activeIdx], Math.fround(0.85));
  assert.equal(bigSnap.u[untouched], 7.25, 'out-of-window u preserved');
  assert.equal(bigSnap.d[0][untouched], 3.5, 'out-of-window d preserved');

  // Second call reuses compiled pipelines and staticCell when h reference is unchanged.
  const staticUploadsBefore = hw.writes.filter((w) => w.buf === hw.buffers[1]).length;
  const waterOnly = { ...bigSnap, water: [], g: [], d: [], marks: null };
  hw.dispatches.length = 0;
  await session.stepMedium(waterOnly, 1);
  assert.equal(hw.events.filter((e) => Array.isArray(e) && e[0] === 'compute').length, 14, 'pipelines cached');
  assert.equal(hw.writes.filter((w) => w.buf === hw.buffers[1]).length, staticUploadsBefore, 'staticCell cached for same h');
  assert.equal(hw.dispatches.some(([ep]) => ep === 'carryPigPass' || ep === 'settlePigPass'), false, 'zero-pigment step skips pigment passes');

  // Single-flight busy rejection and dispose cleanup.
  const gate = deferred();
  const busyHw = headlessHardware({ realCopy: true, mapPromise: gate.promise });
  const busySession = await createHeadlessGpu({ gpu: busyHw.gpu, timeoutMs: FAR });
  const inflight = busySession.stepMedium(makeMediumSnap({ cols: 20, rows: 18 }), 1);
  await new Promise(setImmediate);
  await assert.rejects(busySession.stepMedium(makeMediumSnap({ cols: 20, rows: 18 }), 1), /in flight/);
  gate.resolve();
  await inflight;
  busySession.dispose();
  await assert.rejects(busySession.stepMedium(makeMediumSnap({ cols: 20, rows: 18 }), 1), /disposed/);

  // Shader compile error fails closed and disposes the session.
  const badHw = headlessHardware({ messages: [{ type: 'error', message: 'solver wgsl syntax error' }] });
  const badSession = await createHeadlessGpu({ gpu: badHw.gpu, timeoutMs: FAR });
  await assert.rejects(badSession.stepMedium(makeMediumSnap({ cols: 20, rows: 18 }), 1), /solver wgsl syntax error/);
  assert.equal(badSession.disposed, true);
  session.dispose();
});

test('createHeadlessGpu renderMedium supports sRGB and linear developLinear paths, reallocates on growth, and fails closed', async () => {
  const { developLinear } = require('../core/finish.js');
  const snap = makeMediumSnap({ cols: 8, rows: 6, waterCount: 1, paintCount: 1, wet: true });
  const n = snap.cols * snap.rows;

  const hw = headlessHardware({
    realCopy: true,
    onDispatch(ep, _x, _y, bufs) {
      if (ep !== 'opticalPass') return;
      // Buffer order in ensureMediumRenderBuffers: 0:ubo, 1:cellSurf, 2:zBuf, 3:waterSum, 4:dryPig, 5:wetPig, 6:outLin, 7:outRgba, 8:stageLin, 9:stageRgba
      const base = bufs.length - 10;
      const outLin = new Float32Array(bufs[base + 6]._ab);
      const outRgba = new Uint8Array(bufs[base + 7]._ab);
      for (let i = 0; i < outLin.length; i += 4) {
        outLin[i] = 0.5; outLin[i + 1] = 0.25; outLin[i + 2] = 0.125; outLin[i + 3] = 1;
      }
      for (let i = 0; i < outRgba.length; i += 4) {
        outRgba[i] = 190; outRgba[i + 1] = 135; outRgba[i + 2] = 95; outRgba[i + 3] = 255;
      }
    },
  });
  const session = await createHeadlessGpu({ gpu: hw.gpu, timeoutMs: FAR });
  const opt = { L: [-0.5, -0.5, 0.707], relief: 1.2, gloss: 0.4, shadows: 0.6, sheen: 0.8 };

  // Direct sRGB path (no finish, no readLinear).
  const srgb = await session.renderMedium(snap, opt);
  assert.equal(srgb.width, 8);
  assert.equal(srgb.height, 6);
  assert.equal(srgb.format, 'rgba16float');
  assert.equal(srgb.linear, undefined);
  assert.equal(srgb.data.length, n * 4);
  assert.deepEqual([...srgb.data.slice(0, 4)], [190, 135, 95, 255]);
  assert.deepEqual(hw.dispatches.map(([ep]) => ep), ['heightPass', 'opticalPass']);

  // Verify packed cellSurf (wet sheen on active cell) and waterSum (d + g).
  const cellSurf = new Float32Array(hw.buffers[1]._ab);
  const idx = 2 * 8 + 3;
  assert.equal(cellSurf[idx * 4 + 3], Math.fround(Math.min(1, snap.p[idx] * 3) * opt.sheen));
  const waterSum = new Float32Array(hw.buffers[3]._ab);
  assert.equal(waterSum[idx], Math.fround(snap.d[0][idx] + snap.g[0][idx]));

  // Linear + finish path with readLinear: true matches developLinear directly.
  const finish = { vignette: 0.2, dither: 1 };
  const solved = { seed: 9, params: {} };
  const hdr = await session.renderMedium(snap, { ...opt, finish, solved, frame: 2, readLinear: true });
  assert.ok(hdr.linear instanceof Float32Array && hdr.linear.length === n * 4);
  const expected = developLinear(hdr.linear, 8, 6, finish, solved, 2);
  assert.deepEqual([...hdr.data], [...expected]);

  // Finish without readLinear omits linear array on result while still developing linear buffer.
  const hdrNoRead = await session.renderMedium(snap, { ...opt, finish, solved, frame: 2, readLinear: false });
  assert.equal(hdrNoRead.linear, undefined);
  assert.deepEqual([...hdrNoRead.data], [...expected]);

  // Reallocation when pigment count grows destroys old render buffers cleanly.
  const destroysBefore = hw.events.filter((e) => e === 'destroy buffer').length;
  const bigger = makeMediumSnap({ cols: 8, rows: 6, waterCount: 2, paintCount: 2, wet: true });
  await session.renderMedium(bigger, opt);
  assert.equal(hw.events.filter((e) => e === 'destroy buffer').length, destroysBefore + 10);

  // Dispose destroys current buffers and refuses subsequent renderMedium calls.
  session.dispose();
  await assert.rejects(session.renderMedium(snap, opt), /disposed/);

  // Scope error on renderer init fails closed and disposes session.
  const badHw = headlessHardware({ scopeError: { message: 'render init oom' } });
  const badSession = await createHeadlessGpu({ gpu: badHw.gpu, timeoutMs: FAR });
  await assert.rejects(badSession.renderMedium(snap, opt), /render init oom/);
  assert.equal(badSession.disposed, true);
});
