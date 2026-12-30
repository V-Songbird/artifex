'use strict';

// npm run film in Node: its arguments, where a film goes, the page function
// that carries the page's own export back, and what the command writes. The
// export itself needs installed Edge: run npm run film and npm run replay.

const test = require('node:test');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseArgs, filmTarget, exportFilm, exportInPage, readFilmBytes, soundInPage, filmLooks, main, TIMEOUT_MS } = require('../tools/film-cli.js');

const ROOT = path.join(__dirname, '..');
// The looks line without the films.md path it ends on.
const withoutDoc = (line) => line.replace(/\. Looks: .*films\.md#look-at-a-film$/, '');
const EXAMPLES = require('../examples/index.js');
const { muxMp4 } = require('../core/film.js');
const { EDGE_AVCC } = require('./fake-media.js');

test('film: --help names the default scale, the long edge drawn at 1920 px', () => {
  const out = require('node:child_process').execFileSync(process.execPath, [path.join(ROOT, 'tools', 'film-cli.js'), '--help'], { encoding: 'utf8' });
  assert.match(out, /--scale n, default 1920 \/ long edge, at least 1/);
});

test('film: arguments name one piece and pass --scale and --bitrate to the page unchanged', () => {
  assert.deepEqual(parseArgs(['readout']), { piece: 'readout', style: null, out: null, film: {}, browser: { timeoutMs: TIMEOUT_MS } });
  assert.deepEqual(parseArgs(['./boat.cjs', '--out', 'boat.mp4', '--scale', '2', '--bitrate', '30000000', '--workers', '4', '--headed', '--edge', 'e.exe', '--timeout-ms', '900000']), {
    piece: './boat.cjs', style: null, out: 'boat.mp4', film: { scale: 2, bitrate: 30000000, workers: 4 },
    browser: { timeoutMs: 900000, headed: true, edge: 'e.exe' },
  });
  // A style draws nothing: --style parses, then filmTarget refuses it; tests/cli.test.js checks the whole message.
  assert.throws(() => filmTarget(parseArgs(['--style', 'impasto'])), { message: /^film: --style draws nothing, since a style is a guide/ });
  for (const args of [
    [], ['a', 'b'], ['--style', 'impasto', 'readout'], ['readout', '--scale', '0'], ['readout', '--scale', 'x'],
    ['readout', '--bitrate', '-1'], ['readout', '--out'], ['readout', '--timeout-ms', '99'], ['readout', '--timeout-ms', '3600001'],
    ['readout', '--other'],
  ]) assert.throws(() => parseArgs(args), /film|usage/, args.join(' '));
});

test('film: --out must name an .mp4, so a slip never replaces a piece or its data', () => {
  assert.equal(parseArgs(['readout', '--out', 'Boat.MP4']).out, 'Boat.MP4');
  for (const out of ['boat.cjs', 'boat.json', 'boat.mp4.bak', 'boat']) {
    assert.throws(() => parseArgs(['readout', '--out', out]), /--out must name an \.mp4 file/, out);
  }
});

test('film: --force passes one of the browser check\'s conditions to withEdge and refuses no-h264 by name', () => {
  assert.deepEqual(parseArgs(['settle', '--force', 'no-aac']).browser, { timeoutMs: TIMEOUT_MS, force: 'no-aac' });
  assert.equal(parseArgs(['settle', '--force', 'no-webgl2']).browser.force, 'no-webgl2');
  assert.throws(() => parseArgs(['settle', '--force', 'no-h264']), { message: /^film: --force no-h264 leaves the page only its WebM recording, which artifex film does not save; check that recording with node tools\/check-browser\.js --force no-h264 from the library root, which takes no piece and records the first film its run exports\nusage: artifex film / });
  assert.throws(() => parseArgs(['settle', '--force', 'gpu-crash']), { message: /^film: --force gpu-crash only hides WebGL2 .*use --crash-gpu <ms>.*\nusage: artifex film / });
  for (const args of [['settle', '--force'], ['settle', '--force', 'no-opus'], ['settle', '--force', 'constructor'], ['settle', '--force', 'no-aac', '--force', 'no-webgl2']]) {
    assert.throws(() => parseArgs(args), /film: .*--force/, args.join(' '));
  }
});

test('film: a film goes under out/, beside an external piece, or where --out says from the caller', (t) => {
  const cwd = path.join(ROOT, 'tests');
  assert.deepEqual(filmTarget(parseArgs(['readout']), cwd), { name: 'readout', external: null, file: path.join(ROOT, 'out', 'readout.mp4') });
  assert.equal(filmTarget(parseArgs(['readout', '--out', 'x/f.mp4']), cwd).file, path.join(cwd, 'x', 'f.mp4'));
  const fixture = filmTarget(parseArgs(['fixtures/noise-film.cjs']), cwd);
  assert.equal(fixture.name, fixture.external.names[0]);
  assert.equal(fixture.file, path.join(ROOT, 'out', 'pieces', 'tests', 'fixtures', 'noise-film.mp4'),
    'a piece inside the library films under out/pieces/, never into its tracked folder');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'mine.cjs'), "module.exports={name:'mine',size:{w:20,h:20},draw(){}};");
  assert.equal(filmTarget(parseArgs(['./mine.cjs']), dir).file, path.join(dir, 'mine.mp4'), 'a piece outside the library films beside itself');
  // An empty ARTIFEX_HOME, so an installed pack cannot change the unknown-name hint.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-home-'));
  const saved = process.env.ARTIFEX_HOME;
  process.env.ARTIFEX_HOME = home;
  t.after(() => {
    if (saved === undefined) delete process.env.ARTIFEX_HOME; else process.env.ARTIFEX_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.throws(() => filmTarget(parseArgs(['constructor']), cwd),
    (e) => e.message.startsWith(`film: no example called "constructor". Known: ${Object.keys(EXAMPLES).join(', ')}. For your own piece, pass its path, such as ./constructor.cjs\nusage: artifex film `));
});

test('film: --reframe reads a box timeline written t:WxH,... and atBox refuses one the piece cannot play by name before Edge starts', async () => {
  const keys = [{ t: 0, w: 1280, h: 720 }, { t: 0.5, w: 405, h: 720 }];
  assert.deepEqual(parseArgs(['refit', '--reframe', '0:1280x720,0.5:405x720']).reframe, keys);
  assert.equal('reframe' in parseArgs(['refit']), false, 'no timeline, no key');
  for (const [args, why] of [
    [['refit', '--reframe'], /film: --reframe needs a value/],
    [['refit', '--reframe', '0-1280x720,1:405x720'], /film: --reframe: box 0, "0-1280x720", must be t:WIDTHxHEIGHT/],
    [['refit', '--reframe', '0:1280x720,1:405x720', '--reframe', '0:720x720,1:405x720'], /film: give --reframe only once/],
  ]) assert.throws(() => parseArgs(args), why, args.join(' '));
  const cwd = path.join(ROOT, 'tests');
  assert.deepEqual(filmTarget(parseArgs(['refit', '--reframe', '0:1280x720,0.5:405x720']), cwd),
    { name: 'refit', external: null, file: path.join(ROOT, 'out', 'refit-reframe.mp4'), reframe: keys });
  for (const [list, why] of [
    ['0:1280x720,0:405x720', /film: --reframe: refit cannot play that box timeline: reframe\[1\]\.t must come after reframe\[0\]\.t/],
    ['0:1280x720,1:4000x720', /film: --reframe: refit cannot play that box timeline: box 1, 4000 x 720/],
    ['0:1280x720,2:405x720', /film: --reframe: refit cannot play that box timeline: reframe\[1\]\.t must be a playhead in \[0, 1\]/],
    ['0:1280x720', /film: --reframe: refit cannot play that box timeline: must be null or/],
  ]) assert.throws(() => filmTarget(parseArgs(['refit', '--reframe', list]), cwd), why, list);
  assert.throws(() => filmTarget(parseArgs(['readout', '--reframe', '0:960x640,1:640x640']), cwd), /film: --reframe: readout cannot play that box timeline: readout declares no boxes/);
  // The page selects the piece, then plays it along the timeline, before its film() runs.
  const calls = [];
  globalThis.window = { __artifex: {
    select: (name) => calls.push(['select', name]),
    setReframe: (k) => calls.push(['setReframe', k]),
    film: async () => { calls.push(['film']); return { bytes: 1, blob: new Blob([new Uint8Array(1)]) }; },
  } };
  try {
    await exportInPage('refit', {}, keys);
    assert.deepEqual(calls, [['select', 'refit'], ['setReframe', keys], ['film']]);
  } finally { delete globalThis.window; }
});

test('film: --seed films at that seed: the page sets it after select, which resets it, and its film records it', async () => {
  assert.equal(parseArgs(['readout', '--seed', '7']).seed, 7);
  assert.equal('seed' in parseArgs(['readout']), false, 'no seed, no key');
  for (const [args, why] of [
    [['readout', '--seed'], /film: --seed needs a value/],
    [['readout', '--seed', '1.5'], /film: --seed takes a whole number from 0 to 4294967295, got 1\.5/],
    [['readout', '--seed', '4294967296'], /film: --seed takes a whole number from 0 to 4294967295, got 4294967296/],
    [['readout', '--seed', '1', '--seed', '2'], /film: give --seed only once/],
  ]) assert.throws(() => parseArgs(args), why, args.join(' '));
  const cwd = path.join(ROOT, 'tests');
  assert.deepEqual(filmTarget(parseArgs(['readout', '--seed', '7']), cwd), { name: 'readout', external: null, file: path.join(ROOT, 'out', 'readout-seed7.mp4'), seed: 7 });
  assert.equal(filmTarget(parseArgs(['readout']), cwd).file, path.join(ROOT, 'out', 'readout.mp4'), 'no --seed, the piece\'s own name');
  assert.equal(filmTarget(parseArgs(['readout', '--seed', '7', '--out', 'mine.mp4']), cwd).file, path.join(cwd, 'mine.mp4'), '--out names the file whatever the seed');
  assert.equal(filmTarget(parseArgs(['refit', '--seed', '0', '--reframe', '0:1280x720,1:405x720']), cwd).seed, 0, 'seed 0 is a seed');
  const calls = [];
  globalThis.window = { __artifex: {
    select: (name) => calls.push(['select', name]),
    setSeed: (s) => calls.push(['setSeed', s]),
    film: async () => { calls.push(['film']); return { bytes: 1, blob: new Blob([new Uint8Array(1)]) }; },
  } };
  try {
    await exportInPage('readout', {}, null, null, 7);
    assert.deepEqual(calls, [['select', 'readout'], ['setSeed', 7], ['film']]);
  } finally { delete globalThis.window; delete globalThis.__artifexFilmBytes; }
  // exportFilm carries the target's seed into the page.
  const reply = JSON.stringify({ report: { bytes: 1 }, length: 1, sound: null });
  const sent = [];
  const client = { send: async (method, { expression }) => {
    sent.push(expression);
    if (expression.startsWith('(async () => (globalThis.__artifexValue')) return { result: { value: reply.length } };
    if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value: reply } };
    if (expression.startsWith('fetch(')) return { result: { value: await vm.runInNewContext(expression, { fetch, __artifexFilmBytes: Buffer.from('a') }) } };
    return { result: { value: true } };
  } };
  const edge = async (page, browser, work) => work(client, { errors: [], version: { Browser: 'stub' } });
  await exportFilm({ name: 'readout', external: { piece: EXAMPLES.readout, source: '' }, seed: 7 }, {}, {}, undefined, edge);
  assert.ok(sent.some((e) => /, 7, null, null\);\n\}\)\(\)/.test(e)), 'the seed is the page function\'s argument before the session and the settings, both null here');
});

test('film: --set films at that setting: checked before Edge starts, sent to the page after select, and named in the file', async () => {
  const cwd = path.join(ROOT, 'tests');
  const target = filmTarget(parseArgs(['drift', '--set', 'reach=200.5', '--set', 'turn=0.25']), cwd);
  assert.deepEqual(target.params, { reach: 200.5, turn: 0.25 });
  assert.equal(path.basename(target.file), 'drift-reach200.5-turn0.25.mp4', 'a film at another setting never replaces the piece\'s own');
  assert.equal('params' in filmTarget(parseArgs(['drift']), cwd), false, 'no setting, no key');
  for (const [args, why] of [
    [['drift', '--set', 'raech=1'], /^film: unknown setting raech=1, available keys are strokes, reach, turn\n/],
    [['drift', '--set', 'reach=9'], /^film: reach must be in \[/],
    [['drift', '--set', 'reach=100', '--set', 'reach=200'], /^film: give reach only once\n/],
    [['automaton', '--set', 'nope=1', '--session', 'x.session.json'], /^film: unknown setting nope=1/],
    [['drift', '--set', 'reach=100', '--session', 'x.session.json'], /^film: give --set only for a timed piece/],
  ]) assert.throws(() => filmTarget(parseArgs(args), cwd), (e) => why.test(e.message), args.join(' '));
  const calls = [];
  globalThis.window = { __artifex: {
    select: (name) => calls.push(['select', name]),
    setSeed: (s) => calls.push(['setSeed', s]),
    setParams: (values) => calls.push(['setParams', values]),
    film: async () => { calls.push(['film']); return { bytes: 1, blob: new Blob([new Uint8Array(1)]) }; },
  } };
  try {
    await exportInPage('drift', {}, null, null, 7, null, target.params);
    assert.deepEqual(calls, [['select', 'drift'], ['setSeed', 7], ['setParams', { reach: 200.5, turn: 0.25 }], ['film']]);
  } finally { delete globalThis.window; delete globalThis.__artifexFilmBytes; }
});

test('film: a saved session goes to the page before select, so the film is the session\'s, and exportFilm carries it to the page', async () => {
  const calls = [];
  globalThis.window = { __artifex: {
    session: (file, name) => calls.push(['session', file.piece, name]),
    select: (name) => calls.push(['select', name]),
    film: async () => { calls.push(['film']); return { bytes: 1, blob: new Blob([new Uint8Array(1)]) }; },
  } };
  try {
    await exportInPage('play-piece', {}, null, null, null, { file: { piece: 'play-piece' }, name: 'round.session.json' });
    assert.deepEqual(calls, [['session', 'play-piece', 'round.session.json'], ['select', 'play-piece'], ['film']]);
  } finally { delete globalThis.window; delete globalThis.__artifexFilmBytes; }
  const reply = JSON.stringify({ report: { bytes: 1 }, length: 1, sound: null });
  const sent = [];
  const client = { send: async (method, { expression }) => {
    sent.push(expression);
    if (expression.startsWith('(async () => (globalThis.__artifexValue')) return { result: { value: reply.length } };
    if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value: reply } };
    if (expression.startsWith('fetch(')) return { result: { value: await vm.runInNewContext(expression, { fetch, __artifexFilmBytes: Buffer.from('a') }) } };
    return { result: { value: true } };
  } };
  const edge = async (page, browser, work) => work(client, { errors: [], version: { Browser: 'stub' } });
  const session = { file: { piece: 'play-piece', ticks: 2 }, name: 'round.session.json', text: 'kept out of the page' };
  await exportFilm({ name: 'play-piece', external: { piece: EXAMPLES.readout, source: '' }, session }, {}, {}, undefined, edge);
  assert.ok(sent.some((e) => e.includes(', null, {"file":{"piece":"play-piece","ticks":2},"name":"round.session.json"}, null);\n})()')), 'the session, its file and name only, reaches the page function');
});

test('film: the page function selects the piece, passes the options to the page\'s film() and retains its file for binary transfer', async () => {
  const bytes = new Uint8Array(70000).map((_, i) => (i * 7) % 256);
  const calls = [];
  globalThis.window = {
    __artifex: {
      select: (name) => calls.push(['select', name]),
      film: async (opts) => { calls.push(['film', opts]); return { bytes: bytes.length, frames: 3, blob: new Blob([bytes]) }; },
    },
  };
  try {
    const result = await exportInPage('readout', { scale: 2, bitrate: 1e7 });
    assert.deepEqual(calls, [['select', 'readout'], ['film', { scale: 2, bitrate: 1e7 }]]);
    assert.deepEqual(result.report, { bytes: bytes.length, frames: 3 }, 'the blob stays in the page');
    assert.equal(result.length, bytes.length, 'returns byte length instead of a whole-file base64 string');
    assert.equal('data' in result, false, 'no whole-file base64 string crosses evaluateInPieces');
    assert.equal(Buffer.compare(Buffer.from(globalThis.__artifexFilmBytes), Buffer.from(bytes)), 0);
  } finally { delete globalThis.window; delete globalThis.__artifexFilmBytes; }
});

test('film: readFilmBytes accepts one authenticated binary POST, rejects incomplete films and clears __artifexFilmBytes', async () => {
  const payload = Buffer.alloc(5 * 1024 * 1024 + 7);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 256;
  const transfer = async (bytes, length, post = fetch) => {
    const page = vm.createContext({ __artifexFilmBytes: bytes, fetch: post });
    const client = { send: async (_, { expression }) => {
      assert.ok(expression.length < 512, 'CDP carries only control messages');
      return { result: { value: await vm.runInContext(expression, page) } };
    } };
    try { return await readFilmBytes(client, length); }
    finally { assert.equal('__artifexFilmBytes' in page, false, 'the page lets go of the film'); }
  };
  const got = await transfer(payload, payload.length, async (url, opts) => {
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.body === payload, true);
    assert.equal((await fetch(new URL('/invalid', url), { method: 'POST', body: Buffer.alloc(1) })).status, 403);
    assert.equal((await fetch(url)).status, 403);
    const result = await fetch(url, opts);
    assert.equal((await fetch(url, { method: 'POST', body: Buffer.alloc(1) })).status, 403);
    return result;
  });
  assert.equal(Buffer.compare(got, payload), 0);
  assert.equal((await transfer(Buffer.alloc(0), 0)).length, 0);
  await assert.rejects(transfer(payload.subarray(0, 12), payload.length), /incomplete binary transfer/);
  await assert.rejects(transfer(payload.subarray(0, 13), 12), /incomplete binary transfer/);
  await assert.rejects(transfer(payload, payload.length, async () => ({ ok: true })), /incomplete binary transfer/);
  await assert.rejects(transfer(payload, payload.length, async () => { throw new Error('disconnected'); }), /disconnected/);
});

test('film: the command writes the film and its report and prints one line; a film cut short writes nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const report = {
    frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 5, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 0.33,
    sound: { codec: 'mp4a' },
  };
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    let asked;
    await main(['readout', '--out', 'f.mp4', '--scale', '2'], async (...args) => { asked = args; return { browser: 'Edge/1', report, bytes: Buffer.from('abcde') }; }, dir);
    assert.deepEqual([asked[0].name, asked[1]], ['readout', { scale: 2 }]);
    assert.equal(fs.readFileSync(path.join(dir, 'f.mp4'), 'utf8'), 'abcde');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'f.mp4.json'), 'utf8'));
    assert.deepEqual([saved.file, saved.piece, saved.browser, saved.frames], [path.join(dir, 'f.mp4'), 'readout', 'Edge/1', 24]);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^film: .*f\.mp4: 24 frames, 1920 × 1080, 1\.00 s.*with an AAC soundtrack.* Report: .*f\.mp4\.json$/);
    await assert.rejects(main(['readout', '--out', 'g.mp4'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('abcd') }), dir),
      /4 of the film's 5 bytes arrived; nothing was written/);
    assert.equal(fs.existsSync(path.join(dir, 'g.mp4')), false);
    assert.equal('forced' in saved, false, 'an unforced film names no condition');
  } finally { console.log = log; }
});

test('film and still: a save that is stopped or cannot replace the old file leaves that one as it was, and names the new one', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-save-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  const report = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 8, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 0.33 };
  const still = require('../tools/still-cli.js').main;
  const save = {
    'f.mp4': (text) => main(['readout', '--out', 'f.mp4'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from(text) }), dir),
    'f.png': (text) => still(['readout', '--out', 'f.png'], async () => ({ bytes: Buffer.from(text), manifest: { piece: 'readout', seed: 1, size: { w: 1, h: 1 } } }), dir),
  };
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  const { writeFileSync, renameSync } = fs;
  for (const [name, write] of Object.entries(save)) {
    await write('old film');
    const listed = fs.readdirSync(dir).sort(), oldReport = name === 'f.mp4' && read('f.mp4.json');

    // Stopped half-way through its bytes, as by a full disk.
    const full = t.mock.method(fs, 'writeFileSync', (file, data, ...rest) => { writeFileSync(file, data.subarray(0, 4), ...rest); throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
    await assert.rejects(write('new film'), /disk full/);
    full.mock.restore();
    assert.equal(read(name), 'old film');
    assert.deepEqual(fs.readdirSync(dir).sort(), listed, 'half a file is not left behind');

    // Held by another program for good: the new file is whole beside it, and named.
    const locked = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); });
    let said;
    await assert.rejects(write('new film'), (e) => { said = e.message; return true; });
    locked.mock.restore();
    assert.ok(said.startsWith((name === 'f.mp4' ? 'film' : 'still') + ': could not replace '), said);
    const kept = fs.readdirSync(dir).filter((f) => !listed.includes(f));
    assert.equal(kept.length, 1);
    assert.equal(path.extname(kept[0]), path.extname(name), 'it opens like any other');
    assert.ok(said.includes('whole at ' + path.join(dir, kept[0])), said);
    assert.deepEqual([read(name), read(kept[0])], ['old film', 'new film']);
    if (oldReport) assert.equal(read('f.mp4.json'), oldReport, 'the old film keeps its own report');
    // Another save of the same process leaves the one kept before as it was.
    const again = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); });
    await assert.rejects(write('3rd film'), /could not replace/);
    again.mock.restore();
    const both = fs.readdirSync(dir).filter((f) => !listed.includes(f));
    assert.deepEqual(both.map(read).sort(), ['3rd film', 'new film']);
    for (const f of both) fs.rmSync(path.join(dir, f));

    // Held for a moment: the save waits for it.
    let tries = 0;
    const brief = t.mock.method(fs, 'renameSync', (...a) => { if (++tries < 3) throw Object.assign(new Error('held'), { code: 'EPERM' }); return renameSync(...a); });
    await write('new film');
    brief.mock.restore();
    assert.equal(read(name), 'new film');
    assert.deepEqual(fs.readdirSync(dir).sort(), listed, 'nothing is left beside it');
  }
});

test('film and still: a strip or captions that cannot be saved leave the earlier ones, and none is written through a link', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-beside-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['log', 'error']) t.mock.method(console, name, () => {});
  const at = (name) => path.join(dir, name), read = (name) => fs.readFileSync(at(name), 'utf8');
  const report = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 3, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1 };
  const checked = { checks: { failed: [] }, strip: { png: Buffer.from('new strip').toString('base64'), width: 1, height: 1, cells: [] } };
  const still = require('../tools/still-cli.js').main;
  fs.writeFileSync(at('talk.cjs'), "module.exports = { name: 'talk', size: { w: 9, h: 9 }, outputs: ['raster'], time: { duration: 1, hz: 24 }, state: () => ({ cues: { captions: [{ start: 0, end: 1, text: 'hi' }] } }), draw() {} };");
  for (const name of ['f.mp4.strip.png', 'f.png.strip.png', 'talk.vtt']) fs.writeFileSync(at(name), 'old');
  const { renameSync, lstatSync } = fs, { readlinkSync } = fs, derived = /\.(strip|sound)\.png$|\.vtt$|\.json$/;
  const full = t.mock.method(fs, 'renameSync', (from, to) => { if (/\.strip\.png$|\.vtt$/.test(to)) throw Object.assign(new Error('gone'), { code: 'EIO' }); return renameSync(from, to); });
  const film = (...args) => main(args, async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('abc'), checked }), dir);
  await assert.rejects(film('readout', '--out', 'f.mp4', '--check'), /could not replace .*f\.mp4\.strip\.png/);
  await assert.rejects(still(['readout', '--out', 'f.png', '--check'], async () => ({ bytes: Buffer.from('abc'), manifest: { piece: 'readout', seed: 1, size: { w: 1, h: 1 } }, checked }), dir), /could not replace .*f\.png\.strip\.png/);
  await assert.rejects(film('./talk.cjs', '--out', 'talk.mp4', '--captions', 'vtt'), /could not replace .*talk\.vtt/);
  full.mock.restore();
  assert.deepEqual(['f.mp4.strip.png', 'f.png.strip.png', 'talk.vtt'].map(read), ['old', 'old', 'old']);

  // A link left at a name the caller never gave is replaced, never written through. Making one takes a right Windows may refuse, so what it leads to is told here.
  for (const name of ['precious.txt', 'f.mp4.sound.png', 'f.mp4.json', 'talk.mp4.json']) fs.writeFileSync(at(name), 'mine');
  const led = t.mock.method(fs, 'lstatSync', (file, ...rest) => {
    const found = lstatSync(file, ...rest);
    return found && derived.test(file) ? Object.assign(found, { isSymbolicLink: () => true }) : found;
  });
  t.mock.method(fs, 'readlinkSync', (file, ...rest) => (derived.test(file) ? at('precious.txt') : readlinkSync(file, ...rest)));
  await main(['readout', '--out', 'f.mp4', '--check'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('abc'), checked, sound: { png: Buffer.alloc(24, 1).toString('base64'), seconds: 1 } }), dir);
  await still(['readout', '--out', 'f.png', '--check'], async () => ({ bytes: Buffer.from('abc'), manifest: { piece: 'readout', seed: 1, size: { w: 1, h: 1 } }, checked }), dir);
  await film('./talk.cjs', '--out', 'talk.mp4', '--captions', 'vtt');
  led.mock.restore();
  assert.match(read('talk.vtt'), /^WEBVTT/);
  assert.equal(JSON.parse(read('talk.mp4.json')).piece, 'talk');
  assert.deepEqual(['precious.txt', 'f.mp4.strip.png', 'f.png.strip.png'].map(read), ['mine', 'new strip', 'new strip']);
  assert.equal(fs.readFileSync(at('f.mp4.sound.png')).length, 24);
});

test('a save follows a real link to the file it names, makes one not there yet, and can replace the link itself', (t) => {
  const { saveWhole } = require('../tools/lib/save.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (name) => path.join(dir, name), read = (name) => fs.readFileSync(at(name), 'utf8'), linked = (name) => fs.lstatSync(at(name)).isSymbolicLink();
  try { fs.symlinkSync('old.txt', at('to-old')); } catch (e) {
    if (e.code === 'EPERM') return t.skip('making a link takes a right this Windows account lacks');
    throw e;
  }
  for (const name of ['old.txt', 'precious.txt']) fs.writeFileSync(at(name), 'old');
  // Through a folder link and back: '..' leaves the folder it leads to, not the one that holds it.
  fs.mkdirSync(at('far/inner'), { recursive: true });
  fs.symlinkSync(path.join('far', 'inner'), at('hop'), 'dir');
  fs.symlinkSync(['hop', '..', 'made.txt'].join(path.sep), at('to-absent'));
  fs.symlinkSync('loop', at('loop'));
  fs.symlinkSync('precious.txt', at('derived'));
  // Stopped half-way, it leaves what the link names as it was, or not there.
  const { writeFileSync } = fs, wrote = [];
  const full = t.mock.method(fs, 'writeFileSync', (file, data, ...rest) => { wrote.push(path.basename(file)); writeFileSync(file, data.slice(0, 1), ...rest); if (/\.part-/.test(file)) throw new Error('disk full'); });
  for (const name of ['to-old', 'to-absent']) assert.throws(() => saveWhole(at(name), 'new', 'film'), /disk full/);
  full.mock.restore();
  assert.deepEqual([wrote.length, wrote.every((name) => name.includes('.part-'))], [2, true], 'nothing is written under the final name');
  assert.deepEqual([read('old.txt'), fs.existsSync(at('to-absent')), linked('to-absent')], ['old', false, true]);
  for (const name of ['to-old', 'to-absent']) saveWhole(at(name), 'new', 'film');
  assert.throws(() => saveWhole(at('loop'), 'new', 'film'), { code: 'ELOOP' });
  saveWhole(at('derived'), 'new', 'film', { follow: false });
  assert.deepEqual(['to-old', 'to-absent', 'loop', 'derived'].map(linked), [true, true, true, false]);
  assert.deepEqual(['old.txt', 'to-absent', 'derived', 'precious.txt'].map(read), ['new', 'new', 'new', 'old']);
  if (process.platform !== 'win32') assert.equal(read('far/made.txt'), 'new');
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('.part-')), []);
});

test('film: the save lists each look npm run seeds has not drawn since the piece changed in its report, and states them in one stderr line', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-looks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piece = path.join(dir, 'looks-film.cjs');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), piece);
  const old = new Date(Date.now() - 3600e3);
  fs.utimesSync(piece, old, old);
  // Real strips, drawn beside the piece without Edge: frames, and at with a loupe.
  const { execFileSync } = require('node:child_process');
  for (const strip of [['--frames', '3'], ['--at', '1', '--loupe']]) {
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'contact-sheet.js'), piece, ...strip], { cwd: ROOT, stdio: 'ignore' });
  }
  const report = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1,
    sound: { codec: 'mp4a' }, shots: [{ name: 'a', start: 0, end: 24 }] };
  const out = [], errors = [];
  const { log, error } = console;
  console.log = (line) => out.push(line);
  console.error = (line) => errors.push(line);
  const film = async (rep, flags = [], name = 'looks-film') => {
    errors.length = 0;
    await main(['./' + name + '.cjs', ...flags], async () => ({ browser: 'Edge/1', report: rep, bytes: Buffer.from('a') }), dir);
    // A film at another seed or along a box timeline keeps its own file, and so its own report.
    const own = (flags.includes('--seed') ? '-seed' + flags[flags.indexOf('--seed') + 1] : '') + (flags.includes('--reframe') ? '-reframe' : '');
    return JSON.parse(fs.readFileSync(path.join(dir, name + own + '.mp4.json'), 'utf8')).looks;
  };
  try {
    // The piece keeps no contact list, so no contact strip is asked for.
    let looks = await film(report);
    assert.deepEqual(looks, { source: piece, fresh: ['frames', 'at', 'loupe'], stale: [], missing: ['seeds', 'shots', 'sound'] });
    assert.ok(fs.existsSync(path.join(dir, 'looks-film.mp4')), 'the film is saved whatever the looks');
    assert.equal(out.length, 1, 'stdout keeps its one summary line');
    // One state line, no command and no advice, ending on where films.md defines the looks.
    assert.match(errors[0], /\. Looks: .*skills\/artifex\/reference\/films\.md#look-at-a-film$/);
    assert.deepEqual(errors.map(withoutDoc), ['film: looks: 3 missing (seeds, shots, sound), 0 stale, 3 fresh (frames, at, loupe)']);
    // Strips at the piece's own seed and box do not count for a film at seed 7 along a box timeline.
    await film(report, ['--seed', '7', '--reframe', '0:320x180, 1:180x180']);
    assert.deepEqual(errors.map(withoutDoc), ['film: looks: 6 missing (seeds, frames, at, shots, loupe, sound), 0 stale, 0 fresh']);
    // The same piece keeping a contact list at seed 7 only asks for its strip, by the list's name, in a film at that seed.
    fs.writeFileSync(path.join(dir, 'looks-kept.cjs'), fs.readFileSync(piece, 'utf8').replace("name: 'looks-film',", "name: 'looks-kept',"
      + " build: [['plan', (s) => { if (s.seed === 7) s.cues = { contacts: [{ seconds: 1 }], shots: [] }; }]],"));
    looks = await film(report, [], 'looks-kept');
    assert.deepEqual([looks.contacts, looks.missing], [undefined, ['seeds', 'frames', 'at', 'shots', 'loupe', 'sound']]);
    looks = await film(report, ['--seed', '7'], 'looks-kept');
    assert.deepEqual([looks.contacts, looks.missing], [['cues.contacts'], ['seeds', 'frames', 'at', 'shots', 'contacts', 'loupe', 'sound']]);
    assert.deepEqual(errors.map(withoutDoc), ['film: looks: 7 missing (seeds, frames, at, shots, contacts, loupe, sound), 0 stale, 0 fresh']);
    // A contact list named with a $ is single-quoted, so the pasted command reads it literally.
    fs.writeFileSync(path.join(dir, 'looks-dollar.cjs'), fs.readFileSync(piece, 'utf8').replace("name: 'looks-film',", "name: 'looks-dollar',"
      + " build: [['plan', (s) => { s.cues$ = { contacts: [{ seconds: 1 }] }; }]],"));
    assert.deepEqual((await film(report, [], 'looks-dollar')).contacts, ['cues$.contacts']);
    // A piece keeping its contact list only at its own size names none in a film along a box timeline,
    // since npm run seeds --reframe would refuse the list.
    fs.writeFileSync(path.join(dir, 'looks-boxed.cjs'), fs.readFileSync(piece, 'utf8').replace("name: 'looks-film',", "name: 'looks-boxed',"
      + " build: [['plan', (s) => { if (!s.reframe) s.cues = { contacts: [{ seconds: 1 }] }; }]],"));
    assert.deepEqual((await film(report, [], 'looks-boxed')).contacts, ['cues.contacts']);
    assert.equal((await film(report, ['--reframe', '0:320x180,1:180x180'], 'looks-boxed')).contacts, undefined);
    // Files named as npm run seeds names a shots strip and a frames strip with sound count as those looks.
    for (const name of ['looks-film-shots.html', 'looks-film-frames-sound.html']) fs.writeFileSync(path.join(dir, name), 'x');
    looks = await film(report);
    assert.deepEqual([looks.fresh, looks.stale, looks.missing], [['frames', 'at', 'shots', 'loupe', 'sound'], [], ['seeds']]);
    assert.deepEqual(errors.map(withoutDoc), ['film: looks: 1 missing (seeds), 0 stale, 5 fresh (frames, at, shots, loupe, sound)']);
    // Only strips at the film's seed and box timeline count: none drawn so far is for a film at seed 7,
    // a strip at seed 7 is, and a contact sheet along the box timeline counts for a film along it at any seed.
    looks = await film(report, ['--seed', '7']);
    assert.deepEqual([looks.fresh, looks.missing], [[], ['seeds', 'frames', 'at', 'shots', 'loupe', 'sound']]);
    for (const name of ['looks-film-shots-seed7.html', 'looks-film-seeds-reframe.html']) fs.writeFileSync(path.join(dir, name), 'x');
    assert.deepEqual((await film(report, ['--seed', '7'])).fresh, ['shots']);
    assert.deepEqual((await film(report, ['--seed', '7', '--reframe', '0:320x180,1:180x180'])).fresh, ['seeds']);
    // An edit to the piece makes every strip drawn before it stale; a film without shots or sound needs neither strip.
    fs.utimesSync(piece, new Date(), new Date(Date.now() + 60e3));
    looks = await film(report);
    assert.deepEqual([looks.fresh, looks.stale, looks.missing], [[], ['frames', 'at', 'shots', 'loupe', 'sound'], ['seeds']]);
    looks = await film({ ...report, sound: null, shots: null });
    assert.deepEqual([looks.fresh, looks.stale, looks.missing], [[], ['frames', 'at', 'loupe'], ['seeds']]);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], /^film: looks: 1 missing \(seeds\), 3 stale \(frames, at, loupe\) older than .*looks-film\.cjs, 0 fresh\. Looks: /);
    // A state keeping several contact lists names them all in the report; the line counts the look once.
    fs.writeFileSync(path.join(dir, 'looks-many.cjs'), fs.readFileSync(piece, 'utf8').replace("name: 'looks-film',", "name: 'looks-many',"
      + " build: [['plan', (s) => { s.cues = { contacts: [{ seconds: 1 }], more: [{ seconds: 0.5 }] }; }]],"));
    assert.deepEqual((await film(report, [], 'looks-many')).contacts, ['cues.contacts', 'cues.more']);
    assert.deepEqual(errors.map(withoutDoc), ['film: looks: 7 missing (seeds, frames, at, shots, contacts, loupe, sound), 0 stale, 0 fresh']);
  } finally { Object.assign(console, { log, error }); }
});

test('film: an edit to a local module the piece requires, even through another, makes its strips stale', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-helped-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'lib'));
  const piece = path.join(dir, 'looks-helped.cjs'), ground = path.join(dir, 'lib', 'ground.js'), tone = path.join(dir, 'lib', 'tone.js');
  fs.writeFileSync(piece, "const ground = require('./lib/ground.js');\n" + fs.readFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), 'utf8')
    .replace("name: 'looks-film',", "name: 'looks-helped',").replace("g.fillStyle = '#808080';", 'g.fillStyle = ground;'));
  fs.writeFileSync(ground, "module.exports = require('./tone.js');\n");
  fs.writeFileSync(tone, "module.exports = '#808080';\n");
  const old = new Date(Date.now() - 3600e3);
  for (const file of [piece, ground, tone]) fs.utimesSync(file, old, old);
  fs.writeFileSync(path.join(dir, 'looks-helped-frames.html'), 'x');
  const report = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1 };
  const errors = [];
  const { log, error } = console;
  console.log = () => {};
  console.error = (line) => errors.push(line);
  const film = async () => {
    errors.length = 0;
    await main(['./looks-helped.cjs'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a') }), dir);
    return JSON.parse(fs.readFileSync(path.join(dir, 'looks-helped.mp4.json'), 'utf8')).looks;
  };
  try {
    assert.deepEqual((await film()).fresh, ['frames']);
    // The piece's own module is untouched; only the module its helper requires changed.
    fs.utimesSync(tone, new Date(), new Date(Date.now() + 60e3));
    const looks = await film();
    assert.deepEqual([looks.source, looks.fresh, looks.stale], [tone, [], ['frames']]);
    assert.match(errors.at(-1) ?? '', /, 1 stale \(frames\) older than .*tone\.js, /);
  } finally { Object.assign(console, { log, error }); }
});

test('film: an edit to a helper the piece requires from a sibling folder makes its strips stale', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-sibling-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['pieces', 'lib']) fs.mkdirSync(path.join(dir, sub));
  const pieces = path.join(dir, 'pieces'), piece = path.join(pieces, 'looks-sibling.cjs'), helper = path.join(dir, 'lib', 'helper.js');
  fs.writeFileSync(piece, "const ground = require('../lib/helper.js');\n" + fs.readFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), 'utf8')
    .replace("name: 'looks-film',", "name: 'looks-sibling',").replace("g.fillStyle = '#808080';", 'g.fillStyle = ground;'));
  // A require back to the piece, never run, is a cycle the walk must survive.
  fs.writeFileSync(helper, "module.exports = '#808080';\nfunction unused() { require('../pieces/looks-sibling.cjs'); }\n");
  const old = new Date(Date.now() - 3600e3);
  for (const file of [piece, helper]) fs.utimesSync(file, old, old);
  fs.writeFileSync(path.join(pieces, 'looks-sibling-frames.html'), 'x');
  const report = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1 };
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  const film = async () => {
    await main(['./looks-sibling.cjs'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a') }), pieces);
    return JSON.parse(fs.readFileSync(path.join(pieces, 'looks-sibling.mp4.json'), 'utf8')).looks;
  };
  try {
    assert.deepEqual((await film()).fresh, ['frames']);
    fs.utimesSync(helper, new Date(), new Date(Date.now() + 60e3));
    const looks = await film();
    assert.deepEqual([looks.source, looks.fresh, looks.stale], [helper, [], ['frames']]);
  } finally { Object.assign(console, { log, error }); }
});

test('film: a newer library core module a piece reaches by relative require leaves its strips fresh', async (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const out = path.join(__dirname, '..', 'out');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(out, 'artifex-film-library-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piece = path.join(dir, 'looks-library.cjs'), core = path.join(ROOT, 'core', 'num.js');
  fs.writeFileSync(piece, "require('../../core/num.js');\n" + fs.readFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), 'utf8')
    .replace("name: 'looks-film',", "name: 'looks-library',"));
  // The core module is newer than the piece and its strip.
  const base = fs.statSync(core).mtimeMs, strip = path.join(dir, 'looks-library-frames.html');
  fs.writeFileSync(strip, 'x');
  fs.utimesSync(piece, new Date(base - 7200e3), new Date(base - 7200e3));
  fs.utimesSync(strip, new Date(base - 3600e3), new Date(base - 3600e3));
  const looks = filmLooks({ name: 'looks-library', external: loadExternal(piece) }, { frames: 24 });
  assert.deepEqual([looks.source, looks.fresh, looks.stale], [piece, ['frames'], []]);
});

test('film: the looks build the piece once, however many contact lists its state offers', async (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-builds-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); delete globalThis.__filmBuilds; });
  const piece = path.join(dir, 'looks-builds.cjs');
  fs.writeFileSync(piece, fs.readFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), 'utf8').replace("name: 'looks-film',", "name: 'looks-builds',"
    + " build: [['plan', (s) => { globalThis.__filmBuilds = (globalThis.__filmBuilds || 0) + 1;"
    + " s.cues = { contacts: [{ seconds: 1 }], more: [{ frame: 3 }], late: [{ seconds: 9 }] }; }]],"));
  globalThis.__filmBuilds = 0;
  const looks = filmLooks({ name: 'looks-builds', external: loadExternal(piece) }, { frames: 24 });
  // The list past the film's end is still refused, from the same build.
  assert.deepEqual([looks.contacts, globalThis.__filmBuilds], [['cues.contacts', 'cues.more'], 1]);
});

test('film: a ../shared helper the export bundles makes strips stale, and one gone by the save is skipped with the report still written', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-shared-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['pieces', 'shared']) fs.mkdirSync(path.join(dir, sub));
  const pieces = path.join(dir, 'pieces'), piece = path.join(pieces, 'looks-shared.cjs'), helper = path.join(dir, 'shared', 'tone.js');
  fs.writeFileSync(piece, "const tone = require('../shared/tone.js');\n" + fs.readFileSync(path.join(__dirname, 'fixtures', 'looks-film.cjs'), 'utf8')
    .replace("name: 'looks-film',", "name: 'looks-shared',").replace("g.fillStyle = '#808080';", 'g.fillStyle = tone;'));
  fs.writeFileSync(helper, "module.exports = '#808080';\n");
  const old = new Date(Date.now() - 3600e3);
  for (const file of [piece, helper]) fs.utimesSync(file, old, old);
  fs.writeFileSync(path.join(pieces, 'looks-shared-frames.html'), 'x');
  fs.utimesSync(helper, new Date(), new Date(Date.now() + 60e3));
  const report = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1 };
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  const film = async (during = () => {}) => {
    await main(['./looks-shared.cjs'], async () => { during(); return { browser: 'Edge/1', report, bytes: Buffer.from('a') }; }, pieces);
    return JSON.parse(fs.readFileSync(path.join(pieces, 'looks-shared.mp4.json'), 'utf8')).looks;
  };
  try {
    let looks = await film();
    assert.deepEqual([looks.source, looks.fresh, looks.stale], [helper, [], ['frames']]);
    // The helper is deleted while the film exports: the save skips it and judges the strips by the piece alone.
    fs.rmSync(path.join(pieces, 'looks-shared.mp4.json'));
    looks = await film(() => fs.rmSync(helper));
    assert.deepEqual([looks.source, looks.fresh, looks.stale], [piece, ['frames'], []]);
    // The piece's own module gone by the save is skipped the same way, so the helper alone dates the strips.
    fs.writeFileSync(helper, "module.exports = '#808080';\n");
    fs.utimesSync(helper, new Date(), new Date(Date.now() + 60e3));
    fs.rmSync(path.join(pieces, 'looks-shared.mp4.json'));
    looks = await film(() => fs.rmSync(piece));
    assert.deepEqual([looks.source, looks.fresh, looks.stale], [helper, [], ['frames']]);
  } finally { Object.assign(console, { log, error }); }
});

// tools/piece-input.js folds case on win32 and darwin only, and a case-sensitive volume (a macOS one can be) resolves
// no second spelling; so the case-spelling tests run where the platform folds and the volumes under test ignore case.
const caseSkip = () => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return 'tools/piece-input.js folds case only on win32 and darwin';
  const other = (folder) => folder === folder.toUpperCase() ? folder.toLowerCase() : folder.toUpperCase();
  return [os.tmpdir(), ROOT].every((folder) => fs.existsSync(other(folder))) ? false : 'a volume here is case-sensitive, so a second spelling names no file';
};

test('film: loadExternal runs one helper required under two spellings once, so both share its state', { skip: caseSkip() }, (t) => {
  const { loadExternal, slash } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-spell-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'helper.cjs'), 'module.exports = { count: 0 };\n');
  const base = slash(path.join(ROOT, 'core')) + '/';
  const fixture = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'burst-film.cjs'), 'utf8').split('../../core/').join(base);
  const counts = [];
  for (const [name, head] of [['once', "require('./helper.cjs');\n"], ['twice', "if (require('./helper.cjs') !== require('./HELPER.cjs')) throw new Error('two instances');\n"]]) {
    const file = path.join(dir, name + '.cjs');
    fs.writeFileSync(file, head + fixture);
    counts.push(loadExternal([file], dir).moduleCount);
  }
  assert.equal(counts[1], counts[0], 'module counts, one spelling then two: ' + counts.join(', '));
});

test('film: a piece reaching core through a miscased path still bundles core as library modules', { skip: caseSkip() }, (t) => {
  const { loadExternal, slash } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-case-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = [];
  for (const folder of ['core', 'CORE']) {
    const base = slash(path.join(ROOT, folder)) + '/';
    const file = path.join(dir, 'p-' + folder + '.cjs');
    fs.writeFileSync(file, fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'burst-film.cjs'), 'utf8').split('../../core/').join(base));
    const loaded = loadExternal([file], dir);
    seen.push([loaded.moduleCount, loaded.library.join(',')]);
  }
  assert.deepEqual(seen[1], seen[0], 'a miscased core path changed the bundle: ' + JSON.stringify(seen));
  assert.ok(seen[0][1].startsWith('core/'), 'core was not bundled as library modules: ' + JSON.stringify(seen));
});

// A piece that requires `needs` and registers under `name`; one file listed twice is the same piece.
const listedPiece = (name, needs = '') => needs + `\nmodule.exports = { name: '${name}', size: { w: 10, h: 10 }, draw(g) { g.fillRect(0, 0, 10, 10); } };\n`;

test('film: loadExternal takes one piece listed under two differently cased spellings as one piece', { skip: caseSkip() }, (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-named-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('named-twice'));
  const loaded = loadExternal(['piece.cjs', 'PIECE.cjs'], dir);
  assert.deepEqual(loaded.names, ['named-twice']);
  assert.equal(loaded.pieces.length, 2);
  assert.equal(loaded.pieces[1].id, loaded.pieces[0].id);
});

test('film: loadExternal takes one piece listed under a link and its target as one piece', (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-named-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('named-linked'));
  try { fs.symlinkSync(path.join(dir, 'piece.cjs'), path.join(dir, 'alias.cjs')); } catch (error) { return t.skip('no symbolic links here: ' + error.code); }
  const loaded = loadExternal(['piece.cjs', 'alias.cjs'], dir);
  assert.deepEqual(loaded.names, ['named-linked']);
  assert.equal(loaded.pieces[1].id, loaded.pieces[0].id);
  fs.writeFileSync(path.join(dir, 'other.cjs'), listedPiece('named-linked'));
  assert.throws(() => loadExternal(['piece.cjs', 'other.cjs'], dir), /are both named named-linked/, 'two files under one name are still refused');
});

test('film: a confined load passes a listed file reached through a miscased spelling', { skip: caseSkip() }, (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-confine-case-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'helper.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('confined-case', "require('./HELPER.cjs');"));
  fs.writeFileSync(path.join(dir, 'unlisted.cjs'), 'module.exports = 2;\n');
  const confine = { root: dir, files: ['piece.cjs', 'helper.cjs'] };
  assert.equal(loadExternal('piece.cjs', dir, { confine }).moduleCount, 2);
  assert.equal(loadExternal('PIECE.cjs', dir, { confine }).moduleCount, 2, 'a miscased entry');
  assert.equal(loadExternal('piece.cjs', dir, { confine: { ...confine, root: dir.toUpperCase() } }).moduleCount, 2, 'a miscased root');
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('confined-case', "require('./UNLISTED.cjs');"));
  assert.throws(() => loadExternal('piece.cjs', dir, { confine }), /not a listed file/, 'a miscased unlisted file is still refused');
});

test('film: a confined load checks a link by the file it reaches', (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-confine-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'helper.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'unlisted.cjs'), 'module.exports = 2;\n');
  try {
    fs.symlinkSync(path.join(dir, 'helper.cjs'), path.join(dir, 'to-listed.cjs'));
    fs.symlinkSync(path.join(dir, 'unlisted.cjs'), path.join(dir, 'to-unlisted.cjs'));
  } catch (error) { return t.skip('no symbolic links here: ' + error.code); }
  const confine = { root: dir, files: ['piece.cjs', 'helper.cjs', 'to-unlisted.cjs'] };
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('confined-link', "require('./to-listed.cjs');"));
  assert.equal(loadExternal('piece.cjs', dir, { confine }).moduleCount, 2, 'a link to a listed file');
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('confined-link', "require('./to-unlisted.cjs');"));
  assert.throws(() => loadExternal('piece.cjs', dir, { confine }), /not a listed file/, 'a listed link to an unlisted file');
});

// A link to a folder: a junction on Windows (needs an absolute target, no symlink right), a symbolic link elsewhere.
const folderLink = (target, link) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

test('film: loadExternal takes one piece listed under a folder link and its target as one piece', (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-named-folder-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, 'real', 'piece.cjs'), listedPiece('named-folder-linked'));
  folderLink(path.join(dir, 'real'), path.join(dir, 'alias'));
  const loaded = loadExternal(['real/piece.cjs', 'alias/piece.cjs'], dir);
  assert.deepEqual(loaded.names, ['named-folder-linked']);
  assert.equal(loaded.pieces[1].id, loaded.pieces[0].id);
  fs.writeFileSync(path.join(dir, 'other.cjs'), listedPiece('named-folder-linked'));
  assert.throws(() => loadExternal(['real/piece.cjs', 'other.cjs'], dir), /are both named named-folder-linked/, 'two files under one name are still refused');
});

test('film: a confined load checks a file reached through a folder link by the file it reaches', (t) => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-confine-folder-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, 'real', 'helper.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'real', 'unlisted.cjs'), 'module.exports = 2;\n');
  folderLink(path.join(dir, 'real'), path.join(dir, 'alias'));
  const confine = { root: dir, files: ['piece.cjs', 'real/helper.cjs'] };
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('confined-folder-link', "require('./alias/helper.cjs');"));
  assert.equal(loadExternal('piece.cjs', dir, { confine }).moduleCount, 2, 'a listed file through a folder link');
  fs.writeFileSync(path.join(dir, 'piece.cjs'), listedPiece('confined-folder-link', "require('./alias/unlisted.cjs');"));
  assert.throws(() => loadExternal('piece.cjs', dir, { confine }), /not a listed file/, 'an unlisted file through a folder link');
});

test('film: a film with sound writes its decoded soundtrack\'s picture beside the report; one without leaves none', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The page draws the picture only when the film has sound.
  const drawn = [];
  globalThis.window = { __artifex: { select() {}, film: async () => ({ bytes: 2, frames: 3, sound: { codec: 'mp4a' }, blob: new Blob([new Uint8Array(2)]) }) } };
  try {
    const { sound } = await exportInPage('readout', {}, null, async (bytes, report) => { drawn.push([bytes.length, report.frames]); return { png: 'AA==' }; });
    assert.deepEqual([sound, drawn], [{ png: 'AA==' }, [[2, 3]]]);
    globalThis.window.__artifex.film = async () => ({ bytes: 2, blob: new Blob([new Uint8Array(2)]) });
    assert.equal((await exportInPage('drift', {}, null, () => assert.fail('a silent film is not drawn'))).sound, null);
  } finally { delete globalThis.window; }
  const report = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 0.33, sound: { codec: 'mp4a' } };
  // A PNG's signature and IHDR: 1280 x 320, enough for the report to read its size.
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]), Buffer.from([0, 0, 5, 0, 0, 0, 1, 64, 8, 6, 0, 0, 0])]);
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    const sound = { png: png.toString('base64'), seconds: 1, peakDb: -1.5, rmsDb: { min: -60, max: -12 } };
    await main(['readout', '--out', 'f.mp4'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a'), sound }), dir);
    const file = path.join(dir, 'f.mp4.sound.png');
    assert.deepEqual(fs.readFileSync(file), png);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'f.mp4.json'), 'utf8')).decoded, { file, width: 1280, height: 320, seconds: 1, peakDb: -1.5, rmsDb: { min: -60, max: -12 } });
    assert.match(lines[0], /with an AAC soundtrack\..* Decoded soundtrack: .*f\.mp4\.sound\.png\. Report: /);
    // When the page supplies loudness and true peak on the decoded track, the report carries driftMs, lufs and dbtp too.
    const measured = { ...sound, driftMs: 0, lufs: -14.02, dbtp: -1.38, rises: [0.25, 0.75] };
    await main(['readout', '--out', 'm.mp4'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a'), sound: measured }), dir);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'm.mp4.json'), 'utf8')).decoded,
      { file: path.join(dir, 'm.mp4.sound.png'), width: 1280, height: 320, seconds: 1, driftMs: 0, lufs: -14.02, dbtp: -1.38, peakDb: -1.5, rmsDb: { min: -60, max: -12 }, rises: [0.25, 0.75] });
    // A decode the browser refuses is named; an earlier picture never stands in for it.
    await main(['readout', '--out', 'f.mp4'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a'), sound: { error: 'Unable to decode audio data' } }), dir);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'f.mp4.json'), 'utf8')).decoded, { error: 'Unable to decode audio data' });
    assert.match(lines[2], / The soundtrack could not be decoded to draw it: Unable to decode audio data\. Report: /);
    // A silent film says nothing new.
    fs.writeFileSync(file, png);
    const silent = { ...report, sound: null };
    await main(['drift', '--out', 'f.mp4'], async () => ({ browser: 'Edge/1', report: silent, bytes: Buffer.from('a'), sound: null }), dir);
    assert.equal(fs.existsSync(file), false);
    assert.equal('decoded' in JSON.parse(fs.readFileSync(path.join(dir, 'f.mp4.json'), 'utf8')), false);
    assert.doesNotMatch(lines[3], /soundtrack/);
  } finally { console.log = log; }
});

// Runs soundInPage in Node against a decoded track of `seconds` at 48 kHz: a
// 2D context that records its red cut lines and labels, and a canvas that saves nothing.
// `sample(i)` is the track's i-th sample, a steady tone unless given.
async function soundInNode(seconds, report, shots, inPage = soundInPage, sample = (i) => 0.5 * Math.sin(i / 10)) {
  const drawn = [];
  const g = new Proxy({}, {
    get: (target, key) => (key in target ? target[key]
      : key === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) })
        : (...args) => { if (target.fillStyle === '#e8705a' || key === 'fillText') drawn.push([key, ...args]); }),
  });
  const channel = Float32Array.from({ length: Math.round(seconds * 48000) }, (_, i) => sample(i));
  globalThis.OfflineAudioContext = class { async decodeAudioData() { return { numberOfChannels: 2, sampleRate: 48000, getChannelData: () => channel }; } };
  // Kept in memory: drawn on a graphics process that ends, the picture comes back empty beside a film that is whole.
  const getContext = (kind, options) => { assert.deepEqual([kind, options], ['2d', { willReadFrequently: true }]); return g; };
  globalThis.document = { createElement: () => ({ getContext, toDataURL: () => 'data:image/png;base64,AA==' }) };
  try { return { sound: await inPage(new Uint8Array(4), report, 400, 32, 8, shots), drawn }; }
  finally { delete globalThis.OfflineAudioContext; delete globalThis.document; }
}

test('film: the decoded soundtrack\'s picture marks each shot cut where the next shot starts, and names an empty track', async () => {
  const report = { frames: 48, hz: 24 };
  const { sound, drawn } = await soundInNode(2, report, [{ name: 'open', start: 0, end: 12 }, { name: 'turn', start: 12, end: 36 }, { name: 'close', start: 36, end: 48 }]);
  assert.equal(sound.png, 'AA==');
  assert.deepEqual(drawn.filter(([key]) => key === 'fillRect').map(([, x]) => x + 1), [100, 300], 'a red line where turn and close start, 12 and 36 of 48 frames');
  assert.deepEqual(drawn.filter(([key, text]) => key === 'fillText' && /^[a-z]/.test(text)).map(([, text]) => text), ['turn', 'close']);
  assert.ok(Math.abs(sound.peakDb + 6) < 0.1 && sound.rmsDb.max <= sound.peakDb, 'the shared summary, rounded to 0.1 dB');
  assert.equal(sound.driftMs, 0, 'decoded duration matches the frame grid');
  const { measureLoudness } = require('../core/film.js');
  const withMeter = (await soundInNode(2.04, report, null, (b, r, w, wv, rw, s) => soundInPage(b, r, w, wv, rw, s, measureLoudness))).sound;
  assert.equal(withMeter.driftMs, 40);
  assert.ok(Number.isFinite(withMeter.lufs) && Number.isFinite(withMeter.dbtp) && withMeter.dbtp >= withMeter.peakDb - 0.1);
  assert.equal((await soundInNode(2, report, null)).drawn.filter(([key]) => key === 'fillRect').length, 0, 'a piece with no shot list has no cuts');
  // A track that decodes to no samples is named, never drawn with its marks at NaN.
  assert.deepEqual(await soundInNode(0, report, null), { sound: { error: 'the soundtrack holds no samples, so there is nothing to draw' }, drawn: [] });
});

test('film: the decoded soundtrack\'s picture shades a silent opening and a silent gap between cues, as the --sound strip does', async () => {
  // Silent for 1.5 s, a tone to 2 s, silent again to 2.8 s, a tone to the end at 3 s.
  const tone = (i) => (i >= 72000 && i < 96000) || i >= 134400 ? 0.5 * Math.sin(i / 10) : 0;
  const labels = (drawn) => drawn.filter(([key, text]) => key === 'fillText' && text.startsWith('silent')).map(([, text]) => text);
  assert.deepEqual(labels((await soundInNode(3, { frames: 72, hz: 24 }, null, soundInPage, tone)).drawn), ['silent 1.5 s', 'silent 0.8 s']);
  assert.deepEqual(labels((await soundInNode(3, { frames: 72, hz: 24 }, null)).drawn), [], 'a steady track shades nothing');
});

test('film: decoded rises survive opposite polarity and single-channel bursts, ignoring silence and low noise', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const rate = 48000, left = new Float32Array(rate), right = new Float32Array(rate);
  assert.deepEqual(soundRises([left], rate), []);
  for (let i = 0; i < rate / 50; i++) {
    const burst = Math.sin(2 * Math.PI * 1000 * i / rate) * Math.exp(-i / 480);
    left[4800 + i] = 0.0005 * burst;
    left[12000 + i] = burst;
    right[12000 + i] = -burst;
    right[36000 + i] = burst;
  }
  assert.deepEqual(soundRises([left.subarray(0, 10000)], rate), []);
  assert.deepEqual(soundRises([left], rate), [0.25]);
  assert.deepEqual(soundRises([left, right], rate), [0.25, 0.75]);
});

test('film: faint stereo noise cannot displace four rises in the other channel', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const rate = 48000, bed = new Float32Array(2 * rate), noise = new Float32Array(bed.length);
  const hits = [0.4, 0.8, 1.2, 1.6];
  for (let i = rate; i < rate + 960; i++) noise[i] = i % 2 ? 0.0012 : -0.0012;
  for (const hz of [400, 100]) {
    for (let i = 0; i < bed.length; i++) {
      const t = i / rate;
      const gain = hits.some((start) => t >= start && t < start + 0.05) ? 0.3 : 0.05 * Math.min(1, 5 * t);
      bed[i] = gain * Math.sin(2 * Math.PI * hz * t);
    }
    assert.deepEqual(soundRises([bed, noise], rate), hits);
    assert.deepEqual(soundRises([noise, bed], rate), hits);
  }
});

test('film: a faint channel cannot raise the difference peak and mask a hit over bass', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const rate = 48000, bed = new Float32Array(2 * rate), noise = new Float32Array(bed.length);
  for (let i = 0; i < bed.length; i++) {
    const t = i / rate;
    bed[i] = 0.5 * Math.min(1, 5 * t) * Math.sin(2 * Math.PI * 40 * t);
    if (t >= 1 && t < 1.05) bed[i] += 0.085 * Math.sin(2 * Math.PI * 400 * t);
    if (t >= 0.5 && t < 0.52) noise[i] = i % 2 ? 0.012 : -0.012;
  }
  const solo = soundRises([bed], rate);
  assert.ok(solo.includes(1));
  assert.deepEqual(soundRises([bed, noise], rate), solo);
  assert.deepEqual(soundRises([noise, bed], rate), solo);
});

test('film: a faint alternating burst stays below the absolute rise floor', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const rate = 48000, noise = new Float32Array(rate);
  for (let i = rate / 2; i < rate / 2 + 960; i++) noise[i] = i % 2 ? 0.0006 : -0.0006;
  assert.deepEqual(soundRises([noise], rate), []);
});

test('film: a first difference below -60 dBFS gives no rise on a steady bed', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const rate = 48000, bed = new Float32Array(rate);
  for (let i = 0; i < rate; i++) bed[i] = 0.002 * Math.min(1, 5 * i / rate);
  for (let i = rate / 2; i < rate / 2 + 960; i++) bed[i] += i % 2 ? 0.00005 : -0.00005;
  assert.deepEqual(soundRises([bed], rate), []);
});

test('film: a bass cutoff leaves room for four real rises, including hits over the bass', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const rate = 48000, track = new Float32Array(2 * rate);
  for (let i = 0; i < rate + 48; i++) {
    const t = i / rate;
    track[i] = 0.45 * Math.min(1, 5 * t) * Math.cos(2 * Math.PI * 50 * t);
  }
  assert.deepEqual(soundRises([track], rate), []);
  const hits = [0.3, 0.6, 1.3, 1.995];
  for (const time of hits) {
    const start = Math.round(time * rate);
    for (let i = 0; i < 960 && start + i < track.length; i++) {
      track[start + i] += 0.18 * Math.sin(2 * Math.PI * 1000 * i / rate) * Math.exp(-i / 480);
    }
  }
  assert.deepEqual(soundRises([track], rate), hits);
});

test('film: two distinct bursts 50 ms apart share one rise', () => {
  const { soundRises } = require('../tools/lib/sound-metrics.js');
  const left = new Float32Array(48000), right = new Float32Array(48000);
  left.fill(0.5, 12000, 12480);
  right.fill(0.5, 14400, 14880);
  const rises = soundRises([left, right], 48000);
  assert.equal(rises.length, 1);
  assert.ok(rises[0] === 0.25 || rises[0] === 0.3);
});

test('film: the browser may be replaced once before the page is left to draw the film again itself, and --crash-gpu always sees the page do it', async () => {
  const target = { name: 'readout', external: { piece: EXAMPLES.readout, source: '' } }, asked = [];
  const edge = async (page, browser) => { asked.push(browser); return {}; };
  await exportFilm(target, {}, { timeoutMs: 5 }, undefined, edge);
  await exportFilm(target, {}, { timeoutMs: 5 }, 0, edge);
  assert.deepEqual(asked, [{ timeoutMs: 5, command: 'film', recovers: true }, { timeoutMs: 5, command: 'film', recovers: true, once: true }]);
});

test('film: exportFilm never builds the piece in Node; the sound picture takes its cuts from the page\'s own report', async () => {
  let built = false;
  const piece = { ...EXAMPLES.readout, build: [...EXAMPLES.readout.build, ['count Node builds', (s) => { built = true; return s; }]] };
  const target = { name: 'readout', external: { piece, source: '' } };
  const reply = JSON.stringify({ report: { bytes: 1 }, length: 1, sound: { error: 'stub' } });
  const sent = [];
  const client = { send: async (method, { expression }) => {
    sent.push(expression);
    if (expression.startsWith('(async () => (globalThis.__artifexValue')) return { result: { value: reply.length } };
    if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value: reply } };
    if (expression.startsWith('fetch(')) return { result: { value: await vm.runInNewContext(expression, { fetch, __artifexFilmBytes: Buffer.from('a') }) } };
    return { result: { value: true } };
  } };
  const edge = async (page, browser, work) => work(client, { errors: [], version: { Browser: 'stub' } });
  const result = await exportFilm(target, {}, {}, undefined, edge);
  assert.equal(built, false, 'no build stage ran in Node');
  assert.equal(result.browser, 'stub');
  assert.equal(result.bytes.toString(), 'a');
  assert.ok(sent.some((e) => /\(bytes, report, [\d., ]+, report\.shots\)/.test(e)), 'the picture draws the cuts the page\'s report carries');
  // The sound code the page receives before exportInPage, run with nothing else, draws what the direct call draws.
  const expression = sent.find((e) => e.includes(exportInPage.toString()));
  const from = expression.indexOf('(() => {\n') + '(() => {\n'.length, to = expression.indexOf('\nreturn (' + exportInPage.toString());
  const alone = new Function(`${expression.slice(from, to)}\nreturn (${soundInPage});`)();
  const report = { hz: 24, frames: 48 }, shots = [{ name: 'open', start: 0, end: 12 }, { name: 'turn', start: 12, end: 48 }];
  const page = JSON.stringify(await soundInNode(2, report, shots, alone)), direct = JSON.stringify(await soundInNode(2, report, shots));
  assert.ok(!page.includes('"error"') && page === direct, page.slice(0, 200));
  // The isolated page keeps the four strongest bursts, merging nearby attacks.
  const pulse = (i) => {
    const t = i % 9600;
    return t < 960 ? (1 + Math.floor(i / 9600)) * 0.1 * Math.sin(i * Math.PI / 24) : 0;
  };
  const { sound } = await soundInNode(1, { hz: 24, frames: 24 }, null, alone, pulse);
  assert.deepEqual(sound.rises, [0.2, 0.4, 0.6, 0.8]);
});

test('film: the page\'s film report carries plain copies of the exported solve\'s shots, or null when they do not lie within the film', async () => {
  const { fakeCodecs, fakeAudio } = require('./fake-media.js');
  const { fakePage } = require('./fake-page.js');
  // Serialised into the page, so it builds its pieces from nothing outside itself.
  const registry = (module) => {
    const open = () => ({ name: 'open', start: 0, end: 2 }), close = () => ({ name: 'close', start: 2, end: 4 });
    const circular = () => { const c = { ...close(), extra: 1n }; c.self = c; return c; };
    const shot = (name, shots) => ({
      name, size: { w: 40, h: 30 }, time: { duration: 1, hz: 4 },
      build: [['cues', (state) => { state.cues = { shots: shots && shots() }; }]],
      draw(surface) { surface.fillRect(0, 0, 20, 20); },
    });
    module.exports = {
      cut: shot('cut', () => [open(), close()]), odd: shot('odd', () => [open(), circular()]),
      past: shot('past', () => [open(), { name: 'close', start: 2, end: 9 }]), none: shot('none', null),
      unnamed: shot('unnamed', () => [open(), { name: '', start: 2, end: 4 }]), hole: shot('hole', () => [open(), null]),
    };
  };
  const open = { name: 'open', start: 0, end: 2 }, close = { name: 'close', start: 2, end: 4 };
  const codecs = fakeCodecs();
  const { api } = fakePage({
    modules: { 'examples/index.js': registry },
    fields: () => ({ disabled: false }),
    globals: { VideoEncoder: codecs.VideoEncoder, VideoFrame: codecs.VideoFrame, AudioEncoder: codecs.AudioEncoder, AudioData: codecs.AudioData, OfflineAudioContext: fakeAudio().Context },
  });
  for (const [name, shots] of [['cut', [open, close]], ['odd', [open, close]], ['past', null], ['none', null], ['unnamed', null], ['hole', null]]) {
    api.select(name);
    const report = await api.film({ scale: 1 });
    // Compared as JSON, which also proves the report serialises; the page's objects come from another realm.
    assert.equal(JSON.stringify(report.shots), JSON.stringify(shots), name);
  }
});

test('film: --against says what changed since an earlier film, and refuses before drawing what it cannot compare', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const film = (frames) => Buffer.from(muxMp4({ video: { width: 64, height: 48, timescale: 30000, delta: 1000, avcC: EDGE_AVCC, samples: Array.from({ length: frames }, (_, i) => ({ data: Uint8Array.of(0, 0, 0, 4, 0x41, i, 0, 9), key: i === 0 })) } }));
  fs.writeFileSync(path.join(dir, 'first.mp4'), film(30));
  fs.writeFileSync(path.join(dir, 'frame.png'), '');
  const said = [];
  t.mock.method(console, 'error', (line) => said.push(line));
  let drawn = 0;
  const run = (...args) => main(['readout', ...args, '--json'], async () => {
    drawn++;
    const bytes = film(60);
    return { browser: 'Edge/1', report: { frames: 60, width: 64, height: 48, seconds: 2, bytes: bytes.length, conversion: 'cpu', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 0.66 }, bytes };
  }, dir, () => {});
  const { change } = await run('--out', 'second.mp4', '--against', 'first.mp4');
  assert.deepEqual([change.against, change.before, change.after, change.identical], [path.join(dir, 'first.mp4'), 30, 60, 30]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'second.mp4.json'), 'utf8')).change, change, 'the report beside the film holds the same facts');
  assert.ok(said.includes('film: Compared with first.mp4: the 30 frames they share are identical. It runs 2.00 s instead of 1.00 s.'), said.join('\n'));
  const kept = fs.readdirSync(dir).sort();
  for (const [args, why] of [
    [['--out', 'third.mp4', '--against', 'gone.mp4'], /^film: --against names no file: gone\.mp4\n/],
    [['--out', 'third.mp4', '--against', 'frame.png'], /^film: --against takes an earlier \.mp4 file, as the new one is, got frame\.png\n/],
    [['--out', 'first.mp4', '--against', './first.mp4'], /^film: --against names the file this would replace; give the new one another name with --out\n/],
    [['--out', 'third.mp4', '--against', 'first.mp4', '--against', 'second.mp4'], /^film: give --against only once\n/],
    [['--out', 'third.mp4', '--against'], /^film: --against needs a value\n/],
  ]) await assert.rejects(run(...args), (error) => why.test(error.message), args.join(' '));
  assert.equal(drawn, 1, 'a refusal comes before the film is drawn');
  assert.deepEqual(fs.readdirSync(dir).sort(), kept, 'and writes nothing');
});

test('film: the summary line says where the frames were drawn when the report knows, as npm run browser does', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 1, conversion: 'cpu', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 0.33 };
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    for (const rasterizer of ['gpu', 'memory', null]) {
      await main(['readout', '--out', 'r.mp4'], async () => ({ browser: 'Edge/1', report: { ...base, rasterizer }, bytes: Buffer.from('a') }), dir);
    }
  } finally { console.log = log; }
  assert.match(lines[0], / from frames drawn on the GPU\. Report: /);
  assert.match(lines[1], / from frames drawn in memory\. Report: /);
  assert.doesNotMatch(lines[2], /frames drawn/, 'a report that cannot tell names no place');
});

test('film: a forced film names its condition in its report and first in its summary line', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const report = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 3, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 0.33, sound: { codec: 'Opus' } };
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    let asked;
    await main(['settle', '--out', 'o.mp4', '--force', 'no-aac'], async (...args) => { asked = args; return { browser: 'Edge/1', report, bytes: Buffer.from('abc') }; }, dir);
    assert.equal(asked[2].force, 'no-aac', 'the condition reaches withEdge');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'o.mp4.json'), 'utf8')).forced, 'no-aac');
    assert.match(lines[0], /^film with AAC refused: .*o\.mp4: .*with an Opus soundtrack/);
  } finally { console.log = log; }
});

test('film: --captions parses vtt|srt|both, validates state.cues.captions fail-fast, and writes sidecars beside the MP4', async (t) => {
  assert.equal(parseArgs(['readout', '--captions', 'vtt']).captions, 'vtt');
  assert.equal(parseArgs(['readout', '--captions', 'srt']).captions, 'srt');
  assert.equal(parseArgs(['readout', '--captions', 'both']).captions, 'both');
  assert.equal('captions' in parseArgs(['readout']), false, 'no --captions, no key');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-captions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Piece with no captions is refused before Edge starts.
  assert.throws(() => filmTarget(parseArgs(['readout', '--captions', 'vtt']), dir), /film: --captions: readout keeps no cues in state\.cues\.captions; nothing was written/);

  // Piece with invalid cues is refused before Edge starts.
  const badPiece = path.join(dir, 'bad-cap.cjs');
  fs.writeFileSync(badPiece, "module.exports={name:'bad-cap',size:{w:64,h:36},time:{duration:2,hz:24},build:[['c',(s)=>{s.cues={captions:[{start:2,end:1,text:'oops'}]};}]],draw(){}};");
  assert.throws(() => filmTarget(parseArgs(['./bad-cap.cjs', '--captions', 'vtt']), dir), /film: --captions: cue 0 end must be a finite number after start/);

  // Still piece is refused before Edge starts.
  const stillPiece = path.join(dir, 'still-cap.cjs');
  fs.writeFileSync(stillPiece, "module.exports={name:'still-cap',size:{w:64,h:36},draw(){}};");
  assert.throws(() => filmTarget(parseArgs(['./still-cap.cjs', '--captions', 'vtt']), dir), /film: still-cap declares no timeline/);

  // Piece with valid state.cues.captions writes .vtt and .srt beside the MP4, records them in the report, and names them in the summary line.
  const goodPiece = path.join(dir, 'captioned.cjs');
  fs.writeFileSync(goodPiece, "module.exports={name:'captioned',size:{w:64,h:36},time:{duration:3,hz:24},build:[['c',(s)=>{s.cues={captions:[{start:0,end:1.5,text:'Opening line'},{start:1.5,end:3,lines:['Second','line']}]};}]],draw(){}};");
  const report = { frames: 72, width: 64, height: 36, seconds: 3, bytes: 3, conversion: 'cpu', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1 };
  const lines = [];
  const log = console.log;
  const err = console.error;
  console.log = (line) => lines.push(line);
  console.error = () => {};
  try {
    await main(['./captioned.cjs', '--out', 'clip.mp4', '--captions', 'both'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('abc') }), dir);
  } finally {
    console.log = log;
    console.error = err;
  }
  const vttPath = path.join(dir, 'clip.vtt');
  const srtPath = path.join(dir, 'clip.srt');
  assert.equal(fs.existsSync(vttPath), true, 'writes clip.vtt beside clip.mp4');
  assert.equal(fs.existsSync(srtPath), true, 'writes clip.srt beside clip.mp4');
  assert.match(fs.readFileSync(vttPath, 'utf8'), /^WEBVTT\n\n00:00:00\.000 --> 00:00:01\.500\nOpening line\n\n00:00:01\.500 --> 00:00:03\.000\nSecond\nline\n$/);
  assert.match(fs.readFileSync(srtPath, 'utf8'), /^1\n00:00:00,000 --> 00:00:01,500\nOpening line\n\n2\n00:00:01,500 --> 00:00:03,000\nSecond\nline\n$/);
  const savedReport = JSON.parse(fs.readFileSync(path.join(dir, 'clip.mp4.json'), 'utf8'));
  assert.deepEqual(savedReport.captions.map((c) => c.format), ['vtt', 'srt']);
  assert.equal(savedReport.captions[0].file, vttPath);
  assert.equal(savedReport.captions[1].file, srtPath);
  assert.match(lines[0], / Captions: .*clip\.vtt, .*clip\.srt\. Report: /);
});

test('film: interactive piece declaring play.targets writes -auto.session.json beside the MP4 and records smallTargets in the report and summary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piecePath = path.join(dir, 'auto-film.cjs');
  fs.writeFileSync(piecePath, [
    'module.exports = {',
    '  name: "auto-film", size: { w: 100, h: 80 },',
    '  state: () => ({ n: 0 }),',
    '  play: {',
    '    hz: 20,',
    '    targets: () => [{ name: "a", label: "Big button", x: 10, y: 10, w: 30, h: 30 }, { name: "b", label: "Mini dot", cx: 70, cy: 30, r: 8 }],',
    '    step(s, inputs) { for (const e of inputs) if (e.kind === "down" && e.target) s.n++; },',
    '  },',
    '  draw() {},',
    '};',
  ].join('\n'));
  const report = { frames: 30, width: 100, height: 80, seconds: 1.5, bytes: 3, conversion: 'cpu', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1 };
  const lines = [];
  const log = console.log, err = console.error;
  console.log = (line) => lines.push(line);
  console.error = () => {};
  try {
    await main(['./auto-film.cjs', '--out', 'clip.mp4'], async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('abc') }), dir);
  } finally {
    console.log = log;
    console.error = err;
  }
  assert.equal(fs.existsSync(path.join(dir, 'clip-auto.session.json')), true, 'writes auto-session beside MP4');
  const savedReport = JSON.parse(fs.readFileSync(path.join(dir, 'clip.mp4.json'), 'utf8'));
  assert.deepEqual(savedReport.smallTargets, [{ name: 'b', label: 'Mini dot', w: 16, h: 16 }]);
  assert.deepEqual(savedReport.autoSession.presses.map((p) => p.name), ['a', 'b']);
  assert.ok(lines.some((l) => /small targets \(< 24 px\): b \(16 x 16, "Mini dot"\)/.test(l)));
});

test('film: --fps sets a session film frame rate, validates arguments and target, and forwards fps to api.session', async (t) => {
  const play = require('../core/play.js');
  assert.equal(parseArgs(['./game.cjs', '--session', 's.json', '--fps', '60']).fps, 60);
  assert.equal('fps' in parseArgs(['./game.cjs', '--session', 's.json']), false, 'no --fps, no key');
  for (const [args, why] of [
    [['./game.cjs', '--fps'], /film: --fps needs a value/],
    [['./game.cjs', '--fps', '0'], /film: --fps must be a positive number, got 0/],
    [['./game.cjs', '--fps', '-24'], /film: --fps must be a positive number, got -24/],
    [['./game.cjs', '--fps', 'fast'], /film: --fps must be a positive number, got fast/],
    [['./game.cjs', '--fps', 'Infinity'], /film: --fps must be a positive number, got Infinity/],
    [['./game.cjs', '--fps', '30', '--fps', '60'], /film: give --fps only once/],
  ]) assert.throws(() => parseArgs(args), why, args.join(' '));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-film-fps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Non-play pieces refuse --fps before Edge starts.
  assert.throws(() => filmTarget(parseArgs(['readout', '--fps', '60']), dir), /film: --fps sets a session film's frame rate, and readout declares no play/);

  // Interactive piece with --session and --fps 60 on a 30 hz session.
  const piecePath = path.join(dir, 'smooth.cjs');
  fs.writeFileSync(piecePath, [
    'module.exports = {',
    '  name: "smooth", size: { w: 60, h: 40 },',
    '  play: { hz: 30, targets: () => [{ name: "a", label: "A", x: 10, y: 10, w: 30, h: 30 }], step() {} },',
    '  draw() {},',
    '};',
  ].join('\n'));
  const piece = require(piecePath);
  const s = play.session(piece, 1);
  s.advance([]);
  s.advance([]);
  const sessFile = path.join(dir, 'run.session.json');
  fs.writeFileSync(sessFile, JSON.stringify(s.save()));

  const target = filmTarget(parseArgs(['./smooth.cjs', '--session', './run.session.json', '--fps', '60']), dir);
  assert.equal(target.session.fps, 60);
  assert.equal(target.session.film.time.hz, 60);
  assert.equal(target.session.film.time.duration, 3 / 30);

  // Automatic session also accepts --fps.
  const autoTarget = filmTarget(parseArgs(['./smooth.cjs', '--fps', '48']), dir);
  assert.equal(autoTarget.session.fps, 48);
  assert.equal(autoTarget.session.film.time.hz, 48);

  // exportInPage forwards { fps } to api.session when present and omits it when absent.
  const calls = [];
  globalThis.window = { __artifex: {
    session: (...args) => calls.push(['session', ...args]),
    select: (name) => calls.push(['select', name]),
    film: async () => { calls.push(['film']); return { bytes: 1, blob: new Blob([new Uint8Array(1)]) }; },
  } };
  try {
    await exportInPage('smooth', {}, null, null, null, { file: { piece: 'smooth' }, name: 'run.session.json', fps: 60 });
    assert.deepEqual(calls, [['session', { piece: 'smooth' }, 'run.session.json', { fps: 60 }], ['select', 'smooth'], ['film']]);
    calls.length = 0;
    await exportInPage('smooth', {}, null, null, null, { file: { piece: 'smooth' }, name: 'run.session.json' });
    assert.deepEqual(calls, [['session', { piece: 'smooth' }, 'run.session.json'], ['select', 'smooth'], ['film']]);
  } finally { delete globalThis.window; delete globalThis.__artifexFilmBytes; }

  // exportFilm serializes fps in the session argument.
  const reply = JSON.stringify({ report: { bytes: 1 }, length: 1, sound: null });
  const sent = [];
  const client = { send: async (_method, { expression }) => {
    sent.push(expression);
    if (expression.startsWith('(async () => (globalThis.__artifexValue')) return { result: { value: reply.length } };
    if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value: reply } };
    if (expression.startsWith('fetch(')) return { result: { value: await vm.runInNewContext(expression, { fetch, __artifexFilmBytes: Buffer.from('a') }) } };
    return { result: { value: true } };
  } };
  const edge = async (_page, _browser, work) => work(client, { errors: [], version: { Browser: 'stub' } });
  await exportFilm({ name: 'smooth', external: { piece: EXAMPLES.readout, source: '' }, session: { file: { piece: 'smooth', ticks: 2 }, name: 'run.session.json', fps: 60 } }, {}, {}, undefined, edge);
  assert.ok(sent.some((e) => e.includes('"fps":60')), 'exportFilm forwards session.fps to exportInPage');
});

test('film: imports shared sound metrics directly without new Function(SOUND_HELPERS)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'film-cli.js'), 'utf8');
  assert.doesNotMatch(src, /new Function\s*\(/, 'film-cli.js must not eval SOUND_HELPERS with new Function');
  assert.match(src, /require\(['"]\.\/lib\/sound-metrics\.js['"]\)/, 'film-cli.js imports tools/lib/sound-metrics.js');
});

test('film: parseArgs refuses duplicate options and empty/whitespace values, and main supports --help --json', async () => {
  for (const [args, pattern] of [
    [['readout', '--out', 'a.mp4', '--out', 'b.mp4'], /film: give --out only once/],
    [['--style', 'a', '--style', 'b'], /film: give --style only once/],
    [['readout', '--scale', '1', '--scale', '2'], /film: give --scale only once/],
    [['readout', '--bitrate', '1000', '--bitrate', '2000'], /film: give --bitrate only once/],
    [['readout', '--workers', '2', '--workers', '4'], /film: give --workers only once/],
    ...['0', '33', '1.5', '-2', 'all'].map((n) => [['readout', '--workers', n], n === '-2' ? /film: / : new RegExp('film: --workers takes a whole number of workers from 1 to 32, got ' + n.replace('.', '\\.'))]),
    [['readout', '--shutter', '2', '--shutter', '4'], /film: give --shutter only once/],
    [['readout', '--edge', 'a', '--edge', 'b'], /film: give --edge only once/],
    [['readout', '--timeout-ms', '100', '--timeout-ms', '200'], /film: give --timeout-ms only once/],
    [['readout', '--crash-gpu', '10', '--crash-gpu', '20'], /film: give --crash-gpu only once/],
    [['readout', '--out', ''], /film: --out needs a value/],
    [['readout', '--scale', '   '], /film: --scale must be a positive number/],
    [['readout', '--bitrate', '   '], /film: --bitrate must be a positive number/],
    [['readout', '--fps', '   '], /film: --fps must be a positive number/],
    [['readout', '-x'], /film: unknown option -x/],
  ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));

  const out = [];
  for (const flag of ['--help', '-h']) {
    out.length = 0;
    await main([flag, '--json'], undefined, ROOT, (line) => out.push(String(line)));
    const rec = JSON.parse(out[0]);
    assert.equal(rec.ok, true, flag);
    assert.equal(rec.tool, 'film', flag);
    assert.match(rec.usage, /^usage: artifex film /, flag);
  }
});
