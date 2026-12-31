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
// warm Edge that is gone or was started with other settings of the
// environment, runs on a cold Edge through withEdge instead; one
// whose warm Edge loses its graphics process meanwhile runs again there. A warm
// Edge that lost it, then or between two calls, is closed.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const B = require('./lib/edge-cdp.js');
const { success, cli, optionArgs } = require('./record.js');
const { tryLock, alone } = require('./lib/lock.js');

const USAGE = 'usage: artifex edge start [--idle-ms N] [--json] | status [--json] | stop [--json]';
const ROOT = path.resolve(__dirname, '..');
// One warm Edge per checkout, found by this file in the temporary directory.
const STATE = path.join(os.tmpdir(), 'artifex-warm-edge-' + crypto.createHash('sha256').update(ROOT.toLowerCase()).digest('hex').slice(0, 12) + '.json');
const LOCK = 'artifex-tab.lock';
// Touched as each call takes and leaves the tab: the idle watcher reads its time.
const USED = 'artifex-last-use';
// The id of the graphics process that its first call drew on, 0 while it lists none.
const DREW = 'artifex-graphics';
// Marks what Windows still holds of a warm Edge that a call closed, until start or stop removes it.
const CLOSED = 'artifex-closed';
// Held beside a state file while a command or the idle watcher starts or closes the browser it names.
const changing = (file) => file + '.lock';
const IDLE_MS = 600000;
// What the environment says of the browser to start, as findEdge and browserArgs read it.
const choices = () => ['EDGE_PATH', 'CHROME_PATH', 'PUPPETEER_EXECUTABLE_PATH', 'ARTIFEX_BROWSER_ARGS'].map((name) => process.env[name] ?? '').join('\n');

const running = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Whether a call closed the browser of `profile`. Its process id cannot tell: another program may have it by now. */
const isClosed = (profile) => !fs.existsSync(profile) || fs.existsSync(path.join(profile, CLOSED));

/** The warm Edge's state when it still runs, else null. */
function warmState(file = STATE) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  return state && running(state.pid) && !isClosed(state.profile) ? state : null;
}

/** Take the tab's lock for this process; null when another live process holds it, a call closed the browser, or `still` says no once it is held. */
function takeLock(profile, still = () => true) {
  if (isClosed(profile)) return null;
  const lock = path.join(profile, LOCK);
  // The first try may only clear what a stopped call left.
  for (let i = 0; i < 2; i++) {
    let free;
    try {
      free = tryLock(lock);
      if (!free) clearNameless(lock);
    } catch { return null; /* profile removed meanwhile */ }
    if (!free) continue;
    if (!still()) { free(); return null; }
    touch(profile);
    return () => { touch(profile); free(); };
  }
  return null;
}

/** Whether `lock` names no process and is at least 5 s old: whoever made it stopped before it wrote its id. */
function nameless(lock) {
  try { return !Number(fs.readFileSync(lock, 'utf8')) && Date.now() - fs.statSync(lock).mtimeMs >= 5000; } catch { return false; }
}

/** Remove a nameless lock, which tryLock leaves alone, as it removes an ended process's: under a lock of its own, after another look. */
function clearNameless(lock) {
  const release = nameless(lock) && tryLock(lock + '.clear');
  if (!release) return;
  try { if (nameless(lock)) fs.rmSync(lock, { force: true }); } finally { release(); }
}

/** Mark `profile`'s warm Edge as used now. */
function touch(profile) {
  try { fs.writeFileSync(path.join(profile, USED), ''); } catch { /* profile removed meanwhile */ }
}

/** How long ago, in ms at `now`, a call last took or left the tab of `profile`. */
function sinceUse(profile, now) {
  try { return Math.max(0, now - fs.statSync(path.join(profile, USED)).mtimeMs); } catch { return 0; }
}

/** How long, in ms at `now`, `state`'s warm Edge has had no call: 0 while a live process holds its tab. */
function idleFor(state, now = Date.now()) {
  let holder = 0;
  try { holder = Number(fs.readFileSync(path.join(state.profile, LOCK), 'utf8')); } catch { /* no call holds it */ }
  if (holder && running(holder)) return 0;
  return sinceUse(state.profile, now);
}

/**
 * Close the warm Edge `file` names once it has had no call for `idleMs`, then
 * resolve. Resolves without closing it when it stops or another Edge replaces
 * it. Holds the tab while it closes, so no call starts in a closing browser,
 * and closes none while a start or a stop is under way.
 */
async function watchIdle(idleMs, { file = STATE, now = Date.now, wait = delay, close = closeEdge } = {}) {
  const pid = warmState(file)?.pid;
  for (;;) {
    const state = warmState(file);
    if (!state || state.pid !== pid) return 'gone';
    const idle = idleFor(state, now());
    if (idle >= idleMs) {
      const free = tryLock(changing(file));
      try {
        // A stop, a start or a call may have ended just before the locks were taken.
        const release = free && warmState(file)?.pid === pid && takeLock(state.profile, () => sinceUse(state.profile, now()) >= idleMs);
        if (release) {
          try {
            await close(state);
            fs.rmSync(file, { force: true });
          } finally {
            release();
          }
          return 'stopped';
        }
      } finally { free?.(); }
    }
    await wait(Math.min(Math.max(idleMs - idle, 1000), 60000));
  }
}

/**
 * withEdge's `(page, options, work)`, on the warm Edge when it runs and the call
 * leaves the page as it found it; otherwise `cold`, withEdge itself. The tab is
 * navigated only when it does not already hold exactly `page`.
 *
 * A warm Edge that lost its graphics process is closed, and the call goes to a cold
 * one. Edge gives up the graphics card for good after a few losses and then draws a
 * little differently, so replay would call intact files changed. A loss between two
 * calls shows only in the process's id. One that does not draw its first small
 * canvas in time is closed too.
 */
async function warmEdge(page, options, work, { cold = B.withEdge, state = warmState(), close = closeEdge } = {}) {
  // Listeners hear the page from its start, so their call loads it again, as a fresh one does.
  const fresh = options.fresh || options.listen;
  // A file served at /file goes with its page: only a fresh call, which never leaves its page for the next, takes one.
  const unsafe = options.once || options.force || options.headed || options.phaseDeadline || (options.file && !fresh) || options.spawn || options.edge || options.browserArgs?.length;
  const release = !unsafe && state && (state.choices ?? choices()) === choices() && takeLock(state.profile);
  if (!release) return cold(page, options, work);
  const controller = new AbortController(), signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeoutMs ?? B.TIMEOUT_MS)]);
  const context = { signal, errors: [], phase: 'CDP connection', version: state.version }, connections = B.keepConnections();
  let client, server, graphics, result, ready = false, replaced = false, next = null;
  try {
    try {
      const response = await fetch('http://127.0.0.1:' + state.port + '/json/list', { signal });
      if (!response.ok) throw new Error('browser: warm Edge target list failed with HTTP ' + response.status);
      const targets = await response.json();
      const target = Array.isArray(targets) ? targets.find((item) => item && item.type === 'page' && item.webSocketDebuggerUrl) : null;
      if (!target) throw new Error('browser: warm Edge has no page target');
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
      const url = state.version?.webSocketDebuggerUrl, mark = path.join(state.profile, DREW);
      let drew;
      try { drew = Number(fs.readFileSync(mark, 'utf8')); } catch { /* the first call */ }
      // The first call draws a little first: see withEdge.
      if (drew === undefined) await B.firstDrawing(client, (what) => controller.abort(B.lostGraphics(what)));
      const ids = url ? await B.processesOf(url, signal) : {};
      if (!drew) fs.writeFileSync(mark, String(ids.graphics ?? 0));
      graphics = B.watchGraphics(ids, () => controller.abort(B.lostGraphics()), state.pid);
      replaced = drew > 0 && ids.graphics !== drew;
      if (replaced || graphics.ended()) throw B.lostGraphics();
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
      if (signal.aborted && !signal.reason.lostGraphics) throw error;
      if (signal.aborted && !graphics) B.sayAgain(options.command, signal.reason.lostGraphics);
    }
    // A warm Edge that cannot take the call leaves it to a cold one.
    if (!ready) next = options;
    else {
      result = await work(client, context);
      if (graphics.ended()) throw B.lostGraphics();
    }
  } catch (error) {
    if (!(signal.aborted ? signal.reason.lostGraphics : error.lostGraphics || graphics?.alone())) {
      // A call that failed may have left the page changed: the next one loads it again.
      await B.evaluate(client, 'delete globalThis.__artifexWarmKey').catch(() => {});
      throw Object.assign(new Error(signal.aborted ? 'browser: timed out after ' + (options.timeoutMs ?? B.TIMEOUT_MS) + ' ms during ' + context.phase
        : error.pageRefusal ? error.message : error.message + ' during ' + context.phase), !signal.aborted && error.errorAt && { errorAt: error.errorAt });
    }
    B.sayAgain(options.command);
    next = { ...options, lost: true };
  } finally {
    graphics?.stop();
    // A sheet sets the viewport; the next call starts from the tab's own.
    if (client && fresh) {
      await client.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await client.send('Emulation.setScrollbarsHidden', { hidden: false }).catch(() => {});
    }
    client?.close();
    if (server) await server.close().catch(() => {});
    const lost = replaced || graphics?.ended() || Boolean(signal.aborted && signal.reason.lostGraphics);
    if (lost) {
      try {
        await close(state, { soon: true });
        try { fs.writeFileSync(path.join(state.profile, CLOSED), ''); } catch { /* its profile is gone too */ }
      } catch (error) { console.error((options.command ?? 'edge') + ': ' + error.message.replace(/^edge: /, '')); }
    }
    connections.cut(lost ? state.port : undefined);
    release();
  }
  return next ? cold(page, next, work) : result;
}

/**
 * Launch headless Edge on a profile of its own with its debugging port open:
 * resolves to the state warmEdge takes, { pid, port, profile, version, choices }.
 * `edge` and `browserArgs` choose the browser as withEdge's options do. `owner`
 * is the id of the process the browser ends with, a script's: it names the
 * profile as withEdge names one, so removeLeft may remove what is left of it.
 * The browser runs in the folder `cwd`, the caller's when not given.
 */
async function launchEdge({
  edge,
  browserArgs,
  cwd,
  owner = 'warm',
  timeoutMs = 15000,
  findEdge = B.findEdge,
  spawnEdge = spawn,
  connectCDP = B.connectCDP,
  platform = process.platform,
  drop = B.dropBrowser,
  removeProfile = B.removeProfile,
  wait = delay,
} = {}) {
  const found = await findEdge(edge), within = ' within ' + (timeoutMs === 15000 ? '15 s' : timeoutMs + ' ms');
  const failed = (error) => Object.assign(new Error('edge: Edge launch failed: ' + error.message), { code: error.code });
  const profile = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'artifex-browser-' + owner + '-'));
  let child, port, version, pid;
  let spawnError = null;
  try {
    try {
      child = spawnEdge(found, ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile,
        '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--headless=new', ...B.browserArgs({ browserArgs }), 'about:blank'],
      { cwd, detached: true, stdio: 'ignore', windowsHide: true });
    } catch (error) { throw failed(error); }
    child.once('error', (error) => { spawnError = failed(error); });
    child.unref?.();
    for (const until = performance.now() + timeoutMs; !version; await wait(50)) {
      if (spawnError) throw spawnError;
      if (child.exitCode || child.signalCode) throw new Error('edge: Edge exited before it opened its debugging port (' + (child.signalCode || child.exitCode) + ')');
      const left = until - performance.now();
      if (left <= 0) throw new Error('edge: Edge did not open its debugging port' + within);
      try {
        port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
        const response = await fetch('http://127.0.0.1:' + port + '/json/version', { signal: AbortSignal.timeout(Math.ceil(left)) });
        if (response.ok) version = await response.json();
      } catch { /* not written yet, or no answer */ }
    }
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const browser = await connectCDP(version.webSocketDebuggerUrl, signal);
      try {
        const info = await browser.send('SystemInfo.getProcessInfo');
        const proc = info && Array.isArray(info.processInfo) ? info.processInfo.find((item) => item.type === 'browser') : null;
        if (!proc) throw new Error('edge: browser did not report its process id');
        pid = proc.id;
      } finally { browser.close(); }
    } catch (error) { throw signal.aborted ? new Error('edge: Edge did not give its process id' + within) : error; }
    return { pid, port, profile, version, choices: choices() };
  } catch (error) {
    const limitMs = 10000, runs = () => child.exitCode == null && child.signalCode == null;
    try {
      if (platform === 'win32') {
        // Edge can relaunch itself. The process started here has then ended with 0, and its id may be another program's by now.
        await drop(profile, child?.pid && (runs() || child.exitCode === 0) ? () => (runs() ? child.pid : undefined) : null, { limitMs });
      } else {
        // It leads a group of its own, with what it started, such as the browser behind a script.
        if (child?.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* none of it is left */ }
          for (const until = performance.now() + limitMs; runs() && performance.now() < until;) await delay(20);
          if (runs()) throw new Error('could not stop its browser, process ' + child.pid);
        }
        await removeProfile(profile, { limitMs });
      }
    } catch (left) { error.message += '; ' + left.message; }
    throw error;
  }
}

async function start(idleMs = IDLE_MS, file = STATE, { launch = launchEdge, run = spawn } = {}) {
  const old = warmState(file);
  if (old) {
    return {
      text: 'edge: already running for this checkout, process ' + old.pid,
      record: { running: true, alreadyRunning: true, pid: old.pid, port: Number(old.port) || old.port, profile: old.profile, idleMs: old.idleMs ?? null },
    };
  }
  await stopOld(file);
  // Windows lets no one rename or delete a folder that a program runs in, so neither runs in the caller's.
  const cwd = os.tmpdir(), state = { ...await launch({ cwd }), idleMs };
  touch(state.profile);
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
  // The watcher outlives this command, as the browser does, and stops it when idle.
  run(process.execPath, [__filename, 'watch', String(idleMs)], { cwd, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return {
    text: 'edge: running, process ' + state.pid + '; artifex still reuses it until artifex edge stop, or ' + idleMs + ' ms without a call',
    record: { running: true, alreadyRunning: false, pid: state.pid, port: Number(state.port) || state.port, profile: state.profile, idleMs: state.idleMs },
  };
}

/** Close a state file's Edge, if it runs, and remove its profile and the file. */
async function stopOld(file = STATE) {
  let state;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
  await closeEdge(state);
  fs.rmSync(file, { force: true });
  return true;
}

/** The command line of the process `pid`, outside Windows: '' when it has ended, null when it cannot be read. */
function commandLine(pid) {
  try {
    return process.platform === 'linux' ? fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8')
      : execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 });
  } catch { return running(pid) ? null : ''; }
}

/**
 * Whether the browser `pid` still holds `profile`. On Windows no other program
 * can open a held profile's lockfile. Elsewhere the process itself says which
 * profile it was started on. Only where that cannot be read is the lock asked
 * that names the browser's process, since a crash leaves it behind.
 */
function holdsProfile({ pid, profile }, { platform = process.platform, line = commandLine } = {}) {
  if (platform === 'win32') {
    try { fs.closeSync(fs.openSync(path.join(profile, 'lockfile'), 'r+')); return false; } catch (error) { return error.code === 'EBUSY' || error.code === 'EPERM'; }
  }
  const text = line(pid);
  if (text !== null) return text.includes('--user-data-dir=' + profile);
  try { return fs.readlinkSync(path.join(profile, 'SingletonLock')).endsWith('-' + pid); } catch { return false; }
}

/** Whether a live browser process at `state.pid` still holds `state.profile`: on Windows, by its image too. */
function ownsProfile(state) {
  if (!state || !state.profile || !holdsProfile(state)) return false;
  if (process.platform !== 'win32') return true;
  try {
    const out = execFileSync('tasklist', ['/FI', 'PID eq ' + state.pid, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 2000 });
    return /^"(?:msedge|chrome|chromium)(?:\.exe)?"/i.test(out.trim());
  } catch { return false; }
}

/**
 * Close launchEdge's browser, if it runs, and remove its profile once no
 * browser holds it. A script's own browser is closed `soon`: on Windows, which
 * can hold a closed browser for minutes, it is ended as a command's is, and
 * elsewhere it is given a second to close.
 */
async function closeEdge(state, { soon = false, platform = process.platform, drop = B.dropBrowser, cdp = B.connectCDP, kill = B.stopRelaunched, remove = B.removeProfile, owns = ownsProfile, alive = running, waitMs = soon ? 1000 : 10000 } = {}) {
  if (soon && platform === 'win32') return drop(state.profile, () => (owns(state) ? state.pid : undefined));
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

async function stop(file = STATE) {
  const stopped = await stopOld(file);
  return {
    text: stopped ? 'edge: stopped, profile removed' : 'edge: not running',
    record: { running: false, stopped },
  };
}

/** `--idle-ms`'s value: a whole number of milliseconds, at least a second. */
function idleArg(text) {
  if (!/^\d+$/.test(text ?? '') || Number(text) < 1000 || Number(text) > 2147483647) {
    throw new Error('edge: --idle-ms takes a whole number of milliseconds from 1000 to 2147483647 (default ' + IDLE_MS + '), got ' + (text === '' ? '""' : (text ?? 'nothing')) + '\n' + USAGE);
  }
  return Number(text);
}

async function main(args = process.argv.slice(2), { file = STATE, log = console.log, ...deps } = {}) {
  const options = optionArgs(args);
  if (options.includes('--help') || options.includes('-h')) {
    return log(options.includes('--json') ? success('edge', { usage: USAGE }) : USAGE);
  }
  if (!args.length) throw new Error('edge: name a command\n' + USAGE);
  const command = args[0];
  if (!['start', 'status', 'stop', 'watch'].includes(command)) {
    throw new Error('edge: unknown command ' + args.join(' ') + '\n' + USAGE);
  }
  let json = false, idleMs = IDLE_MS, sawIdle = false;
  if (command === 'watch') {
    if (args.length !== 2) throw new Error('edge: unknown command ' + args.join(' ') + '\n' + USAGE);
    idleMs = idleArg(args[1]);
  } else {
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--json') json = true;
      else if (command === 'start' && args[i] === '--idle-ms') {
        if (sawIdle) throw new Error('edge: give --idle-ms only once\n' + USAGE);
        sawIdle = true;
        idleMs = idleArg(args[++i]);
      } else {
        throw new Error('edge: unknown command ' + args.join(' ') + '\n' + USAGE);
      }
    }
  }
  const verbs = {
    // One at a time: of two starts, the second finds the first one's browser.
    start: () => alone(changing(file), 'edge', () => start(idleMs, file, deps)),
    stop: () => alone(changing(file), 'edge', () => stop(file)),
    status: async () => {
      const s = warmState(file);
      return s
        ? {
          text: 'edge: running, process ' + s.pid + (s.idleMs ? '; stops after ' + s.idleMs + ' ms without a call' : ''),
          record: { running: true, pid: s.pid, port: Number(s.port) || s.port, profile: s.profile, idleMs: s.idleMs ?? null },
        }
        : {
          text: 'edge: not running',
          record: { running: false, pid: null, port: null, profile: null, idleMs: null },
        };
    },
    // Started by start, detached: not a command to type.
    watch: () => watchIdle(idleMs, { file }),
  };
  const result = await verbs[command]();
  if (command !== 'watch') log(json ? success('edge', { command, ...result.record }) : result.text);
}

if (require.main === module) cli(main);

/** warmEdge for a call whose work changes the page, such as a film: it always loads the page. */
const freshEdge = (page, options, work) => warmEdge(page, { ...options, fresh: true }, work);

module.exports = { warmEdge, freshEdge, warmState, launchEdge, closeEdge, isClosed, holdsProfile, idleFor, watchIdle, main, IDLE_MS, USAGE };
