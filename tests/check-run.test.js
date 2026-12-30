'use strict';

// --check on artifex film and artifex still: the strip, the replay and the
// facts the export measured, in the one browser launch that drew the output,
// in one record, with exit 1 only on a fact.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const check = require('../tools/check-run.js');
const film = require('../tools/film-cli.js');
const still = require('../tools/still-cli.js');
const { STRIP_RULES } = require('../tools/contact-sheet.js');
const { renderVector, playheads } = require('../core/render.js');
const { validate } = require('../core/piece.js');
const EXAMPLES = require('../examples/index.js');

const refuse = (cause) => new Error('film: ' + cause);

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-check-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function captured(fn) {
  const out = [], errors = [];
  const { log, error } = console;
  console.log = (line) => out.push(String(line));
  console.error = (line) => errors.push(String(line));
  return Promise.resolve().then(fn).finally(() => { console.log = log; console.error = error; }).then(() => ({ out, errors }));
}

// The exit code main sets, read and cleared so the test run keeps its own.
function exitCode() {
  const code = process.exitCode;
  process.exitCode = undefined;
  return code;
}

// A real w x h PNG of transparent pixels.
function png(w, h) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.alloc((w * 4 + 1) * h))), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * A stand-in page over CDP: each Runtime.evaluate answered by the first of
 * `answers` ([test, value]) whose test the expression passes, `value` a
 * function of the expression or a value; evaluateInPieces' value is held
 * and handed back in slices. Every expression is kept in `seen`.
 */
function page(answers) {
  const seen = [];
  let held = '';
  const client = {
    command: 'test', page: '', seen,
    async send(method, params) {
      if (method !== 'Runtime.evaluate') return {};
      const e = params.expression;
      seen.push(e);
      const value = (v) => ({ result: { value: v } });
      if (e.startsWith('(async () => (globalThis.__artifexValue')) {
        const [, answer] = answers.find(([match]) => match(e)) || [, null];
        held = JSON.stringify(typeof answer === 'function' ? answer(e) : answer);
        return value(held.length);
      }
      const slice = /^globalThis\.__artifexValue\.slice\((\d+), (\d+)\)$/.exec(e);
      if (slice) return value(held.slice(Number(slice[1]), Number(slice[2])));
      const [, answer] = answers.find(([match]) => match(e)) || [, undefined];
      return value(typeof answer === 'function' ? await answer(e) : answer);
    },
  };
  return client;
}

// One stand-in browser launch per call, counted.
function launches(client) {
  const edge = async (html, options, work) => {
    edge.calls++;
    return work(client, { signal: new AbortController().signal, errors: [], phase: 'startup', version: { Browser: 'Edge/1' } });
  };
  edge.calls = 0;
  return edge;
}

test('check: --check alone asks for the strip and the replay; --check= names them, each once and known', () => {
  assert.deepEqual(check.parseCheck('--check', refuse), ['strip', 'replay']);
  assert.deepEqual(check.parseCheck('--check=replay', refuse), ['replay']);
  assert.deepEqual(check.parseCheck('--check=replay,strip', refuse), ['replay', 'strip']);
  assert.throws(() => check.parseCheck('--check=flashes', refuse), { message: 'film: --check takes strip, replay or both, comma-separated, got "flashes"' });
  assert.throws(() => check.parseCheck('--check=', refuse), { message: 'film: --check takes strip, replay or both, comma-separated, got ""' });
  assert.throws(() => check.parseCheck('--check=strip,strip', refuse), { message: 'film: --check names each check once, got strip,strip' });
});

test('check: a film strip shows nine frames at even times, each shot\'s first and each cue\'s, cues thinned past the most', () => {
  assert.deepEqual(check.stripFrames(180, null), [0, 22, 45, 67, 90, 112, 134, 157, 179]);
  assert.deepEqual(check.stripFrames(4, null), [0, 1, 2, 3]);
  assert.deepEqual(check.stripFrames(1, null), [0]);
  assert.deepEqual(check.stripFrames(180, [{ start: 0 }, { start: 50 }], [10, 10, 22, 500, -1, 1.5]), [0, 10, 22, 45, 50, 67, 90, 112, 134, 157, 179]);
  // 100 cues and 9 even frames, 250 both: the 15 cells left take every 99/15th other cue from the first.
  assert.deepEqual(check.stripFrames(1000, null, Array.from({ length: 100 }, (_, i) => i * 3 + 1)),
    [0, 1, 19, 40, 58, 79, 100, 118, 125, 139, 157, 178, 199, 217, 238, 250, 259, 280, 375, 500, 624, 749, 874, 999]);
});

test('the strip of --check is drawn in memory, where a browser that loses its graphics process cannot empty it', async () => {
  const asked = [], g = { fillRect() {}, clearRect() {}, drawImage() {}, fillText() {}, getImageData: () => ({}) };
  const globals = {
    frameDetail: () => ({ detail: 0.2 }), createImageBitmap: async () => ({ width: 40, height: 30 }), Blob, btoa,
    document: { createElement: () => ({ getContext: (kind, options) => { asked.push(options?.willReadFrequently); return { ...g }; }, toBlob: (done) => done(new Blob(['a strip'])) }) },
  };
  const strip = await require('node:vm').runInNewContext(`(${check.stripInPage})(new Uint8Array(3), "png", [0], 1, ${check.CELL}, ${check.MEASURE}, 4, 16)`, globals);
  assert.equal(atob(strip.png), 'a strip');
  assert.deepEqual(asked, [true, true], 'the cell it measures and the strip');
});

test('film --check: decoded rises fill only spare cells and every shown frame is checked', async () => {
  async function sample(rises, cues = [], shots = null) {
    const report = { frames: 81, hz: 10, sound: { codec: 'mp4a' }, shots };
    const client = page([[(e) => e.includes('function stripInPage('), (e) => {
      const frames = JSON.parse(/window\.__replayBytes, "mp4", (\[[^\]]+\])/.exec(e)[1]);
      return { cells: frames.map((frame) => ({ frame, detail: frame === 17 ? 0 : 0.2 })) };
    }]]);
    const { strip, checks } = await check.filmChecks(client, { errors: [] }, null, report, { rises, peakDb: -2 }, { name: 'film', check: ['strip'], cues });
    return { frames: strip.cells.map((cell) => cell.frame), checks };
  }

  const { frames, checks } = await sample([0, 1.66, 1.71, 8.09], [23], [{ start: 33 }]);
  assert.deepEqual(frames, [0, 10, 17, 20, 23, 30, 33, 40, 50, 60, 70, 80]);
  assert.deepEqual(checks.frames, { shown: 12, empty: [{ frame: 17, seconds: 1.7, detail: 0 }] });
  assert.deepEqual(checks.failed, ['frame 17 (1.7 s) is empty: detail 0 under 0.005']);

  const cues = Array.from({ length: 30 }, (_, i) => i + 1);
  const almostFull = cues.slice(0, 15); // Frame 10 is already in the even sample.
  assert.deepEqual((await sample([1, 1.6, 4.1], almostFull)).frames, check.stripFrames(81, null, [...almostFull, 16]));
  const shots = cues.map((start) => ({ start }));
  for (const list of [null, shots]) {
    assert.deepEqual((await sample([4.1, 5.2], cues, list)).frames, check.stripFrames(81, list, cues));
  }
});

test('check: cue frames come from every cue list but the shots, by frame or by seconds', () => {
  const state = { cues: { shots: [{ start: 40, frame: 40 }], hits: [{ frame: 4 }, { frame: 4.5 }], contacts: [{ seconds: 1.5 }], parts: ['x'], pose: {} } };
  assert.deepEqual(check.cueFrames(state, 24), [4, 36]);
  assert.deepEqual(check.cueFrames({}, 24), []);
  assert.deepEqual(check.cueFrames(null, 24), []);
});

test('check: the facts that fail a call are the replay, a flash over the limit, an empty frame and a silent or undecoded soundtrack', () => {
  const clean = { replay: { ok: true, worstDb: 50, detail: 'ok' }, flashes: { general: 3, red: 0 }, frames: { shown: 9, empty: [] }, sound: { lufs: -16, dbtp: -1, peakDb: -1, silent: false } };
  assert.deepEqual(check.failures(clean), []);
  const worst = { kind: 'red', start: 1.125, flashes: 5 };
  assert.deepEqual(check.failures({
    replay: { ok: false, worstDb: 12, detail: 'frame 3 decodes at 12 dB' },
    flashes: { general: 4, red: 5, worst },
    frames: { shown: 9, empty: [{ frame: 90, seconds: 7.5, detail: 0.0014 }] },
    sound: { lufs: null, dbtp: null, peakDb: -240, silent: true },
  }), [
    'replay does not match: frame 3 decodes at 12 dB',
    'flashes 5 times in the second from 1.125 s (red), over the 3 a second WCAG 2.3.1 allows',
    'frame 90 (7.5 s) is empty: detail 0.0014 under 0.005',
    'the declared soundtrack renders silent: peak -240 dBFS, under -90',
  ]);
  assert.deepEqual(check.failures({ frames: { error: 'no frame' }, sound: { error: 'no decoder' } }), ['strip not drawn: no frame', 'soundtrack not decoded: no decoder']);
  assert.deepEqual([check.failures({ marks: 0 }), check.failures({ marks: 1 })], [['the drawing is empty: it paints no mark'], []]);
  assert.deepEqual([check.failures({ marks: 1, showing: 0 }), check.failures({ marks: 3, showing: 0 })],
    [['the drawing is empty: its one mark does not show on the sheet'], ['the drawing is empty: none of its 3 marks shows on the sheet']]);
  assert.deepEqual(check.emptyCells([{ frame: 0, detail: STRIP_RULES.floor }, { frame: 12, detail: STRIP_RULES.floor - 0.0001 }], 24), [{ frame: 12, seconds: 0.5, detail: 0.0049 }]);
  assert.deepEqual(check.emptyCells([{ frame: 0, detail: 0 }], null), [{ frame: 0, detail: 0 }]);
});

test('check: the check line states what was measured and what failed, and tells the caller nothing to do', () => {
  const line = check.checkLine('film', { replay: { ok: true, worstDb: 50.37 }, flashes: { general: 0, red: 0 }, frames: { shown: 9, empty: [] }, sound: { lufs: -20.45, dbtp: -2, peakDb: -2 }, failed: [] }, { path: 'out/a.mp4.strip.png', width: 1920, height: 392 });
  assert.equal(line, 'film: checks: replay matches (worst 50.37 dB); flashes 0 general, 0 red; 0 of 9 strip frames empty; sound -20.45 LUFS, -2 dBTP, peak -2 dBFS. Strip: out/a.mp4.strip.png (1920 x 392). None failed.');
  assert.equal(check.checkLine('still', { replay: { ok: false }, failed: ['replay does not match: x'] }), 'still: checks: replay does not match. Failed: replay does not match: x.');
  const unread = { replay: { ok: false, worstDb: 40, unread: 7, detail: 'frame 7 cannot be sought' } };
  assert.deepEqual(check.failures(unread), ['replay did not finish: frame 7 cannot be sought']);
  assert.equal(check.checkLine('film', { ...unread, failed: ['x'] }), 'film: checks: replay did not finish. Failed: x.');
  assert.equal(check.checkLine('edition', { marks: 1, failed: [] }), 'edition: checks: 1 mark. None failed.');
  assert.doesNotMatch(line, /\b(look at|open (it|this|these)|LOOK\b|review|should)/i);
});

test('film --check: the strip and the replay run in the launch that exported the film, after its bytes are kept for them', async (t) => {
  const dir = folder(t);
  const bytes = Buffer.from('not a film');
  const report = { frames: 24, hz: 12, bytes: bytes.length, shots: null, sound: { codec: 'mp4a' }, flashes: { general: 1, red: 4, worst: { kind: 'red', start: 1, flashes: 4 } } };
  const strip = { png: png(4, 2).toString('base64'), width: 640, height: 196, cells: [{ frame: 0, detail: 0.2 }, { frame: 23, detail: 0.001 }] };
  const client = page([
    [(e) => e.includes('document.readyState'), true],
    [(e) => e.includes('function exportInPage('), { report, length: bytes.length, sound: null }],
    [(e) => e.startsWith('fetch('), e => vm.runInNewContext(e, { fetch, __artifexFilmBytes: bytes })],
    [(e) => e.includes('function stripInPage('), strip],
  ]);
  const edge = launches(client);
  const target = { name: 'readout', external: null, file: path.join(dir, 'a.mp4'), check: ['strip', 'replay'], cues: [] };
  const result = await film.exportFilm(target, {}, {}, undefined, edge);
  assert.equal(edge.calls, 1, 'one browser launch');
  const kept = client.seen.findIndex((e) => e.includes('__replayBytes = globalThis.__artifexFilmBytes'));
  const cleared = client.seen.findIndex((e) => e.includes('delete globalThis.__artifexFilmBytes'));
  assert.ok(kept >= 0 && kept < cleared, 'the film is kept for the checks before its transfer clears it');
  assert.ok(client.seen.findIndex((e) => e.includes('function stripInPage(')) > cleared, 'the strip is drawn after the transfer');
  const { checks } = result.checked;
  assert.deepEqual(checks.frames, { shown: 2, empty: [{ frame: 23, seconds: 1.917, detail: 0.001 }] });
  assert.equal(checks.replay.ok, false);
  assert.match(checks.replay.detail, /^replay: the film is not an SVG, MP4, PNG or WebM file$/);
  assert.deepEqual([checks.replay.unread, checks.failed[0]], [null, 'replay did not finish: ' + checks.replay.detail], 'a replay that could not run says nothing of the film');
  assert.deepEqual(checks.flashes, { general: 1, red: 4, worst: report.flashes.worst });
  assert.deepEqual(checks.sound, { error: 'the soundtrack was not decoded' });
  assert.equal(checks.failed.length, 4);
  assert.deepEqual(Object.keys(checks.ms).sort(), ['replay', 'strip']);
  assert.deepEqual(result.checked.strip, strip);

  // A soundtrack decoded with no sample at -90 dBFS or louder renders silent; one with a quiet sample does not.
  for (const [peakDb, silent] of [[-120, true], [-89, false]]) {
    const quiet = page([
      [(e) => e.includes('document.readyState'), true],
      [(e) => e.includes('function exportInPage('), { report, length: bytes.length, sound: { lufs: null, dbtp: null, peakDb } }],
      [(e) => e.startsWith('fetch('), e => vm.runInNewContext(e, { fetch, __artifexFilmBytes: bytes })],
    ]);
    const heard = await film.exportFilm({ ...target, check: ['replay'] }, {}, {}, undefined, launches(quiet));
    assert.deepEqual(heard.checked.checks.sound, { lufs: null, dbtp: null, peakDb, silent });
    assert.equal(heard.checked.checks.failed.some((f) => /renders silent/.test(f)), silent);
  }

  const plain = page([
    [(e) => e.includes('document.readyState'), true],
    [(e) => e.includes('function exportInPage('), { report, length: bytes.length, sound: null }],
    [(e) => e.startsWith('fetch('), e => vm.runInNewContext(e, { fetch, __artifexFilmBytes: bytes })],
  ]);
  const without = await film.exportFilm({ ...target, check: undefined }, {}, {}, undefined, launches(plain));
  assert.equal('checked' in without, false, 'a film without --check carries no checks');
  assert.equal(plain.seen.some((e) => e.includes('__replayBytes')), false, 'and keeps no bytes for them');
});

test('film --check: the strip beside the film, its facts in the report and the record, and exit 1 only when a fact fails', async (t) => {
  const dir = folder(t);
  const report = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1, hz: 12, shots: null };
  const strip = { png: png(4, 2).toString('base64'), width: 4, height: 2, cells: [{ frame: 0, detail: 0.2 }] };
  const checks = (failed) => ({ frames: { shown: 1, empty: [] }, replay: { ok: !failed.length, worstDb: 40, detail: 'd' }, flashes: { general: 0, red: 0 }, failed, ms: { strip: 1, replay: 2 } });
  const file = path.join(dir, 'c.mp4'), stripFile = file + '.strip.png';
  let asked = null;
  const run = (failed) => async (target) => { asked = target; return { browser: 'Edge/1', report, bytes: Buffer.from('a'), checked: { strip, checks: checks(failed) } }; };

  let { out } = await captured(() => film.main(['readout', '--out', file, '--check=strip', '--json'], run([]), dir));
  assert.equal(exitCode(), undefined, 'nothing failed, so the exit code stays 0');
  assert.deepEqual(asked.check, ['strip']);
  assert.ok(Array.isArray(asked.cues));
  const rec = JSON.parse(out.at(-1));
  assert.equal(rec.ok, true);
  assert.deepEqual(rec.checks, checks([]));
  assert.deepEqual(rec.looks.strip, { path: stripFile, width: 4, height: 2, frames: [0] });
  assert.deepEqual(rec.outputs.at(-1), { path: stripFile, bytes: fs.statSync(stripFile).size, width: 4, height: 2 });
  assert.deepEqual(fs.readFileSync(stripFile), Buffer.from(strip.png, 'base64'));
  const sidecar = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
  assert.deepEqual([sidecar.checks, sidecar.looks.strip], [rec.checks, rec.looks.strip]);

  let errors;
  ({ out, errors } = await captured(() => film.main(['readout', '--out', file, '--check'], run(['replay does not match: d']), dir)));
  assert.equal(exitCode(), 1, 'a failed fact exits 1');
  assert.equal(out.at(-1), `film: checks: replay does not match; flashes 0 general, 0 red; 0 of 1 strip frames empty. Strip: ${stripFile.replace(/\\/g, '/')} (4 x 2). Failed: replay does not match: d.`);
  assert.ok(fs.existsSync(file) && fs.existsSync(stripFile), 'the film and its strip are written before the exit');
  assert.match(errors.at(-1), /^film: looks: /);
  ({ out } = await captured(() => film.main(['readout', '--out', file, '--check', '--json'], run(['replay does not match: d']), dir)));
  assert.equal(exitCode(), 1);
  assert.deepEqual([JSON.parse(out.at(-1)).ok, JSON.parse(out.at(-1)).checks.failed], [false, ['replay does not match: d']], 'a failed check emits ok: false in JSON while preserving exit code 1 and naming what failed');

  // A run whose strip was not drawn leaves no earlier strip behind; one without --check leaves the report as it was.
  await captured(() => film.main(['readout', '--out', file, '--check=replay'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a'), checked: { strip: null, checks: checks([]) } }), dir));
  assert.equal(exitCode(), undefined);
  assert.equal(fs.existsSync(stripFile), false);
  await captured(() => film.main(['readout', '--out', file], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a') }), dir));
  const plain = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
  assert.equal('checks' in plain, false);
  assert.equal('strip' in plain.looks, false);
});

test('still --check: the strip and the replay run in the launch that drew the PNG, and the record holds them', async (t) => {
  const dir = folder(t);
  const piece = validate(EXAMPLES.specimen);
  const manifest = { ...renderVector(piece, { seed: 4, t: playheads(piece)[0] }).manifest, scale: 1 };
  const bytes = png(piece.size.w, piece.size.h);
  const strip = { png: png(4, 2).toString('base64'), width: 320, height: 443, cells: [{ frame: 0, detail: 0.3 }] };
  const client = page([
    [(e) => e.includes('document.readyState'), true],
    [(e) => e.includes('function drawPng('), { png: bytes.toString('base64'), manifest, monotony: [] }],
    [(e) => e.includes('window.__checkParts.join'), bytes.length],
    [(e) => e.includes('function stripInPage('), strip],
    [(e) => e.includes('function comparePng('), [{ frame: 0, psnr: 99, pixels: 0, max: 0 }]],
    [() => true, true],
  ]);
  const edge = launches(client);
  const options = still.parseArgs(['specimen', '--out', path.join(dir, 's.png'), '--check']);
  const target = still.stillTarget(options, dir);
  const drawn = await still.drawStill(target, options, edge);
  assert.equal(edge.calls, 1, 'one browser launch');
  assert.deepEqual(drawn.checked.checks.replay, { ok: true, worstDb: 99, detail: `${piece.size.w} x ${piece.size.h} pixels, identical to the redraw` });
  assert.deepEqual(drawn.checked.checks.frames, { shown: 1, empty: [] });
  assert.deepEqual(drawn.checked.checks.failed, []);

  const { out } = await captured(() => still.main(['specimen', '--out', path.join(dir, 's.png'), '--check', '--json'], async () => ({ ...drawn, checked: { strip, checks: { ...drawn.checked.checks, failed: ['frame 0 is empty: detail 0 under 0.005'] } } }), dir));
  assert.equal(exitCode(), 1);
  const rec = JSON.parse(out.at(-1));
  assert.equal(rec.ok, false);
  assert.deepEqual(rec.looks, { strip: { path: path.join(dir, 's.png.strip.png'), width: 320, height: 443 } });
  assert.deepEqual(rec.checks.failed, ['frame 0 is empty: detail 0 under 0.005']);
  assert.equal(rec.outputs.length, 2);
});

test('still: an SVG that shows nothing is saved with a warning, on its line and in the record', async (t) => {
  const dir = folder(t);
  const save = async (name, draw, ...more) => {
    fs.writeFileSync(path.join(dir, name + '.cjs'), `module.exports = { name: '${name}', size: { w: 40, h: 30 }, outputs: ['raster', 'vector'], time: { duration: 1, hz: 2 }, draw(g, s, t) { ${draw} } };`);
    let record;
    const { errors } = await captured(async () => { record = await still.main(['./' + name + '.cjs', '--out', name + '.svg', '--json', ...more], undefined, dir, () => {}); });
    assert.equal(exitCode(), undefined, name);
    return { outputs: record.outputs, told: errors.filter((line) => line.startsWith('still: warning: ')) };
  };
  for (const [name, draw, warning] of [
    ['bare', '', 'the drawing is empty: it paints no mark'],
    ['away', 'g.fillRect(50, 0, 9, 9);', 'the drawing is empty: its one mark does not show on the sheet'],
    ['here', 'g.fillRect(5, 5, 9, 9);', undefined],
  ]) {
    const { outputs, told } = await save(name, draw);
    assert.equal(outputs[0].warning, warning, name);
    assert.deepEqual(told, warning ? ['still: warning: ' + warning] : [], name);
    assert.ok(fs.existsSync(outputs[0].path), name);
  }
  // Of several seconds, only the frame that shows nothing is named.
  const { outputs, told } = await save('leaves', 'g.fillRect(t > 0 ? 50 : 5, 5, 9, 9);', '--at', '0,0.5');
  assert.deepEqual([outputs.map((o) => o.warning !== undefined), told.length], [[false, true], 1]);
});
