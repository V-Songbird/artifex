'use strict';

const test = require('node:test');
const { getEventListeners } = require('node:events');
const assert = require('node:assert/strict');
const edge = require('../tools/lib/edge-cdp.js');
const { page, pages } = require('../tools/lib/native-page.js');

const html = Buffer.from('<button>Start</button>');

function fixture(t) {
  const controller = new AbortController();
  const context = { signal: controller.signal, errors: [] };
  const events = [], frames = [], origin = 'http://127.0.0.1:1234';
  class Node {
    get textContent() { return this.text; }
    contains(el) { return el === this; }
  }
  class Element extends Node {
    get localName() { return this.tag; }
    getAttribute(key) { return this.attrs[key] ?? null; }
    getBoundingClientRect() { return { x: 1, y: 2, width: 10, height: 6 }; }
  }
  const button = Object.assign(new Element(), { tag: 'button', attrs: { id: 'go' }, text: 'Start' });
  const style = { backgroundImage: 'none', opacity: '1', color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' };
  const document = {
    fonts: { ready: Promise.resolve() }, readyState: 'complete',
    querySelector: s => s === '#go' ? button : null, querySelectorAll: () => [button],
    elementFromPoint: () => button,
    images: [{ async decode() { this.naturalWidth = 7; this.naturalHeight = 3; } }],
  };
  const client = {
    async send(name, params) {
      events.push([name, params]);
      if (name === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved') style.color = style.backgroundColor;
      if (name === 'Runtime.evaluate') {
        const value = await Function('Element', 'Node', 'getComputedStyle', 'document', 'location', 'requestAnimationFrame', 'HTMLCanvasElement', 'return ' + params.expression)(
          Element, Node, () => style, this.document ?? document, { origin }, callback => { frames.push(true); callback(); }, this.Canvas);
        return { result: { value } };
      }
      if (name === 'Page.captureScreenshot') return { data: Buffer.from(String(frames.length)).toString('base64') };
      if (name === 'Page.navigate') return { errorText: client.error };
      return {};
    },
  };
  const close = t.mock.fn();
  const serve = t.mock.method(edge, 'servePage', async () => ({ url: origin + '/', close }));
  const host = t.mock.method(edge, 'withEdge', (blank, options, work) => work(client, context));
  return { events, host, serve, close, client, controller, context, document, style };
}

const viewport = { width: 80, height: 60, timeoutMs: 5000 };

function drafts(t) {
  const f = fixture(t);
  // Mirror withEdge's error formatting at the boundary after navigation.
  f.host.mock.mockImplementation(async (blank, options, work) => {
    const { signal } = f.context;
    f.context.phase = 'page navigation';
    try { return await work(f.client, f.context); } catch (error) {
      f.context.failure = error;
      throw new Error(signal.aborted ? signal.reason.message + ' during ' + f.context.phase
        : error.pageRefusal ? error.message : error.message + ' during ' + f.context.phase);
    }
  });
  f.context.version = { webSocketDebuggerUrl: 'ws://localhost/devtools/browser/test' };
  const tabs = [], disposed = [], active = new Set(), late = [];
  let next = 0;
  t.mock.method(edge, 'connectCDP', async (url, signal) => {
    signal.throwIfAborted();
    if (url === f.context.version.webSocketDebuggerUrl) return {
      async send(method, params) {
        if (signal.aborted) late.push(method);
        signal.throwIfAborted();
        if (method === 'Target.createBrowserContext') {
          assert.equal(params.disposeOnDetach, true);
          const browserContextId = String(next++);
          active.add(browserContextId);
          signal.addEventListener('abort', () => active.delete(browserContextId), { once: true });
          assert.ok(active.size <= 2);
          return { browserContextId };
        }
        if (method === 'Target.createTarget') {
          assert.equal(params.url, 'about:blank');
          assert.ok(active.has(params.browserContextId));
          return { targetId: params.browserContextId };
        }
        assert.equal(method, 'Target.disposeBrowserContext');
        await Promise.resolve();
        disposed.push(params.browserContextId);
        active.delete(params.browserContextId);
      },
      close() {},
    };
    const id = Number(url.split('/').at(-1));
    const tab = {
      ...f.client, send: t.mock.fn(f.client.send), document: { ...f.document, id }, close: t.mock.fn(),
      onEvent(listener) { this.emit = listener; },
      Canvas: class {
        get width() { return 300; }
        get height() { return 100; }
        toDataURL(type) { return 'data:' + type + ';base64,' + Buffer.from('canvas ' + id).toString('base64'); }
      },
    };
    tab.document.querySelectorAll = selector => selector === '#hidden' ? [new tab.Canvas()] : f.document.querySelectorAll(selector);
    tabs[id] = tab;
    return tab;
  });
  return { ...f, tabs, disposed, active, late };
}

test('one browser runs two isolated drafts at a time and preserves source and snap order', async t => {
  const { host, tabs, disposed, active, events, close } = drafts(t);
  const gate = Promise.withResolvers();
  const reports = await pages([html, html, html], viewport, async ({ run, input, key, snap, controls }, index) => {
    const id = await run(() => document.id);
    assert.equal(index, id);
    if (id === 0) await gate.promise;
    if (id === 1) gate.resolve();
    await input('#go');
    await snap();
    await key('Enter');
    await snap();
    return [id, (await controls())[0].label];
  });
  assert.equal(host.mock.callCount(), 1);
  assert.deepEqual(reports.map(r => r.result), [[0, 'Start'], [1, 'Start'], [2, 'Start']]);
  for (const { initial, captures } of reports) {
    assert.equal(captures.length, 2);
    assert.ok(+initial < +captures[0].bytes && +captures[0].bytes < +captures[1].bytes);
    assert.deepEqual(Object.keys(captures[0]), ['bytes']);
  }
  assert.equal(events.filter(([name]) => name === 'Page.navigate').length, 6);
  assert.equal(close.mock.callCount(), 4);
  assert.equal(active.size, 0);
  assert.deepEqual(disposed.sort(), ['0', '1', '2']);
  assert.ok(tabs.every(tab => tab.close.mock.callCount() === 1));
});

test('canvas captures use intrinsic PNG data even without a layout box', async t => {
  const { events, tabs } = drafts(t);
  const options = { ...viewport, canvas: '#hidden' };
  const [report] = await pages([html], options, ({ snap }) => snap());
  assert.equal(report.initial.toString(), 'canvas 0');
  assert.equal(report.captures[0].bytes.toString(), 'canvas 0');
  assert.ok(!events.some(([name]) => name === 'Page.captureScreenshot'));
  await assert.rejects(pages([html], { ...options, canvas: '#go' }), /draft 0 initial capture.*exactly one canvas/);
  await assert.rejects(pages([html], options, ({ snap }) => {
    Object.defineProperty(tabs[2].Canvas.prototype, 'width', { value: 300000 });
    return snap();
  }), /draft 0 snapshot 1.*24000000/);
});

test('missing, concurrent, named, excessive and unequal observations cannot pass silently', async t => {
  drafts(t);
  await assert.rejects(pages([html], viewport, ({ snap }) => { snap(); }), /await each snap/);
  await assert.rejects(pages([html], viewport, ({ snap }) => Promise.all([snap(), snap()])), /await each snap/);
  await assert.rejects(pages([html], viewport, ({ snap }) => snap('file.png').catch(() => {})), /no arguments/);
  await assert.rejects(pages([html], viewport, async ({ snap }) => {
    for (let i = 0; i < 64; i++) await snap();
  }), /64 captures/);
  let first = true;
  await assert.rejects(pages([html, html], viewport, ({ snap }) => {
    if (first) { first = false; return snap(); }
  }), { message: 'view: draft 1 snapshot count differs from draft 0' });
});

test('a comparison refusal retains its cause when the shared server fails to close', async t => {
  const { serve, context } = drafts(t);
  serve.mock.mockImplementationOnce(async () => ({
    url: 'http://127.0.0.1:1234/', close() { throw new Error('server close'); },
  }));
  const cause = new Error('action failed');
  await assert.rejects(pages([html], viewport, async () => { throw cause; }), {
    message: 'view: draft 0 page action: action failed\nview: cleanup failed: server close',
  });
  assert.equal(context.failure.cause.cause, cause);
});

test('a caller\'s function is never run a second time by itself, and a page without one may be drawn again', async t => {
  const { host } = fixture(t), once = [];
  for (const action of [undefined, async () => {}]) {
    await page(html, { type: 'html', ...viewport }, action);
    once.push(host.mock.calls.at(-1).arguments[1].once);
    host.mock.mockImplementationOnce(async () => []);
    await pages([html], viewport, action);
    once.push(host.mock.calls.at(-1).arguments[1].once);
  }
  assert.deepEqual(once, [false, false, true, true]);
});

test('a suspended action cannot mask a rejected capture or a known mismatch', async t => {
  const { active } = drafts(t);
  await assert.rejects(pages([html], viewport, ({ snap }) => {
    snap('ignored.png');
    return new Promise(() => {});
  }), /draft 0 page action.*no arguments/);
  await assert.rejects(pages([html, html, html], viewport, ({ snap }, i) => {
    if (i === 1) return snap();
    if (i === 2) return new Promise(() => {});
  }), /draft 1 snapshot count differs from draft 0/);
  assert.equal(active.size, 0);
});

test('an explicit tab disconnect interrupts an action waiting outside the page', async t => {
  const { tabs, active } = drafts(t);
  await assert.rejects(pages([html], viewport, () => {
    tabs[0].emit({ method: 'Inspector.detached' });
    return new Promise(() => {});
  }), /draft 0 page action.*disconnected/);
  assert.equal(active.size, 0);
});

test('renderer errors survive cleanup and abort a suspended peer', async t => {
  const { tabs, active, close, disposed, late } = drafts(t);
  await assert.rejects(pages([html, html], viewport, async ({ run }) => {
    if (await run(() => document.id) === 0) return new Promise(() => {});
    tabs[1].emit({ method: 'Runtime.exceptionThrown', params: { exceptionDetails: { text: 'renderer fault' } } });
    return new Promise(() => {});
  }), /draft 1 page action[\s\S]*renderer fault/);
  assert.deepEqual(disposed, ['1']);
  assert.deepEqual(late, []);
  assert.equal(active.size, 0);
  assert.equal(close.mock.callCount(), 3);
});

test('deadline identifies the unfinished draft and releases every resource', async t => {
  const { context, tabs, controller, active, close, late } = drafts(t);
  await assert.rejects(pages([html], viewport, () => {
    controller.abort(new Error('deadline'));
    return new Promise(() => {});
  }), { message: 'deadline during draft 0 page action' });
  assert.equal(context.failure.message, 'view: draft 0 page action: deadline');
  assert.deepEqual(late, []);
  assert.equal(context.phase, 'draft 0 page action');
  assert.equal(active.size, 0);
  assert.equal(tabs[0].close.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 2);
});

test('viewport precedes scripts and one session captures both sides of real input commands', async t => {
  const { events, host, serve, close } = fixture(t);
  const report = await page(html, { type: 'html', width: 400, height: 300, raster: 'software', timeoutMs: 3000 },
    async ({ run, input, key, snap }) => {
      await input('#go', [10, 20]);
      await key('Enter');
      await snap('after.png');
      return run(async value => value.name, { name: "it 'works'" });
    });
  assert.equal(host.mock.callCount(), 1);
  const [blank, options] = host.mock.calls[0].arguments;
  assert.doesNotMatch(blank, /button/);
  assert.equal(options.timeoutMs, 3000);
  assert.equal(options.raster, 'software');
  assert.equal(serve.mock.calls[0].arguments[0], html.toString());
  assert.equal(close.mock.callCount(), 1);
  assert.deepEqual(events.filter(([name]) => name !== 'Runtime.evaluate').map(([name]) => name), [
    'Emulation.setDeviceMetricsOverride', 'Emulation.setDefaultBackgroundColorOverride', 'Page.navigate',
    'Page.captureScreenshot', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent',
    'Input.dispatchKeyEvent', 'Input.dispatchKeyEvent', 'Page.captureScreenshot',
  ]);
  assert.deepEqual(events[0][1], { width: 400, height: 300, deviceScaleFactor: 1, mobile: false });
  assert.equal(events[1][1].color.a, 0);
  assert.deepEqual(events.filter(([name]) => name === 'Input.dispatchMouseEvent').map(([, e]) => [e.type, e.x, e.y, e.buttons]),
    [['mousePressed', 6, 5, 1], ['mouseMoved', 10, 20, 1], ['mouseReleased', 10, 20, 0]]);
  assert.deepEqual(events.filter(([name]) => name === 'Input.dispatchKeyEvent').map(([, e]) => [e.type, e.windowsVirtualKeyCode]),
    [['keyDown', 13], ['keyUp', 13]]);
  assert.equal(report.initial.toString(), '2');
  assert.deepEqual(report.captures, [{ out: 'after.png', bytes: Buffer.from('8') }]);
  assert.equal(report.controls[0].label, 'Start');
  assert.equal(report.result, "it 'works'");
});

test('touch validates the full path and dispatches one contact without changing keyboard input', async t => {
  const { events } = fixture(t);
  await page(html, { type: 'html', ...viewport, pointer: 'touch' }, async ({ input, key }) => {
    await assert.rejects(input('#go', [80, 0]), /viewport/);
    await assert.rejects(input([0, 0], '#missing'), /target/);
    await input('#go', [0, 0], [79, 59]);
    await key('Enter');
  });
  assert.deepEqual(events[0][1], { width: 80, height: 60, deviceScaleFactor: 1, mobile: false });
  assert.deepEqual(events[1], ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }]);
  assert.deepEqual(events.filter(([name]) => name.startsWith('Input.')).map(([name, e]) => [name, e.type, e.touchPoints]), [
    ['Input.dispatchTouchEvent', 'touchStart', [{ x: 6, y: 5 }]],
    ['Input.dispatchTouchEvent', 'touchMove', [{ x: 0, y: 0 }]],
    ['Input.dispatchTouchEvent', 'touchMove', [{ x: 79, y: 59 }]],
    ['Input.dispatchTouchEvent', 'touchEnd', []],
    ['Input.dispatchKeyEvent', 'keyDown', undefined],
    ['Input.dispatchKeyEvent', 'keyUp', undefined],
  ]);
});

test('each isolated draft enables touch before source navigation and receives its own tap', async t => {
  const { tabs } = drafts(t);
  await pages([html, html, html], { ...viewport, pointer: 'touch' }, ({ input }, i) => input([i, 1]));
  for (const [i, tab] of tabs.entries()) {
    const calls = tab.send.mock.calls.map(call => call.arguments);
    assert.deepEqual(calls.filter(([name]) => name === 'Page.navigate' || name.includes('TouchEmulation') || name.startsWith('Input.')), [
      ['Page.navigate', { url: 'http://127.0.0.1:1234/' }],
      ['Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 }],
      ['Page.navigate', { url: 'http://127.0.0.1:1234/' }],
      ['Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: i, y: 1 }] }],
      ['Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }],
    ]);
  }
});

for (const [failure, expected] of [
  ['touchStart', ['touchStart']],
  ['touchEnd', ['touchStart', 'touchMove', 'touchEnd', 'touchCancel']],
  ['touchMove', ['touchStart', 'touchMove']],
]) {
  test(`touch cleanup preserves the original failure at ${failure}`, async t => {
    const { client, controller } = fixture(t);
    const cause = new Error(failure), types = [];
    const send = client.send;
    client.send = async (name, params) => {
      if (name !== 'Input.dispatchTouchEvent') return send.call(client, name, params);
      types.push(params.type);
      if (params.type !== failure) return;
      if (failure === 'touchMove') controller.abort(cause);
      throw cause;
    };
    await assert.rejects(page(html, { type: 'html', pointer: 'touch' }, ({ input }) => input([0, 0], [1, 2])),
      error => error === cause);
    assert.deepEqual(types, expected);
  });
}

test('a failed move cancels the contact and retains the cause even if cancellation fails', async t => {
  const { client, close } = fixture(t);
  const cause = new Error('move failed'), types = [];
  const send = client.send;
  client.send = async (name, params) => {
    if (name !== 'Input.dispatchTouchEvent') return send.call(client, name, params);
    types.push(params.type);
    if (params.type === 'touchMove') throw cause;
    if (params.type === 'touchCancel') throw new Error('cancel failed');
  };
  await assert.rejects(page(html, { type: 'html', pointer: 'touch' }, ({ input }) => input('#go', [1, 2])),
    { cause, message: /move failed.*\n.*cancel failed/ });
  assert.deepEqual(types, ['touchStart', 'touchMove', 'touchCancel']);
  assert.equal(close.mock.callCount(), 1);
});

test('SVG image is decoded before sizing the transparent viewport', async t => {
  const { events, serve } = fixture(t);
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="3"/>');
  const report = await page(bytes, { type: 'svg' });
  assert.ok(serve.mock.calls[0].arguments[0].includes('data:image/svg+xml;base64,' + bytes.toString('base64')));
  assert.deepEqual([report.width, report.height, report.result], [7, 3, null]);
  assert.equal(events.find(([name]) => name === 'Emulation.setDeviceMetricsOverride')[1].width, 7);
});

test('invalid dimensions and options fail before launching and bad drag endpoints before pressing', async t => {
  const { host, events, document } = fixture(t);
  for (const pointer of ['pen', null, false, undefined]) {
    await assert.rejects(page(html, { type: 'html', pointer }), /pointer/);
    await assert.rejects(pages([html], { ...viewport, pointer }), /pointer/);
  }
  for (const pointer of ['mouse', 'touch']) await assert.rejects(page(html, { type: 'svg', pointer }), /pointer/);
  for (const options of [{ width: 1 }, { height: 2 }, { width: -1, height: 2 }, { width: 8, height: 4, type: 'svg' },
    { width: 5000, height: 5000 }, { timeoutMs: NaN }, { raster: 'unknown' }]) {
    await assert.rejects(page(html, { type: 'html', ...options }), /view:/);
  }
  assert.equal(host.mock.callCount(), 0);
  await page(html, { type: 'html' }, async ({ input, key, run, snap }) => {
    await assert.rejects(input([1, 2], [1024, 4]), /viewport/);
    await assert.rejects(input('#missing'), /target/);
    document.elementFromPoint = () => ({});
    await assert.rejects(input('#go'), /obstructed/);
    await assert.rejects(run(() => ({ value: Infinity })), /plain JSON/);
    await assert.rejects(run(() => new Map()), /plain JSON/);
    await assert.rejects(run(() => { const a = [1]; a.push(a); return a; }), /plain JSON/);
    await assert.rejects(key('unknown'), /key/);
    await assert.rejects(run(() => 1, [NaN]), /JSON/);
    await assert.rejects(snap('after.html'), /PNG/);
  });
  assert.equal(events.some(([name]) => name.startsWith('Input.')), false);
});

test('navigation, page faults and a suspended action all release the server without returning captures', async t => {
  const { client, controller, context, close } = fixture(t);
  client.error = 'failed to load';
  await assert.rejects(page(html, { type: 'html' }), /failed to load/);
  client.error = undefined;
  await assert.rejects(page(html, { type: 'html' }, async ({ snap }) => {
    await snap('lost.png');
    context.errors.push('page fault');
  }), /page fault/);
  context.errors.length = 0;
  await assert.rejects(page(html, { type: 'html' }, () => {
    controller.abort(new Error('deadline'));
    return new Promise(() => {});
  }), /deadline/);
  assert.equal(close.mock.callCount(), 3);
});

test('named form children cannot hide the control or block selector input', async t => {
  const { document } = fixture(t);
  const form = document.querySelector('#go');
  form.tag = 'form';
  form.attrs.role = 'group';
  for (const name of ['id', 'title', 'localName', 'labels', 'textContent', 'getAttribute', 'getBoundingClientRect', 'contains']) {
    Object.defineProperty(form, name, { value: [{ textContent: 'shadow' }] });
  }
  const report = await page(html, { type: 'html' }, ({ input }) => input('#go'));
  assert.deepEqual(report.controls, [{ tag: 'form', id: 'go', label: 'Start', role: 'group',
    cssContrast: 21, x: 1, y: 2, width: 10, height: 6 }]);
});

test('live controls reflect hover CSS and unnamed snapshots retain bytes', async t => {
  const { style } = fixture(t);
  const report = await page(html, { type: 'html' }, async ({ input, controls, snap }) => {
    await input('#go', [7, 5]);
    await snap();
    const current = await controls();
    for (const change of [{ color: 'rgba(0, 0, 0, 0.5)' }, { backgroundImage: 'linear-gradient(red, blue)' },
      { opacity: '0.5' }, { backgroundColor: 'rgba(0, 0, 0, 0)' }, { color: 'color(display-p3 1 0 0)' }]) {
      const original = { ...style };
      Object.assign(style, change);
      assert.equal((await controls())[0].cssContrast, null);
      Object.assign(style, original);
    }
    return current;
  });
  assert.equal(report.controls[0].cssContrast, 21);
  assert.deepEqual(report.result, [{ ...report.controls[0], cssContrast: 1 }]);
  assert.deepEqual(report.captures, [{ out: undefined, bytes: Buffer.from('6') }]);
});

test('action releases the deadline on success, rejection and synchronous failure during abort', async t => {
  const { controller, context } = fixture(t);
  const invoke = action => page(html, { type: 'html' }, action);
  const listeners = () => getEventListeners(context.signal, 'abort').length;
  await invoke(() => 1);
  assert.equal(listeners(), 0);
  await assert.rejects(invoke(async () => { throw new Error('async failure'); }), /async failure/);
  assert.equal(listeners(), 0);
  await assert.rejects(invoke(() => {
    controller.abort(new Error('deadline'));
    throw new Error('sync failure');
  }), /sync failure/);
  assert.equal(listeners(), 0);
});

test('expiry between the initial control scan and the action skips the callback', async t => {
  const { document, controller } = fixture(t);
  document.querySelectorAll = () => {
    controller.abort(new Error('expired'));
    return [];
  };
  const action = t.mock.fn();
  await assert.rejects(page(html, { type: 'html' }, action), /expired/);
  assert.equal(action.mock.callCount(), 0);
});
