'use strict';

// film and seeds print state, not advice: one looks line from a saved film, a
// cells-and-failures line from a sheet, and no line telling the caller to look.
// seeds takes the browser options the other tools take, every PNG a record
// names carries its size, and seeds --json prints a refusal as a record.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const film = require('../tools/film-cli.js');
const seeds = require('../tools/contact-sheet.js');
const { validate } = require('../core/piece.js');
const EXAMPLES = require('../examples/index.js');

// The looks line without the films.md path it ends on.
const withoutDoc = (line) => line.replace(/\. Looks: .*films\.md#look-at-a-film$/, '');

// Words that tell the caller what to do rather than what is so.
const ADVICE = /\b(look at|open (it|this|these)|LOOK\b|review|should)/i;

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-state-lines-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piece = path.join(dir, 'looks-film.cjs');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), piece);
  return { dir, piece };
}

function captured(fn) {
  const out = [], errors = [];
  const { log, error } = console;
  console.log = (line) => out.push(String(line));
  console.error = (line) => errors.push(String(line));
  return Promise.resolve().then(fn).finally(() => { console.log = log; console.error = error; }).then(() => ({ out, errors }));
}

// A PNG's signature and IHDR, enough for its size to be read.
function pngHead(w, h) {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8; ihdr[17] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ihdr]);
}

const REPORT = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1,
  sound: { codec: 'mp4a' }, shots: [{ name: 'a', start: 0, end: 24 }] };

test('film: a saved film prints one looks line, missing, stale and fresh with counts, and no advice', async (t) => {
  const { dir } = folder(t);
  const run = async () => ({ browser: 'Edge/1', report: REPORT, bytes: Buffer.from('a') });
  let { out, errors } = await captured(() => film.main(['./looks-film.cjs'], run, dir));
  assert.equal(out.length, 1, 'stdout keeps its one summary line');
  assert.deepEqual(errors.map(withoutDoc), ['film: looks: 6 missing (seeds, frames, at, shots, loupe, sound), 0 stale, 0 fresh']);
  // A strip drawn before the piece last changed is stale, and the line names the module it is older than.
  const strip = path.join(dir, 'looks-film-shots.html');
  fs.writeFileSync(strip, 'x');
  // Every stamp is set here, a minute apart: a file the kernel stamps on write can trail Date.now() on Linux.
  const old = new Date(Date.now() - 3600e3), changed = new Date(Date.now() - 60e3), now = new Date();
  fs.utimesSync(strip, old, old);
  fs.utimesSync(path.join(dir, 'looks-film.cjs'), changed, changed);
  const fresh = path.join(dir, 'looks-film-frames-sound.html');
  fs.writeFileSync(fresh, 'x');
  fs.utimesSync(fresh, now, now);
  ({ errors } = await captured(() => film.main(['./looks-film.cjs'], run, dir)));
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /^film: looks: 3 missing \(seeds, at, loupe\), 1 stale \(shots\) older than .*looks-film\.cjs, 2 fresh \(frames, sound\)\. Looks: .*films\.md#look-at-a-film$/);
  assert.doesNotMatch(errors.map(withoutDoc).join('\n'), ADVICE);
});

test('film --json: the decoded soundtrack picture the record names carries its width and height', async (t) => {
  const { dir } = folder(t);
  const sound = { png: pngHead(640, 120).toString('base64'), seconds: 2, peakDb: -3, rmsDb: { min: -30, max: -12 } };
  const { out } = await captured(() => film.main(['./looks-film.cjs', '--json'], async () => ({ browser: 'Edge/1', report: REPORT, bytes: Buffer.from('a'), sound }), dir));
  const record = JSON.parse(out.at(-1));
  const picture = record.outputs.find((o) => o.path.endsWith('.sound.png'));
  assert.deepEqual([picture.width, picture.height], [640, 120]);
  assert.deepEqual([record.decoded.width, record.decoded.height], [640, 120]);
  const sidecar = JSON.parse(fs.readFileSync(path.join(dir, 'looks-film.mp4.json'), 'utf8'));
  assert.deepEqual([sidecar.decoded.width, sidecar.decoded.height], [640, 120]);
});

test('seeds: a sheet says what it drew and how many cells failed, and no advice', async (t) => {
  const { piece } = folder(t);
  const argv = process.argv;
  t.after(() => { process.argv = argv; });
  let asked = null;
  const capture = async (html, stem, options, edge) => { asked = options; return { shots: [{ file: stem + '.png', width: 320, height: 200 }], failures: 0, sheet: { cells: [] } }; };
  process.argv = [process.execPath, 'contact-sheet.js', piece, '--frames', '2', '--png', '--edge', 'C:/browsers/msedge.exe', '--browser-arg', '--no-sandbox', '--browser-arg', '--mute-audio'];
  const { out } = await captured(() => seeds.main(capture));
  assert.deepEqual([asked.edge, asked.browserArgs], ['C:/browsers/msedge.exe', ['--no-sandbox', '--mute-audio']]);
  assert.ok(out.includes('2 cells, 0 failed.'), out.join('\n'));
  assert.doesNotMatch(out.join('\n'), ADVICE);
  // A sheet drawn without a browser says what it is and nothing more.
  process.argv = [process.execPath, 'contact-sheet.js', piece, '--frames', '2'];
  const plain = await captured(() => seeds.main(capture));
  assert.ok(plain.out.some((line) => /^1 piece\(s\) x 2 of 24 frames at seed 1, \d+ px wide\.$/.test(line)), plain.out.join('\n'));
  assert.doesNotMatch(plain.out.join('\n'), ADVICE);
});

test('seeds: --edge and --browser-arg choose the browser --png or --json starts, as still, film and replay do', () => {
  const args = seeds.parseArgs(['./p.cjs', '--frames', '2', '--json', '--edge', 'msedge.exe', '--browser-arg', '--no-sandbox']);
  assert.deepEqual([args.edge, args.browserArgs], ['msedge.exe', ['--no-sandbox']]);
  assert.throws(() => seeds.parseArgs(['./p.cjs', '--edge', 'msedge.exe']), /^Error: seeds: --edge and --browser-arg choose the browser that --png or --json starts; add one\n/);
  assert.throws(() => seeds.parseArgs(['./p.cjs', '--png', '--edge']), /^Error: seeds: --edge needs the path to the browser\n/);
  assert.throws(() => seeds.parseArgs(['./p.cjs', '--png', '--browser-arg']), /^Error: seeds: --browser-arg needs the argument to pass to the browser\n/);
  assert.match(seeds.USAGE, /\[--edge PATH\] \[--browser-arg ARG\]/);
});

test('seeds --inspect: each PNG the readout names carries its width and height', () => {
  const file = path.join(ROOT, 'out', 'rig-probe-inspect.png');
  const inspect = seeds.buildInspect(validate(EXAMPLES['rig-probe']), null, { cells: [] }, [{ file, width: 480, height: 640 }]);
  assert.deepEqual(inspect.png, [{ path: 'out/rig-probe-inspect.png', width: 480, height: 640 }]);
});

test('seeds --json: a refusal is one { ok: false, error } record on stdout, with exit 1', () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'contact-sheet.js'), 'drift', '--json', '--bogus'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 1);
  const lines = run.stdout.trim().split('\n');
  assert.equal(lines.length, 1, run.stdout);
  const record = JSON.parse(lines[0]);
  assert.equal(record.ok, false);
  assert.deepEqual([record.error.code, record.error.got], ['unknown-option', '--bogus']);
  assert.match(run.stderr, /^seeds: unknown option --bogus\n/);
  // Without --json the refusal stays prose on stderr only.
  const plain = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'contact-sheet.js'), 'drift', '--bogus'], { cwd: ROOT, encoding: 'utf8' });
  assert.deepEqual([plain.status, plain.stdout], [1, '']);
});
