'use strict';

// npm run still -- <piece> --at s,s,...: several frames from one loaded page,
// a file each named by its second, every second checked before Edge starts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs, stillTarget, drawStill, main } = require('../tools/still-cli.js');
const { png } = require('../tools/lib/native-write.js');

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

test('still: --set draws the piece at that setting and records it, in a file named by it', async (t) => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'bar.cjs'), `module.exports = { name: 'bar', size: { w: 40, h: 20 }, outputs: ['raster', 'vector'],
    params: { width: { min: 1, max: 30, value: 10, meaning: 'bar width' } }, draw(g, s) { g.fillRect(2, 2, s.params.width, 8); } };`);
  const at = (...args) => stillTarget(parseArgs(['./bar.cjs', ...args]), dir);

  await t.test('the SVG and its recipe hold the setting', async () => {
    const target = at('--set', 'width=25', '--out', 'bar.svg');
    const { bytes, manifest } = await drawStill(target, parseArgs(['./bar.cjs', '--set', 'width=25', '--out', 'bar.svg']));
    assert.match(bytes.toString(), /M2 2L27 2L27 10L2 10Z/);
    assert.deepEqual(manifest.params, { width: 25 });
  });
  await t.test('the PNG page is given the setting, and no argument when there is none', async () => {
    const asked = [];
    const edge = async (page, browser, work) => work({ send: async (_, { expression }) => {
      if (expression.includes('drawPng')) asked.push(expression.slice(expression.lastIndexOf('("bar"')));
      if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value: JSON.stringify({ png: Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex').toString('base64'), manifest: { piece: 'bar' }, monotony: [] }) } };
      return { result: { value: expression.startsWith('(async () => (globalThis.__artifexValue') ? 1 : true } };
    } }, { errors: [], phase: '' });
    for (const args of [['--set', 'width=25'], []]) await drawStill(at(...args), parseArgs(['./bar.cjs', ...args]), edge).catch(() => {});
    assert.match(asked[0], /^\("bar", 1, 0, 40, null, "still", \{"width":25\}\)/);
    assert.match(asked[1], /^\("bar", 1, 0, 40, null, "still"\)/);
  });
  await t.test('the file is named by the setting, so it never replaces the piece\'s own', () => {
    assert.equal(path.basename(at('--set', 'width=25').file), 'bar-width25.png');
    assert.equal(path.basename(at('--seed', '3', '--set', 'width=2.5').file), 'bar-seed3-width2.5.png');
    assert.equal(path.basename(at().file), 'bar.png');
  });
  await t.test('a misspelt control, a value out of range and a session are refused by name', () => {
    for (const [args, why] of [
      [['--set', 'widht=25'], /^still: unknown setting widht=25, available keys are width\n/],
      [['--set', 'width=31'], /^still: width must be in \[1, 30\]\n/],
      [['--set', 'width='], /^still: give a finite number for width\n/],
      [['--set', 'width=25px'], /^still: give a finite number for width\n/],
      [['--set', 'width=2', '--session', 'x.session.json'], /^still: give --set only for a frame drawn without a session/],
    ]) assert.throws(() => at(...args), (e) => why.test(e.message), args.join(' '));
  });
});

test('still: --plot saves a pen plotter page of that width, and refuses, with nothing written, what pens cannot draw', async (t) => {
  const dir = scratch(t);
  const write = (name, draw) => fs.writeFileSync(path.join(dir, name + '.cjs'), `module.exports = { name: '${name}', size: { w: 200, h: 100 }, outputs: ['raster', 'vector'], draw(g) { ${draw} } };`);
  write('pens', "for (const [pen, x] of [['#111111', 110], ['#b3402e', 60], ['#111111', 10]]) { g.strokeStyle = pen; g.beginPath(); g.moveTo(x, 10); g.lineTo(x + 30, 80); g.stroke(); }");
  write('disc', "g.fillStyle = '#111111'; g.beginPath(); g.arc(100, 50, 20, 0, Math.PI * 2); g.fill();");
  const said = [];
  t.mock.method(console, 'error', (line) => said.push(line));
  const run = (...args) => main([...args, '--json'], drawStill, dir, () => {});
  const { outputs: [saved] } = await run('./pens.cjs', '--out', 'sheet.svg', '--plot', '21cm');
  assert.match(fs.readFileSync(path.join(dir, 'sheet.svg'), 'utf8'), /^<svg [^>]*width="21cm" height="10\.5cm"/);
  assert.deepEqual([saved.plot.width, saved.plot.unit, saved.plot.pens, saved.plot.after.strokes], [21, 'cm', 2, 3]);
  assert.ok(saved.plot.after.penUp < saved.plot.before.penUp);
  assert.match(said[0], /, 21 cm wide for a pen plotter, 2 pens, pen-up travel \d+ to \d+ units\. Check it with /);
  for (const [args, why] of [
    [['./disc.cjs', '--out', 'no.svg', '--plot', '21cm'], /^still: --plot: .*nothing was written/],
    [['./pens.cjs', '--out', 'no.png', '--plot', '21cm'], /^still: --plot prepares an SVG for a pen plotter; name it with --out file\.svg\n/],
    [['./pens.cjs', '--plot', '21cm'], /^still: --plot prepares an SVG/],
    [['./pens.cjs', '--out', 'no.svg', '--plot', '21mm'], /^still: --plot takes the width of the paper in cm or in, such as 21cm or 8\.5in, got 21mm\n/],
    [['./pens.cjs', '--out', 'no.svg', '--plot', '0cm'], /^still: --plot takes the width/],
    [['./pens.cjs', '--out', 'no.svg', '--plot', '21cm', '--plot', '8in'], /^still: give --plot only once\n/],
  ]) await assert.rejects(run(...args), (error) => why.test(error.message), args.join(' '));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['disc.cjs', 'pens.cjs', 'sheet.svg']);
});

test('still: --against says what changed since an earlier file, and refuses before drawing what it cannot compare', async (t) => {
  const dir = scratch(t);
  fs.writeFileSync(path.join(dir, 'dots.cjs'), "module.exports = { name: 'dots', size: { w: 20, h: 10 }, time: { duration: 1, hz: 2 }, outputs: ['raster', 'vector'], params: { dots: { value: 2, min: 1, max: 5, meaning: 'dots across' } }, draw(g, s) { for (let i = 0; i < s.params.dots; i++) g.fillRect(i * 4, 2, 2, 2); } };");
  const said = [];
  t.mock.method(console, 'error', (line) => said.push(line));
  let drawn = 0;
  const run = (args, draw = drawStill) => main(['./dots.cjs', ...args, '--json'], (...given) => { drawn++; return draw(...given); }, dir, () => {});
  await run(['--out', 'two.svg']);
  const { change } = await run(['--out', 'four.svg', '--set', 'dots=4', '--against', 'two.svg']);
  assert.deepEqual(change, { against: path.join(dir, 'two.svg'), unit: 'marks', before: 2, after: 4, kept: 2, reordered: false, added: { shown: 2, places: [[8, 2, 10, 4], [12, 2, 14, 4]], box: [8, 2, 14, 4] } });
  assert.equal(said.at(-1), 'still: Compared with two.svg: all 2 marks stayed exactly the same, 2 added. Added: inside x 8 to 10, y 2 to 4; inside x 12 to 14, y 2 to 4.');
  // A PNG drawn at twice the size names the place in the piece's own units: pixels 25 to 28 are units 12 to 14.
  const picture = (right) => async () => {
    const rgba = new Uint8Array(40 * 20 * 4).fill(255);
    for (let x = 25; x <= right; x++) rgba[4 * (7 * 40 + x)] = 0;
    return { bytes: png(40, 20, { rgba }), manifest: { piece: 'dots', seed: 1, size: { w: 20, h: 10 }, scale: 2 } };
  };
  await run(['--out', 'before.png', '--scale', '2'], picture(0));
  assert.deepEqual((await run(['--out', 'after.png', '--scale', '2', '--against', 'before.png'], picture(28))).change.box, [12, 3, 14, 3]);
  const kept = fs.readdirSync(dir).sort(), before = drawn;
  for (const [args, why] of [
    [['--out', 'no.svg', '--against', 'gone.svg'], /^still: --against names no file: gone\.svg\n/],
    [['--out', 'no.svg', '--against', 'before.png'], /^still: --against takes an earlier \.svg file, as the new one is, got before\.png\n/],
    [['--out', 'two.svg', '--against', 'two.svg'], /^still: --against names the file this would replace; give the new one another name with --out\n/],
    [['--out', 'no.svg', '--at', '0,0.5', '--against', 'two.svg'], /^still: --against compares one frame with one file; give --at one second\n/],
    [['--out', 'no.svg', '--against', 'two.svg', '--against', 'four.svg'], /^still: give --against only once\n/],
  ]) await assert.rejects(run(args), (error) => why.test(error.message), args.join(' '));
  assert.equal(drawn, before, 'a refusal comes before anything is drawn');
  assert.deepEqual(fs.readdirSync(dir).sort(), kept, 'and writes nothing');
});
