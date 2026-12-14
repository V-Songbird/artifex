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
  const events = [], loss = deferred();
  const limits = { maxTextureDimension2D: 8192, maxBufferSize: 268435456, maxUniformBufferBindingSize: 65536 };
  const makeBuf = ({ size, usage }) => {
    const ab = new ArrayBuffer(size);
    if ((usage & 0x01) !== 0 && options.fillLinear) {
      const f = new Float32Array(ab);
      for (let i = 0; i < f.length; i += 4) { f[i] = 1.6; f[i + 1] = 0.25; f[i + 2] = 0.05; f[i + 3] = 1; }
    } else if ((usage & 0x01) !== 0) {
      const u = new Uint8Array(ab);
      for (let i = 0; i < u.length; i += 4) { u[i] = 180; u[i + 1] = 120; u[i + 2] = 64; u[i + 3] = 255; }
    }
    return {
      size,
      mapAsync: async () => { events.push('map'); },
      getMappedRange: (off = 0, len = size - off) => ab.slice(off, off + len),
      unmap() { events.push('unmap'); },
      destroy() { events.push('destroy buffer'); },
    };
  };
  const device = {
    limits: { ...limits, ...options.deviceLimits },
    lost: loss.promise,
    addEventListener() {},
    destroy() { events.push('destroy device'); },
    pushErrorScope() {},
    popErrorScope: async () => options.scopeError || null,
    createShaderModule: ({ code }) => {
      events.push(['shader', code.includes('artifexFragmentLinear') ? 'linear' : 'other']);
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
      return { getBindGroupLayout: () => ({}) };
    },
    createTexture: (desc) => {
      events.push(['texture', desc.format, desc.size]);
      return { createView: () => ({}), destroy() { events.push('destroy texture'); } };
    },
    createBuffer: makeBuf,
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw(n) { events.push('draw ' + n); }, end() {} }),
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups(x, y) { events.push(['dispatch', x, y]); }, end() {} }),
      copyBufferToBuffer() { events.push('copyBuf'); },
      finish: () => ({}),
    }),
    queue: {
      writeBuffer() { events.push('writeBuf'); },
      submit() { events.push('submit'); },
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
  return { gpu, events, loss };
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
