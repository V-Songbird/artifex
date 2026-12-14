'use strict';

// npm run still -- <piece> --at s,s,...: several frames from one loaded page,
// a file each named by its second, every second checked before Edge starts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, stillTarget, drawStill, main } = require('../tools/still-cli.js');

const ROOT = path.resolve(__dirname, '..');
const targetOf = (...args) => stillTarget(parseArgs(args), ROOT);
const refusal = (cause) => ({ message: 'still: ' + cause + '\n' + require('../tools/still-cli.js').USAGE });

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-still-batch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('still: --at with commas lists every second, and one second stays a number', () => {
  assert.deepEqual(parseArgs(['readout', '--at', '0,0.5,1']).at, [0, 0.5, 1]);
  assert.equal(parseArgs(['readout', '--at', '0.5']).at, 0.5);
});

test('still: each second of a list is its frame of the film, in a file named by the second', () => {
  const target = targetOf('readout', '--at', '0,0.5,1');
  // readout runs at 24 frames a second: 0.5 s is frame 12 and 1 s frame 24.
  assert.deepEqual(target.frames.map(({ at, frame }) => [at, frame]), [[0, 0], [0.5, 12], [1, 24]]);
  assert.deepEqual(target.frames.map((f) => path.relative(ROOT, f.file)), ['out/readout-at0.png', 'out/readout-at0.5.png', 'out/readout-at1.png'].map(path.normalize));
  const { playheads } = require('../core/render.js');
  const heads = playheads(target.piece);
  assert.deepEqual(target.t, [heads[0], heads[12], heads[24]]);
  // --out names the files the list writes beside it.
  const out = targetOf('readout', '--at', '0,2', '--out', 'shots/look.svg');
  assert.deepEqual(out.frames.map((f) => path.basename(f.file)), ['look-at0.svg', 'look-at2.svg']);
  // One second keeps its single file and record.
  assert.equal(targetOf('readout', '--at', '0.5').frames, undefined);
});

test('still: a list is refused by name before Edge starts, then the usage line', () => {
  const cases = [
    [['readout', '--at', '0,,1'], '--at takes seconds, 0 or more, separated by commas, such as 0,0.5,1, got 0,,1'],
    [['readout', '--at', '0,-1'], '--at takes seconds, 0 or more, separated by commas, such as 0,0.5,1, got 0,-1'],
    [['readout', '--at', '0,1', '--check'], 'give --check with one --at: it strips and replays one PNG'],
    [['readout', '--at', '0,1', '--session', 'x.session.json'], 'give one --at with --session: a session\'s frames are drawn one at a time'],
  ];
  for (const [args, cause] of cases) assert.throws(() => parseArgs(args), refusal(cause), args.join(' '));
  const targets = [
    [['readout', '--at', '0.5,0.51'], '--at 0.5 and 0.51 fall in the same frame 12 of readout; give each frame once'],
    [['readout', '--at', '0,8'], '--at 8 is outside readout\'s 7 s'],
    [['specimen', '--at', '0,1'], 'specimen is a still; --at 0 is its one frame'],
    [['tools/fixtures/play-piece.cjs', '--at', '0,1'], 'play-piece is interactive, so its frames come from a session one --at at a time'],
  ];
  for (const [args, cause] of targets) assert.throws(() => targetOf(...args), refusal(cause), args.join(' '));
});

test('still: a PNG list draws every playhead on one page, with the time limit for each frame', async () => {
  const target = targetOf('readout', '--at', '0,0.5,1');
  const png = Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex').toString('base64');
  const drawn = [], opened = [];
  let value;
  const client = { send: async (_, { expression }) => {
    const call = /\)\("readout", 31, ([\d.e-]+), 960, null, "still"\)\)\)\)\.length\)\(\)$/.exec(expression);
    if (call) {
      drawn.push(Number(call[1]));
      value = JSON.stringify({ png, manifest: { piece: 'readout', t: Number(call[1]) }, monotony: [] });
      return { result: { value: value.length } };
    }
    if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value } };
    return { result: { value: true } };
  } };
  const edge = (page, browser, work) => { opened.push(browser.timeoutMs); return work(client, { errors: [], phase: '' }); };
  const shots = await drawStill(target, { browser: { timeoutMs: 1000 } }, edge);
  assert.deepEqual(opened, [3000], 'one page, its limit three frames long');
  assert.deepEqual(drawn, target.t);
  assert.deepEqual(shots.map((s) => s.manifest.t), target.t);
  assert.ok(shots.every((s) => Buffer.isBuffer(s.bytes)));
});

test('still: an SVG list writes a file a frame and lists each with its second and frame', async (t) => {
  const dir = scratch(t);
  const printed = [];
  const said = [];
  const error = console.error;
  console.error = (line) => said.push(line);
  let record;
  try { record = await main(['readout', '--at', '0,1', '--out', path.join(dir, 'look.svg'), '--json'], drawStill, ROOT, (line) => printed.push(line)); }
  finally { console.error = error; }
  const files = ['look-at0.svg', 'look-at1.svg'].map((name) => path.join(dir, name));
  assert.deepEqual(record.outputs.map(({ path: file, at, frame, width, height }) => [file, at, frame, width, height]), [[files[0], 0, 0, 960, 640], [files[1], 1, 24, 960, 640]]);
  assert.deepEqual(record.outputs.map((o) => o.bytes), files.map((file) => fs.statSync(file).size));
  assert.deepEqual(record.at, [0, 1]);
  assert.notEqual(fs.readFileSync(files[0], 'utf8'), fs.readFileSync(files[1], 'utf8'), 'two frames, two pictures');
  assert.equal(printed.length, 1);
  assert.equal(said.filter((line) => line.startsWith('still: ')).length, 2, 'a line for each file');
});

test('still: parseArgs refuses empty/blank numeric values and duplicate flags, and supports --help --json', async () => {
  for (const [args, pattern] of [
    [['specimen', '--at', ''], /still: --at needs a value/],
    [['specimen', '--at', '   '], /still: --at must be a number of seconds, 0 or more/],
    [['specimen', '--scale', '   '], /still: --scale must be a positive number/],
    [['specimen', '--out', 'a.png', '--out', 'b.png'], /still: give --out only once/],
    [['--style', 'a', '--style', 'b'], /still: give --style only once/],
    [['specimen', '--seed', '1', '--seed', '2'], /still: give --seed only once/],
    [['readout', '--at', '0', '--at', '1'], /still: give --at only once/],
    [['specimen', '--scale', '1', '--scale', '2'], /still: give --scale only once/],
    [['specimen', '--edge', 'a', '--edge', 'b'], /still: give --edge only once/],
    [['specimen', '--timeout-ms', '100', '--timeout-ms', '200'], /still: give --timeout-ms only once/],
  ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));

  const printed = [];
  await main(['--help', '--json'], drawStill, ROOT, (line) => printed.push(line));
  const rec = JSON.parse(printed[0]);
  assert.equal(rec.ok, true);
  assert.equal(rec.tool, 'still');
  assert.match(rec.usage, /^usage: artifex still /);
});
