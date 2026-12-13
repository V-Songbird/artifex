#!/usr/bin/env node
'use strict';

// One headless Edge kept running between calls, so a run of npm run still
// calls skips Edge's launch and close, and reuses the loaded page while its
// HTML is the same. Opt-in: nothing changes until `npm run edge -- start`.
//
//   npm run edge -- start     launch it for this checkout
//   npm run edge -- start --idle-ms 60000   stop it after a minute without a call
//   npm run edge -- status    say whether it runs
//   npm run edge -- stop      close it and remove its profile
//
// A warm Edge stops itself after --idle-ms (default 10 minutes) without a call,
// so a session that ends without stop leaves no browser running.
//
// Each call draws on a fresh CDP connection with its own page errors. A call
// that could change the page for later ones (a forced condition, a session,
// listeners, a file to serve, a headed or chosen browser), a busy tab, or a
// warm Edge that is gone, runs on a cold Edge through withEdge instead.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const B = require('./check-browser.js');

const USAGE = 'usage: node tools/warm-edge.js start [--idle-ms N] | status | stop';
const ROOT = path.resolve(__dirname, '..');
// One warm Edge per checkout, found by this file in the temporary directory.
const STATE = path.join(os.tmpdir(), 'artifex-warm-edge-' + crypto.createHash('sha256').update(ROOT.toLowerCase()).digest('hex').slice(0, 12) + '.json');
const LOCK = 'artifex-tab.lock';
// Touched as each call takes and leaves the tab: the idle watcher reads its time.
const USED = 'artifex-last-use';
const IDLE_MS = 600000;

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** The warm Edge's state when it still runs, else null. */
function warmState(file = STATE) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  return state && running(state.pid) ? state : null;
}

/** Take the tab's lock for this process; null when another live process holds it. */
function takeLock(profile) {
  const lock = path.join(profile, LOCK);
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      touch(profile);
      return () => { touch(profile); fs.rmSync(lock, { force: true }); };
    } catch (error) {
      if (error.code !== 'EEXIST') return null;
      let holder = 0, ageMs = 0;
      try {
        holder = Number(fs.readFileSync(lock, 'utf8'));
        ageMs = Date.now() - fs.statSync(lock).mtimeMs;
      } catch { /* released meanwhile */ }
      if (holder ? running(holder) : ageMs < 5000) return null;
      fs.rmSync(lock, { force: true });
    }
  }
  return null;
}

/** Mark `profile`'s warm Edge as used now. */
function touch(profile) {
  try { fs.writeFileSync(path.join(profile, USED), ''); } catch { /* profile removed meanwhile */ }
}

/** How long, in ms at `now`, `state`'s warm Edge has had no call: 0 while a live process holds its tab. */
function idleFor(state, now = Date.now()) {
  let holder = 0;
  try { holder = Number(fs.readFileSync(path.join(state.profile, LOCK), 'utf8')); } catch { /* no call holds it */ }
  if (holder && running(holder)) return 0;
  try { return Math.max(0, now - fs.statSync(path.join(state.profile, USED)).mtimeMs); } catch { return 0; }
}

/**
 * Close the warm Edge `file` names once it has had no call for `idleMs`, then
 * resolve. Resolves without closing it when it stops or another Edge replaces
 * it. Holds the tab while it closes, so no call starts in a closing browser.
 */
async function watchIdle(idleMs, { file = STATE, now = Date.now, wait = delay, close = closeEdge } = {}) {
  const pid = warmState(file)?.pid;
  for (;;) {
    const state = warmState(file);
    if (!state || state.pid !== pid) return 'gone';
    const idle = idleFor(state, now());
    if (idle >= idleMs && takeLock(state.profile)) {
      await close(state);
      fs.rmSync(file, { force: true });
      return 'stopped';
    }
    await wait(Math.min(Math.max(idleMs - idle, 1000), 60000));
  }
}

/**
 * withEdge's `(page, options, work)`, on the warm Edge when it runs and the call
 * leaves the page as it found it; otherwise `cold`, withEdge itself. The tab is
 * navigated only when it does not already hold exactly `page`.
 */
async function warmEdge(page, options, work, { cold = B.withEdge, state = warmState() } = {}) {
  // Listeners hear the page from its start, so their call loads it again, as a fresh one does.
  const fresh = options.fresh || options.listen;
  // A file served at /file goes with its page: only a fresh call, which never leaves its page for the next, takes one.
  const unsafe = options.force || options.headed || options.phaseDeadline || (options.file && !fresh) || options.spawn || options.edge || options.browserArgs?.length;
  const release = !unsafe && state && takeLock(state.profile);
  if (!release) return cold(page, options, work);
  const signal = AbortSignal.timeout(options.timeoutMs ?? B.TIMEOUT_MS);
  const context = { signal, errors: [], phase: 'CDP connection', version: state.version };
  let client, server, ready = false;
  try {
    try {
      const targets = await (await fetch('http://127.0.0.1:' + state.port + '/json/list', { signal })).json();
      const target = targets.find((item) => item.type === 'page');
      client = await B.connectCDP(target.webSocketDebuggerUrl, signal);
      client.command = options.command ?? null;
      client.page = page;
      client.onEvent((event) => {
        if (event.method === 'Runtime.exceptionThrown') {
          context.errors.push(B.exceptionText(event.params.exceptionDetails, page));
        } else if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
          context.errors.push('console.error: ' + event.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(' '));
        }
      });
      await client.send('Runtime.enable');
      // Runtime.enable repeats messages from earlier calls; this call's start now.
      context.errors.length = 0;
      const key = crypto.createHash('sha256').update(page).digest('hex');
      if (fresh || await B.evaluate(client, 'globalThis.__artifexWarmKey || null') !== key) {
        options.listen?.(client, context);
        context.phase = 'page navigation';
        server = await B.servePage(page, options.file);
        const navigation = await client.send('Page.navigate', { url: server.url });
        if (navigation.errorText) throw new Error('browser: navigation failed: ' + navigation.errorText);
        // A fresh call's work, a film or a sheet, changes the page: it is never reused.
        if (!fresh) {
          await B.waitFor(client, context, 'document.readyState === "complete"');
          await B.evaluate(client, 'globalThis.__artifexWarmKey = ' + JSON.stringify(key));
        }
      }
      ready = true;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    // A warm Edge that cannot take the call leaves it to a cold one.
    if (!ready) { client?.close(); client = null; return await cold(page, options, work); }
    return await work(client, context);
  } catch (error) {
    // A call that failed may have left the page changed: the next one loads it again.
    await B.evaluate(client, 'delete globalThis.__artifexWarmKey').catch(() => {});
    throw Object.assign(new Error(signal.aborted ? 'browser: timed out after ' + (options.timeoutMs ?? B.TIMEOUT_MS) + ' ms during ' + context.phase
      : error.pageRefusal ? error.message : error.message + ' during ' + context.phase), !signal.aborted && error.errorAt && { errorAt: error.errorAt });
  } finally {
    // A sheet sets the viewport; the next call starts from the tab's own.
    if (client && fresh) {
      await client.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await client.send('Emulation.setScrollbarsHidden', { hidden: false }).catch(() => {});
    }
    client?.close();
    if (server) await server.close().catch(() => {});
    release();
  }
}

/**
 * Launch headless Edge on a profile of its own with its debugging port open:
 * resolves to the state warmEdge takes, { pid, port, profile, version }.
 * `edge` and `browserArgs` choose the browser as withEdge's options do.
 */
async function launchEdge({ edge, browserArgs } = {}) {
  const found = await B.findEdge(edge);
  const profile = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'artifex-browser-warm-'));
  const child = spawn(found, ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--headless=new', ...B.browserArgs({ browserArgs }), 'about:blank'],
  { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  let port, version;
  for (const until = performance.now() + 15000; !version; await delay(50)) {
    if (performance.now() > until) { await stop(profile); throw new Error('edge: Edge did not open its debugging port within 15 s'); }
    try {
      port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
      const response = await fetch('http://127.0.0.1:' + port + '/json/version');
      if (response.ok) version = await response.json();
    } catch { /* not written yet */ }
  }
  const browser = await B.connectCDP(version.webSocketDebuggerUrl, AbortSignal.timeout(3000));
  let pid;
  try { pid = (await browser.send('SystemInfo.getProcessInfo')).processInfo.find((item) => item.type === 'browser').id; } finally { browser.close(); }
  return { pid, port, profile, version };
}

async function start(idleMs = IDLE_MS) {
  const old = warmState();
  if (old) return 'edge: already running for this checkout, process ' + old.pid;
  await stopOld();
  const state = { ...await launchEdge(), idleMs };
  touch(state.profile);
  const tmp = STATE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STATE);
  // The watcher outlives this command, as the browser does, and stops it when idle.
  spawn(process.execPath, [__filename, 'watch', String(idleMs)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return 'edge: running, process ' + state.pid + '; npm run still reuses it until npm run edge -- stop, or ' + idleMs + ' ms without a call';
}

/** Close a state file's Edge, if it runs, and remove its profile and the file. */
async function stopOld() {
  let state;
  try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return false; }
  await closeEdge(state);
  fs.rmSync(STATE, { force: true });
  return true;
}

/** Whether a live browser process at `state.pid` still holds `state.profile` (SingletonLock on POSIX, locked lockfile + browser image on Windows). */
function ownsProfile(state) {
  if (!state || !state.profile || !fs.existsSync(state.profile)) return false;
  if (process.platform !== 'win32') {
    try { return fs.readlinkSync(path.join(state.profile, 'SingletonLock')).endsWith('-' + state.pid); } catch { return false; }
  }
  const lockfile = path.join(state.profile, 'lockfile');
  if (!fs.existsSync(lockfile)) return false;
  let locked = false;
  try {
    const fd = fs.openSync(lockfile, 'r+');
    fs.closeSync(fd);
  } catch (error) {
    locked = error.code === 'EBUSY' || error.code === 'EPERM';
  }
  if (!locked) return false;
  try {
    const out = execFileSync('tasklist', ['/FI', 'PID eq ' + state.pid, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 2000 });
    return /^"(?:msedge|chrome|chromium)(?:\.exe)?"/i.test(out.trim());
  } catch { return false; }
}

/** Close launchEdge's browser, if it runs, and remove its profile once no browser holds it. */
async function closeEdge(state, { cdp = B.connectCDP, kill = B.stopRelaunched, remove = B.removeProfile, owns = ownsProfile, alive = running, waitMs = 10000 } = {}) {
  let profileBusy = false;
  if (state && alive(state.pid)) {
    let confirmed = false, mismatch = false;
    try {
      const browser = await cdp(state.version.webSocketDebuggerUrl, AbortSignal.timeout(3000));
      try {
        const info = await browser.send('SystemInfo.getProcessInfo');
        const browserProc = info && Array.isArray(info.processInfo) ? info.processInfo.find((item) => item.type === 'browser') : null;
        if (browserProc) {
          confirmed = browserProc.id === state.pid;
          mismatch = !confirmed;
        }
      } catch { /* endpoint closing */ }
      if (confirmed) await Promise.race([browser.send('Browser.close').catch(() => {}), delay(1500)]);
      browser.close();
    } catch { /* endpoint unreachable or hung */ }
    if (!confirmed && !mismatch && owns(state)) confirmed = true;
    if (confirmed) {
      for (const until = performance.now() + waitMs; alive(state.pid) && performance.now() < until;) await delay(50);
      if (alive(state.pid)) await kill(state.pid);
      profileBusy = alive(state.pid);
    } else {
      profileBusy = Boolean(owns(state));
    }
  }
  if (profileBusy) throw new Error('edge: process ' + state.pid + ' is still running and holds ' + state.profile + '; leaving profile intact');
  if (state && state.profile) await remove(state.profile);
}

async function stop(profile) {
  if (profile) { await B.removeProfile(profile).catch(() => {}); return ''; }
  return await stopOld() ? 'edge: stopped, profile removed' : 'edge: not running';
}

/** `--idle-ms`'s value: a whole number of milliseconds, at least a second. */
function idleArg(text) {
  if (!/^\d+$/.test(text ?? '') || Number(text) < 1000 || Number(text) > 2147483647) {
    throw new Error('edge: --idle-ms takes a whole number of milliseconds from 1000 to 2147483647 (default ' + IDLE_MS + '), got ' + (text ?? 'nothing') + '\n' + USAGE);
  }
  return Number(text);
}

async function main(args = process.argv.slice(2)) {
  const verbs = {
    start: () => start(args.length > 1 ? idleArg(args[2]) : IDLE_MS),
    stop: () => stop(),
    status: async () => { const s = warmState(); return s ? 'edge: running, process ' + s.pid + (s.idleMs ? '; stops after ' + s.idleMs + ' ms without a call' : '') : 'edge: not running'; },
    // Started by start, detached: not a command to type.
    watch: () => watchIdle(idleArg(args[1])),
  };
  if (args.includes('--help')) return console.log(USAGE);
  const shape = args[0] === 'start' ? args.length === 1 || (args.length === 3 && args[1] === '--idle-ms') : args.length === (args[0] === 'watch' ? 2 : 1);
  if (!shape || !Object.hasOwn(verbs, args[0])) throw new Error('edge: ' + (args.length ? 'unknown command ' + args.join(' ') : 'name a command') + '\n' + USAGE);
  const said = await verbs[args[0]]();
  if (args[0] !== 'watch') console.log(said);
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });

/** warmEdge for a call whose work changes the page, such as a film: it always loads the page. */
const freshEdge = (page, options, work) => warmEdge(page, { ...options, fresh: true }, work);

module.exports = { warmEdge, freshEdge, warmState, launchEdge, closeEdge, idleFor, watchIdle, main, IDLE_MS };
