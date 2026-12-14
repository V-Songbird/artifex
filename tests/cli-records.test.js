'use strict';

// --json on every delivery tool: exactly one compact line on stdout, a success
// record { ok: true, tool, piece, seed, outputs, ms, ... } or a refusal record
// { ok: false, error: { code, message, ... } } with exit 1, the refusal's prose
// kept on stderr.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-records-home-'));
process.env.ARTIFEX_HOME = HOME;
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

/** `node <file> ...args` from `cwd`, resolving to { status, stdout, stderr }. */
const run = (file, args, cwd = ROOT) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(ROOT, file), ...args], { cwd, env: { ...process.env, INIT_CWD: cwd } }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
});

/** The one line `stdout` holds, parsed. */
function only(stdout) {
  const lines = stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'exactly one line on stdout, got ' + JSON.stringify(stdout.slice(0, 400)));
  assert.doesNotMatch(lines[0], /\n|^\s|\{\s+"/, 'compact');
  return JSON.parse(lines[0]);
}

const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-records-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Capture console.log and console.error while `fn` runs. */
async function captured(t, fn) {
  const out = [], err = [];
  t.mock.method(console, 'log', (line) => out.push(String(line)));
  t.mock.method(console, 'error', (line) => err.push(String(line)));
  try { await fn(); } finally { t.mock.restoreAll(); }
  return { out, err };
}

/** A plain 8-bit RGB PNG of `w` by `h`. */
function plainPng(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]), len = Buffer.alloc(4), sum = Buffer.alloc(4);
    len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w * 3 }, (_, i) => (i * 40 + y * 90) % 256)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test('an unknown option under --json is a refusal record naming the closest flag, the prose staying on stderr', async () => {
  const cases = [
    ['tools/still-cli.js', ['specimen', '--sed', '3'], 'still', '--sed', '--seed'],
    ['tools/film-cli.js', ['drift', '--bitrat', '9'], 'film', '--bitrat', '--bitrate'],
    ['tools/build-page.js', ['--playr'], 'page', '--playr', '--player'],
    ['tools/stitch.js', ['a.mp4', 'b.mp4', '-o', 'c.mp4', '--join'], 'stitch', '--join', '--joins'],
    ['tools/image.js', ['a.png', '--chanels', '3'], 'image', '--chanels', '--channels'],
    ['tools/measure-reference.js', ['a.png', '--color', '3'], 'measure', '--color', '--colors'],
    ['tools/replay.js', ['a.svg', '--sed', '2'], 'replay', '--sed', '--seed'],
    ['tools/flash-cli.js', ['readout', '--frm', '1'], 'flashes', '--frm', '--from'],
  ];
  const runs = await Promise.all(cases.map(([file, args]) => run(file, [...args, '--json'])));
  cases.forEach(([, , tool, got, hint], i) => {
    const r = runs[i];
    assert.equal(r.status, 1, tool);
    assert.deepEqual(only(r.stdout), { ok: false, error: { code: 'unknown-option', message: `${tool}: unknown option ${got}`, got, hint } }, tool);
    assert.match(r.stderr, new RegExp(`^${tool}: unknown option ${got}\\nusage: [^\\n]+\\n$`), tool + ' keeps its prose on stderr');
  });
});

test('without --json a refusal prints nothing on stdout', async () => {
  const r = await run('tools/still-cli.js', ['specimen', '--sed', '3']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^still: unknown option --sed\nusage: /);
});

test('seeds --inspect prints its sheet as JSON, so a refusal under it is one record on stdout without --json', async (t) => {
  const flag = await run('tools/contact-sheet.js', ['drift', '--inspect', '--sed', '3']);
  assert.equal(flag.status, 1);
  assert.deepEqual(only(flag.stdout), { ok: false, error: { code: 'unknown-option', message: 'seeds: unknown option --sed', got: '--sed', hint: '--seed' } });
  assert.match(flag.stderr, /^seeds: unknown option --sed\nusage: [^\n]+\n$/, 'the prose stays on stderr');
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'bad.cjs'), "module.exports = { name: 'bad', size: { w: 10, h: 10 }, draw() {}, bogusKey: 1 };\n");
  const contract = await run('tools/contact-sheet.js', ['./bad.cjs', '--inspect'], dir);
  assert.equal(contract.status, 1);
  const { error } = only(contract.stdout);
  assert.deepEqual([error.code, error.path, error.got], ['unknown-key', '', ['bogusKey']]);
  assert.ok(contract.stderr.startsWith(error.message), 'the prose names the same refusal');
});

test('a refusal the piece contract makes carries its code, path, expected and got', () => {
  const { failure } = require('../tools/record.js');
  const { validate } = require('../core/piece.js');
  let thrown;
  try { validate({ name: 'bad', size: { w: 10, h: 10 }, draw() {}, bogusKey: 1 }); } catch (e) { thrown = e; }
  const error = failure(thrown);
  assert.equal(error.code, 'unknown-key');
  assert.equal(error.path, '');
  assert.deepEqual(error.got, ['bogusKey']);
  assert.ok(Array.isArray(error.expected) && error.expected.includes('draw'));
  assert.equal(error.message, thrown.message);
  assert.equal(failure(Object.assign(new Error('gone'), { code: 'ENOENT' })).code, 'ENOENT', 'a system error keeps its own code');
});

test('an external piece the contract refuses keeps its diagnostic through loadExternal', async (t) => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'bad.cjs'), "module.exports = { name: 'bad', size: { w: 10, h: 10 }, draw() {}, bogusKey: 1 };\n");
  const r = await run('tools/still-cli.js', ['./bad.cjs', '--out', 'bad.svg', '--json'], dir);
  assert.equal(r.status, 1);
  const { error } = only(r.stdout);
  assert.deepEqual([error.code, error.path, error.got], ['unknown-key', '', ['bogusKey']]);
  assert.ok(error.expected.includes('draw'));
  assert.match(error.message, /^piece: invalid module .*bad\.cjs: unknown key\(s\): bogusKey/);
  assert.ok(r.stderr.startsWith(error.message), 'the prose names the same refusal');
});

test('a refusal that is not an unknown option is code refused, with its cause as the message', async () => {
  const r = await run('tools/still-cli.js', ['specimen', '--seed', '1.5', '--json']);
  assert.equal(r.status, 1);
  assert.deepEqual(only(r.stdout), { ok: false, error: { code: 'refused', message: 'still: --seed takes a whole number from 0 to 4294967295, got 1.5' } });
});

test('still --json: an SVG drawn in Node is one success record naming the file, its bytes and box', async (t) => {
  const dir = scratch(t);
  const r = await run('tools/still-cli.js', ['refit', '--box', '405x720', '--seed', '3', '--at', '1', '--out', 'frame.svg', '--json'], dir);
  assert.equal(r.status, 0, r.stderr);
  const rec = only(r.stdout);
  const file = path.join(dir, 'frame.svg');
  assert.equal(rec.ok, true);
  assert.equal(rec.tool, 'still');
  assert.equal(rec.piece, 'refit');
  assert.equal(rec.seed, 3);
  assert.deepEqual(rec.outputs, [{ path: file, bytes: fs.statSync(file).size, width: 405, height: 720 }]);
  assert.equal(typeof rec.ms.total, 'number');
  assert.match(r.stderr, /^still: .*frame\.svg: refit seed 3/, 'the prose line moves to stderr');
});

test('still --json with the browser stood in: a PNG at its scale, and the stroke log in the record', async (t) => {
  const { main } = require('../tools/still-cli.js');
  const dir = scratch(t);
  const monotony = [{ calls: 2, stroke: 0, paint: 2, narrowness: { length: 1 }, mean: 1, short: 0 }];
  const draw = async () => ({ bytes: Buffer.from('png'), manifest: { piece: 'specimen', seed: 4 }, monotony });
  const { out, err } = await captured(t, () => main(['specimen', '--scale', '2', '--out', 'a.png', '--json'], draw, dir));
  const rec = only(out.join('\n'));
  const size = require('../core/piece.js').validate(require('../examples/index.js').specimen).size;
  assert.deepEqual([rec.tool, rec.piece, rec.seed], ['still', 'specimen', 4]);
  assert.deepEqual(rec.outputs, [{ path: path.join(dir, 'a.png'), bytes: 3, width: size.w * 2, height: size.h * 2 }]);
  assert.deepEqual(rec.monotony, monotony);
  assert.equal(err.length, 2, 'the path line and the stroke log line go to stderr');
});

test('film --json: the record holds what its .mp4.json sidecar holds, the film as its first output', async (t) => {
  const { main } = require('../tools/film-cli.js');
  const dir = scratch(t);
  const report = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, encodeWaitMs: 4, soundMs: 5, totalMs: 3, realtime: 0.33, manifest: { piece: 'drift', seed: 7 } };
  const { out, err } = await captured(t, () => main(['drift', '--out', 'c.mp4', '--json'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a') }), dir));
  const rec = only(out.join('\n'));
  const sidecar = JSON.parse(fs.readFileSync(path.join(dir, 'c.mp4.json'), 'utf8'));
  for (const [k, v] of Object.entries(sidecar)) if (k !== 'piece') assert.deepEqual(rec[k], v, k);
  assert.deepEqual([rec.ok, rec.tool, rec.piece, rec.seed], [true, 'film', 'drift', 7]);
  assert.deepEqual(rec.outputs[0], { path: path.join(dir, 'c.mp4'), bytes: 1, width: 1920, height: 1080, frames: 24, seconds: 1 });
  assert.deepEqual(rec.outputs[1], { path: path.join(dir, 'c.mp4.json'), bytes: fs.statSync(path.join(dir, 'c.mp4.json')).size });
  assert.deepEqual(rec.ms, { total: 3, draw: 2, convert: 1, encodeWait: 4, sound: 5 });
  assert.match(err[0], /^film: .*c\.mp4: /, 'the summary line moves to stderr');
});

test('page --json: the page written for an external piece, with its module count', async (t) => {
  const dir = scratch(t);
  fs.copyFileSync(path.join(ROOT, 'tools', 'fixtures', 'flash-film.cjs'), path.join(dir, 'flash-film.cjs'));
  const r = await run('tools/build-page.js', ['./flash-film.cjs', '--json'], dir);
  assert.equal(r.status, 0, r.stderr);
  const rec = only(r.stdout);
  assert.deepEqual([rec.ok, rec.tool, rec.piece, rec.seed], [true, 'page', 'flash-film', null]);
  assert.equal(rec.outputs.length, 1);
  assert.equal(rec.outputs[0].bytes, fs.statSync(rec.outputs[0].path).size);
  assert.match(rec.outputs[0].path, /flash-film-page\.html$/);
  assert.equal(typeof rec.modules, 'number');
  assert.equal(typeof rec.ms.total, 'number');
});

test('stitch --json: the joined film with its frames, seconds and box', async (t) => {
  const { main } = require('../tools/stitch.js');
  const { validate, solve } = require('../core/piece.js');
  const { exportFilm } = require('../core/film.js');
  const { nullSurface } = require('../tools/bench.js');
  const { fakeAudio, fakeCodecs, fakeCanvas } = require('./fake-media.js');
  const dir = scratch(t);
  const piece = validate({ name: 's', size: { w: 32, h: 24 }, seed: 5, time: { duration: 0.2, hz: 30 }, draw(g, s, tt) { g.fillRect(0, 0, 32 * tt + 1, 24); } });
  const c = fakeCodecs();
  let clock = 0;
  const env = { VideoEncoder: c.VideoEncoder, VideoFrame: c.VideoFrame, AudioEncoder: c.AudioEncoder, AudioData: c.AudioData, OfflineAudioContext: fakeAudio().Context, createCanvas: (w, h) => fakeCanvas({ width: w, height: h }, nullSurface), now: () => (clock += 1), pause: async () => {} };
  const bytes = (await exportFilm(piece, solve(piece, piece.seed), env, {})).bytes;
  fs.writeFileSync(path.join(dir, 'a.mp4'), bytes);
  fs.writeFileSync(path.join(dir, 'b.mp4'), bytes);
  const { out } = await captured(t, () => main(['a.mp4', 'b.mp4', '-o', 'j.mp4', '--json'], dir));
  const rec = only(out.join('\n'));
  assert.deepEqual([rec.ok, rec.tool, rec.piece, rec.seed, rec.scenes], [true, 'stitch', null, null, 2]);
  const [o] = rec.outputs;
  assert.deepEqual([o.path, o.bytes, o.width, o.height, o.frames], [path.join(dir, 'j.mp4'), fs.statSync(path.join(dir, 'j.mp4')).size, 32, 24, 12]);
  assert.equal(typeof o.seconds, 'number');
});

test('image and measure --json: the module or report written, with its pixel size', async (t) => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'grid.png'), plainPng(4, 2));
  const noEdge = async () => { throw new Error('a plain PNG never opens Edge'); };
  const image = await captured(t, () => require('../tools/image.js').main(['grid.png', '--source', 'code', '--rights', 'MIT', '--json'], dir, noEdge));
  const rec = only(image.out.join('\n'));
  const file = path.join(dir, 'grid.image.js');
  assert.deepEqual([rec.ok, rec.tool, rec.channels], [true, 'image', 3]);
  assert.deepEqual(rec.outputs, [{ path: file, bytes: fs.statSync(file).size, width: 4, height: 2 }]);
  assert.match(rec.digest, /^fnv1a32:/);

  const measured = await captured(t, () => require('../tools/measure-reference.js').main(['grid.png', '--out', 'm.json', '--json'], dir));
  const m = only(measured.out.join('\n'));
  assert.deepEqual([m.ok, m.tool, m.size], [true, 'measure', { w: 4, h: 2 }]);
  assert.deepEqual(m.outputs, [{ path: path.join(dir, 'm.json'), bytes: fs.statSync(path.join(dir, 'm.json')).size, width: 4, height: 2 }]);
  assert.equal(typeof m.colours, 'number');
  const bare = await captured(t, () => require('../tools/measure-reference.js').main(['grid.png', '--json'], dir));
  const b = only(bare.out.join('\n'));
  assert.deepEqual([b.ok, b.outputs], [true, []]);
  assert.ok(Array.isArray(b.colours), 'without --out the report itself is the record');
});

test('replay and flashes --json: one compact line with ok and tool', async (t) => {
  const result = { file: 'a.svg', type: 'svg', manifest: { piece: 'a', seed: 3 }, match: true, detail: 'identical' };
  const replayed = await captured(t, () => require('../tools/replay.js').main(['a.svg', '--json'], async () => result));
  assert.deepEqual(only(replayed.out.join('\n')), { ok: true, tool: 'replay', ...result });
  const dir = scratch(t);
  const stub = { piece: 'readout', seed: 1, width: 10, height: 10, scale: 1, hz: 20, frames: 2, totalFrames: 2, from: 0, to: 0.1, drawMs: 1, flashMs: 1, totalMs: 2, general: 0, red: 0, worst: null, over: [] };
  const counted = await captured(t, () => require('../tools/flash-cli.js').main(['readout', '--json'], async () => ({ browser: 'Edge/1', result: stub }), dir));
  const rec = only(counted.out.join('\n'));
  assert.deepEqual([rec.ok, rec.tool, rec.general, rec.browser], [true, 'flashes', 0, 'Edge/1']);
});

test('record.js failure strips multi-line usage blocks, handles =values for hints and handles non-Error throws safely', async (t) => {
  const { failure, cli } = require('../tools/record.js');
  const multiUsage = 'usage: node tools/parity.js --a <backend> --b <backend> [--pieces <name,...>] [--timeout-ms N] [--json]\n  a backend is edge or path';
  const multi = failure(new Error('parity: unknown option --piec\n' + multiUsage));
  assert.deepEqual(multi, { code: 'unknown-option', message: 'parity: unknown option --piec', got: '--piec', hint: '--pieces' });

  const eq = failure(new Error('still: unknown option --sed=3\nusage: artifex still <piece> [--seed n] [--edge PATH] [--json]'));
  assert.deepEqual(eq, { code: 'unknown-option', message: 'still: unknown option --sed=3', got: '--sed=3', hint: '--seed' });

  const errLines = [], outLines = [];
  const savedExit = process.exitCode;
  t.mock.method(console, 'error', (line) => errLines.push(String(line)));
  try {
    cli(() => { throw 'raw string failure'; }, ['--json'], (line) => outLines.push(String(line)));
  } finally {
    process.exitCode = savedExit;
    t.mock.restoreAll();
  }
  assert.deepEqual(errLines, ['raw string failure']);
  assert.deepEqual(only(outLines[0]), { ok: false, error: { code: 'refused', message: 'raw string failure' } });
});

test('film, styles, stitch and page emit compact JSON usage records for --help --json with empty stderr', async () => {
  const cases = [
    ['tools/film-cli.js', ['--help', '--json'], 'film', /^usage: artifex film /],
    ['tools/styles.js', ['--help', '--json'], 'styles', /^usage: artifex styles /],
    ['tools/styles.js', ['pack', '--help', '--json'], 'styles', /^usage: artifex styles pack /],
    ['tools/stitch.js', ['--help', '--json'], 'stitch', /^usage: artifex stitch /],
    ['tools/build-page.js', ['--help', '--json'], 'page', /^usage: artifex page /],
  ];
  const runs = await Promise.all(cases.map(([file, args]) => run(file, args)));
  cases.forEach(([, , tool, pattern], i) => {
    const r = runs[i];
    assert.equal(r.status, 0, `${tool}: ${r.stderr}`);
    assert.equal(r.stderr, '', `${tool} keeps stderr empty on --help --json`);
    const rec = only(r.stdout);
    assert.equal(rec.ok, true, tool);
    assert.equal(rec.tool, tool, tool);
    assert.match(rec.usage, pattern, tool);
  });
});
