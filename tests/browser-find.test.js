'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { findEdge, browserCandidates, parseArgs, browserArgs, withEdge } = require('../tools/check-browser.js');

// A Linux host with a browser at a fixed install path, as hosted CI runners have, finds it before
// any Playwright Chromium or PATH name, so the Linux cases below expect it and skip the refusals.
const linuxInstalled = process.platform === 'linux' ? browserCandidates({}, 'linux').find(existsSync) : undefined;

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'artifex-find-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function touch(file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '');
  return file;
}

const refusal = (error) => error.message;

test('the lookup takes CHROME_PATH, then PUPPETEER_EXECUTABLE_PATH, then the fixed paths, then Playwright, then PATH', async (t) => {
  const dir = await tempDir(t);
  const chrome = await touch(path.join(dir, 'chrome-path', 'chrome.exe'));
  const puppeteer = await touch(path.join(dir, 'puppeteer', 'chrome.exe'));
  const playwright = await touch(path.join(dir, 'pw', 'chromium-1200', 'chrome-win64', 'chrome.exe'));
  const fixed = await touch(path.join(dir, 'pf', 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  const onPath = await touch(path.join(dir, 'bin', 'chromium.exe'));
  const env = { CHROME_PATH: chrome, PUPPETEER_EXECUTABLE_PATH: puppeteer, PLAYWRIGHT_BROWSERS_PATH: path.join(dir, 'pw'),
    ProgramFiles: path.join(dir, 'pf'), PATH: path.join(dir, 'none') + ';' + path.join(dir, 'bin') };
  assert.equal(await findEdge(undefined, env, 'win32'), chrome);
  assert.equal(await findEdge(undefined, { ...env, CHROME_PATH: undefined }, 'win32'), puppeteer);
  assert.equal(await findEdge(undefined, { ...env, CHROME_PATH: undefined, PUPPETEER_EXECUTABLE_PATH: undefined }, 'win32'), fixed,
    'an installed browser wins over a Playwright Chromium on the same machine');
  assert.equal(await findEdge(undefined, { ...env, CHROME_PATH: undefined, PUPPETEER_EXECUTABLE_PATH: undefined, ProgramFiles: undefined }, 'win32'), playwright);
  assert.equal(await findEdge(undefined, { PATH: env.PATH, LOCALAPPDATA: dir }, 'win32'), onPath);
  assert.equal(await findEdge(undefined, { Path: env.PATH, LOCALAPPDATA: dir }, 'win32'), onPath, 'Windows spells the variable Path');
});

test('a CHROME_PATH that is not there falls through and is named in the refusal; --edge and EDGE_PATH never fall through', async (t) => {
  const dir = await tempDir(t);
  const fixed = await touch(path.join(dir, 'pf', 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  const missing = path.join(dir, 'no-chrome.exe');
  const env = { CHROME_PATH: missing, ProgramFiles: path.join(dir, 'pf'), LOCALAPPDATA: dir };
  assert.equal(await findEdge(undefined, env, 'win32'), fixed);
  for (const [explicit, named] of [[missing, {}], [undefined, { EDGE_PATH: missing }]]) {
    const message = await findEdge(explicit, { ...env, ...named }, 'win32').then(() => '', refusal);
    assert.equal(message, 'browser: no browser was found at ' + missing + '; use --edge PATH, EDGE_PATH or CHROME_PATH (no browser is downloaded)');
  }
});

test('the newest Chromium under PLAYWRIGHT_BROWSERS_PATH wins by revision number, in either folder layout', async (t) => {
  const dir = await tempDir(t);
  await touch(path.join(dir, 'chromium-999', 'chrome-win', 'chrome.exe'));
  const newest = await touch(path.join(dir, 'chromium-1200', 'chrome-win', 'chrome.exe'));
  await touch(path.join(dir, 'chromium_headless_shell-1300', 'chrome-win', 'headless_shell.exe'));
  await fs.mkdir(path.join(dir, 'chromium-1400'));
  const env = { PLAYWRIGHT_BROWSERS_PATH: dir, LOCALAPPDATA: path.join(dir, 'local') };
  assert.equal(await findEdge(undefined, env, 'win32'), newest, 'an empty revision folder and the headless shell are passed over');
  const linux = await touch(path.join(dir, 'chromium-1500', 'chrome-linux64', 'chrome'));
  assert.equal(await findEdge(undefined, env, 'linux'), linuxInstalled ?? linux);
});

test('with PLAYWRIGHT_BROWSERS_PATH unset or 0, /opt/pw-browsers and the default Playwright cache are looked at', async (t) => {
  const dir = await tempDir(t);
  for (const value of linuxInstalled ? [] : [undefined, '0']) {
    const message = await findEdge(undefined, { PLAYWRIGHT_BROWSERS_PATH: value, HOME: dir, PATH: '' }, 'linux').then(() => '', refusal);
    assert.ok(message.includes(path.join('/opt/pw-browsers', 'chromium-*')), message);
    assert.ok(message.includes(path.join(dir, '.cache', 'ms-playwright', 'chromium-*')), message);
  }
  const cache = path.join(dir, 'xdg');
  const found = await touch(path.join(cache, 'ms-playwright', 'chromium-1200', 'chrome-linux', 'chrome'));
  assert.equal(await findEdge(undefined, { XDG_CACHE_HOME: cache, HOME: dir }, 'linux'), linuxInstalled ?? found);
  const local = path.join(dir, 'local');
  const win = await touch(path.join(local, 'ms-playwright', 'chromium-1200', 'chrome-win64', 'chrome.exe'));
  assert.equal(await findEdge(undefined, { LOCALAPPDATA: local }, 'win32'), win);
});

test('the no-browser refusal lists every place tried, the PATH names once, and names --edge, EDGE_PATH and CHROME_PATH', async (t) => {
  const dir = await tempDir(t);
  const env = { CHROME_PATH: path.join(dir, 'a'), PUPPETEER_EXECUTABLE_PATH: path.join(dir, 'b'), PLAYWRIGHT_BROWSERS_PATH: path.join(dir, 'pw'),
    ProgramFiles: path.join(dir, 'pf'), PATH: path.join(dir, 'bin') + ';;' + path.join(dir, 'bin2') };
  const message = await findEdge(undefined, env, 'win32').then(() => '', refusal);
  assert.ok(message.startsWith('browser: no browser was found at ' + env.CHROME_PATH + ' or ' + env.PUPPETEER_EXECUTABLE_PATH + ' or '
    + path.join(dir, 'pf', 'Microsoft', 'Edge', 'Application', 'msedge.exe') + ' or ' + path.join(dir, 'pf', 'Google', 'Chrome', 'Application', 'chrome.exe') + ' or '
    + path.join(dir, 'pf', 'Chromium', 'Application', 'chrome.exe') + ' or ' + path.join(env.PLAYWRIGHT_BROWSERS_PATH, 'chromium-*') + ' or '), message);
  assert.ok(message.endsWith(' or msedge.exe, microsoft-edge.exe, google-chrome.exe, chromium.exe or chromium-browser.exe on PATH'
    + '; use --edge PATH, EDGE_PATH or CHROME_PATH (no browser is downloaded)'), message);
  assert.doesNotMatch(message, /bin2/, 'PATH folders are not listed one by one');
});

test('PATH is split by the platform\'s separator and names carry .exe only on Windows', async (t) => {
  const dir = await tempDir(t);
  const found = await touch(path.join(dir, 'bin', 'google-chrome'));
  // On Windows a POSIX-separated PATH holds a drive letter, so only test the split where it is safe.
  if (process.platform !== 'win32') assert.equal(await findEdge(undefined, { PATH: '/nowhere:' + path.dirname(found), HOME: dir }, 'linux'), linuxInstalled ?? found);
  if (linuxInstalled) return;
  const message = await findEdge(undefined, { PATH: '', HOME: dir }, 'linux').then(() => '', refusal);
  assert.ok(message.includes(' or msedge, microsoft-edge, google-chrome, chromium or chromium-browser on PATH;'), message);
});

test('--browser-arg is repeatable, takes values that start with --, and refuses a missing value', () => {
  assert.deepEqual(parseArgs(['--browser-arg', '--no-sandbox', '--browser-arg', '--lang=en']).browserArgs, ['--no-sandbox', '--lang=en']);
  assert.equal(parseArgs([]).browserArgs, undefined);
  assert.throws(() => parseArgs(['--browser-arg']), /^Error: browser: --browser-arg needs the argument to pass to the browser, got nothing\nusage: .*\[--browser-arg ARG\]/);
});

test('launch arguments are --browser-arg first, then ARTIFEX_BROWSER_ARGS split on spaces, and none by default', () => {
  assert.deepEqual(browserArgs({}, {}), []);
  assert.deepEqual(browserArgs({ browserArgs: ['--a'] }, { ARTIFEX_BROWSER_ARGS: '  --b   --c=1 ' }), ['--a', '--b', '--c=1']);
});

function exiting(code, log, seen) {
  return (file, args) => {
    seen?.push(...args);
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), unref() {}, pid: 424242, exitCode: null, signalCode: null });
    setImmediate(() => {
      if (log) child.stderr.emit('data', log);
      child.exitCode = code; child.emit('exit', code, null);
    });
    return child;
  };
}

test('the caller\'s arguments reach the launch before the first page, and the tool adds no sandbox flag itself', async () => {
  const seen = [];
  await withEdge('<title>x</title>', { edge: process.execPath, browserArgs: ['--lang=en'], spawn: exiting(1, '', seen), timeoutMs: 20000 }, async () => 'unreachable').catch(() => {});
  assert.deepEqual(seen.slice(-2), ['--lang=en', 'about:blank']);
  assert.ok(!seen.includes('--no-sandbox'), seen.join(' '));
});

test('a browser that refuses to run as root is answered with --browser-arg and ARTIFEX_BROWSER_ARGS, not the sandbox hint', async () => {
  const log = '[0101/000000.000:ERROR:zygote_host_impl_linux.cc(100)] Running as root without --no-sandbox is not supported. See https://crbug.com/638180.';
  const run = (command) => withEdge('<title>x</title>', { edge: process.execPath, spawn: exiting(1, log), timeoutMs: 20000, command }, async () => 'unreachable')
    .catch((error) => error.message);
  const browser = await run(undefined);
  assert.ok(browser.endsWith('\nbrowser: the browser refuses to run as root with its own sandbox; if this container is the sandbox, pass --browser-arg --no-sandbox'
    + ' or set ARTIFEX_BROWSER_ARGS=--no-sandbox (Artifex never adds it)'), browser);
  assert.doesNotMatch(browser, /outside the sandbox/);
  const film = await run('film');
  assert.ok(film.endsWith('\nfilm: the browser refuses to run as root with its own sandbox; if this container is the sandbox, set ARTIFEX_BROWSER_ARGS=--no-sandbox (Artifex never adds it)'), film);
});
