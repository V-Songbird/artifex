'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const { cli, success } = require('./record.js');
const { png, preparePng, wav } = require('./lib/native-read.js');
const { decodePng } = require('./measure-reference.js');

const USAGE = 'usage: artifex view <file.html|file.svg|file.png|file.wav> [--against FILE] [--out NEW.png] [--width N --height N] [--timeout-ms N] [--raster gpu|software] [--json]';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const refuse = message => new Error('view: ' + message);

function filename(file, types, cwd) {
  if (typeof file !== 'string' || !types.includes(path.extname(file).slice(1).toLowerCase())
      || /[\\/]$/.test(file) || (process.platform === 'win32' && file.slice(path.parse(file).root.length).includes(':'))) {
    throw refuse('give a local ' + types.join(' or ') + ' file');
  }
  return path.resolve(cwd, file);
}

function checkPath(file, output) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (!fs.lstatSync(dir).isDirectory()) throw refuse('use a real directory without links: ' + dir);
    if (output && fs.lstatSync(path.join(dir, 'edition.json'), { throwIfNoEntry: false })) {
      throw refuse('save outside the existing edition at ' + dir);
    }
    if (dir === path.dirname(dir)) break;
  }
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (output ? stat : !stat?.isFile()) throw refuse((output ? 'choose a new PNG: ' : 'expected a regular file: ') + file);
}

// Keep snapshots and returned copies off the shared Buffer pool.
function copyBytes(bytes) { return Buffer.from(new Uint8Array(bytes).buffer); }

function snapshot(input, types, cwd) {
  if (!Buffer.isBuffer(input)) return { path: filename(input, types, cwd) };
  const bytes = copyBytes(input);
  return { bytes, record: { sha256: digest(bytes) } };
}

function read(file) {
  checkPath(file, false);
  const data = fs.readFileSync(file);
  const bytes = data.buffer.byteLength === data.length ? data : copyBytes(data);
  return { bytes, record: { path: file, sha256: digest(bytes) } };
}

// Make only complete PNGs visible. Stage on the destination volume and use an
// exclusive link so a concurrent writer can never be replaced by a rename.
function publish(pending) {
  const staged = [];
  const published = [];
  let failure;
  try {
    for (const { target, bytes } of pending.values()) {
      const dir = fs.mkdtempSync(path.join(path.dirname(target), '.view-'));
      const file = path.join(dir, 'frame.png');
      staged.push({ dir, file, target });
      fs.writeFileSync(file, bytes, { flag: 'wx' });
    }
    for (const { file, target } of staged) {
      fs.linkSync(file, target);
      published.push(target);
    }
  } catch (error) {
    failure = error;
    if (error.syscall === 'link' && ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) {
      error.message += '. Choose a writable directory that permits hard links or omit PNG paths for in-memory captures. In Node, call error.frames[i].png() to recover a frame from this run.';
    }
  }
  const cleanup = [];
  for (const { dir, file } of staged) {
    try { fs.rmSync(file, { force: true }); } catch (error) { cleanup.push(error); }
    try { fs.rmdirSync(dir); } catch (error) { cleanup.push(error); }
  }
  if (cleanup.length) {
    const details = cleanup.map(error => error.message).join('; ');
    if (failure) failure.message += '\nCapture cleanup failed: ' + details;
    else failure = new AggregateError(cleanup, 'view: capture cleanup failed: ' + details);
    failure.cleanup = cleanup;
  }
  if (failure) {
    failure.published = published;
    if (published.length) failure.message += '\nPublished PNGs:\n' + published.join('\n');
    throw failure;
  }
}

function format(bytes) {
  if (bytes.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'png';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  throw refuse('give a Buffer containing PNG or WAV bytes');
}

// Keep just the checked PNG between calls, even for a long sequence of frames.
function framePixels(bytes) { return decodePng(bytes, 'frame').rgba; }

async function view(file, options = {}, action) {
  const cwd = process.cwd();
  const input = snapshot(file, ['html', 'svg', 'png', 'wav'], cwd);
  const type = Object.hasOwn(input, 'bytes') ? format(input.bytes) : path.extname(input.path).slice(1).toLowerCase();
  const browser = type === 'html' || type === 'svg';
  const keys = ['against', type === 'wav' ? 'ranges' : 'regions'];
  if (browser) keys.push('timeoutMs', 'raster', 'out');
  if (type === 'html') keys.push('width', 'height', 'pointer');
  if (!options || ![Object.prototype, null].includes(Object.getPrototypeOf(options))
      || Reflect.ownKeys(options).some(key => !keys.includes(key) || !Object.prototype.propertyIsEnumerable.call(options, key))) {
    throw refuse(type + ' options are ' + keys.join(', '));
  }
  if (action !== undefined && (!browser || typeof action !== 'function')) throw refuse('give a callback only for HTML or SVG');
  const against = Object.hasOwn(options, 'against') ? options.against : undefined;
  const ref = against === undefined ? undefined : snapshot(against, [type === 'wav' ? 'wav' : 'png'], cwd);
  const rest = Object.create(null);
  for (const key of keys) if (key !== 'against' && Object.hasOwn(options, key)) rest[key] = options[key];
  const { out, regions, ranges, ...settings } = rest;
  if (Object.hasOwn(settings, 'pointer') && !['mouse', 'touch'].includes(settings.pointer)) {
    throw refuse('pointer must be mouse or touch');
  }
  const destination = out === undefined ? undefined : filename(out, ['png'], cwd);
  if (destination) checkPath(destination, true);
  const source = Object.hasOwn(input, 'path') ? read(input.path) : input;
  const reference = ref && Object.hasOwn(ref, 'path') ? read(ref.path) : ref;
  const report = { type, source: source.record };
  if (reference) report.against = reference.record;
  const image = { regions, against: reference?.bytes };
  if (!browser) {
    const metrics = type === 'wav' ? wav(source.bytes, { ranges, against: reference?.bytes }) : png(source.bytes, image);
    Object.assign(report, metrics);
    Object.defineProperty(report, 'bytes', { value: copyBytes.bind(null, source.bytes) });
    if (type === 'wav') {
      report.bits = metrics.bits;
      return Object.defineProperties(report, {
        samples: { value: metrics.samples },
        pcm: { value: metrics.pcm },
      });
    }
    return Object.defineProperty(report, 'rgba', { value: metrics.rgba });
  }

  if (type === 'html' && settings.width === undefined && settings.height === undefined) {
    settings.width = 1024;
    settings.height = 768;
  }
  const { page, dimensions } = require('./lib/native-page.js');
  if (type === 'html') dimensions(settings.width, settings.height);
  const measure = preparePng({ ...image, width: settings.width, height: settings.height });
  const { initial, controls, result, captures } = await page(source.bytes, { type, ...settings }, action);
  const pending = new Map();
  function queue(name, bytes) {
    if (name === undefined) return { sha256: digest(bytes) };
    const target = filename(name, ['png'], cwd);
    checkPath(target, true);
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    if (pending.has(key)) throw refuse('duplicate output: ' + target);
    pending.set(key, { target, bytes });
    return { path: target, sha256: digest(bytes) };
  }
  function frame(record, bytes) {
    const metrics = measure(bytes);
    return Object.defineProperties(Object.assign(record, metrics), {
      rgba: { value: framePixels.bind(null, bytes) },
      png: { value: copyBytes.bind(null, bytes) },
    });
  }
  Object.assign(frame(report, initial), { controls, result });
  if (destination) report.out = queue(destination, initial);
  report.captures = captures.map(({ out: name, bytes }) => frame(queue(name, bytes), bytes));

  // The callback may have edited inputs. Check both before creating any output.
  for (const record of [report.source, report.against]) {
    if (!record || !Object.hasOwn(record, 'path')) continue;
    if (read(record.path).record.sha256 !== record.sha256) throw refuse('file changed: ' + record.path);
  }
  try {
    publish(pending);
  } catch (error) {
    const frames = [
      { sha256: report.out?.sha256 ?? digest(initial), png: report.png },
      ...report.captures.map(({ sha256, png }) => ({ sha256, png })),
    ];
    Object.defineProperty(error, 'frames', { value: Object.freeze(frames.map(Object.freeze)) });
    throw error;
  }
  return report;
}

async function main(args = process.argv.slice(2)) {
  const json = args.includes('--json');
  if (args.includes('-h') || args.includes('--help')) {
    return console.log(json ? success('view', { usage: USAGE }) : [USAGE,
      'Trusted self-contained HTML or SVG runs in Edge. Save the initial image with --out. Set both dimensions for HTML only.',
      'Compare any image to a matching PNG, or compare mono/stereo PCM16 or PCM24 WAV files. PNG and WAV need only Node.',
      'Example: artifex view draft.svg --out draft.png --against previous.png',
      "For clicks, keys and more captures see view() in the package README."].join('\n'));
  }
  try {
    const flags = { json: { type: 'boolean' } };
    for (const key of ['out', 'against', 'width', 'height', 'timeout-ms', 'raster']) flags[key] = { type: 'string' };
    const { positionals, tokens } = parseArgs({ args, options: flags, allowPositionals: true, tokens: true });
    if (positionals.length !== 1) throw refuse('give one file');
    const options = {};
    for (const token of tokens) {
      if (token.kind !== 'option' || token.name === 'json') continue;
      const key = token.name === 'timeout-ms' ? 'timeoutMs' : token.name;
      if (Object.hasOwn(options, key)) throw refuse('give --' + token.name + ' once');
      if (['width', 'height', 'timeoutMs'].includes(key)) {
        if (!/^[1-9]\d*$/.test(token.value)) throw refuse('--' + token.name + ' needs a positive integer');
        options[key] = Number(token.value);
      } else options[key] = token.value;
    }
    const report = await view(positionals[0], options);
    console.log(json ? success('view', report) : JSON.stringify(report, null, 2));
  } catch (error) {
    const unknown = /^Unknown option '([^']+)'/.exec(error.message);
    if (unknown) error.message = 'unknown option ' + unknown[1];
    if (!error.message.startsWith('view:')) error.message = 'view: ' + error.message;
    error.message += '\n' + USAGE;
    throw error;
  }
}

if (require.main === module) cli(main);

module.exports = { view, main, USAGE };
