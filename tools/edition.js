'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const childProcess = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs, isDeepStrictEqual } = require('node:util');
const { cli, success } = require('./record.js');
const { callerDirectory, loadExternal, slash, quote, hint } = require('./piece-input.js');
const { compareFiles, describe, svgFacts } = require('./lib/changes.js');
const { settings, recipeOptions } = require('./lib/settings.js');
const { bundle, html, checkParses } = require('./build-page.js');
const replayMod = require('./replay.js');
const { exportFacts, failures, checkLine } = require('./check-run.js');
const { timeoutArg } = require('./lib/edge-cdp.js');
const { VERSION, frameCount, frameDen, frameIndex, frameT } = require('../core/piece.js');

const USAGE = 'usage: artifex edition ./piece.cjs --out NEW_DIR [--format svg|png|mp4] [--seed N] [--frame N] [--set key=value ...] [--settings ARTWORK] [--from DIR [--studio ID] [--expect SHA256] [--history-bytes N]] [--reference ID] [--session FILE] [--workers N] [--timeout-ms N] [--json] | artifex edition --check DIR [--expect SHA256] [--json] | artifex edition --restore DIR [--version N] [--expect SHA256] --out NEW_DIR|NEW_FILE [--json]';
const examples = [
  'Save a version. Then edit the piece, or add --set, and save the next one from it. The reply says what stayed the same.',
  '  artifex edition ./piece.cjs --out v1',
  '  artifex edition ./piece.cjs --from v1 --out v2',
  '  artifex edition ./piece.cjs --from v2 --set width=160 --out v3',
  'Check the folder against a separately saved receipt SHA-256. No code runs.',
  '  artifex edition --check v1 --expect SHA256',
  'In the studio, use Copy edition command. Keep --studio to check the folder before running the piece.',
  'Match the edition number in index.html. For a timed still, --frame starts at 1.',
  '  artifex edition ./piece.cjs --from v1 --frame 4 --out v2',
  'Have just a still and the trusted code that drew it? Load its settings before changing a control.',
  '  artifex edition ./revision.cjs --settings ./art.svg --set width=160 --out v2',
  'See the versions a folder keeps, then bring one back byte for byte: its whole folder, or its artwork alone. No code runs.',
  '  artifex edition --check v3',
  '  artifex edition --restore v3 --version 1 --out first',
  '  artifex edition --restore v3 --version 1 --out first.svg',
];
const refuse = (message) => new Error('edition: ' + message + '\n' + USAGE);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const formats = ['svg', 'png', 'mp4'];
const digestOf = (external) => external.piece[Symbol.for('artifex.sourceDigest')];

function optionsOf(args) {
  const options = { help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' }, set: { type: 'string', multiple: true } };
  for (const name of ['out', 'format', 'seed', 'frame', 'from', 'studio', 'reference', 'check', 'restore', 'version', 'expect', 'session', 'settings', 'history-bytes', 'workers', 'timeout-ms']) options[name] = { type: 'string' };
  const normalized = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { normalized.push(...args.slice(i)); break; }
    if (a.startsWith('--') && options[a.slice(2)]?.type === 'string' && i + 1 < args.length && /^-\d/.test(args[i + 1])) {
      normalized.push(a + '=' + args[++i]);
    } else normalized.push(a);
  }
  let parsed;
  try { parsed = parseArgs({ args: normalized, options, allowPositionals: true, tokens: true }); }
  catch (error) {
    const unknown = /^Unknown option '([^']+)'/.exec(error.message);
    if (unknown) throw refuse('unknown option ' + unknown[1]);
    const noArg = /^Option '([^']+)' does not take an argument/.exec(error.message);
    if (noArg) throw refuse('unknown option ' + (args.find((a) => a === noArg[1] || a.startsWith(noArg[1] + '=')) || noArg[1]));
    const missing = /^Option '([^' ]+)(?: <value>)?' argument (?:missing|is ambiguous)/.exec(error.message);
    if (missing) throw refuse(missing[1] + ' needs a value');
    throw refuse(error.message);
  }
  const { values, positionals, tokens } = parsed;
  const endOfOptions = tokens.findIndex((t) => t.kind === 'option-terminator');
  if (tokens.some((t, i) => (endOfOptions < 0 || i < endOfOptions) && t.kind === 'positional' && t.value === '-')) {
    throw refuse('unknown option -');
  }
  const seen = new Set();
  for (const { name, value } of tokens.filter((t) => t.kind === 'option')) {
    if (seen.has(name) && name !== 'set' && name !== 'help') throw refuse('give --' + name + ' only once');
    if (value === '') throw refuse('--' + name + ' needs a value');
    seen.add(name);
  }
  if (values.help) return { help: true, json: Boolean(values.json) };
  if (values.expect) values.expect = values.expect.toLowerCase();
  if (values.restore) {
    if (positionals.length || [...seen].some((k) => !['restore', 'version', 'out', 'expect', 'json'].includes(k))) {
      throw refuse('--restore copies one version out of a folder and takes only --version, --expect and --out');
    }
    if (!values.out) throw refuse('name what to write with --out: a new folder for the whole version, or a new file for its artwork alone');
    if (values.version && !/^[1-9]\d*$/.test(values.version)) throw refuse('--version takes the number of a version, 1 for the first, got ' + values.version);
    if (values.expect && !/^[a-f0-9]{64}$/.test(values.expect)) throw refuse('--expect takes the 64 characters of a saved SHA-256. To choose by number, use --version N');
    return values;
  }
  if (values.version) throw refuse('--version chooses what --restore DIR copies');
  if (values.check !== undefined) {
    if (positionals.length || [...seen].some((k) => !['check', 'expect', 'json'].includes(k))) throw refuse('--check only reads a folder, optionally with --expect');
    return values;
  }
  const limit = values['history-bytes'];
  if (limit !== undefined && (!values.from || !/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit)))) {
    throw refuse('use --history-bytes with --from and a positive whole number of bytes up to ' + Number.MAX_SAFE_INTEGER);
  }
  if (positionals.length > 1) throw refuse('one piece per edition, got "' + positionals.join('" and "') + '"');
  if (positionals.length !== 1 || !values.out || (values.expect && !values.from)) throw refuse('give one trusted piece and --out NEW_DIR, or use --check DIR');
  if (values.studio && (!values.from || !/^[a-f0-9]{32}$/.test(values.studio))) throw refuse('use --studio with the 32 lowercase hex digits from the command and --from DIR');
  if (values.format && !formats.includes(values.format)) throw refuse('--format takes svg, png or mp4, got ' + values.format);
  if (values.seed !== undefined && (!/^\d+$/.test(values.seed) || Number(values.seed) > 0xffffffff)) throw refuse('--seed takes a whole number from 0 to 4294967295, got ' + values.seed);
  if (values.frame && (!/^[1-9]\d*$/.test(values.frame) || !Number.isSafeInteger(Number(values.frame)) || values.session || values.format === 'mp4')) {
    throw refuse('--frame takes a positive whole number for a timed still without a recording' + (values.session || values.format === 'mp4' ? '' : ', got ' + values.frame));
  }
  if (values.session && (values.seed !== undefined || values.set || values.from || values.settings)) throw refuse('a recording already fixes its seed and settings, give --session alone');
  if (values.workers !== undefined && (!/^\d+$/.test(values.workers) || Number(values.workers) < 1 || Number(values.workers) > 32)) throw refuse('--workers takes a whole number of workers from 1 to 32, got ' + values.workers);
  if (values['timeout-ms'] !== undefined) timeoutArg(values['timeout-ms'], refuse, { max: 3600000, fallback: '600000 for a film, 60000 for a still' });
  return { ...values, piece: positionals[0] };
}

function measureFile(file, buffer = Buffer.allocUnsafe(256 * 1024)) {
  const digest = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    let count, bytes = 0;
    while ((count = fs.readSync(fd, buffer)) > 0) {
      digest.update(buffer.subarray(0, count));
      bytes += count;
    }
    return { digest: digest.digest('hex'), bytes };
  } finally {
    fs.closeSync(fd);
  }
}

// A receipt is data only. Walk actual entries, never paths supplied by the receipt.
function inventory(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw refuse('use a real directory without links: ' + dir);
  const files = Object.create(null);
  const buffer = Buffer.allocUnsafe(256 * 1024);
  function visit(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, item.name);
      const name = slash(path.relative(dir, file));
      if (item.isDirectory()) visit(file);
      else if (!item.isFile() || name.includes('\\')) throw refuse('expected a regular file at ' + name);
      else if (name !== 'edition.json') files[name] = measureFile(file, buffer).digest;
    }
  }
  visit(dir);
  return files;
}

function historyRow(saved, legacy = false) {
  const { seed, params, t } = saved.recipe;
  return { id: saved.id, seed, params, ...(t !== undefined && { t }), reference: saved.reference,
    ...(!legacy && { sourceDigest: saved.sourceDigest, artworkDigest: saved.files['art.' + saved.format] }) };
}

// Every other file of an earlier version, each content once, named by its SHA-256.
const keptName = (digest) => 'archive/files/' + digest;

// Derive all names from the position in the chain. Each receipt authenticates
// the next older pair, even when the outer inventory was rewritten locally.
function ancestors(dir, saved) {
  const { files, format, history } = saved;
  const art = 'art.' + format, result = [];
  let child = saved;
  for (let i = history.length - 1; i >= 0; i--) {
    const stem = child === saved ? 'previous' : 'archive/' + i;
    const receipt = stem + '.json', artwork = stem + '.' + format;
    // Older editions only carried one pair, and some had no previous receipt.
    if (!files[receipt]) {
      if (child.clock !== undefined) throw refuse('no current or previous match for the missing receipt');
      if (files[artwork]) {
        if (child.files['previous.json'] || child.files['previous.' + format] !== files[artwork]) throw refuse('inconsistent legacy artwork at ' + artwork);
        result.push({ artwork, index: i });
      }
      break;
    }
    const bytes = fs.readFileSync(path.join(dir, receipt));
    const id = hash(bytes);
    if (id !== files[receipt] || id !== child.files['previous.json'] || id !== history[i]?.id) throw refuse('invalid receipt history at ' + receipt);
    const prior = JSON.parse(bytes);
    if (prior?.version !== 1 || prior.format !== format || !files[artwork] || prior.files?.[art] !== files[artwork]
        || child.files['previous.' + format] !== files[artwork]) throw refuse('previous artwork differs from the pinned receipt');
    const row = historyRow({ ...prior, id }, child.clock === undefined);
    if (!Array.isArray(prior.history) || !isDeepStrictEqual([...prior.history, row], child.history)
        || (child.sourceDigest !== prior.sourceDigest) !== (child.fork === true)) throw refuse('inconsistent edition history at ' + receipt);
    result.push({ receipt, artwork, id, index: i, edits: prior.change?.edits, files: prior.files });
    child = prior;
  }
  const placed = new Set(result.flatMap(({ receipt, artwork }) => [receipt, artwork]));
  const recorded = new Set(result.flatMap((item) => Object.values(item.files ?? {})));
  const stray = Object.entries(files).some(([name, digest]) => name.startsWith('archive/') && !placed.has(name) && !(name === keptName(digest) && recorded.has(digest)));
  if (stray || (!history.length && (files['previous.json'] || files['previous.' + format] || saved.fork))) throw refuse('unexpected edition history');
  return result;
}

function readReceipt(dir, expected) {
  const file = path.join(dir, 'edition.json');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw refuse('missing edition.json in ' + dir);
  const bytes = fs.readFileSync(file);
  const id = hash(bytes);
  if (expected !== undefined && expected !== id) throw refuse('edition.json differs from the separately saved SHA-256');
  return { bytes, id };
}

function checkReceipt(dir, expected) {
  return readReceipt(dir, expected).id;
}

function inspect(dir, expected) {
  return inspectArchive(dir, expected).saved;
}

function inspectArchive(dir, expected) {
  const { bytes, id } = readReceipt(dir, expected);
  let saved;
  try { saved = JSON.parse(bytes); } catch { throw refuse('cannot read edition.json as JSON'); }
  if (saved?.version !== 1 || !formats.includes(saved.format) || !saved.files || !saved.recipe
      || typeof saved.source !== 'string' || !saved.source.startsWith('source/') || !Array.isArray(saved.history)) throw refuse('incomplete or unknown edition.json');
  const actual = inventory(dir);
  for (const name of ['art.' + saved.format, 'index.html', 'studio.html', 'revision.cjs', saved.source, ...Object.keys(saved.files)]) {
    if (!Object.hasOwn(actual, name)) throw refuse('missing ' + name + ', restore it from the original folder');
    if (actual[name] !== saved.files[name]) throw refuse(name + ' differs from the saved edition');
  }
  for (const name of Object.keys(actual)) if (!Object.hasOwn(saved.files, name)) throw refuse('unexpected file ' + name + ' in the edition');
  const chain = ancestors(dir, saved);
  const { version, studioId, clock, fork, format, source, sourceDigest, settingsDigest, recipe, defaults, reference, change, history, scope, detail, checks, note, node, browser, files } = saved;
  return { chain, saved: { version, studioId, clock, fork, format, source, sourceDigest, settingsDigest, recipe, defaults, reference, change, history, scope, detail, checks, note, node, browser, files, id } };
}

// A version's folder holds one program to start from, its own source. Named before any code runs.
function requireOwnCopy(file, from, source) {
  let real;
  try { real = fs.realpathSync(file); } catch { return; } // loadExternal names a missing piece
  const rel = path.relative(fs.realpathSync(from), real);
  if (slash(rel) === source || path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') return;
  throw refuse('that file belongs to the saved version. Give ' + quote(path.join(from, source)) + ' to change its settings, or edit your own copy of the program outside the folder');
}

// A folder being drawn is named by its machine and process, so a later save can tell one left by a process that was stopped.
const STAGE = '.edition-' + hash(process.platform + ' ' + os.hostname()).slice(0, 8) + '-';
const ended = (pid) => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };

/**
 * A new folder in `parent` to draw in, after removing those that stopped processes left there.
 * One with an edition.json is a complete edition that only lacks its name, so it stays. A process
 * on another machine, or a folder that names none, cannot be judged from here, so it stays too.
 */
function newStage(parent) {
  for (const item of fs.readdirSync(parent, { withFileTypes: true })) {
    const pid = item.isDirectory() && item.name.startsWith(STAGE) && /^([1-9]\d*)-[a-zA-Z0-9]{6}$/.exec(item.name.slice(STAGE.length))?.[1];
    const left = path.join(parent, item.name);
    // Its process first: once that has ended, no edition.json can still arrive.
    if (!pid || !ended(Number(pid)) || fs.existsSync(path.join(left, 'edition.json'))) continue;
    try { fs.rmSync(left, { recursive: true, force: true }); } catch { /* something holds it open: a later save removes it */ }
  }
  return fs.mkdtempSync(path.join(parent, STAGE + process.pid + '-'));
}

function requireNewPath(dest) {
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw refuse('choose a new path, ' + dest + ' already exists');
  let parent = path.dirname(dest);
  while (!fs.lstatSync(parent, { throwIfNoEntry: false }) && parent !== path.dirname(parent)) parent = path.dirname(parent);
  if (!fs.lstatSync(parent).isDirectory()) throw refuse('use a real directory without links: ' + parent);
  for (let dir = fs.realpathSync(parent); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'edition.json'))) throw refuse('save outside the existing edition at ' + dir);
    if (dir === path.dirname(dir)) break;
  }
}

/** Every version a folder keeps, newest first: the folder's own, then its chain of ancestors. */
const lineage = ({ saved, chain }) => [{ receipt: 'edition.json', artwork: 'art.' + saved.format, id: saved.id, index: saved.history.length, edits: saved.change?.edits, files: saved.files }, ...chain];

/**
 * The versions a folder keeps, newest first, numbered from 1 for the first one ever saved.
 * One whose receipt is gone has no `id`: only a receipt's actual bytes tie an approval to its artwork.
 * `whole` says that the folder holds every file of that version, its program included.
 */
function versionsOf(archive) {
  const { files } = archive.saved, held = new Set(Object.values(files));
  return lineage(archive).map(({ id, artwork, index, edits, files: own }) => ({ version: index + 1, ...(id && { id }), artworkDigest: files[artwork], file: artwork,
    ...(edits && { edits }), whole: Boolean(own) && Object.values(own).every((digest) => held.has(digest)) }));
}

/** Put one version's files into `stage`, each found in `dir` by its content and named as the version's own receipt names it. */
function rebuild(dir, saved, { receipt, id, files }, stage) {
  const held = new Map(Object.entries(saved.files).map(([name, digest]) => [digest, name]));
  for (const [name, from] of [...Object.entries(files).map(([name, digest]) => [name, held.get(digest)]), ['edition.json', receipt]]) {
    // A receipt is data only: a name that would leave the folder is never written.
    if (path.posix.normalize(name) !== name || /^\/|^\.\.?(?:\/|$)|\\/.test(name) || (path.sep === '\\' && name.includes(':'))) throw refuse('the receipt names a file outside the edition, ' + name);
    const to = path.join(stage, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(dir, from), to, fs.constants.COPYFILE_EXCL);
  }
  return inspect(stage, id);
}

// The files to open, listed for a folder just saved, checked or brought back.
const outputsOf = (dir, format) => ['index.html', 'art.' + format, 'studio.html', 'strip.png', 'sound.png', 'edition.json'].map((name) => path.join(dir, name))
  .filter((file) => fs.existsSync(file)).map((file) => ({ path: file, bytes: fs.statSync(file).size }));

/**
 * Copies one version out: its whole folder, or its artwork alone when `dest` has the artwork's extension.
 * Without --version or --expect it is the folder's own version. A saved SHA-256 binds the copy to what was approved.
 */
async function restore(dir, { version, expect }, dest) {
  const archive = inspectArchive(dir), kept = versionsOf(archive);
  const { files, format } = archive.saved;
  const extension = path.extname(dest).toLowerCase();
  if (extension && extension !== '.' + format) throw refuse('--out takes a new folder, its name without an extension, for the whole version, or a .' + format + ' file for its artwork alone, got ' + path.basename(dest));
  const pool = version ? kept.filter((item) => item.version === Number(version)) : expect ? kept : kept.slice(0, 1);
  if (!pool.length) throw refuse('version ' + version + ' is not in that folder, which keeps ' + kept.map((item) => item.version).reverse().join(', '));
  const match = expect ? pool.find((item) => expect === item.id || expect === item.artworkDigest) : pool[0];
  if (!match) throw refuse('no version there matches that SHA-256, use the saved artwork SHA-256 or check the original folder');
  if (!extension && !match.whole) throw refuse('that folder keeps only the artwork of version ' + match.version + ', so give --out a .' + format + ' file');
  const { file } = match, found = { check: 'restore', version: match.version, versions: archive.saved.history.length + 1, matchedBy: !expect ? 'number' : expect === match.id ? 'receipt' : 'artwork' };
  requireNewPath(dest);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const stage = newStage(path.dirname(dest));
  try {
    if (!extension) {
      const { source } = rebuild(dir, archive.saved, lineage(archive).find((item) => item.index === match.version - 1), stage);
      requireNewPath(dest);
      await publishStage(stage, dest);
      return { ...found, artworkDigest: files[file], directory: dest, source: path.join(dest, source), outputs: outputsOf(dest, format) };
    }
    const copy = path.join(stage, path.basename(dest));
    fs.copyFileSync(path.join(dir, file), copy, fs.constants.COPYFILE_EXCL);
    const { digest, bytes } = measureFile(copy);
    if (digest !== files[file]) throw refuse('artwork changed while reading');
    // A hard link publishes the checked file in one step and cannot replace a competing output.
    fs.linkSync(copy, dest);
    return { ...found, artworkDigest: digest, outputs: [{ path: dest, bytes }] };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Preserve literal relative imports, including JSON. Never gather an entire project tree.
function snapshot(external, dir) {
  if (!fs.lstatSync(external.directory).isDirectory()) {
    throw refuse('put helpers inside the piece folder without links or installed packages before saving ' + external.entry);
  }
  const root = fs.realpathSync(external.directory);
  for (const { file, real, style } of external.modules) {
    if (style) continue;
    const rel = path.relative(root, real);
    if (path.isAbsolute(rel) || rel.split(path.sep).some((part) => ['..', 'node_modules'].includes(part))
        || path.relative(external.directory, file) !== rel || rel.includes('\\') && path.sep !== '\\') {
      throw refuse('put helpers inside the piece folder without links or installed packages before saving ' + file);
    }
    const to = path.join(dir, 'source', rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(real, to, fs.constants.COPYFILE_EXCL);
  }
  const source = 'source/' + path.basename(external.entry);
  const copy = loadExternal(source, dir);
  if (digestOf(copy) !== digestOf(external)) throw refuse('source changed while copying, save again from a stable folder');
  return source;
}

/**
 * What a changed program starts from: the values someone set in the version
 * before it. Where that version only held a default, the program's own default
 * stands, so a value changed in the code is the value drawn. A control the
 * program dropped is left behind.
 */
function carry({ recipe, defaults }, piece) {
  const params = Object.fromEntries(Object.entries(recipe.params)
    .filter(([key, value]) => Object.hasOwn(piece.params, key) && value !== defaults?.params[key]));
  return { ...recipe, params, seed: recipe.seed === defaults?.seed ? piece.seed : recipe.seed };
}

function revision(piece, source, opts, base) {
  const params = Object.create(null);
  const changed = settings(piece, opts.set || [], refuse);
  for (const [key, spec] of Object.entries(piece.params)) {
    const set = Object.hasOwn(changed, key), carried = !set && base && Object.hasOwn(base.params, key);
    const value = set ? changed[key] : carried ? base.params[key] : spec.value;
    if (carried && !(value >= spec.min && value <= spec.max)) {
      throw refuse(key + ' must be in [' + spec.min + ', ' + spec.max + '], and the version before set it to ' + value + '. Add --set ' + key + '=N');
    }
    params[key] = value;
  }
  const seed = opts.seed !== undefined ? Number(opts.seed) : base ? base.seed : piece.seed;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw refuse('invalid saved seed');
  const code = "'use strict';\nconst original = require(" + JSON.stringify('./' + source) + ");\n"
    + 'const params = { ...original.params };\n'
    + 'for (const [key, value] of Object.entries(' + JSON.stringify(params) + ')) params[key] = { ...params[key], value };\n'
    + 'const fields = Object.getOwnPropertyDescriptors(original);\n'
    + 'fields.seed = { value: ' + seed + ', enumerable: true };\n'
    + 'fields.params = { value: params, enumerable: true };\n'
    + 'module.exports = Object.create(Object.getPrototypeOf(original), fields);\n';
  return { code, seed, params };
}

const changedText = ({ edits: found }) => 'Changed: ' + (found.join(', ') || 'nothing') + '.';
const escapeHtml = (v) => String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// Only interpolate names that are literal in a shell and in the embedded script.
function studioEntry(source, piece) {
  return /^source\/[\p{L}\p{M}\p{N}_. ()-]+$/u.test(source) && Object.keys(piece.params).every((key) => /^[\p{L}\p{M}\p{N}_.][\p{L}\p{M}\p{N}_.-]*$/u.test(key))
    ? quote('./' + source) : null;
}

// A parameter named like one of the version's own settings says which it is.
const label = (k) => ['seed', 'frame', 'playhead'].includes(k.toLowerCase()) ? 'Parameter ' + k : k;
// Each version counts frames on the timeline its own program had.
const onTimeline = ({ clock }, piece) => ({ time: clock === undefined ? piece.time : clock });
const frameOf = (data, piece) => frameIndex(onTimeline(data, piece), data.recipe.t ?? 0) + 1;

/** What someone changed between two versions, as short phrases. */
function edits(record, prior, piece) {
  const now = record.recipe, before = prior.recipe, found = [];
  const step = (name, from, to) => { if (from !== to) found.push(name + ' ' + from + ' → ' + to); };
  if (record.fork) found.push('the program');
  step('Artifex', before.artifex, now.artifex);
  if (prior.clock !== undefined && !isDeepStrictEqual(record.clock, prior.clock)) found.push('the timeline');
  if (piece.time && record.format !== 'mp4') step('frame', frameOf(prior, piece), frameOf(record, piece));
  step('seed', before.seed, now.seed);
  for (const [k, v] of Object.entries(now.params)) {
    if (Object.hasOwn(before.params, k)) step(label(k), before.params[k], v);
    else found.push(label(k) + ' added at ' + v);
  }
  for (const k of Object.keys(before.params)) if (!Object.hasOwn(now.params, k)) found.push(label(k) + ' removed');
  return found;
}

function view(record, prior, piece, digest) {
  const { recipe, format, scope, reference, source } = record;
  const timed = piece.time && format !== 'mp4';
  const key = Object.keys(recipe.params).find((name) => /^[a-zA-Z_][\w.-]*$/.test(name));
  const setting = key ? '--set ' + key + '=' + recipe.params[key] : recipe.session ? '' : '--seed ' + recipe.seed;
  const entry = studioEntry(source, piece);
  const edit = setting && entry && '<h2>Make another edition</h2><p>From this folder with Artifex installed, change '
    + (key ? escapeHtml(key) + ' (' + piece.params[key].min + ' to ' + piece.params[key].max + ')' : 'the seed')
    + ' and choose a new folder. Other settings carry forward.</p>'
    + '<code>' + escapeHtml('artifex edition ' + entry + ' --from . --studio ' + record.studioId + ' ' + setting + ' --out ../next') + '</code>';
  function panel(title, data, stem) {
    const r = data.recipe;
    const file = stem + '.' + format;
    const media = format === 'mp4' ? '<video controls preload="metadata" src="' + file + '"></video>'
      : '<img src="' + file + '" alt="' + title + ' artwork">';
    const rows = [['Seed', r.seed]];
    if (timed) {
      const t = r.t ?? 0, rounded = Math.round(t * 10000) / 10000;
      rows.push(['Frame', frameOf(data, piece) + ' of ' + frameCount(onTimeline(data, piece))], ['Playhead', t === rounded ? t : '≈ ' + rounded]);
    }
    for (const [k, v] of Object.entries(r.params)) rows.push([label(k), v]);
    const sha = stem === 'art' ? digest : prior.files['art.' + format];
    const settings = rows.map(([k, v]) =>
      '<div><dt>' + escapeHtml(k) + '</dt><dd>' + escapeHtml(v) + '</dd></div>').join('');
    return '<section><h2>' + title + ' <small>' + sha.slice(0, 12) + '</small></h2>' + media + '<dl>' + settings + '</dl>'
      + '<div class="actions"><a href="' + file + '">Open ' + format.toUpperCase() + '</a>'
      + '<a href="' + (stem === 'art' ? 'studio' : 'previous') + '.html">'
      + (stem === 'art' ? 'Open studio' : 'Restore previous studio') + '</a>'
      + '<a download="' + stem + '-' + sha.slice(0, 12) + '.' + format + '" href="' + file + '">Save exact ' + title.toLowerCase() + ' file</a></div>'
      + '<details><summary>Artwork SHA-256</summary><code>' + sha + '</code>'
      + (stem === 'previous' ? 'Previous receipt SHA-256<code>' + prior.id + '</code>' : '') + '</details>'
      + (data.reference ? '<p>Reference · ' + escapeHtml(data.reference) + '</p>' : '') + '</section>';
  }
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + escapeHtml(recipe.piece) + ' · Artifex</title><style>'
    + 'body{margin:4vw auto;padding:0 5vw;max-width:72rem;font:1rem/1.6 system-ui;color:#142c32;background:#f5f4ee}'
    + 'h1,h2{line-height:1.2}h1{font-size:clamp(2rem,6vw,4rem);margin:.2em 0}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,23rem),1fr));gap:2em}'
    + 'section{border-top:2px solid}img,video{display:block;width:100%;height:min(44vh,72vw);object-fit:contain;background:white}'
    + 'dl,dl div,.actions{display:flex;gap:.5em 1em;flex-wrap:wrap}dd{margin:0;font-weight:bold}'
    + 'a,summary{color:#005d63;text-underline-offset:.22em}summary{cursor:pointer}details{margin:1em 0}:focus-visible{outline:3px solid}body{overflow-wrap:anywhere}'
    + 'small{letter-spacing:.15em}h2 small{font:normal .85rem monospace;color:#456066}code{display:block;padding:.8em;background:#e2ebe7;user-select:all}</style>'
    + '<small>ARTIFEX / LOCAL EDITION ' + record.studioId.slice(0, 8) + '</small><h1>' + escapeHtml(recipe.piece) + '</h1>'
    + (record.change ? '<strong>' + escapeHtml(changedText(record.change)) + '</strong><p>' + escapeHtml(describe(record.change, 'the previous version')) + '</p>' : '') + '<p>Replay of this edition · ' + escapeHtml(scope) + '</p>'
    + '<main>' + (prior ? panel('Previous', prior, 'previous') : '') + panel('Current', record, 'art') + '</main>'
    + (prior ? '<p>To bring the previous version back whole, byte for byte, without running code. Add --expect with the artwork or receipt SHA-256 saved at approval to prove it is the one approved.</p>'
      + '<code>artifex edition --restore . --version ' + record.history.length + ' --out ../version-' + record.history.length + '</code>' : '')
    + (edit || '')
    + (record.settingsDigest ? '<p>The imported file provided settings. Replay checked the new artwork. Its embedded source details may differ from the imported file.</p>' : '')
    + (recipe.session ? '<p>Revise a recording with --set to keep the input log and seed.</p>'
      : entry && !piece.play ? '<p>Open the studio and choose <b>Copy edition command</b>. Run it from this folder with Artifex installed to keep the selected ' + (timed ? 'still and ' : '') + 'controls in a new sibling folder.</p>'
      : '<p>For another edition, export from the studio and use --settings with that file and --from with this folder. Stills keep the selected frame. Films cover the full timeline.</p>')
    + '<p>Editable source · ' + escapeHtml(source) + ' · Artifex ' + escapeHtml(recipe.artifex) + ' · <a href="edition.json">File inventory and history</a></p>'
    + '<p>Keep this folder private. Only open trusted code. ' + (reference || prior?.reference ? 'References are labels. ' : '') + 'Keep approval evidence separately.</p></html>';
}

// Everything the earlier folder holds, so any version can come back whole: the
// files its page and its chain read by name, then every other content once.
function historyCopies(from, { saved, chain }, limit) {
  const { format, files, id } = saved;
  const names = [['art.' + format, 'previous.' + format], ['studio.html', 'previous.html'], ['edition.json', 'previous.json']];
  for (const { receipt, artwork, index } of chain) {
    const stem = 'archive/' + index;
    if (receipt) names.push([receipt, stem + '.json']);
    names.push([artwork, stem + '.' + format]);
  }
  const named = new Set(names.map(([name]) => files[name] ?? id));
  for (const [name, digest] of Object.entries(files)) {
    if (named.has(digest)) continue;
    named.add(digest);
    names.push([name, keptName(digest)]);
  }
  let total = 0;
  const copies = names.map(([name, to]) => {
    const file = path.join(from, name);
    const size = fs.statSync(file).size;
    total += size;
    return { file, to, size, digest: files[name] ?? id };
  });
  if (total > limit) throw refuse('history needs ' + total + ' bytes, above the ' + limit + ' byte limit. Keep the original folder or raise --history-bytes');
  return copies;
}

const jsonLine = (text) => { try { return JSON.parse(text.trim().split('\n').at(-1)); } catch { return null; } };
const withFailures = (checks) => ({ ...checks, failed: failures(checks) });

/** The end of what `stream` says, at least its last `limit` bytes when it says more. */
async function endOf(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.length;
    while (size - chunks[0].length >= limit) size -= chunks.shift().length;
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Run one of the tools in its own process. A piece may print any amount: only the end is kept, where the record and the refusal are. */
async function runTool(args) {
  const child = childProcess.spawn(process.execPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const [stdout, stderr, [status]] = await Promise.all([endOf(child.stdout, 2 ** 24), endOf(child.stderr, 2 ** 16), once(child, 'close')]);
  return { status, stdout, stderr };
}

async function build(opts, cwd, dir, prior, copies) {
  const external = loadExternal(opts.piece, cwd);
  const time = external.piece.time;
  const clock = time ? { duration: time.duration, hz: time.hz, loop: !!time.loop } : null;
  const changed = Boolean(prior) && prior.sourceDigest !== digestOf(external);
  const source = snapshot(external, dir);
  if (opts.session && !external.piece.play) throw refuse('--session needs an interactive piece');
  if (changed) {
    const own = quote(path.resolve(cwd, opts.from, prior.source));
    if (prior.recipe.session) throw refuse('a recording keeps the program it was played on, so give ' + own + ' and --set');
    if (opts.settings) throw refuse('the program changed too. Save it first without --settings, or give ' + own + ' with them');
    if (prior.clock === undefined) throw refuse('this older folder has no saved timeline. Save it once from ' + own + ' before changing the program');
  }
  if (prior) {
    if (prior.recipe.session && (opts.seed !== undefined || opts.settings)) throw refuse('use --set to revise a recording while preserving its seed and input log');
  }
  const entry = path.join(dir, 'revision.cjs');
  let base = changed ? carry(prior, external.piece) : prior?.recipe, saved, recording, settingsDigest, still, note;
  if (opts.settings) {
    const bytes = fs.readFileSync(path.resolve(cwd, opts.settings));
    const { manifest, type } = replayMod.manifestOf(bytes, opts.settings);
    settingsDigest = hash(bytes);
    const archived = prior && !prior.fork && prior.history.length && settingsDigest === prior.files['previous.' + prior.format];
    const matching = manifest.sourceDigest === (prior ? base.sourceDigest : digestOf(external));
    if (manifest.artifex !== VERSION && manifest.piece === external.piece.name) {
      const params = Object.fromEntries(Object.entries(manifest.params ?? {}).filter(([key]) => Object.hasOwn(external.piece.params, key)));
      const frame = external.piece.time && type !== 'mp4' && Number.isFinite(manifest.t) ? ' --frame ' + (frameIndex(external.piece, manifest.t) + 1) : '';
      throw refuse(opts.settings + ' was made by artifex ' + JSON.stringify(manifest.artifex) + ' and this is ' + VERSION + ', so give its settings yourself: ' + recipeOptions({ seed: manifest.seed, params }) + frame);
    }
    if (manifest.artifex !== VERSION || manifest.piece !== external.piece.name || !manifest.sourceDigest
      || (!matching && !archived) || manifest.session || (!prior && !['svg', 'png'].includes(type))) {
      throw refuse('use a still from the same source or an export from the matching edition studio for --settings. To copy the exact file, use --restore with the saved SHA-256');
    }
    still = type;
    base = manifest;
    const [was, now] = [manifest, { size: external.piece.size }].map(({ size, scale = 1 }) => size.w * scale + ' x ' + size.h * scale);
    if (was !== now && type !== 'mp4') note = 'The imported file was drawn at ' + was + '. An edition\'s still is drawn at the piece\'s own size, ' + now + '.';
  }
  // A piece with a timeline is saved as its film, unless one frame of it is asked for.
  const format = opts.format || prior?.format || still || (opts.session || (time && !opts.frame) ? 'mp4' : external.piece.outputs.includes('vector') ? 'svg' : 'png');
  if (prior && prior.format !== format) throw refuse('keep the same format for comparison');
  if (opts.workers && format !== 'mp4') throw refuse('--workers share the frames of a film, and this edition is one ' + format.toUpperCase());
  if (opts.frame) {
    if (!external.piece.time || format === 'mp4' || prior?.recipe.session) throw refuse('--frame requires a timed still without a recording');
    if (Number(opts.frame) > frameCount(external.piece)) throw refuse('--frame must be from 1 to ' + frameCount(external.piece));
  }
  if (opts.session || prior?.recipe.session) {
    const sessionFile = prior?.recipe.session?.file;
    if (!opts.session && (typeof sessionFile !== 'string' || !sessionFile || path.basename(sessionFile) !== sessionFile
        || sessionFile.includes('/') || sessionFile.includes('\\') || !Object.hasOwn(prior.files, sessionFile))) {
      throw refuse('the previous edition names no saved recording file');
    }
    const input = opts.session ? path.resolve(cwd, opts.session) : path.resolve(cwd, opts.from, sessionFile);
    const bytes = fs.readFileSync(input);
    if (prior && hash(bytes) !== prior.files[sessionFile]) throw refuse('the recording changed while copying');
    saved = JSON.parse(bytes);
    require('../core/play.js').checkSession(external.piece, saved);
    // A session the version before played by itself names that folder's own copy of the program.
    if (saved.sourceDigest !== undefined && ![digestOf(external), prior?.recipe.sourceDigest].includes(saved.sourceDigest)) throw refuse('recording source differs, supply the original piece');
    const params = Object.fromEntries(Object.entries(external.piece.params).map(([k, v]) => [k, saved.params[k] ?? v.value]));
    base = { seed: saved.seed, params };
  }
  const next = revision(external.piece, source, opts, base);
  fs.writeFileSync(entry, next.code);
  if (saved) {
    recording = path.join(dir, 'recording.session.json');
    fs.writeFileSync(recording, JSON.stringify({ ...saved, params: next.params, ...(saved.sourceDigest !== undefined && { sourceDigest: digestOf(external) }) }));
  }
  const at = opts.frame ? (Number(opts.frame) - 1) / frameDen(external.piece) : base?.t ?? 0;
  if (!Number.isFinite(at) || at < 0 || at > 1) throw refuse('invalid saved playhead');
  if (changed && at && !opts.frame && time && !isDeepStrictEqual(clock, prior.clock)) {
    throw refuse('the timeline changed, so name the frame to save with --frame, from 1 to ' + frameCount(external.piece));
  }
  const t = external.piece.time && !saved ? frameT(external.piece, at) : 0;
  const studioId = randomBytes(16).toString('hex');
  const studio = html(bundle(loadExternal(entry)), {
    studioId,
    count: 1, script: t ? 'window.__artifex.setT(' + t + ');' : '',
    edition: !saved && !external.piece.play && studioEntry(source, external.piece), editionFilm: format === 'mp4',
  });
  checkParses(studio);
  fs.writeFileSync(path.join(dir, 'studio.html'), studio);
  const art = 'art.' + format;
  const tool = format === 'mp4' ? 'film-cli.js' : 'still-cli.js';
  const args = [path.join(__dirname, tool), entry, '--out', path.join(dir, art)];
  if (recording) args.push('--session', recording);
  if (opts.workers) args.push('--workers', opts.workers);
  if (opts['timeout-ms']) args.push('--timeout-ms', opts['timeout-ms']);
  if (format !== 'mp4' && external.piece.time && !saved) args.push('--at', String(frameIndex(external.piece, t) / external.piece.time.hz));
  // A session's frames are checked by their replay alone.
  const played = saved || (external.piece.play && format === 'mp4');
  if (format !== 'svg') args.push('--json', ...(played ? [] : ['--check=strip']));
  const result = await runTool(args);
  // The last line is the record, whatever the piece itself printed. A fact that fails the check, such as an empty frame, is told and never stops the save.
  const drawn = format === 'svg' ? null : jsonLine(result.stdout);
  if (result.status !== 0 && !drawn?.checks?.failed.length) throw refuse(result.stderr.trim() || 'export failed');
  // Whoever asked for workers is told when they did not draw it all: the report that says so is not kept.
  if (opts.workers && drawn.oneThread) {
    const who = drawn.workers < 2 ? 'One thread drew the film' : drawn.workerRedraws + ' of its frames were drawn again on one thread';
    note = [note, who + ', because ' + drawn.oneThread + '.'].filter(Boolean).join(' ');
  }
  const { ms, ...checks } = format === 'svg' ? withFailures(svgFacts(fs.readFileSync(path.join(dir, art), 'utf8')))
    : drawn.checks ?? (format === 'mp4' ? withFailures(exportFacts(drawn, drawn.decoded)) : {});
  // The report names the temporary directory, so the receipt keeps its facts. A film's strip and its soundtrack's picture stay, to look at.
  fs.rmSync(path.join(dir, art + '.json'), { force: true });
  for (const name of ['strip.png', 'sound.png']) {
    const file = path.join(dir, art + '.' + name);
    if (format === 'mp4' && fs.existsSync(file)) fs.renameSync(file, path.join(dir, name));
    else fs.rmSync(file, { force: true });
  }
  const checked = await replayMod.replay(art, { piece: entry, cwd: dir, ...(opts['timeout-ms'] && { browser: { timeoutMs: Number(opts['timeout-ms']) } }) });
  if (!checked.match) throw refuse((checked.unread === undefined ? 'redraw differs, ' : 'the film was not compared to its end, ') + checked.detail);
  const scope = format === 'svg' ? 'SVG matched byte for byte.'
    : format === 'png' ? 'PNG matched within pixel tolerances (up to 4 levels on 0.2% of pixels).'
      : 'MP4 matched sampled frames (up to 24 at 240 px wide) and the soundtrack when present. Review the full film separately.';
  const history = prior ? [...prior.history, historyRow(prior)] : [];
  // Bind inherited files to the parent's hashes. The staged inspection checks the copies themselves.
  const files = inventory(dir), own = new Set(Object.values(files));
  for (const { file, to, size, digest } of copies) {
    // A file this version did not change is here already.
    if (to === keptName(digest) && own.has(digest)) continue;
    const copied = path.join(dir, to);
    fs.mkdirSync(path.dirname(copied), { recursive: true });
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size !== size) throw refuse('previous edition changed while copying');
    fs.copyFileSync(file, copied, fs.constants.COPYFILE_EXCL);
    files[to] = digest;
  }
  const record = {
    version: 1, studioId, clock, ...(changed && { fork: true }), format, source, sourceDigest: digestOf(external), recipe: checked.manifest,
    defaults: { seed: external.piece.seed, params: Object.fromEntries(Object.entries(external.piece.params).map(([k, v]) => [k, v.value])) },
    ...(settingsDigest && { settingsDigest }),
    reference: opts.reference ?? null, history, scope, detail: checked.detail, ...(checks.failed && { checks }), ...(note && { note }), node: process.version,
    ...(checked.browser && { browser: checked.browser }),
  };
  if (prior) record.change = { edits: edits(record, prior, external.piece), ...await compareFiles(format, path.join(dir, 'previous.' + format), path.join(dir, art), { width: external.piece.size.w }) };
  const page = view(record, prior, external.piece, files[art]);
  fs.writeFileSync(path.join(dir, 'index.html'), page);
  files['index.html'] = hash(page);
  fs.writeFileSync(path.join(dir, 'edition.json'), JSON.stringify({ ...record, files }, null, 2) + '\n');
}

async function publishStage(stage, dir) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(stage, dir);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt >= 10
          || fs.lstatSync(dir, { throwIfNoEntry: false })) {
        throw error;
      }
      await delay(50 * (attempt + 1));
    }
  }
}

async function main(args = process.argv.slice(2), cwd = callerDirectory(), print = console.log, beforePublish) {
  const opts = optionsOf(args);
  if (opts.help) return print(opts.json ? success('edition', { usage: USAGE, examples }) : [USAGE, '', ...examples].join('\n'));
  const dir = path.resolve(cwd, opts.check || opts.out);
  if (opts.restore) {
    const result = await restore(path.resolve(cwd, opts.restore), opts, dir);
    const next = result.directory && hint('edition', quote(result.source), '--from', quote(dir), '--set', 'key=value', '--out', '"<new folder>"');
    print(opts.json ? success('edition', { ...result, ...(next && { next }) }) : 'edition: copied version ' + result.version + ' of ' + result.versions + ' to ' + dir
      + (result.directory ? ', its whole folder' : '') + (result.matchedBy === 'number' ? ', as the folder recorded it' : ', matching the ' + result.matchedBy + ' SHA-256 you gave')
      + '. No piece code ran.\nArtwork SHA-256: ' + result.artworkDigest + (next ? '\nTo change it, run ' + next + ', or give your own edited copy of that program' : ''));
    return result;
  }
  let saved, versions;
  if (opts.check) {
    const archive = inspectArchive(dir, opts.expect);
    saved = archive.saved;
    versions = versionsOf(archive);
  } else {
    const from = opts.from && path.resolve(cwd, opts.from);
    const archive = from && inspectArchive(from, opts.expect);
    const prior = archive?.saved;
    const copies = archive ? historyCopies(from, archive, Number(opts['history-bytes'] ?? 2 ** 30)) : [];
    if (opts.studio) {
      if (opts.studio !== prior.studioId) throw refuse('this command belongs to edition ' + opts.studio.slice(0, 8)
        + '. Match that number in index.html and run it in the original edition folder. For previous.html, use the earlier folder');
      if (path.resolve(cwd, opts.piece) !== path.resolve(cwd, opts.from, prior.source)) throw refuse('use the source path from the copied command in the original edition folder');
    }
    if (prior) requireOwnCopy(path.resolve(cwd, opts.piece), from, prior.source);
    requireNewPath(dir);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const stage = newStage(path.dirname(dir));
    let whole = false;
    try {
      await build(opts, cwd, stage, prior, copies);
      saved = inspect(stage);
      if (beforePublish) {
        await beforePublish({ ...saved, directory: stage });
        saved = inspect(stage, saved.id);
      }
      if (prior) inspect(from, prior.id);
      whole = true;
      requireNewPath(dir);
      await publishStage(stage, dir);
    } catch (error) {
      // Drawn, replayed and checked: only its name is missing, so the work is kept.
      if (whole) throw new Error('edition: could not name the new folder ' + dir + ' (' + (error.code || 'something took that path meanwhile') + '). The edition is whole at ' + stage + '; ' + (error.code ? 'close what holds it, then rename it' : 'rename it to a path that is free'), { cause: error });
      fs.rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      throw error;
    }
  }
  const file = (name) => path.join(dir, name);
  const back = saved.history.length && hint('edition', '--restore', quote(dir), '--version', String(saved.history.length), '--out', '"<new folder>"');
  const redraw = hint('replay', quote(file('art.' + saved.format)), '--piece', quote(file('revision.cjs')), '--json');
  const summary = opts.check ? 'Inventory matches' + (opts.expect ? ' the pinned receipt' : ' the local receipt') + '. No piece code ran. Artwork was not redrawn.' : saved.scope;
  const record = {
    artworkDigest: saved.files['art.' + saved.format], previousArtworkDigest: saved.files['previous.' + saved.format],
    ...saved, ...(versions && { versions }), directory: dir, check: opts.check ? 'inventory' : 'replay', pinned: Boolean(opts.check && opts.expect), ...(opts.from && opts.expect && { pinnedParent: opts.expect }), summary,
    redraw, outputs: outputsOf(dir, saved.format),
  };
  print(opts.json ? success('edition', record) : [
    'edition: ' + summary,
    ...(saved.change && !opts.check ? [changedText(saved.change), describe(saved.change, path.basename(path.resolve(cwd, opts.from)))] : []),
    ...(saved.checks ? [checkLine('edition', saved.checks)] : []), ...(saved.note ? [saved.note] : []),
    ...(saved.format === 'mp4' ? [['strip.png', 'Its frames'], ['sound.png', 'Its soundtrack']].filter(([name]) => Object.hasOwn(saved.files, name)).map(([name, what]) => what + ': ' + file(name)) : []),
    'View ' + file('index.html'), 'Artwork SHA-256: ' + record.artworkDigest,
    ...(versions ? ['Versions in this folder, newest first:', ...versions.map(({ version, artworkDigest, edits }) =>
      '  ' + version + '  ' + artworkDigest.slice(0, 12) + '  ' + (edits ? edits.join(', ') || 'no change' : version === 1 ? 'the first' : 'changes not recorded'))] : []),
    'Keep this folder private. Save the receipt SHA-256 separately: ' + saved.id,
    ...(opts.check ? [] : ['For a change, edit the piece or add --set key=value, then run ' + hint('edition', quote(path.resolve(cwd, opts.piece)), '--from', quote(dir), '--out', '"<new folder>"')]),
    ...(back ? ['To bring an earlier version back whole, run ' + back + '. For its artwork alone, name a new .' + saved.format + ' file'] : []),
    'After reviewing the source, redraw with ' + redraw,
  ].join('\n'));
  return record;
}

module.exports = { main, inspect, checkReceipt, optionsOf, carry, USAGE };
if (require.main === module) cli(main);
