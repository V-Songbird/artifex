'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { parseArgs, doctor, formatHuman, main, probeFfmpeg, probeNodeRaster, probeNodeAudio, USAGE } = require('../tools/doctor.js');

const ROOT = path.resolve(__dirname, '..');

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'artifex-doctor-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function touch(file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '');
  return file;
}

/**
 * A stand-in for withEdge: the work runs against a page whose globals are
 * `page`, each CDP expression evaluated there in a fresh context.
 */
function fakeEdge(page, seen = {}) {
  return async (html, options, work) => {
    Object.assign(seen, { html, options });
    const sandbox = vm.createContext({ document: { readyState: 'complete', createElement: () => page.canvas }, ...page.globals });
    const client = {
      command: options.command,
      send: async (method, { expression }) => ({ result: { value: await vm.runInContext(expression, sandbox) } }),
    };
    return work(client, { errors: [], signal: new AbortController().signal, version: { Browser: 'HeadlessEdg/154.0.0.0' } });
  };
}

const canvas = { getContext: () => ({ fillRect() {} }), toDataURL: () => 'data:image/png;base64,AAAA' };
// A WebCodecs encoder class: a function with a static isConfigSupported.
const encoder = (supports, asked = []) => Object.assign(function Encoder() {}, {
  isConfigSupported: async (config) => { asked.push(config); return { supported: supports(config.codec), config }; } });
const everything = { canvas, globals: { VideoEncoder: encoder(() => true), AudioEncoder: encoder(() => true) } };
// An install path findEdge looks at on Linux.
const EDGE = '/usr/bin/chromium';
const found = async () => EDGE;
const missing = async () => { throw new Error('browser: no browser was found at /usr/bin/chromium; use --edge PATH, EDGE_PATH or CHROME_PATH (no browser is downloaded)'); };

test('doctor: parseArgs takes --need, --timeout-ms and --edge, and refuses anything else with the usage line', async (t) => {
  const defaults = parseArgs([]);
  assert.deepEqual(defaults.need, []);
  assert.equal(defaults.timeoutMs, 30000);
  assert.deepEqual(parseArgs(['--need', 'png,mp4']).need, ['png', 'mp4']);
  assert.equal(parseArgs(['--timeout-ms', '9000']).timeoutMs, 9000);
  assert.equal(parseArgs(['--edge', 'chrome.exe']).edge, 'chrome.exe');
  assert.equal(parseArgs(['--help']).help, true);
  await t.test('an unknown output', () => assert.throws(() => parseArgs(['--need', 'png,gif']),
    { message: 'doctor: --need takes svg, page, png or mp4, comma-separated, got gif\n' + USAGE }));
  await t.test('an empty name', () => assert.throws(() => parseArgs(['--need', 'png,']), { message: 'doctor: --need takes svg, page, png or mp4, comma-separated, got ""\n' + USAGE }));
  await t.test('--need with nothing',() => assert.throws(() => parseArgs(['--need']), { message: 'doctor: --need takes svg, page, png or mp4, comma-separated, got nothing\n' + USAGE }));
  await t.test('a bad wait', () => assert.throws(() => parseArgs(['--timeout-ms', 'soon']), { message: /^doctor: --timeout-ms takes an integer .* got soon\n/ }));
  await t.test('an unknown option', () => assert.throws(() => parseArgs(['--png']), { message: 'doctor: unknown option --png\n' + USAGE }));
  await t.test('an unexpected positional argument', () => assert.throws(() => parseArgs(['extra']), { message: 'doctor: unexpected argument "extra"\n' + USAGE }));
});

test('doctor: a machine where every output works gives one record with each field the entry names', async () => {
  const seen = {};
  const record = await doctor(parseArgs([]), { find: found, edge: fakeEdge(everything, seen), env: {}, platform: 'linux',
    ffmpeg: async () => ({ ok: true, version: '9.1' }), raster: () => ({ ok: true, package: 'skia-canvas', version: '4.0.2' }),
    audio: () => ({ ok: true, package: 'node-web-audio-api', version: '2.3.0' }) });
  assert.deepEqual(Object.keys(record), ['ok', 'tool', 'artifex', 'node', 'platform', 'arch', 'user', 'libraryRoot', 'browser', 'outputs', 'optional', 'ms']);
  assert.equal(record.ok, true);
  assert.equal(record.tool, 'doctor');
  assert.equal(record.artifex, require('../core/piece.js').VERSION);
  assert.equal(record.node, process.version);
  assert.equal(record.platform, 'linux');
  assert.equal(typeof record.user.root, 'boolean');
  assert.equal(record.libraryRoot, ROOT);
  assert.deepEqual(record.browser, { path: EDGE, source: 'install', version: 'HeadlessEdg/154.0.0.0' });
  assert.deepEqual(record.outputs, { svg: { ok: true }, page: { ok: true }, png: { ok: true }, mp4: { ok: true, h264: true, aac: true } });
  assert.deepEqual(record.optional, { nodeRaster: { ok: true, package: 'skia-canvas', version: '4.0.2' }, nodeAudio: { ok: true, package: 'node-web-audio-api', version: '2.3.0' },
    ffmpeg: { ok: true, version: '9.1' } });
  assert.ok(Number.isInteger(record.ms) && record.ms >= 0);
  assert.equal(seen.options.edge, record.browser.path, 'the browser found is the one launched');
  assert.equal(seen.options.command, 'doctor');
  assert.equal(seen.options.timeoutMs, parseArgs([]).timeoutMs);
});

test('doctor: the film question is the export\'s own, asked of the browser\'s encoders', async (t) => {
  const asked = [];
  const record = await doctor(parseArgs([]), { find: found, env: {}, platform: 'linux', edge: fakeEdge({ canvas, globals: {
    VideoEncoder: encoder(() => true, asked), AudioEncoder: encoder(() => true) } }) });
  assert.equal(record.outputs.mp4.ok, true);
  assert.equal(asked[0].width, 1920);
  assert.equal(asked[0].height, 1080);
  assert.equal(asked[0].framerate, 30);
  assert.match(asked[0].codec, /^avc1\./);

  await t.test('H.264 refused', async () => {
    const r = await doctor(parseArgs([]), { find: found, env: {}, platform: 'linux',
      edge: fakeEdge({ canvas, globals: { VideoEncoder: encoder((c) => !/^avc1\./.test(c)), AudioEncoder: encoder(() => true) } }) });
    assert.deepEqual(r.outputs.mp4, { ok: false, h264: false, aac: true,
      why: 'the browser\'s VideoEncoder refuses H.264 at 1920x1080 and 30 frames a second, so a film exports as WebM, not MP4' });
    assert.equal(r.outputs.png.ok, true);
  });
  await t.test('AAC refused, Opus taken', async () => {
    const r = await doctor(parseArgs(['--need', 'mp4']), { find: found, env: {}, platform: 'linux',
      edge: fakeEdge({ canvas, globals: { VideoEncoder: encoder(() => true), AudioEncoder: encoder((c) => !/^mp4a\./.test(c)) } }) });
    assert.equal(r.ok, true);
    assert.match(require('../tools/doctor.js').formatHuman(r), /ok \(h264, opus\)/);
    assert.deepEqual(r.outputs.mp4, { ok: true, h264: true, aac: false,
      why: 'the browser\'s AudioEncoder refuses AAC, so a film with sound carries an Opus soundtrack' });
  });
  await t.test('AAC and Opus refused', async () => {
    const r = await doctor(parseArgs([]), { find: found, env: {}, platform: 'linux',
      edge: fakeEdge({ canvas, globals: { VideoEncoder: encoder(() => true), AudioEncoder: encoder(() => false) } }) });
    assert.equal(r.outputs.mp4.why, 'the browser\'s AudioEncoder refuses AAC and Opus, so a piece with sound gets no film');
  });
  await t.test('no WebCodecs at all', async () => {
    const r = await doctor(parseArgs([]), { find: found, env: {}, platform: 'linux', edge: fakeEdge({ canvas, globals: {} }) });
    assert.deepEqual(r.outputs.mp4, { ok: false, h264: false, aac: false,
      why: 'the browser has no VideoEncoder, so it encodes no film; the browser has no AudioEncoder, so it encodes no sound' });
  });
  await t.test('a canvas that makes no PNG', async () => {
    const r = await doctor(parseArgs([]), { find: found, env: {}, platform: 'linux',
      edge: fakeEdge({ canvas: { getContext: () => null }, globals: everything.globals }) });
    assert.deepEqual(r.outputs.png, { ok: false, why: 'the browser\'s canvas makes no PNG' });
  });
});

test('doctor: no browser, or one that will not start, says why for PNG and MP4 and still exits 0 without --need', async (t) => {
  const record = await doctor(parseArgs([]), { find: missing, edge: () => assert.fail('nothing to launch'), env: {}, platform: 'linux' });
  assert.equal(record.ok, true);
  assert.equal(record.browser, null);
  assert.deepEqual(record.outputs.svg, { ok: true });
  assert.deepEqual(record.outputs.page, { ok: true });
  assert.deepEqual(record.outputs.png, { ok: false, why: 'browser: no browser was found at /usr/bin/chromium; use --edge PATH, EDGE_PATH or CHROME_PATH (no browser is downloaded)' });
  assert.deepEqual(record.outputs.mp4, { ok: false, h264: false, aac: false, why: record.outputs.png.why });

  await t.test('a launch failure keeps its first line and the doctor hints, not the browser log', async () => {
    const failed = async () => { throw new Error('browser: Edge exited before completion (1) during startup\nEdge diagnostics:\n[0101] Running as root without --no-sandbox is not supported.\n'
      + 'doctor: the browser refuses to run as root with its own sandbox; if this container is the sandbox, set ARTIFEX_BROWSER_ARGS=--no-sandbox (Artifex never adds it)'); };
    const r = await doctor(parseArgs([]), { find: found, edge: failed, env: {}, platform: 'linux' });
    assert.deepEqual(r.browser, { path: EDGE, source: 'install', version: null });
    assert.equal(r.outputs.png.why, 'browser: Edge exited before completion (1) during startup; doctor: the browser refuses to run as root with its own sandbox;'
      + ' if this container is the sandbox, set ARTIFEX_BROWSER_ARGS=--no-sandbox (Artifex never adds it)');
    assert.equal(r.outputs.mp4.why, r.outputs.png.why);
  });
});

test('doctor: a browser slow to start is waited for, and one that gives no answer in time is not called broken', async (t) => {
  // A stand-in for withEdge on a busy computer: the browser answers after `ms`, or the deadline it is given ends first.
  const answersAfter = (ms) => async (html, options, work) => {
    if (options.timeoutMs <= ms) throw new Error('browser: timed out after ' + options.timeoutMs + ' ms during startup\nEdge diagnostics:\nDevTools listening on ws://127.0.0.1:1');
    return fakeEdge(everything)(html, options, work);
  };
  const slow = (ms, args = []) => doctor(parseArgs(args), { find: found, edge: answersAfter(ms), env: {}, platform: 'linux' });
  const unknown = (ms) => 'browser: timed out after ' + ms + ' ms during startup; a busy computer can need longer, so this does not say that a still or a film would fail:'
    + ' make it, or ask again with --timeout-ms ' + 4 * ms;

  // Edge took up to 14 seconds with every processor busy.
  await t.test('one that takes 14 seconds works', async () => {
    const r = await slow(14000);
    assert.deepEqual([r.browser.version, r.outputs.png.ok, r.outputs.mp4.ok], ['HeadlessEdg/154.0.0.0', true, true]);
  });
  await t.test('one that takes longer than the wait', async () => {
    const r = await slow(30000);
    assert.deepEqual(r.browser, { path: EDGE, source: 'install', version: null });
    assert.deepEqual(r.outputs.png, { ok: false, why: unknown(30000) });
    assert.deepEqual(r.outputs.mp4, { ok: false, h264: false, aac: false, why: unknown(30000) });
  });
  await t.test('--timeout-ms sets the wait, and the next one it names', async () => {
    assert.equal((await slow(500, ['--timeout-ms', '500'])).outputs.png.why, unknown(500));
    assert.equal((await slow(200000, ['--timeout-ms', '200000'])).outputs.png.why, unknown(200000).replace('800000', '300000'));
  });
  await t.test('--human tells it apart from a browser that fails', async () => {
    const text = formatHuman(await slow(30000));
    assert.match(text, /\nbrowser: no answer yet \(install: \/usr\/bin\/chromium\)\n/);
    assert.match(text, /\n  png:  not known: browser: timed out after 30000 ms during startup; a busy computer/);
    assert.match(text, /\n  mp4:  not known: browser: timed out after 30000 ms during startup; a busy computer/);
    assert.doesNotMatch(text, /failed to start|unavailable: browser/);
  });
  await t.test('--need still refuses what is not known to work', async () => assert.equal((await slow(30000, ['--need', 'png'])).ok, false));
});

test('doctor: --need exits 1 and ok is false exactly when a named output is not possible', async (t) => {
  const run = async (args, find = missing) => {
    const lines = [], errors = [];
    const code = await main(args, { find, edge: fakeEdge(everything), env: {}, platform: 'linux', print: (line) => lines.push(line), printError: (line) => errors.push(line) });
    return { code, lines, errors };
  };
  await t.test('a needed output that is missing', async () => {
    const { code, lines } = await run(['--need', 'png']);
    assert.equal(code, 1);
    assert.equal(lines.length, 1, 'one JSON line');
    assert.equal(JSON.parse(lines[0]).ok, false);
  });
  await t.test('needed outputs that work', async () => {
    const { code, lines } = await run(['--need', 'svg,page']);
    assert.equal(code, 0);
    assert.equal(JSON.parse(lines[0]).ok, true);
  });
  await t.test('every output, with a browser', async () => {
    const { code } = await run(['--need', 'svg,page,png,mp4'], found);
    assert.equal(code, 0);
  });
  await t.test('a refused argument prints prose on stderr and a JSON refusal record on stdout by default', async () => {
    const { code, lines, errors } = await run(['--need', 'webm']);
    assert.equal(code, 1);
    assert.equal(lines.length, 1);
    const errRec = JSON.parse(lines[0]);
    assert.equal(errRec.ok, false);
    assert.equal(errRec.error.code, 'refused');
    assert.match(errRec.error.message, /^doctor: --need takes svg, page, png or mp4/);
    assert.match(errors[0], /^doctor: --need takes svg, page, png or mp4/);
  });
  await t.test('an unknown option emits unknown-option with got and hint by default', async () => {
    const { code, lines, errors } = await run(['--ned']);
    assert.equal(code, 1);
    assert.equal(lines.length, 1);
    const errRec = JSON.parse(lines[0]);
    assert.equal(errRec.ok, false);
    assert.equal(errRec.error.code, 'unknown-option');
    assert.equal(errRec.error.got, '--ned');
    assert.equal(errRec.error.hint, '--need');
    assert.match(errors[0], /^doctor: unknown option --ned\n/);
  });
  await t.test('under --human a refused argument prints prose on stderr and nothing on stdout', async () => {
    const { code, lines, errors } = await run(['--human', '--need', 'webm']);
    assert.equal(code, 1);
    assert.deepEqual(lines, []);
    assert.match(errors[0], /^doctor: --need takes svg, page, png or mp4/);
  });
  await t.test('--help prints the usage line and --help --json prints a JSON usage record', async () => {
    const { code, lines } = await run(['--help']);
    assert.equal(code, 0);
    assert.deepEqual(lines, [USAGE]);
    const jsonHelp = await run(['--help', '--json']);
    assert.equal(jsonHelp.code, 0);
    assert.equal(jsonHelp.lines.length, 1);
    assert.deepEqual(JSON.parse(jsonHelp.lines[0]), { ok: true, tool: 'doctor', usage: USAGE });
    const shortJsonHelp = await run(['-h', '--json']);
    assert.equal(shortJsonHelp.code, 0);
    assert.deepEqual(JSON.parse(shortJsonHelp.lines[0]), { ok: true, tool: 'doctor', usage: USAGE });
    const humanHelp = await run(['--help', '--human']);
    assert.equal(humanHelp.code, 0);
    assert.deepEqual(humanHelp.lines, [USAGE]);
  });
});

test('doctor: browser.source names the lookup step that found the browser', async (t) => {
  const dir = await tempDir(t);
  const named = await touch(path.join(dir, 'named', 'msedge.exe'));
  const chrome = await touch(path.join(dir, 'chrome-path', 'chrome.exe'));
  const puppeteer = await touch(path.join(dir, 'puppeteer', 'chrome.exe'));
  const playwright = await touch(path.join(dir, 'pw', 'chromium-1200', 'chrome-win64', 'chrome.exe'));
  const fixed = await touch(path.join(dir, 'pf', 'Google', 'Chrome', 'Application', 'chrome.exe'));
  const onPath = await touch(path.join(dir, 'bin', 'chromium.exe'));
  const source = async (env, args = []) => (await doctor(parseArgs(args), { edge: fakeEdge(everything), env, platform: 'win32' })).browser;
  assert.deepEqual(await source({ EDGE_PATH: named }), { path: named, source: 'EDGE_PATH', version: 'HeadlessEdg/154.0.0.0' });
  assert.equal((await source({ CHROME_PATH: chrome }, ['--edge', named])).source, '--edge');
  assert.equal((await source({ CHROME_PATH: chrome, PUPPETEER_EXECUTABLE_PATH: puppeteer })).source, 'CHROME_PATH');
  assert.equal((await source({ PUPPETEER_EXECUTABLE_PATH: puppeteer })).source, 'PUPPETEER_EXECUTABLE_PATH');
  assert.deepEqual(await source({ PLAYWRIGHT_BROWSERS_PATH: path.join(dir, 'pw') }), { path: playwright, source: 'playwright', version: 'HeadlessEdg/154.0.0.0' });
  assert.deepEqual(await source({ ProgramFiles: path.join(dir, 'pf'), LOCALAPPDATA: dir }), { path: fixed, source: 'install', version: 'HeadlessEdg/154.0.0.0' });
  assert.deepEqual(await source({ PATH: path.join(dir, 'bin'), LOCALAPPDATA: dir }), { path: onPath, source: 'PATH', version: 'HeadlessEdg/154.0.0.0' });
  // A CHROME_PATH at an install path is named by the variable, the step that found it.
  assert.equal((await source({ CHROME_PATH: fixed, ProgramFiles: path.join(dir, 'pf') })).source, 'CHROME_PATH');
  // An installed browser and a Playwright Chromium on one machine: the installed one is launched.
  assert.deepEqual(await source({ PLAYWRIGHT_BROWSERS_PATH: path.join(dir, 'pw'), ProgramFiles: path.join(dir, 'pf'), LOCALAPPDATA: dir }),
    { path: fixed, source: 'install', version: 'HeadlessEdg/154.0.0.0' });
});

test('doctor: optional.ffmpeg is the version ffmpeg -version prints from PATH, or why there is none', async (t) => {
  // A stand-in for execFile: records the call and answers with `error` and `stdout`.
  const answering = (error, stdout, seen = {}) => (file, args, options, done) => {
    Object.assign(seen, { file, args, options });
    setImmediate(() => done(error, stdout, ''));
  };
  const seen = {};
  const env = { PATH: '/somewhere' };
  assert.deepEqual(await probeFfmpeg(env, answering(null, 'ffmpeg version 9.1-full_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers\nbuilt with gcc\n', seen)),
    { ok: true, version: '9.1-full_build-www.gyan.dev' });
  assert.equal(seen.file, 'ffmpeg');
  assert.deepEqual(seen.args, ['-version']);
  assert.equal(seen.options.env, env, 'the PATH searched is the environment doctor was given');
  assert.ok(seen.options.timeout > 0 && seen.options.timeout < 5000, 'a hung ffmpeg cannot hold the record');
  assert.equal(seen.options.windowsHide, true);
  await t.test('not on PATH', async () => assert.deepEqual(await probeFfmpeg(env, answering(Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }), '')),
    { ok: false, why: 'no ffmpeg on PATH' }));
  await t.test('no answer in time', async () => assert.deepEqual(await probeFfmpeg(env, answering(Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }), '')),
    { ok: false, why: 'ffmpeg -version gave no answer within 1500 ms' }));
  await t.test('an answer without a version', async () => assert.deepEqual(await probeFfmpeg(env, answering(null, 'something else\n')),
    { ok: false, why: 'ffmpeg -version printed no version' }));
  await t.test('doctor reports the probe it ran with its own environment', async () => {
    const asked = [];
    const r = await doctor(parseArgs([]), { find: missing, env, platform: 'linux', ffmpeg: async (given) => { asked.push(given); return { ok: false, why: 'no ffmpeg on PATH' }; },
      raster: (given) => { asked.push(given); return { ok: false, why: 'none' }; }, audio: (given) => { asked.push(given); return { ok: false, why: 'no audio' }; } });
    assert.deepEqual(asked, [env, env, env]);
    assert.deepEqual(r.optional, { nodeRaster: { ok: false, why: 'none' }, nodeAudio: { ok: false, why: 'no audio' }, ffmpeg: { ok: false, why: 'no ffmpeg on PATH' } });
  });
});

test('doctor: optional.nodeRaster names the Canvas2D package found from the caller\'s directory, with its version, or says none is', async (t) => {
  const dir = await tempDir(t);
  // The caller's directory is INIT_CWD under npm run doctor, so the package is looked for there.
  const env = { npm_lifecycle_event: 'doctor', npm_package_json: path.join(ROOT, 'package.json'), INIT_CWD: dir };
  const none = probeNodeRaster(env);
  assert.equal(none.ok, false);
  assert.equal(none.why, 'none of skia-canvas, @napi-rs/canvas, canvaskit-wasm is installed');
  const pkg = path.join(dir, 'node_modules', '@napi-rs', 'canvas');
  await fs.mkdir(pkg, { recursive: true });
  await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: '@napi-rs/canvas', version: '1.2.1', main: 'index.js' }));
  await touch(path.join(pkg, 'index.js'));
  assert.deepEqual(probeNodeRaster(env), { ok: true, package: '@napi-rs/canvas', version: '1.2.1' });
});

test('doctor: optional.nodeAudio names the audio package found from the caller\'s directory, with its version, or says it is not installed', async (t) => {
  const dir = await tempDir(t);
  const env = { npm_lifecycle_event: 'doctor', npm_package_json: path.join(ROOT, 'package.json'), INIT_CWD: dir };
  assert.deepEqual(probeNodeAudio(env), { ok: false, why: 'node-web-audio-api is not installed' });
  const pkg = path.join(dir, 'node_modules', 'node-web-audio-api');
  await fs.mkdir(pkg, { recursive: true });
  await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: 'node-web-audio-api', version: '2.3.0', main: 'index.js' }));
  await touch(path.join(pkg, 'index.js'));
  assert.deepEqual(probeNodeAudio(env), { ok: true, package: 'node-web-audio-api', version: '2.3.0' });
});

test('doctor: --json is idempotent with default JSON and --human prints a plain-text summary with the same exit code', async (t) => {
  const { formatHuman } = require('../tools/doctor.js');
  const run = async (args, overrides = {}) => {
    const lines = [], errors = [];
    const code = await main(args, {
      find: found, edge: fakeEdge(everything), env: {}, platform: 'linux',
      ffmpeg: async () => ({ ok: true, version: '9.1' }),
      raster: () => ({ ok: true, package: 'skia-canvas', version: '4.0.2' }),
      audio: () => ({ ok: false, why: 'node-web-audio-api is not installed' }),
      print: (line) => lines.push(line), printError: (line) => errors.push(line),
      ...overrides,
    });
    return { code, lines, errors };
  };

  await t.test('parseArgs accepts idempotent --json, --human, and refuses conflicts or unknown single-hyphen flags', () => {
    assert.equal(parseArgs(['--json']).json, true);
    assert.equal(parseArgs(['--json', '--json']).json, true);
    assert.equal(parseArgs(['--human']).human, true);
    assert.throws(() => parseArgs(['--json', '--human']), { message: 'doctor: give --json or --human, not both\n' + USAGE });
    assert.throws(() => parseArgs(['--human', '--json']), { message: 'doctor: give --json or --human, not both\n' + USAGE });
    assert.throws(() => parseArgs(['-x']), { message: 'doctor: unknown option -x\n' + USAGE });
    assert.equal(parseArgs(['--json', '--human', '--help']).help, true);
  });

  await t.test('--json matches default output and emits a JSON refusal on bad flags', async () => {
    const plain = await run([]);
    const explicit = await run(['--json']);
    assert.equal(plain.code, 0);
    assert.equal(explicit.code, 0);
    const a = JSON.parse(plain.lines[0]), b = JSON.parse(explicit.lines[0]);
    assert.equal(a.tool, 'doctor');
    delete a.ms; delete b.ms;
    assert.deepEqual(b, a);
    const refused = await run(['--json', '--need', 'gif']);
    assert.equal(refused.code, 1);
    assert.match(refused.errors[0], /^doctor: --need takes svg, page, png or mp4/);
    const errRec = JSON.parse(refused.lines[0]);
    assert.equal(errRec.ok, false);
    assert.equal(errRec.error.code, 'refused');
    assert.match(errRec.error.message, /^doctor: --need takes svg, page, png or mp4/);
  });

  await t.test('--human prints a readable multi-line summary for passing and failing runs', async () => {
    const good = await run(['--human']);
    assert.equal(good.code, 0);
    assert.equal(good.lines.length, 1);
    assert.throws(() => JSON.parse(good.lines[0]), 'human summary is plain text, not JSON');
    assert.match(good.lines[0], /^artifex .+ \| node .+ \| linux .+ \| ok \(\d+ ms\)\n/);
    assert.match(good.lines[0], /browser: HeadlessEdg\/154\.0\.0\.0 \(install: \/usr\/bin\/chromium\)/);
    assert.match(good.lines[0], /  svg:  ok\n  page: ok\n  png:  ok\n  mp4:  ok \(h264, aac\)/);
    assert.doesNotMatch(good.lines[0], /nodeAudio/);
    const verbose = await run(['--human', '--verbose']);
    assert.match(verbose.lines[0], /  nodeRaster: ok \(skia-canvas 4\.0\.2\)\n  nodeAudio:  unavailable \(node-web-audio-api is not installed\)\n  ffmpeg:     ok \(9\.1\)/);

    const bad = await run(['--human', '--need', 'png'], { find: missing });
    assert.equal(bad.code, 1);
    assert.match(bad.lines[0], /\| failed \(\d+ ms\)\n/);
    assert.match(bad.lines[0], /browser: none\n/);
    assert.match(bad.lines[0], /png:  unavailable: browser: no browser was found/);
    assert.match(bad.lines[0], /mp4:  unavailable \(h264=no, aac=no\): /);

    const rootSummary = formatHuman({
      ok: false, artifex: '0.4.0', node: 'v22.0.0', platform: 'linux', arch: 'x64',
      user: { root: true }, libraryRoot: '/lib', browser: { path: EDGE, source: 'install', version: null },
      outputs: { svg: { ok: true }, page: { ok: true }, png: { ok: false, why: 'launch failed' }, mp4: { ok: false, h264: false, aac: false, why: 'launch failed' } },
      optional: { nodeRaster: { ok: false, why: 'none' }, nodeAudio: { ok: false, why: 'none' }, ffmpeg: { ok: false, why: 'no ffmpeg on PATH' } },
      ms: 5,
    });
    assert.match(rootSummary, /\(root\) \| failed \(5 ms\)/);
    assert.match(rootSummary, /browser: failed to start \(install: \/usr\/bin\/chromium\)/);
  });

  await t.test('parseArgs deduplicates --need and refuses duplicate value flags or empty --edge', () => {
    assert.deepEqual(parseArgs(['--need', 'png,mp4,png']).need, ['png', 'mp4']);
    for (const [args, pattern] of [
      [['--need', 'png', '--need', 'svg'], /doctor: give --need only once/],
      [['--edge', 'a', '--edge', 'b'], /doctor: give --edge only once/],
      [['--edge', ''], /doctor: --edge needs the path to the browser/],
      [['--timeout-ms', '500', '--timeout-ms', '1000'], /doctor: give --timeout-ms only once/],
    ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));
  });
});
