'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs: parseNodeArgs } = require('node:util');
const { cli, success } = require('./record.js');
const { callerDirectory, shown } = require('./piece-input.js');
const { timeoutArg, rasterArg } = require('./lib/edge-cdp.js');
const { png, preparePng, wav } = require('./lib/native-read.js');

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
function framePixels(bytes) { return png(bytes).rgba(); }

async function runView(file, options = {}, action, cwd = process.cwd()) {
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

async function view(file, options = {}, action) {
  return runView(file, options, action, process.cwd());
}

function parseArgs(args) {
  const fail = (message) => new Error('view: ' + message + '\n' + USAGE);
  const flags = { help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' } };
  for (const key of ['out', 'against', 'width', 'height', 'timeout-ms', 'raster']) flags[key] = { type: 'string' };
  const normalized = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { normalized.push(...args.slice(i)); break; }
    if (a.startsWith('--') && flags[a.slice(2)]?.type === 'string' && i + 1 < args.length && /^-\d/.test(args[i + 1])) {
      normalized.push(a + '=' + args[++i]);
    } else normalized.push(a);
  }
  let parsed;
  try { parsed = parseNodeArgs({ args: normalized, options: flags, allowPositionals: true, tokens: true }); }
  catch (error) {
    const unknown = /^Unknown option '([^']+)'/.exec(error.message);
    if (unknown) throw fail('unknown option ' + unknown[1]);
    const noArg = /^Option '([^']+)' does not take an argument/.exec(error.message);
    if (noArg) throw fail('unknown option ' + (args.find((a) => a === noArg[1] || a.startsWith(noArg[1] + '=')) || noArg[1]));
    const missing = /^Option '([^' ]+)(?: <value>)?' argument (?:missing|is ambiguous)/.exec(error.message);
    if (missing) throw fail(missing[1] + ' needs a value');
    throw fail(error.message);
  }
  const { positionals, tokens } = parsed;
  const endOfOptions = tokens.findIndex((t) => t.kind === 'option-terminator');
  if (tokens.some((t, i) => (endOfOptions < 0 || i < endOfOptions) && t.kind === 'positional' && t.value === '-')) {
    throw fail('unknown option -');
  }
  let help = false, json = false;
  const options = {};
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.name === 'help') {
      help = true;
      continue;
    }
    if (token.name === 'json') {
      if (json) throw fail('give --json only once');
      json = true;
      continue;
    }
    const key = token.name === 'timeout-ms' ? 'timeoutMs' : token.name;
    if (Object.hasOwn(options, key)) throw fail('give --' + token.name + ' only once');
    if (token.value === '') throw fail('--' + token.name + ' needs a value');
    if (['width', 'height'].includes(key)) {
      if (!/^[1-9]\d*$/.test(token.value) || !Number.isSafeInteger(Number(token.value))) {
        throw fail('--' + token.name + ' needs a positive integer, got ' + token.value);
      }
      options[key] = Number(token.value);
    } else if (key === 'timeoutMs') {
      options[key] = timeoutArg(token.value, (cause) => fail(cause), { min: 100, max: 300000, fallback: 60000 });
    } else if (key === 'raster') {
      options[key] = rasterArg(token.value, (cause) => fail(cause));
    } else {
      options[key] = token.value;
    }
  }
  if (help) return { help: true, json };
  if (positionals.length === 0) throw fail('name the HTML, SVG, PNG or WAV file to view');
  if (positionals.length > 1) throw fail('one file at a time, got "' + positionals.join('" and "') + '"');
  return { file: positionals[0], options, json, help: false };
}

function formatReport(report, cwd) {
  const source = report.source?.path ? shown(report.source.path, cwd) : report.type;
  if (report.type === 'wav') {
    const lines = [`view: ${source} (wav, ${report.frames} frames, ${report.sampleRate} Hz, ${report.channels} ch, ${report.bits}-bit)`];
    for (const r of report.ranges) {
      const ch = r.channels.map((c, i) => `ch${i} peak ${c.peak} rms ${Math.round(c.rms * 100) / 100}`).join(', ');
      const diff = r.difference ? `, diff ${r.difference.samples} samples (max ${r.difference.max})` : '';
      lines.push(`Range [${r.range[0]}, ${r.range[1]}] s: ${ch}${diff}`);
    }
    return lines.join('\n');
  }
  const lines = [`view: ${source} (${report.type}, ${report.width} x ${report.height})`];
  const inks = report.inks.slice(0, 4).map((ink) => `${ink.colour} (${ink.pixels})`).join(', ');
  lines.push(`Pixels: ${report.opaque} opaque, ${report.nontransparent} visible` + (inks ? '; inks ' + inks : ''));
  if (report.out) lines.push(`Saved: ${shown(report.out.path, cwd)} (${report.out.sha256.slice(0, 12)})`);
  if (report.difference) lines.push(`Difference: ${report.difference.pixels} px (max ${report.difference.max})`);
  if (report.controls) lines.push(`Controls: ${report.controls.length}`);
  return lines.join('\n');
}

async function main(args = process.argv.slice(2), cwd = callerDirectory(), print = console.log) {
  try {
    const { help, json, file, options } = parseArgs(args);
    if (help) {
      return print(json ? success('view', { usage: USAGE }) : [USAGE,
        'Trusted self-contained HTML or SVG runs in Edge. Save the initial image with --out. Set both dimensions for HTML only.',
        'Compare any image to a matching PNG, or compare mono/stereo PCM16 or PCM24 WAV files. PNG and WAV need only Node.',
        'Example: artifex view draft.svg --out draft.png --against previous.png',
        'For clicks, keys and more captures see view() in docs/apis/work.md.'].join('\n'));
    }
    const report = await runView(file, options, undefined, cwd);
    print(json ? success('view', report) : formatReport(report, cwd));
    return report;
  } catch (error) {
    if (!error.message.startsWith('view:')) error.message = 'view: ' + error.message;
    if (!error.message.includes('\nusage: ')) error.message += '\n' + USAGE;
    throw error;
  }
}

if (require.main === module) cli(main);

module.exports = { view, main, parseArgs, USAGE };
