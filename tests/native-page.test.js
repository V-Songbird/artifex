'use strict';

const test = require('node:test');
const { getEventListeners } = require('node:events');
const assert = require('node:assert/strict');
const edge = require('../tools/lib/edge-cdp.js');
const { page } = require('../tools/lib/native-page.js');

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
        const value = await Function('Element', 'Node', 'getComputedStyle', 'document', 'location', 'requestAnimationFrame', 'return ' + params.expression)(
          Element, Node, () => style, document, { origin }, callback => { frames.push(true); callback(); });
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
