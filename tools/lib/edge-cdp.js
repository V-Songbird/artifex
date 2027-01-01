'use strict';

// Shared Edge/Chromium discovery, CDP connection, page serving, raster/timeout
// option helpers, lifecycle management, and JSON report writer used across
// tools/check-browser.js, tools/replay.js, tools/styles.js, and tools/warm-edge.js.
// Native Node 22 globals speak CDP to an installed Edge. No browser download,
// dependency, existing profile, or externally owned debugging port is used.

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const diagnostics = require('node:diagnostics_channel');
const { setTimeout: delay } = require('node:timers/promises');

const { callerDirectory, outRoot, mapBundleStack, errorAt } = require('../piece-input.js');
require('../record.js').setErrorAt(errorAt);

const OUT = outRoot(); // the library's out/ in a clone, the caller's from outside it

// Serialized into the page before it loads, one per export fallback. Each takes
// away one thing the browser can do, as a browser without it would answer, and
// leaves everything else to the real browser.
function refuseAac() {
  const ask = AudioEncoder.isConfigSupported.bind(AudioEncoder);
  AudioEncoder.isConfigSupported = (config) => (/^mp4a\./.test(config.codec) ? Promise.resolve({ supported: false, config }) : ask(config));
}

function hideWebgl2() {
  for (const Canvas of [globalThis.HTMLCanvasElement, globalThis.OffscreenCanvas].filter(Boolean)) {
    const get = Canvas.prototype.getContext;
    Canvas.prototype.getContext = function (type, ...rest) { return type === 'webgl2' ? null : get.call(this, type, ...rest); };
  }
}

function refuseH264() {
  const ask = VideoEncoder.isConfigSupported.bind(VideoEncoder);
  VideoEncoder.isConfigSupported = (config) => (/^avc1\./.test(config.codec) ? Promise.resolve({ supported: false, config }) : ask(config));
}

// The conditions `--force` can install, and what a forced run's summary calls them.
const FORCED = {
  'no-aac': { means: 'AAC refused', install: refuseAac },
  'no-webgl2': { means: 'WebGL2 hidden', install: hideWebgl2 },
  'no-h264': { means: 'H.264 refused', install: refuseH264 },
  // Only the CPU route's canvas is watched for a lost GPU, so WebGL2 is hidden
  // too, and checkPage crashes the GPU process part-way through the export.
  'gpu-crash': { means: 'the GPU process crashed mid-export', install: hideWebgl2 },
};

// withEdge's time limit when a tool gives none.
const TIMEOUT_MS = 60000;

// --raster's Chromium switches: `gpu`, the default, adds none, so a warm Edge
// still serves it; `software` draws Canvas2D, and reads it back, in memory,
// and leaves WebGL2 (the film's colour conversion) where the browser puts it.
const RASTER = { gpu: [], software: ['--disable-accelerated-2d-canvas'] };

// A --raster value, refused by `refuse` unless it is gpu or software.
function rasterArg(text, refuse) {
  if (text === undefined || !Object.hasOwn(RASTER, text)) {
    throw refuse('--raster takes gpu or software, got ' + (text === '' ? '""' : (text ?? 'nothing')));
  }
  return text;
}

// A browser option set with `raster` applied: software's switches go first in
// browserArgs, and the option is kept so withEdge confirms it in the page.
function withRaster(browser, raster) {
  if (raster !== 'software') return browser;
  return { ...browser, raster, browserArgs: [...RASTER.software, ...(browser.browserArgs ?? [])] };
}

// Whether a default canvas and one asked to be read often draw a translucent
// pattern alike, in the page: they part only while Canvas2D draws on the GPU.
const SAME_RASTER = `(() => {
  const read = (options) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const c = canvas.getContext('2d', options);
    c.fillStyle = 'rgba(20, 180, 240, 0.61)'; c.fillRect(0, 0, 16, 16);
    c.fillStyle = 'rgba(200, 100, 50, 0.37)'; c.fillRect(0, 0, 8, 8);
    c.fillStyle = 'rgba(90, 30, 220, 0.45)'; c.beginPath(); c.arc(8.32, 7.68, 6.4, 0, 2 * Math.PI); c.fill();
    return c.getImageData(0, 0, 16, 16).data;
  };
  const a = read(), b = read({ willReadFrequently: true });
  return a.every((v, i) => v === b[i]);
})()`;

// --raster software confirmed on the blank page, before the piece loads:
// refused when Canvas2D still draws on the GPU, else context.rasterizer is
// 'memory'. Any other raster asks nothing of the page.
async function confirmRaster(client, options, context) {
  if (options.raster !== 'software') return;
  context.phase = 'raster check';
  if (!(await evaluate(client, SAME_RASTER))) {
    throw Object.assign(new Error((options.command ?? 'browser') + ': --raster software launched ' + (context.version?.Browser ?? 'the browser') + ' with ' + RASTER.software.join(' ')
      + ', and it still draws Canvas2D on the GPU: a default canvas and one read often drew a test pattern apart; nothing else was drawn'), { pageRefusal: true });
  }
  context.rasterizer = 'memory';
}

// A --timeout-ms value as whole milliseconds from min to max; `refuse` makes the
// tool's own error, told the default it keeps and, after "milliseconds", any `per`.
// max is clamped to 2147483647, setTimeout's limit: past it Node waits 1 ms instead.
function timeoutArg(text, refuse, { min = 100, max = 300000, fallback = TIMEOUT_MS, per = '' } = {}) {
  if (text === undefined) text = 'nothing';
  const ms = Number(text);
  max = Math.min(max, 2147483647);
  if (!/^\d+$/.test(text) || ms < min || ms > max) {
    throw refuse('--timeout-ms takes an integer from ' + min + ' to ' + max + ' milliseconds' + per + ' (default ' + fallback + '), got ' + (text === '' ? '""' : text));
  }
  return ms;
}

/**
 * Where an installed browser is looked for, in order: every Microsoft Edge
 * path first, then Google Chrome, then Chromium. All three speak the DevTools
 * protocol the tools drive; Edge stays first because the checks are run on it.
 */
function browserCandidates(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const dirs = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
    return [['Microsoft', 'Edge', 'Application', 'msedge.exe'], ['Google', 'Chrome', 'Application', 'chrome.exe'], ['Chromium', 'Application', 'chrome.exe']]
      .flatMap((parts) => dirs.map((dir) => path.join(dir, ...parts)));
  }
  if (platform === 'darwin') {
    return ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  }
  return ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/opt/microsoft/msedge/msedge',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
}

// Where Playwright puts a Chromium inside its chromium-<revision> folder, Chrome
// for Testing builds first and the older Chromium builds after.
const PLAYWRIGHT_EXECUTABLES = {
  win32: [['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe']],
  darwin: [['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
    ['chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
    ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium']],
  linux: [['chrome-linux64', 'chrome'], ['chrome-linux-arm64', 'chrome'], ['chrome-linux', 'chrome']],
};
const PATH_NAMES = ['msedge', 'microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser'];

/** The folders Playwright keeps browsers in: PLAYWRIGHT_BROWSERS_PATH, else /opt/pw-browsers on Linux and its default cache. */
function playwrightRoots(env, platform) {
  const set = env.PLAYWRIGHT_BROWSERS_PATH;
  if (set && set !== '0') return [set];
  const home = env.HOME || env.USERPROFILE;
  const cache = platform === 'win32' ? env.LOCALAPPDATA || (home && path.join(home, 'AppData', 'Local'))
    : platform === 'darwin' ? home && path.join(home, 'Library', 'Caches') : env.XDG_CACHE_HOME || (home && path.join(home, '.cache'));
  return [...(platform === 'linux' ? ['/opt/pw-browsers'] : []), ...(cache ? [path.join(cache, 'ms-playwright')] : [])];
}

/** The newest chromium-<revision> under `root` that holds a browser, by revision number. */
async function newestPlaywright(root, platform, isFile) {
  const revisions = (await fs.readdir(root).catch(() => [])).map((name) => /^chromium-(\d+)$/.exec(name)).filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  for (const [name] of revisions) {
    for (const parts of PLAYWRIGHT_EXECUTABLES[platform] ?? PLAYWRIGHT_EXECUTABLES.linux) {
      const file = path.join(root, name, ...parts);
      if (await isFile(file)) return file;
    }
  }
  return null;
}

/**
 * The browser the tools drive (any Chromium-family browser). `--edge` or
 * EDGE_PATH, when given, is the only place looked. Otherwise, in order:
 * CHROME_PATH, PUPPETEER_EXECUTABLE_PATH, browserCandidates, the newest
 * Chromium Playwright installed, then the usual browser names on PATH. An
 * installed browser comes before Playwright's because the checks run on Edge
 * and an open-source Chromium may lack the H.264 and AAC encoders.
 */
async function findEdge(explicit, env = process.env, platform = process.platform) {
  const named = explicit || env.EDGE_PATH;
  // A relative path a caller names follows the npm-run rule of every other path argument.
  const caller = callerDirectory(process.cwd(), env);
  const isFile = (file) => fs.stat(file).then((stat) => stat.isFile(), () => false);
  const tried = [];
  const given = (named ? [named] : [env.CHROME_PATH, env.PUPPETEER_EXECUTABLE_PATH].filter(Boolean)).map((file) => path.resolve(caller, file));
  for (const file of given) {
    if (await isFile(file)) return file;
    tried.push(file);
  }
  if (!named) {
    for (const file of browserCandidates(env, platform)) {
      if (await isFile(file)) return file;
      tried.push(file);
    }
    for (const root of playwrightRoots(env, platform)) {
      const resolved = path.resolve(caller, root);
      const found = await newestPlaywright(resolved, platform, isFile);
      if (found) return found;
      tried.push(path.join(resolved, 'chromium-*'));
    }
    const names = PATH_NAMES.map((name) => name + (platform === 'win32' ? '.exe' : ''));
    for (const dir of (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
      for (const name of names) if (await isFile(path.join(dir, name))) return path.join(dir, name);
    }
    tried.push(names.slice(0, -1).join(', ') + ' or ' + names.at(-1) + ' on PATH');
  }
  throw new Error('browser: no browser was found at ' + tried.join(' or ') + '; use --edge PATH, EDGE_PATH or CHROME_PATH (no browser is downloaded)');
}

/** The caller's launch arguments: `--browser-arg` values, then ART_BROWSER_ARGS (ARTIFEX_BROWSER_ARGS before 0.8.0) split on spaces. */
function browserArgs(options, env = process.env) {
  return [...(options.browserArgs ?? []), ...(env.ART_BROWSER_ARGS ?? env.ARTIFEX_BROWSER_ARGS ?? '').split(/\s+/).filter(Boolean)];
}

function untilAbort(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function connectCDP(url, signal, WebSocketClass = globalThis.WebSocket) {
  signal.throwIfAborted();
  const socket = new WebSocketClass(url);
  const pending = new Map(), listeners = new Set();
  let nextId = 0, failure = null;
  let opened, refused;
  const ready = new Promise((resolve, reject) => { opened = resolve; refused = reject; });
  function fail(error) {
    if (failure) return;
    failure = error;
    refused(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    signal.removeEventListener('abort', abort);
  }
  function abort() { fail(signal.reason); socket.close(); }
  signal.addEventListener('abort', abort, { once: true });
  socket.addEventListener('open', () => opened());
  socket.addEventListener('error', () => fail(new Error('browser: CDP WebSocket failed')));
  socket.addEventListener('close', (event) => fail(new Error('browser: CDP connection closed (' + event.code + ': ' + (event.reason || 'no reason') + ')')));
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(event.data); }
    catch { fail(new Error('browser: invalid CDP response')); socket.close(); return; }
    if (message.id !== undefined) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error('browser: ' + request.method + ': ' + message.error.message));
      else request.resolve(message.result);
    } else {
      for (const listener of listeners) listener(message);
    }
  });
  try { await ready; } catch (error) { socket.close(); throw error; }
  return {
    onEvent(listener) { listeners.add(listener); },
    send(method, params = {}) {
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject, method });
        try { socket.send(JSON.stringify({ id, method, params })); }
        catch (error) { pending.delete(id); reject(error); }
      });
    },
    close() { fail(new Error('browser: CDP client closed')); socket.close(); },
  };
}

/**
 * The page's description of an exception (CDP exceptionDetails), its frames in
 * a piece's or helper's own lines named by that file and line (mapBundleStack)
 * when `page` is the page that threw.
 */
const exceptionText = (details, page) => mapBundleStack(details.exception?.description || details.text, page);

// The page's description of an error it threw: "<name>: <message>", then the stack.
const PAGE_ERROR = /^(\w+): ([^]*?)(?:\n\s+at [^]*)?$/;

/**
 * The refusal a page error's `description` stands for, or null: a PieceError
 * is "<command>: <message>", and an Error whose message opens with
 * "<command>: " is that message. Any other error, a piece's own among them,
 * is no refusal, and without a `command` nothing is.
 */
function pageRefusal(description, command) {
  const [, name, message] = (command && PAGE_ERROR.exec(description)) || [];
  if (name === 'PieceError') return command + ': ' + message;
  if (name === 'Error' && message.startsWith(command + ': ')) return message;
  return null;
}

/**
 * The value of `expression` in the page. A page error that is a refusal of
 * `client.command`, the tool the user ran, as withEdge's `options.command`
 * names it (pageRefusal), throws as that message alone, marked `pageRefusal`
 * so withEdge adds no phase; any other page error keeps "browser: evaluation
 * failed: " and the page's description with its stack.
 */
async function evaluate(client, expression) {
  const reply = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) {
    const description = exceptionText(reply.exceptionDetails, client.page);
    const refusal = pageRefusal(description, client.command);
    const at = errorAt(description);
    if (refusal) throw Object.assign(new Error(refusal), { pageRefusal: true }, at && { errorAt: at });
    throw Object.assign(new Error('browser: evaluation failed: ' + description), at && { errorAt: at });
  }
  return reply.result?.value;
}

// The most characters of a value's JSON one reply carries. Node's WebSocket
// refuses a message from the browser whose decompressed size passes 4 MiB
// ("Max decompressed message size exceeded", measured with Edge 153 and Node
// 22); a reply adds about 60 bytes, and escaping can make one character six.
const PIECE_CHARS = 1 << 19;

/**
 * The value of `expression`, as evaluate returns it, carried from the page as
 * its JSON text in pieces of at most `piece` characters, so a value past that
 * limit, such as a recording read back whole, arrives whole. The page keeps
 * the text only until the last piece is read.
 */
async function evaluateInPieces(client, expression, piece = PIECE_CHARS) {
  const length = await evaluate(client, '(async () => (globalThis.__artValue = JSON.stringify(await (' + expression + '))).length)()');
  let text = '';
  for (let at = 0; at < length; at += piece) text += await evaluate(client, 'globalThis.__artValue.slice(' + at + ', ' + (at + piece) + ')');
  await evaluate(client, 'delete globalThis.__artValue');
  try { return JSON.parse(text); } catch (e) {
    throw new Error('browser: invalid JSON reply from page: ' + e.message, { cause: e });
  }
}

async function servePage(page, file = null) {
  // Serve only this immutable HTML snapshot and, when given, the bytes of one
  // file at /file, never arbitrary workspace paths.
  const server = http.createServer((request, response) => {
    let pathname;
    try { pathname = new URL(request.url, 'http://localhost').pathname; }
    catch { response.writeHead(400).end(); return; }
    if (request.method === 'GET' && file && pathname === '/file') {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(file);
      return;
    }
    if (request.method !== 'GET' || !['/', '/index.html'].includes(pathname)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(page);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/',
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

// Under heavy CPU load an owned Edge has taken over two minutes to exit after
// taskkill, and files in its profile stayed locked for another minute.
const STOP_MS = 180000, PROFILE_MS = 120000;
// A command cannot wait that long: an agent host stops one after a minute or
// two, and its answer is lost with it. So on Windows a command gives its killed
// browser, and then that browser's profile, this long.
const LET_GO_MS = 1000;

/** Stop the child's own tree; reject only when the stop cannot start. Without `hold`, taskkill's own end does not keep this process open. */
function killTree(child, deadline, { hold = true } = {}) {
  if (process.platform !== 'win32') { child.kill('SIGKILL'); return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore', timeout: Math.max(1, Math.ceil(deadline - performance.now())), killSignal: 'SIGKILL',
    });
    if (!hold) killer.unref();
    killer.once('error', reject);
    killer.once('close', () => resolve());
  });
}

async function stopBrowser(child, exited, { limitMs = STOP_MS, kill = killTree } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  // This exact child belongs to the unique profile created below. Never kill by
  // executable name: an ordinary Edge session may already be running. Deadlines
  // run on the monotonic clock, so a wall-clock step cannot move them.
  const deadline = performance.now() + limitMs;
  await kill(child, deadline);
  // The stop is judged by the owned Edge alone. taskkill's exit code and
  // localized output decide nothing: it also fails for a member that exited by
  // itself. A descendant that outlived Edge would keep the profile locked, and
  // the bounded profile removal then fails the cleanup.
  // Cancel the bound once Edge exits, so its timer does not hold the process open.
  const bound = new AbortController();
  const stopped = await Promise.race([exited.then(() => true),
    delay(Math.max(0, deadline - performance.now()), false, { signal: bound.signal }).catch(() => false)]);
  bound.abort();
  if (!stopped) throw new Error('browser: could not stop owned Edge process ' + child.pid + ' within ' + limitMs + ' ms');
}

/** Whether a process with this id runs; EPERM means it runs under another account. */
function running(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/**
 * Stop the browser process `pid` that a relaunched Edge runs on, with its tree,
 * as stopBrowser stops the started child. It is no child of ours, so its exit
 * is watched by polling.
 */
async function stopRelaunched(pid) {
  if (!running(pid)) return;
  const watch = new AbortController();
  const gone = (async () => {
    while (running(pid) && !watch.signal.aborted) await delay(100, undefined, { signal: watch.signal }).catch(() => {});
  })();
  try {
    // A browser that exits between the check above and the kill is already stopped.
    const kill = (signal) => { try { process.kill(pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
    await stopBrowser({ pid, exitCode: null, signalCode: null, kill }, gone);
  } finally { watch.abort(); }
}

// What removing a profile fails with while stopped processes still hold its files.
const HELD = ['EBUSY', 'EPERM', 'ENOTEMPTY'];

/** Remove only the owned art-browser-* profile, retrying while stopped processes still hold its files. */
async function removeProfile(profile, { limitMs = PROFILE_MS, rm = fs.rm } = {}) {
  const tempRoot = await fs.realpath(os.tmpdir());
  const relative = path.relative(tempRoot, path.resolve(profile));
  if (!/^art(?:ifex)?-browser-[^/\\]+$/.test(relative)) throw new Error('refusing cleanup outside the owned temporary profile');
  const deadline = performance.now() + limitMs;
  for (;;) {
    try { await rm(profile, { recursive: true, force: true }); return; } catch (error) {
      if (!HELD.includes(error.code) || performance.now() >= deadline) throw error;
      await delay(200);
    }
  }
}

/**
 * Remove up to two profiles that commands since ended left behind, whose names
 * give those commands' process ids. Only on Windows, which alone holds a killed
 * browser's files; elsewhere the temporary folder may be shared with a
 * container whose processes have ids of their own.
 */
async function removeLeft({ platform = process.platform } = {}) {
  if (platform !== 'win32') return;
  const tempRoot = await fs.realpath(os.tmpdir());
  let removed = 0;
  for (const name of await fs.readdir(tempRoot)) {
    const [, owner] = /^art(?:ifex)?-browser-(\d+)-/.exec(name) ?? [];
    if (!owner || running(Number(owner))) continue;
    try { await removeProfile(path.join(tempRoot, name), { limitMs: 0 }); } catch { continue; /* still held: a later launch tries again */ }
    if (++removed === 2) return;
  }
}

// Edge can relaunch itself, and then the process started here exits 0 within
// milliseconds while the browser it started runs on. That exit is a hand-off,
// not a failure: the debugging port says whether it took, within this time.
const HANDOFF_MS = 15000;

// An agent host's command sandbox stops Edge in one of three ways: the launch is denied (EPERM or EACCES, its
// stderr pipe included), Edge exits non-zero at startup (0x80000003 and
// 0xC0000005 seen), or its GPU process dies later. An exit 0 is a hand-off.
const SANDBOX_HINT = ': Edge could not run here, and a command sandbox such as an agent host\'s is the likely cause; run this command outside the sandbox';

// What Chromium prints, then exits 1, when started as root with its sandbox on.
const ROOT_REFUSED = /Running as root without --no-sandbox is not supported/;

/** Whether the failure `message`, from `phase`, has the marks of a sandboxed Edge. */
function sandboxStopped(message, phase) {
  return /Edge launch failed: .*\b(EPERM|EACCES)\b|GPU process isn't usable/.test(message)
    || (phase === 'startup' && /Edge exited before completion \((?!0\))/.test(message));
}

/**
 * The process ids { browser, graphics } of the browser at the CDP endpoint
 * `url`, each undefined when it lists none. The endpoint's path names one
 * browser instance, so only that browser answers it.
 */
async function processesOf(url, signal, WebSocket) {
  const client = await connectCDP(url, signal, WebSocket);
  try {
    const { processInfo } = await untilAbort(client.send('SystemInfo.getProcessInfo'), signal);
    const id = (type) => processInfo.find((item) => item.type === type)?.id;
    return { browser: id('browser'), graphics: id('GPU') };
  } finally { client.close(); }
}

// How often a command looks whether its browser's graphics process still runs.
const LOOK_MS = 100;
// How long a browser may take to draw and read back its first two small canvases before another is tried.
const FIRST_DRAWING_MS = 10000;

/**
 * Call `lose` once the graphics process `graphics` has ended while its browser,
 * process `browser`, still runs. What a page drew on it is gone then, with no
 * error: a canvas reads back empty, and a page that waits for it may never
 * answer. The system is asked, because the browser can list a process for
 * seconds after it ended. `own` is the id this system knows the browser by.
 * Returns { ended, alone, stop }: whether it has ended now, and whether it has
 * while its browser still runs.
 */
function watchGraphics({ browser, graphics }, lose, own, platform = process.platform) {
  // An id that no process has is one that ended, or one of a container: outside Windows a
  // browser in a container of its own lists that container's ids, its own among them.
  const ours = platform === 'win32' || (own > 0 && browser === own) || running(graphics);
  if (!(graphics > 0) || !ours) return { ended: () => false, alone: () => false, stop() {} };
  const ended = () => !running(graphics), alone = () => ended() && running(browser);
  let seen = false;
  // Two looks, so a browser that ends whole is reported by its own exit.
  const timer = setInterval(() => {
    if (!alone()) return;
    if (seen) { clearInterval(timer); lose(); }
    seen = true;
  }, LOOK_MS);
  return { ended, alone, stop: () => clearInterval(timer) };
}

const LOST = 'lost its graphics process while it drew';

/** The error withEdge and warmEdge drop a browser with, whose `lostGraphics` says what it did. */
const lostGraphics = (what = LOST) => Object.assign(new Error('browser: ' + what), { lostGraphics: what });

/**
 * Whether Canvas2D draws in the page's memory, once the page has drawn and read
 * back its first two small canvases. Calls `lose`, when given, with what the
 * browser did when that takes FIRST_DRAWING_MS.
 */
async function firstDrawing(client, lose) {
  const slow = lose && setTimeout(lose, FIRST_DRAWING_MS, 'drew nothing for ' + FIRST_DRAWING_MS / 1000 + ' s');
  try { return await evaluate(client, SAME_RASTER); } finally { clearTimeout(slow); }
}

/** Say that `command` drops a browser for `what` it did, and draws again in another. */
function sayAgain(command, what = LOST) {
  console.error((command ?? 'browser') + ': the browser ' + what + '; drawing again in a new one');
}

/**
 * The debugging port and endpoint path `profile`'s DevToolsActivePort names. A
 * half-written file throws, so no caller builds a URL from it.
 */
async function readDevtoolsPort(profile) {
  const [port = '', endpoint = ''] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n').map((line) => line.trim());
  if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(endpoint)) throw new Error('invalid debugging endpoint');
  return { port, endpoint };
}

/**
 * Connect to the browser that owns `profile`. `found` is the port and endpoint
 * of a startup read whose `/json/version` fetch succeeded, tried first. Without
 * one, or once the endpoint tried refuses, the profile's DevToolsActivePort is
 * read again every 50 ms until it names a valid endpoint other than the one
 * that refused, and that one is tried. A missing or half-written file is read
 * again too, because a relaunched browser may write it late.
 */
async function connectOwned(profile, WebSocket, found, signal) {
  const url = (target) => 'ws://127.0.0.1:' + target.port + target.endpoint;
  let client, refused, failure;
  while (!client) {
    let target = found;
    found = undefined;
    if (!target) {
      try { target = await readDevtoolsPort(profile); } catch (error) { failure = error; }
    }
    if (target && url(target) !== refused) {
      try { client = await connectCDP(url(target), signal, WebSocket); } catch (error) { refused = url(target); failure = error; }
    }
    if (client) break;
    if (signal.aborted) throw failure;
    await delay(50, undefined, { signal }).catch(() => {});
  }
  return client;
}

/** Ask the browser that owns `profile`, and only it, to close: reading, connecting and Browser.close all end at `boundMs`. */
async function closeOwned(profile, WebSocket, found, boundMs = 3000) {
  const signal = AbortSignal.timeout(boundMs), client = await connectOwned(profile, WebSocket, found, signal);
  try { await untilAbort(client.send('Browser.close'), signal); } catch { /* the socket closes with the browser */ }
  client.close();
}

/**
 * End the browser that owns `profile` and remove the profile, waiting up to
 * `limitMs` at each step. The browser names every process it runs, and
 * each is killed in that moment: none keeps drawing a page that hangs, and none
 * is another program's. One that gives no answer is ended through `own()`, the
 * id of the browser process this one started, while it still runs. A profile
 * that Windows still holds is left to removeLeft. Rejects with what may still
 * run. `own` is null when no browser is left to end.
 */
async function dropBrowser(profile, own, { WebSocket, found, boundMs = 1500, limitMs = LET_GO_MS, kill = killTree } = {}) {
  let ids = [], left = null;
  const until = async (done) => { for (const end = performance.now() + limitMs; !done() && performance.now() < end;) await delay(20); };
  if (own) {
    try {
      const signal = AbortSignal.timeout(boundMs), browser = await connectOwned(profile, WebSocket, found, signal);
      try { ids = (await untilAbort(browser.send('SystemInfo.getProcessInfo'), signal)).processInfo.map(({ id }) => id).filter((id) => id > 0); } finally { browser.close(); }
    } catch { /* it never opened its port, or is too busy to answer */ }
    const pid = ids.length ? undefined : own();
    if (pid) {
      ids = [pid];
      // Windows can take a minute to end taskkill too, long after it has done its work.
      let told = false;
      kill({ pid, kill: (signal) => process.kill(pid, signal) }, performance.now() + limitMs, { hold: false }).catch(() => {}).finally(() => { told = true; });
      await until(() => told || !running(pid));
    }
    for (const id of ids) { try { process.kill(id, 'SIGKILL'); } catch { /* already gone */ } }
    await until(() => !ids.some(running));
    if (!ids.length) left = 'its browser gave no answer and may still run on ' + profile;
    else if (ids.some(running)) left = 'could not stop its browser, process ' + ids.filter(running).join(', ');
  }
  // A profile that can be removed has no browser running on it.
  try { await removeProfile(profile, { limitMs }); } catch (error) {
    if (!HELD.includes(error.code)) throw error;
    if (left) throw new Error(left);
  }
}

/**
 * Keep every connection this process opens from here on, so that `cut(port)`
 * can end the ones to `port`. A WebSocket's own close waits for the other side
 * to answer, and Windows can hold a killed browser's side open for minutes,
 * which would hold a finished command open too.
 */
function keepConnections() {
  const sockets = new Set();
  const keep = ({ socket }) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); };
  diagnostics.subscribe('net.client.socket', keep);
  return {
    cut(port) {
      diagnostics.unsubscribe('net.client.socket', keep);
      for (const socket of sockets) if (socket.remotePort === Number(port)) socket.destroy();
    },
  };
}

/**
 * Serve one HTML snapshot on loopback, and `options.file`'s bytes at /file when
 * given, open it in installed Edge with a unique
 * temporary profile over CDP, and run `work(client, context)`. Then stop only
 * that Edge and remove only its profile. Page exceptions and console errors
 * collect in `context.errors`; `context.phase` names the step a failure
 * reports. On Windows, which can hold a killed browser for minutes, neither the
 * result nor this process waits for that: dropBrowser ends the browser. What
 * cleanup could not end or remove is said on standard error, never thrown. With
 * `options.mustCleanUp`, which the browser check gives, the whole cleanup is
 * waited for and its failure is thrown, with work's result as `report`.
 * `options.listen(client, context)`, when given, runs once connected and
 * before navigation, so the listeners it adds hear the page from its start.
 * `options.command` names the tool the user ran ("posters", "site check"); the
 * client carries it as `client.command`, so evaluate, waitFor and pageErrors
 * refuse that tool's page refusals as its own.
 *
 * A browser that loses its graphics process while `work` runs is dropped at once,
 * whatever `work` had returned, and `work` runs again, once, in a new browser and
 * with a time limit of its own; so it must leave nothing behind before it returns.
 * A second loss is refused, unless what is drawn cannot be lost: Canvas2D draws in
 * memory, or `options.recovers` says that the page draws again by itself, as a film
 * does. The refusal says that nothing the browser drew was kept, never that nothing
 * was written: stitch has written its film before it opens one. `options.once` is
 * for work that must not run twice, such as a caller's own function, and
 * `options.lost` for work that already lost a browser.
 *
 * `options.spawn`,
 * `options.handoffMs`, `options.closeMs` and `options.WebSocket` stand in for the launch, its hand-off window, the bound on cleanup's
 * hand-off close (reading the port file, connecting and Browser.close share one
 * signal) and the CDP socket in tests, and `options.platform` for the platform
 * whose cleanup is used.
 */
async function withEdge(page, options, work) {
  try { return await inOneEdge(page, options, work); } catch (error) {
    if (!error.lostGraphics || options.once || options.lost) throw error;
    sayAgain(options.command, error.lostGraphics);
  }
  return inOneEdge(page, { ...options, lost: true }, work);
}

async function inOneEdge(page, options, work) {
  if (typeof globalThis.WebSocket !== 'function' || typeof globalThis.fetch !== 'function') {
    throw new Error('browser: Node 22 or later is required for native WebSocket and fetch');
  }
  const edge = await findEdge(options.edge);
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const controller = new AbortController(), { signal } = controller;
  const expire = () => controller.abort(new Error('browser: timed out after ' + timeoutMs + ' ms'));
  let timer = setTimeout(expire, timeoutMs);
  const interrupt = () => controller.abort(new Error('browser: interrupted'));
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  let server, profile, child, exited, client, result, failure, browserPid, started, graphics;
  let browserLog = '', handedOff = 0;
  const connections = keepConnections();
  const context = { signal, errors: [], phase: 'startup', version: null };
  // With `options.phaseDeadline` the deadline starts again at each phase, so a
  // run of many quick phases is never cut short by their sum, and a phase that
  // hangs still fails by its name.
  if (options.phaseDeadline) {
    let phase = context.phase;
    Object.defineProperty(context, 'phase', {
      enumerable: true,
      get: () => phase,
      set: (next) => { phase = next; clearTimeout(timer); if (!signal.aborted) timer = setTimeout(expire, timeoutMs); },
    });
  }
  try {
    server = await servePage(page, options.file);
    const tempRoot = await fs.realpath(os.tmpdir());
    profile = await fs.mkdtemp(path.join(tempRoot, 'art-browser-' + process.pid + '-'));
    removeLeft(options).catch(() => {}); // beside the command's own work
    try {
      child = (options.spawn ?? spawn)(edge, [
        '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
        '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', ...(options.headed ? [] : ['--headless=new']), ...browserArgs(options), 'about:blank',
      ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) { throw new Error('browser: Edge launch failed: ' + error.message); }
    child.stderr.on('data', (chunk) => { browserLog = (browserLog + chunk).slice(-3000); });
    exited = new Promise((resolve) => {
      child.once('error', (error) => { controller.abort(new Error('browser: Edge launch failed: ' + error.message)); resolve(); });
      child.once('exit', (code, killed) => {
        if (code === 0 && !killed) { handedOff = performance.now(); resolve(); return; }
        controller.abort(new Error('browser: Edge exited before completion (' + (killed || code) + ')'));
        resolve();
      });
    });
    let endpoint, version;
    while (!version) {
      signal.throwIfAborted();
      try {
        const parsed = await readDevtoolsPort(profile);
        endpoint = 'http://127.0.0.1:' + parsed.port;
        const response = await fetch(endpoint + '/json/version', { signal });
        if (response.ok) { version = await response.json(); started = parsed; }
      } catch { signal.throwIfAborted(); }
      if (!version && handedOff && performance.now() - handedOff > (options.handoffMs ?? HANDOFF_MS)) {
        throw new Error('browser: Edge exited before completion (0)');
      }
      if (!version) await delay(50, undefined, { signal });
    }
    context.version = version;
    // The browser's own process id: after a relaunch it is not the child's, and
    // only it, stopped with its tree, frees the profile when a busy renderer
    // keeps Browser.close from ending it. The port is the unique profile's, so
    // the process is ours; cleanup asks again before it kills by this id.
    const processes = async (limit = signal) => {
      if (!version.webSocketDebuggerUrl) return {};
      try { return await processesOf(version.webSocketDebuggerUrl, limit, options.WebSocket); } catch { signal.throwIfAborted(); return {}; }
    };
    browserPid = (await processes(AbortSignal.any([signal, AbortSignal.timeout(3000)]))).browser;
    let target;
    while (!target) {
      const response = await fetch(endpoint + '/json/list', { signal });
      if (!response.ok) throw new Error('browser: target discovery returned HTTP ' + response.status);
      target = (await response.json()).find((item) => item.type === 'page' && item.url === 'about:blank');
      if (!target) await delay(50, undefined, { signal });
    }
    context.phase = 'CDP connection';
    client = await connectCDP(target.webSocketDebuggerUrl, signal, options.WebSocket);
    client.command = options.command ?? null;
    client.page = page;
    // Before navigation, so no event the page sends as it loads is missed.
    options.listen?.(client, context);
    client.onEvent((event) => {
      if (event.method === 'Runtime.exceptionThrown') {
        context.errors.push(exceptionText(event.params.exceptionDetails, page));
      } else if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
        context.errors.push('console.error: ' + event.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(' '));
      }
    });
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    // A forced condition (`options.force`, a FORCED key) is in place before the
    // page's first script runs, since the page asks its encoders as it loads.
    if (options.force) await client.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + FORCED[options.force].install + ')();' });
    await confirmRaster(client, options, context);
    const last = options.once || options.lost, lose = (what) => controller.abort(lostGraphics(what));
    if (version.webSocketDebuggerUrl && !(last && options.recovers)) {
      // The page draws first: a browser can list no graphics process before it
      // needs one, and without a graphics card can end a few as it starts. It
      // answers once it has settled on one.
      context.phase = 'first drawing';
      const memory = await firstDrawing(client, last ? undefined : lose);
      if (!(last && memory)) graphics = watchGraphics(await processes(AbortSignal.any([signal, AbortSignal.timeout(FIRST_DRAWING_MS)])), lose, child.pid, options.platform);
    }
    context.phase = 'page navigation';
    const navigation = await client.send('Page.navigate', { url: server.url });
    if (navigation.errorText) throw new Error('browser: navigation failed: ' + navigation.errorText);
    const drawn = await work(client, context);
    if (graphics?.ended()) throw lostGraphics();
    result = drawn;
  } catch (error) {
    const lost = signal.aborted ? signal.reason.lostGraphics : error.lostGraphics || (graphics?.alone() && LOST);
    failure = lost ? Object.assign(new Error((options.command ?? 'browser') + ': ' + (options.lost ? 'a second' : 'the') + ' browser ' + lost + '; nothing it drew was kept; '
      + 'run it again, outside any command sandbox, or set ART_BROWSER_ARGS=' + RASTER.software[0] + ' to draw in memory'), { lostGraphics: lost })
      : new Error(signal.aborted ? signal.reason.message + ' during ' + context.phase
        : error.pageRefusal ? error.message : error.message + ' during ' + context.phase);
    if (error.errorAt) failure.errorAt = error.errorAt;
    if (error.poolFailed) {
      if (error.report) failure.report = error.report;
      failure.poolFailed = true;
    }
    if (/CDP connection closed|Edge exited/.test(failure.message) && browserLog) {
      failure.message += '\nEdge diagnostics:\n' + browserLog.trim();
    }
    const tool = options.command ?? 'browser';
    if (ROOT_REFUSED.test(browserLog)) {
      failure.message += '\n' + tool + ': the browser refuses to run as root with its own sandbox; if this container is the sandbox, '
        + (tool === 'browser' ? 'pass --browser-arg --no-sandbox or ' : '') + 'set ART_BROWSER_ARGS=--no-sandbox (A·R·T never adds it)';
    } else if (sandboxStopped(failure.message, context.phase)) failure.message += '\n' + tool + SANDBOX_HINT;
  } finally {
    clearTimeout(timer);
    graphics?.stop();
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    const cleanupErrors = [];
    const drop = !options.mustCleanUp && (options.platform ?? process.platform) === 'win32';
    if (drop) {
      client?.close();
      const own = () => (child && child.exitCode === null && child.signalCode === null ? child.pid : undefined);
      if (profile) {
        try { await dropBrowser(profile, own() || handedOff ? own : null, { WebSocket: options.WebSocket, found: started }); } catch (error) { cleanupErrors.push(error.message); }
      }
    } else if (client) {
      // Browser.close may close the socket before its reply reaches the client.
      try { await untilAbort(client.send('Browser.close'), AbortSignal.timeout(1500)); } catch { /* force-close below */ }
      client.close();
    } else if (handedOff && profile) {
      // No connection was made, and the started process is no longer ours to kill.
      try { await closeOwned(profile, options.WebSocket, started, options.closeMs); } catch { /* it never opened its port */ }
    }
    if (!drop) { try { await stopBrowser(child, exited); } catch (error) { cleanupErrors.push(error.message); } }
    const browserUrl = !drop && context.version?.webSocketDebuggerUrl;
    if (browserUrl && browserPid !== child?.pid) {
      // Kill by an id only while the browser's own endpoint still reports it:
      // once that browser is gone, an id learned earlier may name another
      // process. When no id was learned (the deadline fired first, or the
      // lookup failed or passed its own 3 s bound), the endpoint's answer,
      // asked now with a fresh bound, is the only id.
      let current;
      try { current = (await processesOf(browserUrl, AbortSignal.timeout(3000), options.WebSocket)).browser; } catch { /* it has closed its endpoint */ }
      if (current && current === (browserPid ?? current) && current !== child?.pid) {
        try { await stopRelaunched(current); } catch (error) { cleanupErrors.push(error.message); }
      }
    }
    if (server) { try { await server.close(); } catch (error) { cleanupErrors.push(error.message); } }
    if (profile && !drop) {
      try { await removeProfile(profile); } catch (error) { cleanupErrors.push('profile ' + profile + ': ' + error.message); }
    }
    // Nothing the browser's processes still hold, or have yet to report, keeps this process from ending.
    connections.cut(started?.port);
    child?.stderr.destroy();
    child?.unref();
    if (cleanupErrors.length && !options.mustCleanUp) console.error((options.command ?? 'browser') + ': ' + cleanupErrors.join('; '));
    else if (cleanupErrors.length) {
      const prev = failure;
      failure = new Error((prev ? prev.message + '\n' : '') + 'browser: cleanup failed: ' + cleanupErrors.join('; '));
      // Work that finished keeps its result; a pool failure keeps its report and tag too.
      if (result) failure.report = result;
      else if (prev && prev.poolFailed) {
        if (prev.report) failure.report = prev.report;
        failure.poolFailed = true;
      }
    }
  }
  if (failure) throw failure;
  return result;
}

/**
 * Throws when the page has reported errors in `context.errors`: as the first
 * that is a refusal of `client.command` (pageRefusal), such as a PieceError,
 * or else as "browser: page errors:" with them all.
 */
function pageErrors(client, context) {
  const refusal = context.errors.map((error) => pageRefusal(error, client.command)).find(Boolean);
  const at = context.errors.map(errorAt).find(Boolean);
  if (refusal) throw Object.assign(new Error(refusal), { pageRefusal: true }, at && { errorAt: at });
  if (context.errors.length) throw Object.assign(new Error('browser: page errors:\n' + context.errors.join('\n')), at && { errorAt: at });
}

/** Wait until `expression` holds in the page, failing at once on a page error (pageErrors). */
async function waitFor(client, context, expression, ms = Infinity) {
  const until = Date.now() + ms;
  for (;;) {
    if (Date.now() > until) throw new Error(client.command + ': waited ' + ms + ' ms for ' + expression);
    pageErrors(client, context);
    try {
      if (await evaluate(client, expression)) return;
    } catch (error) {
      if (!/Cannot find context|Execution context was destroyed/.test(error.message)) throw error;
    }
    await delay(50, undefined, { signal: context.signal });
  }
}

// Writes a tool's full JSON report under `dir` and returns its absolute path.
async function saveReport(name, report, dir = OUT) {
  const file = path.resolve(dir, name + '.json');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, JSON.stringify(report, null, 2) + '\n');
  return file;
}

// Only the page given this one-use capability over CDP can upload a film.
// A typed array without a Content-Type is a simple POST, even across ports.
async function receiveBinary(client, length) {
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError('film: invalid byte count');
  const token = '/' + require('node:crypto').randomBytes(32).toString('hex');
  const bytes = Buffer.allocUnsafe(length);
  let claimed = false, received = false;
  const server = http.createServer((req, res) => {
    if (req.url !== token || req.method !== 'POST' || claimed) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.headers['content-length'] !== String(length)) {
      res.writeHead(400).end();
      return;
    }
    claimed = true;
    let written = 0;
    req.on('data', chunk => { written += chunk.copy(bytes, written); });
    req.on('error', () => res.destroy());
    req.on('end', () => {
      received = req.complete && written === length;
      res.writeHead(received ? 204 : 400).end();
    });
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = 'http://127.0.0.1:' + server.address().port + token;
    const ok = await evaluate(client, 'fetch(' + JSON.stringify(url)
      + ', {method:"POST", body:globalThis.__artFilmBytes, credentials:"omit", redirect:"error"}).then(r => r.ok)');
    if (!ok || !received) throw new Error('film: incomplete binary transfer');
    return bytes;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

module.exports = {
  receiveBinary,
  FORCED, TIMEOUT_MS, RASTER, rasterArg, withRaster, SAME_RASTER, confirmRaster, timeoutArg,
  browserCandidates, findEdge, browserArgs, connectCDP, exceptionText, pageRefusal, evaluate,
  PIECE_CHARS, evaluateInPieces, servePage, stopBrowser, stopRelaunched, removeProfile, removeLeft, dropBrowser, keepConnections,
  processesOf, watchGraphics, lostGraphics, firstDrawing, sayAgain, withEdge, pageErrors, waitFor, saveReport,
};
