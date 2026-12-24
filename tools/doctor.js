#!/usr/bin/env node
'use strict';

// One JSON record of what this machine can produce, and why not, without
// drawing anything: SVG and the page need Node alone; PNG and MP4 need a
// Chromium-family browser, which is started once to ask its canvas and its
// encoders the export's own questions (filmConfig and soundConfig) for a
// 1920x1080 film at 30 frames a second. optional.nodeRaster names the Canvas2D
// package tools/backends/canvas.js would draw with, and optional.nodeAudio the
// package tools/backends/audio.js would render sound with, each found without
// loading it.
//
//   node tools/doctor.js                  the record; exit 0
//   node tools/doctor.js --need png,mp4   exit 1 when a named output is not possible

const path = require('node:path');
const { execFile } = require('node:child_process');

const { VERSION } = require('../core/piece.js');
const { filmConfig, soundConfig } = require('../core/film.js');
const { findEdge, browserCandidates, withEdge, evaluate, waitFor, timeoutArg } = require('./check-browser.js');
const { callerDirectory } = require('./piece-input.js');
const { success, failure } = require('./record.js');

const OUTPUTS = ['svg', 'page', 'png', 'mp4'];
// Edge starts in about 2 seconds, and took 14 with every processor busy.
const TIMEOUT_MS = 30000, MAX_TIMEOUT_MS = 300000;
const FFMPEG_TIMEOUT_MS = 1500;
const FILM = { size: { w: 1920, h: 1080 }, time: { hz: 30 } };
const USAGE = 'usage: artifex doctor [--need svg,page,png,mp4] [--edge PATH] [--timeout-ms ' + TIMEOUT_MS + '] [--json | --human] [--verbose]';
const refuse = (cause) => new Error('doctor: ' + cause + '\n' + USAGE);

function parseArgs(args) {
  const options = { need: [], edge: undefined, timeoutMs: TIMEOUT_MS, human: false };
  const flags = [];
  let sawNeed = false, sawTimeout = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h' || arg === '--json') { flags.push(arg); continue; }
    if (arg === '--verbose') options.verbose = true;
    else if (arg === '--human') options.human = true;
    else if (arg === '--need') {
      if (sawNeed) throw refuse('give --need only once');
      sawNeed = true;
      const names = (args[i + 1] ?? '').split(',');
      const wrong = args[i + 1] === undefined ? 'nothing' : names.filter((name) => !OUTPUTS.includes(name)).map((name) => name || '""').join(', ');
      if (wrong) throw refuse('--need takes svg, page, png or mp4, comma-separated, got ' + wrong);
      options.need = [...new Set(names)];
      i++;
    } else if (arg === '--edge') {
      if (options.edge !== undefined) throw refuse('give --edge only once');
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw refuse('--edge needs the path to the browser');
      options.edge = args[++i];
    } else if (arg === '--timeout-ms') {
      if (sawTimeout) throw refuse('give --timeout-ms only once');
      sawTimeout = true;
      options.timeoutMs = timeoutArg(args[++i] ?? 'nothing', refuse, { max: MAX_TIMEOUT_MS, fallback: TIMEOUT_MS });
    }
    else if (arg.startsWith('-')) throw refuse('unknown option ' + arg);
    else throw refuse('unexpected argument "' + arg + '"');
  }
  Object.assign(options, require('./cli.js').commonArgs(flags));
  if (!options.help && options.json && options.human) throw refuse('give --json or --human, not both');
  return options;
}

/** Which lookup step of findEdge gave `file`, by findEdge's own order. */
function browserSource(file, explicit, env, platform) {
  if (explicit) return '--edge';
  const caller = callerDirectory(process.cwd(), env);
  for (const name of ['EDGE_PATH', 'CHROME_PATH', 'PUPPETEER_EXECUTABLE_PATH']) {
    if (env[name] && path.resolve(caller, env[name]) === file) return name;
  }
  if (browserCandidates(env, platform).includes(file)) return 'install';
  return /[\\/]chromium-\d+[\\/]/.test(file) ? 'playwright' : 'PATH';
}

/** ffmpeg on the PATH of `env`: `{ ok: true, version }` as `ffmpeg -version` prints it, or `{ ok: false, why }`. Never rejects. */
function probeFfmpeg(env = process.env, run = execFile) {
  return new Promise((resolve) => {
    run('ffmpeg', ['-version'], { env, timeout: FFMPEG_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      const version = /^ffmpeg version (\S+)/.exec(String(stdout ?? ''))?.[1];
      if (version) resolve({ ok: true, version });
      else if (error?.code === 'ENOENT') resolve({ ok: false, why: 'no ffmpeg on PATH' });
      else if (error?.killed) resolve({ ok: false, why: 'ffmpeg -version gave no answer within ' + FFMPEG_TIMEOUT_MS + ' ms' });
      else resolve({ ok: false, why: 'ffmpeg -version printed no version' });
    });
  });
}

/** The Canvas2D package tools/backends/canvas.js would use, looked for from the caller's directory and the library's: `{ ok: true, package, version }` or `{ ok: false, why }`. */
function probeNodeRaster(env = process.env) {
  const { find, PACKAGES } = require('./backends/canvas.js');
  const found = find([callerDirectory(process.cwd(), env), path.resolve(__dirname, '..')]);
  return found ? { ok: true, package: found.name, version: found.version } : { ok: false, why: 'none of ' + PACKAGES.join(', ') + ' is installed' };
}

/** The audio package tools/backends/audio.js would use, looked for as probeNodeRaster looks: `{ ok: true, package, version }` or `{ ok: false, why }`. */
function probeNodeAudio(env = process.env) {
  const { find, PACKAGES } = require('./backends/audio.js');
  const found = find([callerDirectory(process.cwd(), env), path.resolve(__dirname, '..')]);
  return found ? { ok: true, package: found.name, version: found.version } : { ok: false, why: PACKAGES.join(', ') + ' is not installed' };
}

// A failure's first line and the hints withEdge adds for this tool, without the browser's log.
const brief = (error) => error.message.split('\n').filter((line, i) => i === 0 || line.startsWith('doctor: ')).join('; ');

/** Whether `why` is a browser that gave no answer in time: what it can make is then not known, which is not the same as unable. */
const unanswered = (why = '') => why.startsWith('browser: timed out after ');
const askAgain = (timeoutMs) => '; a busy computer can need longer, so this does not say that a still or a film would fail: make it, or ask again with --timeout-ms '
  + Math.min(4 * timeoutMs, MAX_TIMEOUT_MS);

const PNG = `(() => { try { const c = document.createElement('canvas'); c.width = c.height = 1; c.getContext('2d').fillRect(0, 0, 1, 1);
  return c.toDataURL('image/png').startsWith('data:image/png'); } catch { return false; } })()`;

/** What the browser's canvas and encoders answer, in a page withEdge serves. */
async function ask(client, context) {
  await waitFor(client, context, 'document.readyState === "complete"');
  const page = await evaluate(client, `({ png: ${PNG}, video: typeof VideoEncoder === 'function', audio: typeof AudioEncoder === 'function' })`);
  const encoder = (name) => ({ isConfigSupported: (config) => evaluate(client, name + '.isConfigSupported(' + JSON.stringify(config) + ').then((s) => ({ supported: s.supported }))') });
  const film = page.video && await filmConfig(FILM, encoder('VideoEncoder'));
  const sound = page.audio && await soundConfig(encoder('AudioEncoder'));
  const why = [];
  if (!page.video) why.push('the browser has no VideoEncoder, so it encodes no film');
  else if (!film) why.push('the browser\'s VideoEncoder refuses H.264 at 1920x1080 and 30 frames a second, so a film exports as WebM, not MP4');
  if (!page.audio) why.push('the browser has no AudioEncoder, so it encodes no sound');
  else if (!sound) why.push('the browser\'s AudioEncoder refuses AAC and Opus, so a piece with sound gets no film');
  else if (sound.codec !== 'mp4a.40.2') why.push('the browser\'s AudioEncoder refuses AAC, so a film with sound carries an Opus soundtrack');
  const h264 = !!film, aac = sound?.codec === 'mp4a.40.2';
  return {
    version: context.version?.Browser ?? null,
    png: page.png ? { ok: true } : { ok: false, why: 'the browser\'s canvas makes no PNG' },
    mp4: { ok: h264 && !!sound, h264, aac, ...(why.length && { why: why.join('; ') }) },
  };
}

/** The record. `deps` stands in for the browser lookup, the launch, the ffmpeg, Node raster and Node audio probes, the environment and the platform in tests. */
async function doctor(options, { find = findEdge, edge = withEdge, ffmpeg = probeFfmpeg, raster = probeNodeRaster, audio = probeNodeAudio, env = process.env, platform = process.platform } = {}) {
  const started = performance.now();
  // Asked while the browser starts, so its wait overlaps the browser's.
  const ffmpegAnswer = ffmpeg(env);
  let browser = null, png, mp4;
  try {
    const file = await find(options.edge, env, platform);
    browser = { path: file, source: browserSource(file, options.edge, env, platform), version: null };
    const answer = await edge('<!DOCTYPE html><meta charset="utf-8"><title>doctor</title>', { edge: file, timeoutMs: options.timeoutMs, command: 'doctor' }, ask);
    browser.version = answer.version;
    ({ png, mp4 } = answer);
  } catch (error) {
    const why = brief(error);
    png = { ok: false, why: unanswered(why) ? why + askAgain(options.timeoutMs) : why };
    mp4 = { ok: false, h264: false, aac: false, why: png.why };
  }
  const outputs = { svg: { ok: true }, page: { ok: true }, png, mp4 };
  return {
    ok: options.need.every((name) => outputs[name].ok),
    tool: 'doctor',
    artifex: VERSION,
    node: process.version,
    platform,
    arch: process.arch,
    user: { root: typeof process.getuid === 'function' && process.getuid() === 0 },
    libraryRoot: path.resolve(__dirname, '..'),
    browser,
    outputs,
    optional: { nodeRaster: raster(env), nodeAudio: audio(env), ffmpeg: await ffmpegAnswer },
    ms: Math.round(performance.now() - started),
  };
}

/** Format a doctor record as a plain-text human summary. */
function formatHuman(record, verbose = false) {
  const { outputs, optional, browser } = record;
  const status = (item) => (item.ok ? 'ok' : (unanswered(item.why) ? 'not known: ' : 'unavailable: ') + item.why);
  const mp4Status = outputs.mp4.ok
    ? outputs.mp4.aac ? 'ok (h264, aac)' : 'ok (h264, opus)'
    : unanswered(outputs.mp4.why) ? status(outputs.mp4)
    : `unavailable (h264=${outputs.mp4.h264 ? 'yes' : 'no'}, aac=${outputs.mp4.aac ? 'yes' : 'no'}): ${outputs.mp4.why}`;
  const pkgStatus = (item) => (item.ok ? `ok (${item.package} ${item.version})` : `unavailable (${item.why})`);
  const browserLine = !browser
    ? 'none'
    : browser.version
      ? `${browser.version} (${browser.source}: ${browser.path})`
      : `${unanswered(outputs.png.why) ? 'no answer yet' : 'failed to start'} (${browser.source}: ${browser.path})`;
  return [
    `artifex ${record.artifex} | node ${record.node} | ${record.platform} ${record.arch}${record.user.root ? ' (root)' : ''} | ${record.ok ? 'ok' : 'failed'} (${record.ms} ms)`,
    `library: ${record.libraryRoot}`,
    `browser: ${browserLine}`,
    'outputs:',
    `  svg:  ${status(outputs.svg)}`,
    `  page: ${status(outputs.page)}`,
    `  png:  ${status(outputs.png)}`,
    `  mp4:  ${mp4Status}`,
    ...(verbose || Object.values(optional).some((item) => item.ok) ? ['optional:'] : []),
    ...(verbose || optional.nodeRaster.ok ? [`  nodeRaster: ${pkgStatus(optional.nodeRaster)}`] : []),
    ...(verbose || optional.nodeAudio.ok ? [`  nodeAudio:  ${pkgStatus(optional.nodeAudio)}`] : []),
    ...(verbose || optional.ffmpeg.ok ? [`  ffmpeg:     ${optional.ffmpeg.ok ? `ok (${optional.ffmpeg.version})` : `unavailable (${optional.ffmpeg.why})`}`] : []),
  ].join('\n');
}

/** Prints the record (JSON by default or with --json; human summary with --human), or a refusal, and returns the exit code. */
async function main(args = process.argv.slice(2), { print = console.log, printError = console.error, ...deps } = {}) {
  let options;
  try { options = parseArgs(args); } catch (error) {
    printError(error.message);
    if (!args.includes('--human')) print(JSON.stringify({ ok: false, error: failure(error) }));
    return 1;
  }
  if (options.help) { print(options.json && !options.human ? success('doctor', { usage: USAGE }) : USAGE); return 0; }
  const record = await doctor(options, deps);
  print(options.human ? formatHuman(record, options.verbose) : JSON.stringify(record));
  return record.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    if (!process.argv.slice(2).includes('--human')) console.log(JSON.stringify({ ok: false, error: failure(error) }));
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, doctor, formatHuman, main, browserSource, probeFfmpeg, probeNodeRaster, probeNodeAudio, USAGE };
