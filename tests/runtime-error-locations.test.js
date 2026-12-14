'use strict';

// An error thrown in an external piece's own code names the piece's file, line
// and column, in Node and in the page Edge runs, never the bundled page's line.
// The fixtures in tests/fixtures/runtime-errors throw on lines written here by
// hand: draw on 11:24, its helper on 6:21, sound on 11:7.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { loadExternal, mapBundleStack, errorAt } = require('../tools/piece-input.js');
const { bundle, html } = require('../tools/build-page.js');
const { evaluate, pageErrors, findEdge } = require('../tools/check-browser.js');
const { failure } = require('../tools/record.js');
const { locateErrors } = require('../tools/contact-sheet.js');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'runtime-errors');
const DRAW = path.join(FIXTURES, 'throw-draw.cjs');
const HELPER = path.join(FIXTURES, 'throw-helper.cjs');

// The page an external piece runs in, and the 1-based page line holding `text`, found by reading the page.
function playerPage(file) {
  const external = loadExternal(file);
  return { external, page: html(bundle(external), { count: 1 }) };
}
const pageLine = (page, text) => {
  const lines = page.split('\n').map((line, i) => (line.includes(text) ? i + 1 : 0)).filter(Boolean);
  assert.equal(lines.length, 1, text + ' is on one page line');
  return lines[0];
};
const frame = (fn, line, column) => '    at ' + fn + ' (http://127.0.0.1:4000/:' + line + ':' + column + ')';

test('a page frame in a piece or its helper names the file and its own line, past a require written over three lines', () => {
  const { page } = playerPage(DRAW);
  const thrown = pageLine(page, "throw new Error('draw line 11')");
  const call = pageLine(page, "helper.boom(t > 0.2 ? 'from draw' : '')");
  const inHelper = pageLine(page, "throw new Error('helper ' + kind)");
  const stack = ['Error: helper from draw', frame('Object.boom', inHelper, 21), frame('Object.draw', call, 12), frame('Object.drawFrame', 3, 7)].join('\n');
  assert.equal(mapBundleStack(stack, page), ['Error: helper from draw',
    '    at Object.boom (' + HELPER + ':6:21)', '    at Object.draw (' + DRAW + ':12:12)', frame('Object.drawFrame', 3, 7)].join('\n'));
  assert.equal(mapBundleStack(frame('Object.draw', thrown, 24), page), '    at Object.draw (' + DRAW + ':11:24)');
  assert.equal(mapBundleStack(stack, null), stack, 'without the page the stack is kept as given');
  assert.deepEqual(errorAt(mapBundleStack(stack, page)), { file: HELPER, line: 6, column: 21 });
});

test('the first frame in a loaded module is the location, so a library throw points at the piece call', () => {
  const { page } = playerPage(DRAW);
  const call = pageLine(page, "helper.boom(t > 0.2 ? 'from draw' : '')");
  const stack = ['TypeError: bad', frame('check', 2, 9), frame('Object.draw', call, 12)].join('\n');
  assert.deepEqual(errorAt(mapBundleStack(stack, page)), { file: DRAW, line: 12, column: 12 });
  assert.equal(errorAt(frame('check', 2, 9)), null, 'a stack with no frame in a loaded module has no location');
});

test('evaluate and pageErrors carry the location of a page exception in the piece', async () => {
  const { page } = playerPage(DRAW);
  const description = 'Error: draw line 11\n' + frame('Object.draw', pageLine(page, "throw new Error('draw line 11')"), 24);
  const client = { page, command: null, send: async () => ({ exceptionDetails: { exception: { description } } }) };
  await assert.rejects(evaluate(client, '1'), (error) => {
    assert.ok(error.message.includes(DRAW + ':11:24'), error.message);
    assert.deepEqual(error.errorAt, { file: DRAW, line: 11, column: 24 });
    return true;
  });
  assert.throws(() => pageErrors({ command: null }, { errors: [mapBundleStack(description, page)] }),
    (error) => { assert.deepEqual(error.errorAt, { file: DRAW, line: 11, column: 24 }); return true; });
});

test('a refusal record names the file, line and column an error was thrown at, in the page or in Node', () => {
  const record = failure(Object.assign(new Error('browser: evaluation failed: Error: x'), { errorAt: { file: DRAW, line: 11, column: 24 } }));
  assert.deepEqual(record, { code: 'refused', message: 'browser: evaluation failed: Error: x', file: DRAW, line: 11, column: 24 });
  const { external } = playerPage(DRAW);
  let thrown;
  try { external.piece.draw({ fillRect() {} }, {}, 0.5); } catch (error) { thrown = error; }
  assert.deepEqual([failure(thrown).file, failure(thrown).line, failure(thrown).column], [DRAW, 11, 24]);
  assert.equal(failure(new Error('still: no piece')).file, undefined, 'a refusal with no piece frame names no file');
});

test('a piece that throws as it loads keeps where it threw through loadExternal', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-error-at-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'top.cjs');
  fs.writeFileSync(file, "'use strict';\nconst none = null;\nconst x = none.y;\nmodule.exports = { name: 'top', size: { w: 8, h: 8 }, draw() {} };\n");
  assert.throws(() => loadExternal(file), (error) => {
    assert.match(error.message, /^piece: invalid module /);
    assert.deepEqual(failure(error), { code: 'refused', message: error.message, file, line: 3, column: 16 });
    return true;
  });
});

test('a sheet\'s failed cells and soundtrack trade the page stack for errorAt', () => {
  const { page } = playerPage(DRAW);
  const stack = 'Error: draw line 11\n' + frame('Object.draw', pageLine(page, "throw new Error('draw line 11')"), 24);
  const sheet = locateErrors({ cells: [{ error: 'draw line 11', stack }, { error: 'build: x', stack: 'Error: build: x\n' + frame('run', 2, 1) }, { error: null }], sound: { error: 'y', stack } }, page);
  assert.deepEqual(sheet.cells, [{ error: 'draw line 11', errorAt: { file: DRAW, line: 11, column: 24 } }, { error: 'build: x' }, { error: null }]);
  assert.deepEqual(sheet.sound, { error: 'y', errorAt: { file: DRAW, line: 11, column: 24 } });
});

// Live Edge CLI checks launch a browser, so they run only when opted in; the
// pure Node location checks above always run.
const EDGE_OPT_IN = process.env.ARTIFEX_EDGE_TESTS === '1';
let noBrowser = null;
const edgeSkip = () => {
  if (!EDGE_OPT_IN) return 'live Edge CLI test skipped without ARTIFEX_EDGE_TESTS=1';
  noBrowser ??= findEdge().then(() => false, (error) => error.message);
  return noBrowser;
};

// The command line in installed Edge, on copies of the fixtures, as an agent runs it.
async function cli(t, tool, args) {
  const why = await edgeSkip();
  if (why) return t.skip(why), null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-error-at-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of fs.readdirSync(FIXTURES)) fs.copyFileSync(path.join(FIXTURES, name), path.join(dir, name));
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(ROOT, 'tools', tool), ...args], { cwd: dir, maxBuffer: 1 << 24, windowsHide: true },
      (error, stdout, stderr) => resolve({ dir, status: error ? error.code : 0, stdout, stderr }));
  });
}

// The last JSON line a run printed, which must hold `key`; a failure shows everything the tool printed.
function record(r, key) {
  const parsed = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.ok(parsed[key] !== undefined && (key !== 'error' || parsed.error.file), `no ${key} in the record:\n${r.stdout}\n${r.stderr}`);
  return parsed[key];
}

test('still --json in Edge: a helper\'s throw is its file and line in the record', async (t) => {
  const r = await cli(t, 'still-cli.js', ['./throw-draw.cjs', '--at', '0.3', '--json']);
  if (!r) return;
  assert.equal(r.status, 1, r.stderr);
  const error = record(r, 'error');
  assert.deepEqual([path.basename(error.file), error.line, error.column], ['throw-helper.cjs', 6, 21]);
  assert.ok(error.message.includes(path.join(r.dir, 'throw-draw.cjs') + ':12:12'), 'the stack names the piece call too');
});

test('seeds --json in Edge: a failed cell names the piece file and line it threw at', async (t) => {
  const r = await cli(t, 'contact-sheet.js', ['./throw-draw.cjs', '1', '0.5', '--json']);
  if (!r) return;
  assert.equal(r.status, 1, r.stderr);
  const [cell] = record(r, 'cells');
  assert.equal(cell.error, 'draw line 11');
  assert.equal(cell.stack, undefined, 'the page stack stays out of the JSON');
  assert.deepEqual(cell.errorAt, { file: path.join(r.dir, 'throw-draw.cjs'), line: 11, column: 24 });
  assert.match(r.stdout + r.stderr, /failed: draw line 11 at .*throw-draw\.cjs:11:24 -- throw-draw seed 1/);
});

test('seeds --inspect and film --json in Edge: a sound() throw names its line', async (t) => {
  const sheet = await cli(t, 'contact-sheet.js', ['./throw-sound.cjs', '--frames', '2', '--inspect']);
  if (!sheet) return;
  const inspect = record(sheet, 'inspect');
  assert.deepEqual([path.basename(inspect.audio.errorAt.file), inspect.audio.errorAt.line, inspect.audio.errorAt.column], ['throw-sound.cjs', 11, 7]);
  const film = await cli(t, 'film-cli.js', ['./throw-sound.cjs', '--json']);
  assert.equal(film.status, 1, film.stderr);
  const error = record(film, 'error');
  assert.deepEqual([path.basename(error.file), error.line, error.column], ['throw-sound.cjs', 11, 7]);
});
