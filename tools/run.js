'use strict';

// One browser for an agent's own script. open() launches headless Edge once;
// each call then draws on it as its command does under --json and resolves to
// that command's record, so a script that saves a still, a film and a strip
// pays for one browser launch, not three.
//
//   const { open } = require('<library root>/tools/run.js');
//   const s = await open();
//   const still = await s.still('./piece.cjs', { seed: 7, at: 2 });   // artifex still ./piece.cjs --seed 7 --at 2 --json
//   const film = await s.film('./piece.cjs', { check: true });         // artifex film ./piece.cjs --check --json
//   const strip = await s.frames('./piece.cjs', { at: [0, 1.5, 3] });  // artifex seeds ./piece.cjs --at 0,1.5,3 --png --json
//   const built = await s.solve('./piece.cjs', { seed: 7 });           // the solved state's shape, no browser
//   await s.close();
//
// An option is its command's flag in camelCase (timeoutMs is --timeout-ms):
// true is the bare flag, a list is joined by commas, and the command itself
// checks every value. A refusal rejects with an Error whose own fields are the
// command's refusal record, { ok: false, error }. Calls run one at a time, in
// the order made. docs/knowledge/command-line-tools.md#one-browser-for-a-script.

const { withEdge, timeoutArg } = require('./check-browser.js');
const { warmEdge, launchEdge, closeEdge, isClosed, holdsProfile } = require('./warm-edge.js');
const { keepConnections } = require('./lib/edge-cdp.js');
const { failure } = require('./record.js');

const USAGE = 'usage: open({ edge, browserArgs, timeoutMs }) then still, film, frames, inspect, seeds, replay or solve, and close()';
// Set once at open(): a call that named its own browser would need a second one.
const OWNED = ['edge', 'browserArgs', 'headed', 'json', 'png'];
const quiet = () => {};

/** A thrown error as the rejection: its message, and the refusal record as its own fields. */
function refusal(error) {
  return Object.assign(new Error(error && error.message !== undefined ? error.message : String(error), { cause: error }), { ok: false, error: failure(error) });
}

/** Propagate a tool's failed check or non-zero exit code onto its returned record without mutating it. */
function withCheckStatus(result, exitCode) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const failed = (exitCode !== undefined && exitCode !== 0)
    || Boolean(result.checks && Array.isArray(result.checks.failed) && result.checks.failed.length)
    || result.ok === false;
  return failed ? { ...result, ok: false } : result;
}

/**
 * `piece` and `options` as `tool`'s command line: each key its --kebab-case
 * flag, true the bare flag, a list joined by commas, false and null left out.
 */
function argsOf(tool, piece, options = {}) {
  const refuse = (cause) => new Error(tool + ': ' + cause + '\n' + USAGE);
  if (typeof piece !== 'string' || !piece) throw refuse('name the piece: an example or ./piece.cjs');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw refuse('options must be an object of the command\'s flags');
  const args = [piece];
  for (const [key, value] of Object.entries(options)) {
    if (OWNED.includes(key)) throw refuse(key + ' is the session\'s: give edge, browserArgs and timeoutMs to open(), and every call returns its record');
    if (!/^[a-z][a-zA-Z]*$/.test(key)) throw refuse('unknown option ' + key);
    if (value === false || value === null || value === undefined) continue;
    const flag = '--' + key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    // Controls by name, { set: { width: 160 } }, one flag each.
    if (key === 'set' && typeof value === 'object' && !Array.isArray(value)) {
      for (const [name, number] of Object.entries(value)) args.push(flag, name + '=' + number);
      continue;
    }
    if (!['string', 'number', 'boolean'].includes(typeof value) && !Array.isArray(value)) throw refuse(key + ' takes a number, a string, a list or true');
    const text = Array.isArray(value) ? value.join(',') : String(value);
    // --check takes its looks after an equals sign, as on the command line.
    if (value === true) args.push(flag);
    else if (key === 'check') args.push(flag + '=' + text);
    else args.push(flag, text);
  }
  return args;
}

/**
 * Open a session on one headless Edge: `edge` and `browserArgs` choose it as
 * --edge and --browser-arg do, and `timeoutMs` is every call's --timeout-ms
 * unless the call gives its own. `deps` stands in for the browser in tests.
 */
async function open(options = {}, deps = {}) {
  const { launch = launchEdge, close: closeBrowser = closeEdge, warm = warmEdge, cold: coldEdge = withEdge, tools = {} } = deps;
  const refuse = (cause) => refusal(new Error('run: ' + cause + '\n' + USAGE));
  if (options === null || typeof options !== 'object') throw refuse('open() takes an object');
  for (const key of Object.keys(options)) if (!['edge', 'browserArgs', 'timeoutMs'].includes(key)) throw refuse('unknown option ' + key);
  if (options.browserArgs !== undefined && !(Array.isArray(options.browserArgs) && options.browserArgs.every((a) => typeof a === 'string'))) throw refuse('browserArgs takes a list of strings');
  let timeoutMs;
  try { timeoutMs = options.timeoutMs === undefined ? undefined : timeoutArg(String(options.timeoutMs), (cause) => new Error('run: ' + cause + '\n' + USAGE), { max: 3600000 }); } catch (error) { throw refusal(error); }
  const browser = { ...(options.edge !== undefined && { edge: options.edge }), ...(options.browserArgs && { browserArgs: options.browserArgs }) };
  const connections = keepConnections();
  let state;
  try { state = await launch({ ...browser, owner: process.pid }); } catch (error) { connections.cut(); throw refusal(error); }
  // A script that ends or throws before close() takes its browser with it, but one that a call closed,
  // or that ended by itself, may have left its process id to another program by now.
  const kill = () => { if (!isClosed(state.profile) && holdsProfile(state)) { try { process.kill(state.pid); } catch { /* already gone */ } } };
  process.once('exit', kill);

  const still = tools.still ?? require('./still-cli.js');
  const film = tools.film ?? require('./film-cli.js');
  const seeds = tools.seeds ?? require('./contact-sheet.js');
  const replay = tools.replay ?? require('./replay.js');
  const { captureSheet } = tools.captureSheet ? tools : require('./check-browser.js');

  // A call the session's browser cannot take (a forced condition, a GPU crash) gets a browser of its own, chosen as the session's was.
  const cold = (page, opts, work) => coldEdge(page, { ...browser, ...opts }, work);
  const edge = (fresh) => (page, opts, work) => warm(page, fresh ? { ...opts, fresh: true } : opts, work, { state, cold });

  let queue = Promise.resolve(), closing = null, ended = false;
  /** Run `fn` after every earlier call, rejecting with its refusal record, propagating failed checks as ok: false, and leaving process.exitCode as it was. */
  function call(fn) {
    const run = queue.then(async () => {
      if (ended) throw new Error('run: the session is closed; open() another\n' + USAGE);
      const code = process.exitCode;
      const work = async () => {
        process.exitCode = undefined;
        const result = await fn();
        return withCheckStatus(result, process.exitCode);
      };
      try { return await work(); } finally { process.exitCode = code; }
    }).catch((error) => { throw refusal(error); });
    queue = run.catch(quiet);
    return run;
  }
  const withTimeout = (args) => (timeoutMs !== undefined && !args.includes('--timeout-ms') ? [...args, '--timeout-ms', String(timeoutMs)] : args);

  const sheet = (piece, opts, flags) => seeds.main((html, stem, o) => captureSheet(html, stem, o, edge(false)),
    withTimeout([...argsOf('seeds', piece, opts), ...flags, '--json']), quiet);

  return {
    seeds: (piece, opts) => call(() => sheet(piece, opts, ['--png'])),
    inspect: (piece, opts) => call(() => sheet(piece, opts, ['--inspect'])),
    replay: (file, opts) => call(async () => {
      const options = replay.parseArgs(withTimeout([...argsOf('replay', file, opts), '--json']));
      const result = await replay.replay(options.file, { ...options, withEdge: edge(true) });
      const written = ![result, ...(result.scenes || [])].some((item) => item.dumpError);
      return { ...result, tool: 'replay', ok: written && (options.seed === undefined ? result.match : result.unread === undefined) };
    }),
    /** `artifex still <piece> ... --json`: resolves to its record. */
    still: (piece, opts) => call(() => still.main(withTimeout([...argsOf('still', piece, opts), '--json']),
      (target, o) => still.drawStill(target, o, edge(!!target.session)), undefined, quiet)),
    /** `artifex film <piece> ... --json`: resolves to its record. */
    film: (piece, opts) => call(() => film.main(withTimeout([...argsOf('film', piece, opts), '--json']),
      // film's main passes no browser for --crash-gpu, which crashes the browser's GPU process.
      (target, f, b, crashGpu, given) => film.exportFilm(target, f, b, crashGpu, given ? edge(true) : cold), undefined, quiet)),
    /** `artifex seeds <piece> --frames n | --at s,s,... --png --json`: resolves to the strip's data. */
    frames: (piece, opts = {}) => call(() => {
      const { at, count, ...rest } = opts || {};
      if ((at === undefined) === (count === undefined)) throw new Error('frames: give at: [seconds, ...] or count: n, not both\n' + USAGE);
      return sheet(piece, { ...rest, ...(at !== undefined ? { at: [].concat(at) } : { frames: count }) }, ['--png']);
    }),
    /** The JSON-safe shape of `piece`'s solved state at `seed` and `params`, as summarise gives it; no browser. */
    solve: (piece, opts) => call(() => solveRecord(piece, opts)),
    /** Close the browser once every call made before has settled; a call made after is refused. */
    close: () => {
      if (!closing) {
        closing = queue.then(async () => {
          ended = true;
          // Whatever becomes of its browser, the script goes on with what it drew. One that a call closed needs no closing.
          try { if (!isClosed(state.profile)) await closeBrowser(state, { soon: true }); } catch (error) { console.error('run: ' + error.message); }
          connections.cut(state.port);
          process.removeListener('exit', kill);
        });
        queue = closing.catch(quiet);
      }
      return closing;
    },
  };
}

/** The solve record: { ok, tool: 'solve', piece, seed, params, stages, state, ms }. */
function solveRecord(piece, options = {}) {
  const { validate, solve, summarise } = require('../core/piece.js');
  const { resolvePiece, callerDirectory } = require('./piece-input.js');
  const refuse = (cause) => new Error('solve: ' + cause + '\n' + USAGE);
  if (typeof piece !== 'string' || !piece) throw refuse('name the piece: an example or ./piece.cjs');
  if (options === null || typeof options !== 'object') throw refuse('options must be an object');
  for (const key of Object.keys(options)) if (!['seed', 'params'].includes(key)) throw refuse('unknown option ' + key);
  const { seed, params } = options;
  if (seed !== undefined && !(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff)) throw refuse('seed takes a whole number from 0 to 4294967295, got ' + seed);
  if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) throw refuse('params takes an object of declared params');
  const started = Date.now();
  const { name, external } = resolvePiece({ piece, out: null, seed: null }, callerDirectory(), refuse, '');
  const solved = solve(validate(external ? external.piece : require('../examples/index.js')[name]), seed, params);
  const error = solved.stages.error;
  if (error) throw refuse(`${name} failed in ${error.stage}, stage ${error.at + 1} of ${error.of}: ${error.message}`);
  return {
    ok: true, tool: 'solve', piece: name, seed: solved.seed, params: solved.manifest.params,
    stages: { ms: solved.stages.ms, of: solved.stages.of }, state: summarise(solved.state), ms: { total: Date.now() - started },
  };
}

module.exports = { open, argsOf, solveRecord };
