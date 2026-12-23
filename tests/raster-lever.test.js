'use strict';

// --raster gpu|software on still, film and seeds, without Edge: the switches
// each value adds to the launch, the refusals, the page check withEdge runs for
// software, and the records' raster and rasterizer fields.

const test = require('node:test');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const B = require('../tools/check-browser.js');

const SOFTWARE = ['--disable-accelerated-2d-canvas'];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const refusal = (cause) => ({ message: new RegExp('^' + escape(cause) + '\\nusage: [^\\n]+$') });

const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-raster-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Run `fn` with console.log and console.error captured. */
async function captured(t, fn) {
  const out = [], err = [];
  t.mock.method(console, 'log', (line) => out.push(String(line)));
  t.mock.method(console, 'error', (line) => err.push(String(line)));
  try { await fn(); } finally { t.mock.restoreAll(); }
  return { out, err };
}

test('software adds the switch that takes Canvas2D off the GPU; gpu adds no switch, so a warm Edge still serves it', () => {
  assert.deepEqual(B.RASTER, { gpu: [], software: SOFTWARE });
  const given = { edge: 'x', browserArgs: ['--mine'] };
  assert.equal(B.withRaster(given, 'gpu'), given);
  assert.equal(B.withRaster(given, null), given);
  assert.deepEqual(B.withRaster(given, 'software'), { edge: 'x', raster: 'software', browserArgs: [...SOFTWARE, '--mine'] });
  assert.deepEqual(B.withRaster({}, 'software'), { raster: 'software', browserArgs: SOFTWARE });
  const refuse = (cause) => new Error('t: ' + cause);
  assert.equal(B.rasterArg('gpu', refuse), 'gpu');
  assert.equal(B.rasterArg('software', refuse), 'software');
  assert.throws(() => B.rasterArg('cpu', refuse), { message: 't: --raster takes gpu or software, got cpu' });
});

test('still, film and seeds parse --raster into the launch', async (t) => {
  const still = require('../tools/still-cli.js');
  const film = require('../tools/film-cli.js');
  const seeds = require('../tools/contact-sheet.js');
  await t.test('still', () => {
    assert.deepEqual(still.parseArgs(['drift', '--raster', 'software']).browser, { raster: 'software', browserArgs: SOFTWARE });
    assert.deepEqual(still.parseArgs(['drift', '--raster', 'gpu']).browser, {});
    assert.deepEqual(still.parseArgs(['drift']).browser, {});
  });
  await t.test('film', () => {
    const { edge, raster, browserArgs } = film.parseArgs(['drift', '--raster', 'software', '--edge', 'e']).browser;
    assert.deepEqual({ edge, raster, browserArgs }, { edge: 'e', raster: 'software', browserArgs: SOFTWARE });
    const gpu = film.parseArgs(['drift', '--raster', 'gpu']).browser;
    assert.deepEqual([gpu.raster, gpu.browserArgs], [undefined, undefined]);
  });
  await t.test('seeds', () => {
    const parsed = seeds.parseArgs(['drift', '--png', '--raster', 'software', '--browser-arg', '--mine']);
    assert.deepEqual([parsed.raster, parsed.browserArgs], ['software', [...SOFTWARE, '--mine']]);
    const gpu = seeds.parseArgs(['drift', '--png', '--raster', 'gpu']);
    assert.deepEqual([gpu.raster, gpu.browserArgs], ['gpu', undefined]);
  });
});

test('--raster refusals name the tool, what was wrong and what was given', async (t) => {
  const still = require('../tools/still-cli.js');
  const film = require('../tools/film-cli.js');
  const seeds = require('../tools/contact-sheet.js');
  await t.test('still: a value other than gpu or software', () => assert.throws(() => still.parseArgs(['drift', '--raster', 'cpu']), refusal('still: --raster takes gpu or software, got cpu')));
  await t.test('still: twice', () => assert.throws(() => still.parseArgs(['drift', '--raster', 'gpu', '--raster', 'software']), refusal('still: give --raster only once')));
  await t.test('still: no value', () => assert.throws(() => still.parseArgs(['drift', '--raster']), refusal('still: --raster needs a value')));
  await t.test('still: an SVG', () => assert.throws(() => still.parseArgs(['drift', '--out', 'a.svg', '--raster', 'software']), refusal('still: --raster chooses where Edge draws a PNG, and an SVG is drawn in Node')));
  await t.test('film: a value other than gpu or software', () => assert.throws(() => film.parseArgs(['drift', '--raster', 'swiftshader']), refusal('film: --raster takes gpu or software, got swiftshader')));
  await t.test('film: twice', () => assert.throws(() => film.parseArgs(['drift', '--raster', 'software', '--raster', 'software']), refusal('film: give --raster only once')));
  await t.test('seeds: a value other than gpu or software', () => assert.throws(() => seeds.parseArgs(['drift', '--png', '--raster', 'cpu']), refusal('seeds: --raster takes gpu or software, got cpu')));
  await t.test('seeds: twice', () => assert.throws(() => seeds.parseArgs(['drift', '--png', '--raster', 'gpu', '--raster', 'gpu']), refusal('seeds: use --raster only once')));
  await t.test('seeds: no value', () => assert.throws(() => seeds.parseArgs(['drift', '--png', '--raster']), refusal('seeds: --raster needs gpu or software')));
  await t.test('seeds: no browser to choose', () => assert.throws(() => seeds.parseArgs(['drift', '--raster', 'software']), refusal('seeds: --raster chooses where the browser that --png or --json starts draws; add one')));
});

test('withEdge confirms --raster software in the page and refuses a browser that still draws Canvas2D on the GPU', async (t) => {
  const asked = [];
  const client = (same) => ({ page: null, command: null, send: async (method, params) => { asked.push(params.expression); return { result: { value: same } }; } });
  await t.test('software, canvases alike: drawn in memory', async () => {
    const context = { version: { Browser: 'Edge/1' } };
    await B.confirmRaster(client(true), { raster: 'software', command: 'still' }, context);
    assert.equal(context.rasterizer, 'memory');
    assert.equal(asked.at(-1), B.SAME_RASTER);
  });
  await t.test('software, canvases apart: refused', async () => {
    const context = { version: { Browser: 'Edge/1' } };
    await assert.rejects(B.confirmRaster(client(false), { raster: 'software', command: 'film' }, context),
      { message: 'film: --raster software launched Edge/1 with --disable-accelerated-2d-canvas, and it still draws Canvas2D on the GPU: a default canvas and one read often drew a test pattern apart; nothing else was drawn', pageRefusal: true });
    assert.equal(context.rasterizer, undefined);
  });
  await t.test('gpu and none ask the page nothing', async () => {
    const before = asked.length;
    for (const raster of ['gpu', undefined]) {
      const context = {};
      await B.confirmRaster(client(false), { raster }, context);
      assert.equal(context.rasterizer, undefined);
    }
    assert.equal(asked.length, before);
  });
  await t.test('the page check compares a default canvas with one read often', () => {
    assert.match(B.SAME_RASTER, /getContext\('2d', options\)/);
    assert.match(B.SAME_RASTER, /read\(\), b = read\(\{ willReadFrequently: true \}\)/);
  });
});

test('film --raster software: the record says the frames were drawn in memory where the film\'s own probe read null, and the line suggests replay with --raster software', async (t) => {
  const { main } = require('../tools/film-cli.js');
  const report = () => ({ frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, encodeWaitMs: 4, soundMs: 5, totalMs: 3, realtime: 0.33, rasterizer: null, manifest: { piece: 'drift', seed: 7 } });
  for (const [args, raster, rasterizer] of [[['--raster', 'software'], 'software', 'memory'], [['--raster', 'gpu'], 'gpu', null], [[], undefined, null]]) {
    await t.test(args.join(' ') || 'no --raster', async () => {
      const dir = scratch(t);
      let launched;
      const { out, err } = await captured(t, () => main(['drift', '--out', 'c.mp4', '--json', ...args], async (target, film, browser) => {
        launched = browser;
        return { browser: 'Edge/1', report: report(), bytes: Buffer.from('a') };
      }, dir));
      const rec = JSON.parse(out.join('\n'));
      const sidecar = JSON.parse(fs.readFileSync(path.join(dir, 'c.mp4.json'), 'utf8'));
      assert.deepEqual([rec.raster, rec.rasterizer, sidecar.raster, sidecar.rasterizer], [raster, rasterizer, raster, rasterizer]);
      assert.deepEqual(launched.browserArgs, raster === 'software' ? SOFTWARE : undefined);
      assert.equal(/drawn in memory/.test(err[0]), raster === 'software');
      assert.equal(/replay\b.*--raster software\./.test(err[0]), raster === 'software', err[0]);
    });
  }
});

test('still --raster software: the record names the raster and where it drew', async (t) => {
  const { main } = require('../tools/still-cli.js');
  const draw = async () => ({ bytes: Buffer.from('png'), manifest: { piece: 'specimen', seed: 4 } });
  for (const [args, fields] of [[['--raster', 'software'], { raster: 'software', rasterizer: 'memory' }], [['--raster', 'gpu'], { raster: 'gpu' }], [[], {}]]) {
    await t.test(args.join(' ') || 'no --raster', async () => {
      const dir = scratch(t);
      let launched;
      const { out } = await captured(t, () => main(['specimen', '--out', 'a.png', '--json', ...args], async (target, options) => { launched = options.browser; return draw(); }, dir));
      const rec = JSON.parse(out.join('\n'));
      assert.deepEqual({ raster: rec.raster, rasterizer: rec.rasterizer }, { raster: undefined, rasterizer: undefined, ...fields });
      assert.deepEqual(launched.browserArgs, fields.raster === 'software' ? SOFTWARE : undefined);
    });
  }
});

test('withEdge launches software with its switch and checks the blank page before the piece loads', async (t) => {
  const devtools = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/json/version') res.end(JSON.stringify({ Browser: 'Fake/1' }));
    else if (req.url === '/json/list') res.end(JSON.stringify([{ type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/fake' }]));
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => devtools.listen(0, '127.0.0.1', resolve));
  t.after(() => devtools.close());
  // An Edge that relaunches itself and opens the fake port; its arguments are kept.
  let launched;
  const spawn = (exe, args) => {
    launched = args;
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), unref() {}, pid: 424243, exitCode: null, signalCode: null });
    const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    fs.promises.writeFile(path.join(profile, 'DevToolsActivePort'), devtools.address().port + '\n/devtools/browser/3f2a9c1e-7b4d-4e8a-9d56-0c1b2a3d4e5f')
      .then(() => { child.exitCode = 0; child.emit('exit', 0, null); });
    return child;
  };
  // A page whose two canvases draw alike or apart; every expression it is asked is kept, in order with navigation.
  const asked = [];
  const socket = (same) => class extends EventTarget {
    constructor(url) { super(); this.url = url; queueMicrotask(() => this.dispatchEvent(new Event('open'))); }
    send(data) {
      const { id, method, params } = JSON.parse(data);
      asked.push(method === 'Runtime.evaluate' ? params.expression : method);
      const result = method === 'Runtime.evaluate' ? { result: { value: same } } : {};
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })));
    }
    close() { this.dispatchEvent(new Event('close')); }
  };
  const open = (raster, same) => {
    asked.length = 0;
    let context = null;
    const options = B.withRaster({ edge: process.execPath, spawn, WebSocket: socket(same), timeoutMs: 20000, command: 'still' }, raster);
    return B.withEdge('<title>x</title>', options, async (client, c) => { context = c; return 'drawn'; }).then((value) => ({ value, context }), (error) => ({ error, context }));
  };
  await t.test('software in a browser that draws in memory: the piece loads after the check', async () => {
    const { value, context } = await open('software', true);
    assert.equal(value, 'drawn');
    assert.equal(context.rasterizer, 'memory');
    assert.ok(launched.includes(SOFTWARE[0]));
    assert.ok(asked.indexOf(B.SAME_RASTER) >= 0 && asked.indexOf(B.SAME_RASTER) < asked.indexOf('Page.navigate'), asked.join(', '));
  });
  await t.test('software in a browser that still draws on the GPU: refused before the piece loads', async () => {
    const { error, context } = await open('software', false);
    assert.match(error.message, /^still: --raster software launched Fake\/1 with --disable-accelerated-2d-canvas, and it still draws Canvas2D on the GPU: .*; nothing else was drawn$/);
    assert.equal(context, null, 'the work never ran');
    assert.ok(!asked.includes('Page.navigate'));
  });
  await t.test('gpu: no switch, no check', async () => {
    const { value } = await open('gpu', false);
    assert.equal(value, 'drawn');
    assert.ok(!launched.includes(SOFTWARE[0]));
    assert.ok(!asked.includes(B.SAME_RASTER));
  });
});

test('replay takes --raster, so a file drawn in memory is redrawn in memory', () => {
  const { parseArgs } = require('../tools/replay.js');
  const software = parseArgs(['a.png', '--raster', 'software']).browser;
  assert.deepEqual([software.raster, software.browserArgs], ['software', SOFTWARE]);
  assert.equal(parseArgs(['a.png', '--raster', 'gpu']).browser.browserArgs, undefined);
  assert.throws(() => parseArgs(['a.png', '--raster', 'cpu']), refusal('replay: --raster takes gpu or software, got cpu'));
  assert.throws(() => parseArgs(['a.png', '--raster', 'gpu', '--raster', 'gpu']), refusal('replay: give --raster only once'));
});

test('still --raster software names --raster software in the replay it suggests', async (t) => {
  const { main } = require('../tools/still-cli.js');
  const draw = async () => ({ bytes: Buffer.from('png'), manifest: { piece: 'specimen', seed: 4 } });
  for (const [args, suggested] of [[['--raster', 'software'], true], [['--raster', 'gpu'], false]]) {
    const dir = scratch(t);
    const { out } = await captured(t, () => main(['specimen', '--out', 'a.png', ...args], draw, dir));
    const line = out.find((l) => /Check it with/.test(l));
    assert.equal(/replay\b.*--raster software$/.test(line), suggested, line);
  }
});
