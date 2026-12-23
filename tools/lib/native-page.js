'use strict';

const { isDeepStrictEqual } = require('node:util');
const edge = require('./edge-cdp.js');

function dimensions(width, height) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || width * height > 24000000) {
    throw new Error('view: use positive integer width and height up to 24000000 pixels together');
  }
}

// These functions execute in the document.
async function repaint() {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function controls() {
  function luminance(color) {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!rgb) return null;
    const [r, g, b] = rgb.slice(1).map(channel => {
      const v = Number(channel) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(el) {
    const style = getComputedStyle(el);
    if (style.backgroundImage !== 'none' || style.opacity !== '1') return null;
    const fg = luminance(style.color), bg = luminance(style.backgroundColor);
    if (fg === null || bg === null) return null;
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  }

  const list = [];
  for (const el of document.querySelectorAll('button,input,select,textarea,a[href],summary,canvas,svg[viewBox],[role],[tabindex],[contenteditable]')) {
    const { x, y, width, height } = Element.prototype.getBoundingClientRect.call(el);
    if (!width || !height) continue;
    // Named form children can shadow even inherited DOM methods and getters.
    const attr = name => Element.prototype.getAttribute.call(el, name) || '';
    const tag = Reflect.get(Element.prototype, 'localName', el);
    const label = attr('aria-label') || (tag !== 'form' && el.labels?.[0]?.textContent) ||
      attr('title') || Reflect.get(Node.prototype, 'textContent', el) || '';
    list.push({ tag, id: attr('id').slice(0, 128), role: attr('role').slice(0, 64),
      cssContrast: contrast(el), label: label.trim().slice(0, 128), x, y, width, height });
    if (list.length === 100) break;
  }
  return list;
}

function center(selector) {
  const element = document.querySelector(selector);
  const box = element && Element.prototype.getBoundingClientRect.call(element);
  if (!box?.width || !box.height) throw new Error('view: no visible target for ' + selector);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (!Node.prototype.contains.call(element, document.elementFromPoint(x, y))) throw new Error('view: target center is obstructed or offscreen: ' + selector);
  return [x, y];
}

// CDP would turn a DOM node into {} and nested nonfinite numbers into null.
async function project(fn, args) {
  const value = await fn(...args);
  if (value === undefined) return;
  function check(v) {
    if (v === null || typeof v === 'boolean' || typeof v === 'string' || Number.isFinite(v)) return;
    if (typeof v === 'object') {
      const array = Array.isArray(v);
      const keys = Object.keys(v);
      if ((array ? keys.length === v.length && keys.every((k, i) => k === String(i))
        : [Object.prototype, null].includes(Object.getPrototypeOf(v))) &&
        Reflect.ownKeys(v).length === keys.length + Number(array) && !active.has(v)) {
        active.add(v);
        for (const key of keys) check(Object.getOwnPropertyDescriptor(v, key).value);
        active.delete(v);
        return;
      }
    }
    throw new Error('view: return a plain JSON value from run');
  }
  const active = new Set();
  check(value);
  return value;
}

const keys = new Map(Object.entries({
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34,
  End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
}));

function resize(client, width, height) {
  return client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}

function canvasPng(selector) {
  const matches = document.querySelectorAll(selector);
  const canvas = matches[0];
  if (matches.length !== 1 || !(canvas instanceof HTMLCanvasElement)) {
    throw new Error('view: expected exactly one canvas for ' + selector);
  }
  const proto = HTMLCanvasElement.prototype;
  const width = Reflect.get(proto, 'width', canvas), height = Reflect.get(proto, 'height', canvas);
  if (!width || !height || width * height > 24000000) {
    throw new Error('view: canvas must have 1 to 24000000 pixels');
  }
  const url = proto.toDataURL.call(canvas, 'image/png');
  if (!url.startsWith('data:image/png;base64,')) throw new Error('view: canvas PNG unavailable');
  return url.slice('data:image/png;base64,'.length);
}

function pointerMode(options, type) {
  if (!Object.hasOwn(options, 'pointer')) return 'mouse';
  if (type !== 'html') throw new Error('view: pointer applies only to HTML');
  const { pointer } = options;
  if (!['mouse', 'touch'].includes(pointer)) throw new Error('view: pointer must be mouse or touch');
  return pointer;
}

async function contact(client, signal, path) {
  const touch = (type, point) => {
    signal.throwIfAborted();
    return client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  };
  await touch('touchStart', path[0]);
  try {
    for (const point of path.slice(1)) await touch('touchMove', point);
    await touch('touchEnd');
  } catch (error) {
    if (!signal.aborted) await cleanup(() => touch('touchCancel'), error);
    throw error;
  }
}

async function session(client, context, { width, height, pointer }, action, batch) {
  const { signal } = context;
  const captures = [];
  async function run(fn, ...args) {
    signal.throwIfAborted();
    if (typeof fn !== 'function') throw new Error('view: run takes a function');
    const json = JSON.stringify(args);
    if (!isDeepStrictEqual(args, JSON.parse(json))) throw new Error('view: use plain JSON arguments');
    const expression = '(' + project + ')((' + Function.prototype.toString.call(fn) + '\n), JSON.parse(' + JSON.stringify(json) + '))';
    const value = await edge.evaluate(client, expression);
    edge.pageErrors(client, context);
    return value;
  }

  if (!width) {
    [width, height] = await run(async () => {
      const image = document.images[0];
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
    dimensions(width, height);
    await resize(client, width, height);
  }

  let touching = false;
  async function input(...points) {
    if (!points.length) throw new Error('view: input needs at least one target');
    const path = [];
    for (const point of points) {
      const xy = typeof point === 'string' ? await run(center, point) : point;
      if (!Array.isArray(xy) || xy.length !== 2 || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])
        || xy[0] < 0 || xy[0] >= width || xy[1] < 0 || xy[1] >= height) {
        throw new Error('view: use [x, y] inside the viewport or a selector');
      }
      path.push({ x: xy[0], y: xy[1] });
    }
    if (pointer === 'touch') {
      if (touching) throw new Error('view: await each touch input in order');
      touching = true;
      try { await contact(client, signal, path); } finally { touching = false; }
    } else {
      const mouse = (type, { x, y }, buttons) => client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
      await mouse('mousePressed', path[0], 1);
      for (const point of path.slice(1)) await mouse('mouseMoved', point, 1);
      await mouse('mouseReleased', path.at(-1), 0);
    }
    await run(repaint);
  }

  async function key(name) {
    const key = name === 'Space' ? ' ' : name;
    if (typeof key !== 'string' || (!keys.has(key) && !/^\P{Cc}$/u.test(key))) throw new Error('view: unsupported key');
    const code = key === ' ' ? 'Space' : keys.has(key) ? key
      : /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : '';
    const vk = keys.get(key) ?? (code ? key.toUpperCase().charCodeAt(0) : 0);
    const text = key === 'Enter' ? '\r' : keys.has(key) && key !== ' ' ? '' : key;
    const event = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await client.send('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown', text });
    await client.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
    await run(repaint);
  }

  async function capture() {
    await run(repaint);
    const data = batch?.canvas === undefined
      ? (await client.send('Page.captureScreenshot', { format: 'png' })).data
      : await run(canvasPng, batch.canvas);
    edge.pageErrors(client, context);
    if (!data) throw new Error('view: missing PNG');
    if (batch) {
      batch.remaining -= Buffer.byteLength(data, 'base64');
      if (batch.remaining < 0) throw new Error('view: snapshots exceed 256 MiB');
    }
    return Buffer.from(data, 'base64');
  }
  async function snap(out) {
    if (out !== undefined && (typeof out !== 'string' || !/\.png$/i.test(out))) throw new Error('view: snap takes a new PNG path');
    captures.push({ out, bytes: await capture() });
  }

  // Track even discarded promises. A callback cannot hide a failed capture by
  // catching its rejection or finish with a capture still in flight.
  const interruption = Promise.withResolvers();
  let taking = false, snapError;
  function snapshot(...args) {
    const pending = (async () => {
      if (args.length) throw new Error('view: snap takes no arguments');
      if (taking) throw new Error('view: await each snap in order');
      if (captures.length >= 63) throw new Error('view: at most 64 captures including the initial image');
      taking = true;
      context.phase = 'snapshot ' + (captures.length + 1);
      captures.push({ bytes: await capture() });
      taking = false;
      context.phase = 'page action';
    })();
    pending.catch(error => {
      snapError ??= error;
      interruption.resolve();
    });
    return pending;
  }

  context.phase = 'initial capture';
  const initial = await capture();
  const report = { width, height, initial, controls: await run(controls), captures, result: null };
  if (action) {
    context.phase = 'page action';
    // The action can be waiting outside CDP when the browser deadline expires.
    signal.throwIfAborted();
    // Resolve on abort so a synchronous action failure cannot orphan a rejection.
    const { promise: deadline, resolve } = interruption;
    signal.addEventListener('abort', resolve, { once: true });
    try {
      const pending = action({ run, input, key, snap: batch ? snapshot : snap, controls: () => run(controls) });
      report.result = await Promise.race([deadline, pending]);
      signal.throwIfAborted();
      edge.pageErrors(client, context);
      if (snapError) throw snapError;
      if (taking) throw new Error('view: await each snap before returning');
    } finally {
      signal.removeEventListener('abort', resolve);
    }
  }
  return report;
}

async function page(bytes, options, action) {
  let { type, width, height, timeoutMs = edge.TIMEOUT_MS, raster = 'gpu' } = options;
  if (!Buffer.isBuffer(bytes) || !bytes.length || !['html', 'svg'].includes(type)) throw new Error('view: expected HTML or SVG bytes');
  if (action !== undefined && typeof action !== 'function') throw new Error('view: action must be a function');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) throw new Error('view: timeoutMs must be an integer from 100 to 300000');
  if (!['gpu', 'software'].includes(raster)) throw new Error('view: raster must be gpu or software');
  const pointer = pointerMode(options, type);
  if (width !== undefined || height !== undefined) {
    if (type !== 'html') throw new Error('view: width and height apply only to HTML');
    dimensions(width, height);
  } else if (type === 'html') {
    width = 1024;
    height = 768;
  }
  const html = type === 'html' ? new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    : '<!doctype html><style>body{margin:0}img{display:block}</style><img src="data:image/svg+xml;base64,' + bytes.toString('base64') + '">';
  // Finish emulation on a blank document before any source script can read the viewport.
  return edge.withEdge('<!doctype html>', edge.withRaster({ command: 'view', timeoutMs, once: !!action }, raster),
    (client, context) => render(client, context, html, { width, height, pointer }, action));
}

async function navigate(client, context, url) {
  const { errorText } = await client.send('Page.navigate', { url });
  if (errorText) throw new Error('view: navigation failed: ' + errorText);
  await edge.waitFor(client, context, 'location.origin === ' + JSON.stringify(new URL(url).origin) + ' && document.readyState === "complete"');
}

async function render(client, context, html, viewport, action, batch) {
  context.phase = 'viewport setup';
  const { width, height, pointer } = viewport;
  if (width) await resize(client, width, height);
  if (pointer === 'touch') await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await client.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const server = await edge.servePage(html);
  let failure;
  try {
    context.phase = 'document load';
    await navigate(client, context, server.url);
    return await session(client, context, viewport, action, batch);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await cleanup(server.close, failure);
  }
}

async function cleanup(close, failure) {
  try { await close(); } catch (error) {
    if (!failure) throw error;
    const combined = new Error((failure.message ?? failure) + '\nview: cleanup failed: ' + error.message, { cause: failure });
    if (failure.pageRefusal) combined.pageRefusal = true;
    throw combined;
  }
}

async function draft(endpoint, context, html, batch, action) {
  const { signal } = context;
  const browser = await edge.connectCDP(endpoint, signal);
  let browserContextId, client, failure;
  try {
    ({ browserContextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true }));
    const { targetId } = await browser.send('Target.createTarget', { browserContextId, url: 'about:blank' });
    // A renderer can fail while the action is waiting outside the browser.
    // Interrupt that tab immediately, keeping its control connection for cleanup.
    const fault = new AbortController();
    context.signal = AbortSignal.any([signal, fault.signal]);
    client = await edge.connectCDP(new URL('/devtools/page/' + targetId, endpoint).href, context.signal);
    client.command = 'view';
    client.page = html;
    client.onEvent(({ method, params }) => {
      if (method === 'Inspector.targetCrashed' || method === 'Inspector.detached') {
        context.errors.push('browser: draft disconnected (' + method + ')');
      }
      if (method === 'Runtime.exceptionThrown') context.errors.push(edge.exceptionText(params.exceptionDetails, html));
      if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        context.errors.push('console.error: ' + params.args.map(arg => arg.value ?? arg.description ?? arg.type).join(' '));
      }
      if (context.errors.length) fault.abort(new Error(context.errors[0]));
    });
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await edge.confirmRaster(client, batch, context);
    context.phase = 'blank navigation';
    await navigate(client, context, batch.blank);
    const report = await render(client, context, html, batch.viewport, action, batch);
    context.signal.throwIfAborted();
    return report;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    client?.close();
    // Disposing the context closes all its targets. On abort CDP disconnects
    // automatically and disposeOnDetach takes over.
    try {
      if (browserContextId && !signal.aborted) {
        await cleanup(() => browser.send('Target.disposeBrowserContext', { browserContextId }), failure);
      }
    } finally {
      browser.close();
    }
  }
}

async function pages(sources, options, action) {
  const { width, height, timeoutMs, raster, canvas } = options;
  if (!Array.isArray(sources) || !sources.length || sources.length > 12) throw new Error('view: expected 1 to 12 drafts');
  const pointer = pointerMode(options, 'html');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const documents = Array.from(sources, (bytes, index) => {
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('view: draft ' + index + ' expected HTML bytes');
    try { return decoder.decode(bytes); } catch (error) {
      throw new Error('view: draft ' + index + ' UTF-8 decoding: ' + error.message);
    }
  });
  return edge.withEdge('<!doctype html>', edge.withRaster({ command: 'view', timeoutMs, once: !!action }, raster), async (_, host) => {
    host.phase = 'draft comparison';
    const blank = await edge.servePage('<!doctype html>');
    const batch = { viewport: { width, height, pointer }, canvas, raster, remaining: 256 * 1024 * 1024, blank: blank.url };
    const reports = [], stop = new AbortController();
    const signal = AbortSignal.any([host.signal, stop.signal]);
    let next = 0, failure;
    async function worker() {
      while (!failure && next < documents.length) {
        const index = next++;
        const context = { signal, errors: [], phase: 'tab setup' };
        try {
          const invoke = action && (api => action(api, index));
          reports[index] = await draft(host.version.webSocketDebuggerUrl, context, documents[index], batch, invoke);
          signal.throwIfAborted();
          const first = reports.findIndex(Boolean);
          const unequal = reports.findIndex(r => r && r.captures.length !== reports[first].captures.length);
          if (unequal !== -1) {
            failure = new Error('view: draft ' + unequal + ' snapshot count differs from draft ' + first);
            failure.pageRefusal = true;
            stop.abort(failure);
          }
        } catch (error) {
          if (!failure) {
            host.phase = 'draft ' + index + ' ' + context.phase;
            failure = new Error('view: ' + host.phase + ': ' + (error?.message ?? error), { cause: error });
            failure.pageRefusal = true;
            stop.abort(failure);
          }
        }
      }
    }
    try {
      await Promise.all([worker(), worker()]);
      if (failure) throw failure;
      return reports;
    } finally {
      await cleanup(blank.close, failure);
    }
  });
}

module.exports = { page, pages, dimensions };
