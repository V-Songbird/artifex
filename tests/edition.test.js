'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { Readable } = require('node:stream');
const { createHash } = require('node:crypto');
const { main } = require('../tools/edition.js');
const { replay } = require('../tools/replay.js');
const { VERSION, frameIndex } = require('../core/piece.js');
const { withManifest } = require('./svg-manifest.js');

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'art edition '));
  // A save just stopped can hold the folder for a moment on Windows; only the asynchronous removal waits for it.
  t.after(() => fs.promises.rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const file = (name) => path.join(cwd, name);
  const read = (name) => fs.readFileSync(file(name), 'utf8');
  const write = (name, text) => fs.writeFileSync(file(name), text);
  const run = (...args) => main([...args, '--json'], cwd, () => {});
  fs.mkdirSync(file('helpers'));
  write('helpers/size.json', '{"w":64,"h":64}');
  write('helpers/grid.js', "module.exports = require('./size.json');");
  write('unrelated.txt', 'private working notes');
  write('my piece.cjs', "module.exports = {name:'grid',size:require('./helpers/grid.js'),outputs:['raster','vector'],"
    + "params:{n:{min:1,max:9,value:2,meaning:'row count'}},draw(g,s){for(let i=0;i<s.params.n;i++)g.fillRect(0,i*6,40,4)}};");
  return { cwd, file, read, write, run };
}

/** Answer the tool an edition starts with what `answer(args)` returns: { status, stdout, stderr }. */
function answerTool(t, answer) {
  t.mock.method(require('node:child_process'), 'spawn', (cmd, args) => {
    const { status, stdout, stderr } = answer(args), child = new EventEmitter();
    setImmediate(() => child.emit('close', status));
    return Object.assign(child, { stdout: Readable.from([Buffer.from(stdout)]), stderr: Readable.from([Buffer.from(stderr)]) });
  });
}

test('a moved edition redraws using its own inputs, preserves the exact prior studio and never implies approval', async (t) => {
  const { cwd, file, read, write, run } = project(t);
  const first = await run('./my piece.cjs', '--out', 'one', '--seed', '0', '--reference', '<b>42</b>');
  assert.equal(first.id, createHash('sha256').update(read('one/edition.json')).digest('hex'));
  assert.equal(first.recipe.seed, 0);
  assert.deepEqual(first.recipe.params, { n: 2 });
  assert.deepEqual(Object.keys(first.files).filter((name) => name.startsWith('source/')).sort(),
    ['source/helpers/grid.js', 'source/helpers/size.json', 'source/my piece.cjs']);
  assert.match(first.scope, /byte for byte/);
  assert.doesNotMatch(read('one/edition.json'), /edition-|art edition /);
  fs.renameSync(file('one'), file('moved'));
  write('helpers/size.json', '{"w":72,"h":64}');
  const trusted = 'moved/source/my piece.cjs';
  assert.equal((await replay('moved/art.svg', { cwd, piece: 'moved/revision.cjs' })).match, true);
  await assert.rejects(run('moved/revision.cjs', '--from', 'moved', '--out', 'two'), /belongs to the saved version/);
  await assert.rejects(run(trusted, '--from', 'moved', '--expect', 'f'.repeat(64), '--out', 'two'), /separately saved/);
  const next = await run(trusted, '--from', 'moved', '--expect', first.id, '--out', 'two', '--set', 'n=6');
  assert.equal(next.pinnedParent, first.id);
  assert.equal(next.reference, null);
  assert.equal(next.history[0].id, first.id);
  assert.equal(next.recipe.seed, 0);
  assert.equal(next.recipe.params.n, 6);
  assert.equal(read('two/previous.html'), read('moved/studio.html'));
  assert.equal(read('two/previous.svg'), read('moved/art.svg'));
  assert.equal((read('two/art.svg').match(/<path\b/g) || []).length, 6);
  assert.match(read('two/index.html'), /href="previous.html">Restore previous studio/);
  assert.match(read('two/index.html'), /&lt;b&gt;42&lt;\/b&gt;/);
  assert.doesNotMatch(read('two/index.html'), /<b>42/);
  assert.equal((await run('--check', 'moved', '--expect', first.id)).pinned, true);
  const restored = await run(trusted, '--from', 'two', '--out', 'three', '--set', 'n=2');
  assert.deepEqual(restored.history.map((row) => row.id), [first.id, next.id]);
  assert.equal(read('three/art.svg'), read('moved/art.svg'));
});

test('an edition whose art was not compared to its end is refused as that, not as one that differs', async (t) => {
  const { run } = project(t), found = { match: false, detail: 'frame 3 cannot be sought' };
  t.mock.method(require('../tools/replay.js'), 'replay', async () => found);
  await assert.rejects(run('./my piece.cjs', '--out', 'one'), /^Error: edition: redraw differs, frame 3 /);
  found.unread = 3;
  await assert.rejects(run('./my piece.cjs', '--out', 'one'), /^Error: edition: the film was not compared to its end, frame 3 /);
});

test('a studio export carries back both the seed and a separately named seed parameter', async (t) => {
  const { run, file, read, write } = project(t);
  const name = 'my piece.cjs';
  write(name, read(name).replace('params:{', "time:{duration:1,hz:5,loop:false},params:{seed:{min:1,max:10,value:5,meaning:'spacing'},"));
  await run(name, '--out', 'first', '--seed', '7', '--frame', '1');
  const { piece } = require('../tools/piece-input.js').loadExternal(file('first/revision.cjs'));
  const chosen = require('../core/render.js').renderVector(piece, { seed: 31, t: 0.75, params: { seed: 8, n: 4 } });
  write('selected.svg', chosen.svg);
  const next = await run(name, '--out', 'next', '--from', 'first', '--settings', 'selected.svg');
  assert.equal(next.recipe.seed, 31);
  assert.equal(next.recipe.t, 0.75);
  assert.match(read('next/studio.html'), /window\.__artifex\.setT\(0\.75\)/);
  assert.deepEqual(next.recipe.params, { seed: 8, n: 4 });
  assert.match(read('next/index.html'), /<dt>Seed<\/dt><dd>31<\/dd>/);
  assert.match(read('next/index.html'), /<dt>Parameter seed<\/dt><dd>8<\/dd>/);
  await assert.rejects(run(name, '--out', 'wrong', '--from', 'next', '--settings', 'selected.svg'), /matching edition/);
  // Another version's file says its settings, which these options give again.
  write('older.svg', withManifest(chosen.svg, { ...chosen.manifest, artifex: '0.0.1' }));
  await assert.rejects(run(name, '--out', 'older', '--settings', 'older.svg'), (error) => error.message.startsWith('edition: older.svg was made by A·R·T "0.0.1" and this is ' + VERSION
    + ', so give its settings yourself: --seed 31 --set seed=8 --set n=4 --frame ' + (frameIndex(piece, 0.75) + 1) + '\n'));
  const back = await run(name, '--from', 'next', '--out', 'back', '--seed', '7', '--set', 'n=2', '--set', 'seed=5');
  assert.equal(back.recipe.t, 0.75);
  assert.equal(back.recipe.sourceDigest, JSON.parse(read('first/edition.json')).recipe.sourceDigest);
  assert.equal(read('back/art.svg'), require('../core/render.js').renderVector(piece, { seed: 7, t: 0.75 }).svg);
});

test('inventory checks do not run code, trust paths from the receipt or confuse a local hash with an external pin', async (t) => {
  const { run, file, read, write, cwd } = project(t);
  const saved = await run('my piece.cjs', '--out', 'one');
  const cli = path.resolve(__dirname, '../tools/cli.js');
  const result = spawnSync(process.execPath, [cli, 'edition', '--check', 'one', '--json'], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const check = JSON.parse(result.stdout);
  assert.equal(check.tool, 'edition');
  assert.equal(check.check, 'inventory');
  assert.equal(check.pinned, false);
  const receipt = JSON.parse(read('one/edition.json'));
  const code = "throw Error('must never run')";
  write('one/revision.cjs', code);
  await assert.rejects(run('--check', 'one'), /revision.cjs differs/);
  receipt.files['revision.cjs'] = createHash('sha256').update(code).digest('hex');
  write('one/edition.json', JSON.stringify(receipt));
  await assert.rejects(run('--check', 'one', '--expect', saved.id), /separately saved/);
  assert.equal((await run('--check', 'one')).check, 'inventory');
  receipt.files['../unrelated.txt'] = createHash('sha256').update(read('unrelated.txt')).digest('hex');
  write('one/edition.json', JSON.stringify(receipt));
  await assert.rejects(run('--check', 'one'), /missing \.\.\/unrelated/);
  delete receipt.files['../unrelated.txt'];
  write('one/edition.json', JSON.stringify(receipt));
  fs.unlinkSync(file('one/source/helpers/size.json'));
  await assert.rejects(run('--check', 'one'), /missing source\/helpers\/size.json/);
});

test('refuse unsafe revisions and incomplete copies without touching earlier work', async (t) => {
  const { run, file, read, write, cwd } = project(t);
  const source = 'my piece.cjs';
  const first = await run(source, '--out', 'one');
  await assert.rejects(run(source, '--out', 'one'), /already exists/);
  await assert.rejects(run(source, '--out', 'one/nested', '--from', 'one'), /outside the existing edition/);
  for (const [args, message] of [
    [['--seed', '4294967296'], /seed/], [['--set', 'n=10'], /must be in/],
    [['--set', 'n=2', '--set', 'n=3'], /only once/], [['--set', 'constructor=1'], /unknown setting/],
    [['--set', 'n=Infinity'], /finite/], [['--session', 'unknown'], /interactive/],
    [['--check', 'one'], /only reads/], [['--format', 'pdf'], /format/],
  ]) await assert.rejects(run(source, '--out', 'bad', ...args), message);
  fs.mkdirSync(file('sub'));
  write('sub/main.cjs', read(source).replace('./helpers/', '../helpers/'));
  await assert.rejects(run('sub/main.cjs', '--out', 'bad'), /inside the piece folder/);
  assert.equal((await run('--check', 'one')).id, first.id);
  assert.equal(fs.readdirSync(cwd).some((f) => f === 'bad' || f.startsWith('.edition-')), false);
});

test('editions snapshot pieces using artifex/styles/kit.js and trusted style packs across revisions and forks', async (t) => {
  const { cwd, file, write, run } = project(t);
  const styles = require('../tools/styles.js');
  const { VERSION } = require('../core/piece.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-edition-packs-'));
  const prevHome = process.env.ARTIFEX_HOME;
  process.env.ARTIFEX_HOME = home;
  t.after(() => {
    if (prevHome === undefined) delete process.env.ARTIFEX_HOME;
    else process.env.ARTIFEX_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  const packDir = path.join(home, 'styles', 'inked');
  fs.mkdirSync(path.join(packDir, 'lib'), { recursive: true });
  const writePack = (rel, text) => fs.writeFileSync(path.join(packDir, rel), text);
  writePack('lib/ink.js', "const { clamp01 } = require('artifex/core/num.js');\nmodule.exports = { tone: (v) => '#' + Math.round(clamp01(v) * 255).toString(16).padStart(2, '0').repeat(3) };\n");
  writePack('marks.cjs', "const { tone } = require('./lib/ink.js');\nmodule.exports = { block(g, x, y, w, h) { g.fillStyle = tone(0.5); g.fillRect(x, y, w, h); } };\n");
  writePack('proof.cjs', 'module.exports = { block: { box: [0, 0, 20, 20], draw(g, m) { m.block(g, 0, 0, 10, 10); } } };\n');
  writePack('guide.md', '# inked\n');
  const files = {};
  for (const rel of ['lib/ink.js', 'marks.cjs', 'proof.cjs', 'guide.md']) {
    files[rel] = createHash('sha256').update(fs.readFileSync(path.join(packDir, rel))).digest('hex');
  }
  writePack('style.json', JSON.stringify({ stylePack: 2, name: 'inked', title: 'Inked', version: '1.0.0', artifex: VERSION, summary: 'Inked.', guide: 'guide.md', module: 'marks.cjs', proof: 'proof.cjs', marks: ['block'], files }));

  write('styled.cjs', [
    "const K = require('artifex/styles/kit.js');",
    "const { block } = require('artifex/styles/inked.js');",
    "module.exports = { name: 'styled', size: { w: 40, h: 40 }, outputs: ['raster', 'vector'], time: { duration: 1, hz: 4 },",
    "  params: { n: { min: 1, max: 5, value: 2, meaning: 'count' } },",
    "  draw(g, s) { K.path(g, K.ellipse(20, 20, 8, 6)); g.fill(); block(g, 0, 0, s.params.n * 4, 4); } };",
  ].join('\n'));

  // Untrusted style pack is refused before creating an edition.
  await assert.rejects(run('styled.cjs', '--out', 'untrusted'), /not trusted/);
  assert.equal(fs.existsSync(file('untrusted')), false);

  styles.trust('inked', { ARTIFEX_HOME: home }, () => {});
  const first = await run('styled.cjs', '--out', 'v1', '--format', 'svg');
  assert.equal((await run('--check', 'v1', '--expect', first.id)).pinned, true);
  assert.deepEqual(Object.keys(first.files).filter((f) => f.startsWith('source/')), ['source/styled.cjs']);

  const second = await run('v1/source/styled.cjs', '--from', 'v1', '--expect', first.id, '--out', 'v2', '--set', 'n=4');
  assert.equal(second.recipe.params.n, 4);

  // Direct relative import of kit.js outside piece folder remains refused.
  const kitRel = path.relative(cwd, path.join(__dirname, '..', 'skills', 'artifex', 'styles', 'kit.js')).split(path.sep).join('/');
  write('direct-kit.cjs', `const K = require(${JSON.stringify(kitRel)});\nmodule.exports = { name: 'dk', size: { w: 20, h: 20 }, outputs: ['raster', 'vector'], draw(g) { K.path(g, K.ellipse(10, 10, 4, 4)); g.fill(); } };`);
  await assert.rejects(run('direct-kit.cjs', '--out', 'bad-kit'), /inside the piece folder/);
});

test('edition refuses directory links on root check and staging destination', async (t) => {
  const { file, run } = project(t);
  const first = await run('my piece.cjs', '--out', 'one');
  const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(file('one'), file('one-link'), linkKind);
  await assert.rejects(run('--check', 'one-link'), /without links/);
  await assert.rejects(run('my piece.cjs', '--from', 'one-link', '--out', 'from-link'), /without links/);
  await assert.rejects(run('--restore', 'one-link', '--expect', first.id, '--out', 'recovered.svg'), /without links/);
  fs.mkdirSync(file('real-parent'));
  fs.symlinkSync(file('real-parent'), file('parent-link'), linkKind);
  await assert.rejects(run('my piece.cjs', '--out', 'parent-link/two'), /without links/);
  assert.deepEqual(fs.readdirSync(file('real-parent')), []);
});

test('edition retries transient Windows EPERM and EBUSY publish errors during staging rename', { skip: process.platform !== 'win32' && 'Windows-only rename retry' }, async (t) => {
  const { run, file } = project(t);
  const { renameSync } = fs;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    attempts++;
    if (attempts === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    if (attempts === 2) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return renameSync(from, to);
  });
  const saved = await run('my piece.cjs', '--out', 'retried');
  assert.equal(attempts, 3);
  assert.equal(fs.existsSync(file('retried/edition.json')), true);
  assert.equal((await run('--check', 'retried', '--expect', saved.id)).pinned, true);
});

test('an edition says what its export measured, keeps the strip to look at, and never drops finished work over a fact', async (t) => {
  const replayMod = require('../tools/replay.js');
  const { file, read, write, run } = project(t);
  write('dusk.cjs', "module.exports = { name: 'dusk', size: { w: 40, h: 40 }, outputs: ['raster'], time: { duration: 1, hz: 10 }, draw(g, s, t) { g.fillRect(0, 0, 40 * t, 4); } };");
  const empty = 'frame 0 (0 s) is empty: detail 0 under 0.005';
  const checks = { frames: { shown: 9, empty: [{ frame: 0, seconds: 0, detail: 0 }] }, flashes: { general: 0, red: 0 }, failed: [empty], ms: { strip: 12 } };
  let reply, spawned;
  answerTool(t, (args) => {
    spawned = args;
    const art = args[args.indexOf('--out') + 1];
    fs.writeFileSync(art, 'film');
    fs.writeFileSync(art + '.json', '{}');
    fs.writeFileSync(art + '.strip.png', 'its frames');
    return reply;
  });
  t.mock.method(replayMod, 'replay', async () => ({ match: true, detail: 'mocked', manifest: { artifex: '0', piece: 'dusk', seed: 1, params: {} } }));
  // The piece's own console.log comes before the record, and a failed fact exits 1.
  reply = { status: 1, stdout: 'drawing\n' + JSON.stringify({ ok: false, tool: 'film', outputs: [], checks }) + '\n', stderr: '' };
  const said = [];
  // A piece with a timeline is saved as its film, the one `art film` draws, without being asked.
  const saved = await main(['dusk.cjs', '--out', 'v1'], path.dirname(file('x')), (text) => said.push(text));
  assert.deepEqual([path.basename(spawned[0]), spawned.includes('--check=strip'), spawned.includes('--scale')], ['film-cli.js', true, false]);
  // Its studio copies a command for the next film, which has no frame to name.
  assert.deepEqual([read('v1/studio.html').includes('id="copyEdition"'), read('v1/studio.html').includes(' --frame ')], [true, false]);
  const { ms, ...facts } = checks;
  assert.deepEqual(saved.checks, facts, 'the facts without the milliseconds of one run');
  assert.deepEqual([read('v1/strip.png'), Object.hasOwn(saved.files, 'strip.png')], ['its frames', true]);
  assert.ok(saved.outputs.some((output) => output.path === file('v1/strip.png')));
  assert.ok(said[0].includes('\nedition: checks: flashes 0 general, 0 red; 1 of 9 strip frames empty. Failed: ' + empty + '.\nIts frames: ' + file('v1/strip.png') + '\n'), said[0]);
  assert.deepEqual((await run('--check', 'v1')).checks, facts, 'the receipt holds them');
  // A call that failed for any other reason saves nothing.
  for (const [stdout, why] of [['', /edition: no Edge here/], [JSON.stringify({ ok: false, error: { message: 'no Edge here' } }), /edition: no Edge here/], [JSON.stringify({ ok: true, outputs: [] }), /edition: no Edge here/]]) {
    reply = { status: 1, stdout, stderr: 'no Edge here\n' };
    await assert.rejects(run('dusk.cjs', '--format', 'mp4', '--out', 'v2'), why);
    assert.equal(fs.existsSync(file('v2')), false);
  }
});

test('an edition hands its film the workers and the time limit, gives its replay that limit, and says why one thread drew it', async (t) => {
  const replayMod = require('../tools/replay.js');
  const { write, run } = project(t);
  write('slow.cjs', "module.exports = { name: 'slow', size: { w: 40, h: 40 }, outputs: ['raster', 'vector'], time: { duration: 1, hz: 10 }, draw(g, s, t) { g.fillRect(0, 0, 40 * t, 4); } };");
  let spawned, replayed, extra = {};
  answerTool(t, (args) => {
    spawned = args.slice(2);
    fs.writeFileSync(args[args.indexOf('--out') + 1], 'film');
    return { status: 0, stdout: JSON.stringify({ ok: true, tool: 'film', outputs: [], checks: { failed: [] }, ...extra }) + '\n', stderr: '' };
  });
  t.mock.method(replayMod, 'replay', async (art, options) => { replayed = options; return { match: true, detail: 'mocked', manifest: { artifex: '0', piece: 'slow', seed: 1, params: {} } }; });
  const flag = (name) => (spawned.includes(name) ? spawned[spawned.indexOf(name) + 1] : null);

  await run('slow.cjs', '--out', 'plain');
  assert.deepEqual([flag('--workers'), flag('--timeout-ms'), replayed.browser], [null, null, undefined], 'neither is sent unasked');
  const saved = await run('slow.cjs', '--out', 'v1', '--workers', '4', '--timeout-ms', '3600000');
  assert.deepEqual([flag('--workers'), flag('--timeout-ms'), replayed.browser], ['4', '3600000', { timeoutMs: 3600000 }]);
  assert.equal(saved.note, undefined);
  extra = { workers: 1, workerRedraws: 0, oneThread: 'state.pen (Function) cannot be copied to workers' };
  assert.equal((await run('slow.cjs', '--out', 'v2', '--workers', '4')).note, 'One thread drew the film, because state.pen (Function) cannot be copied to workers.');
  extra = { workers: 4, workerRedraws: 3, oneThread: 'a frame worker failed: out of memory' };
  assert.equal((await run('slow.cjs', '--out', 'v3', '--workers', '4')).note, '3 of its frames were drawn again on one thread, because a frame worker failed: out of memory.');

  spawned = null;
  for (const [args, message] of [
    [['--workers', '0'], /--workers takes a whole number of workers from 1 to 32, got 0/], [['--workers', '33'], /from 1 to 32, got 33/], [['--workers', '1.5'], /got 1\.5/],
    [['--workers', '2', '--format', 'svg'], /--workers share the frames of a film, and this edition is one SVG/], [['--workers', '2', '--frame', '3'], /this edition is one SVG/],
    [['--timeout-ms', '99'], /--timeout-ms takes an integer from 100 to 3600000 milliseconds \(default 600000 for a film, 60000 for a still\), got 99/],
    [['--timeout-ms', '3600001'], /got 3600001/], [['--timeout-ms', '5s'], /got 5s/],
  ]) await assert.rejects(run('slow.cjs', '--out', 'bad', ...args), message);
  assert.equal(spawned, null, 'all refused before anything is drawn');
  await assert.rejects(run('--check', 'v1', '--workers', '2'), /only reads a folder/);
});

test('an edition that cannot take its name is kept whole and named', async (t) => {
  const { cwd, run, file } = project(t);
  const held = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('held'), { code: 'EACCES' }); });
  let said;
  await assert.rejects(run('my piece.cjs', '--out', 'one'), (e) => { said = e.message; return true; });
  held.mock.restore();
  const stage = /The edition is whole at (.+); close what holds it, then rename it$/.exec(said)[1];
  assert.equal(fs.existsSync(file('one')), false);
  fs.renameSync(stage, file('one'));
  assert.equal((await run('--check', 'one')).check, 'inventory');
  // Another process takes the path while the edition is drawn.
  await assert.rejects(main(['my piece.cjs', '--out', 'two'], cwd, () => {}, async () => fs.mkdirSync(file('two'))), (e) => { said = e.message; return true; });
  const kept = /took that path meanwhile\)\. The edition is whole at (.+); rename it to a path that is free$/.exec(said)[1];
  fs.renameSync(kept, file('three'));
  assert.equal((await run('--check', 'three')).check, 'inventory');
});

test('a piece that prints more than 1 MiB is saved', (t) => {
  const { cwd, read, write } = project(t);
  write('noisy.cjs', read('my piece.cjs').replace('draw(g,s){', "draw(g,s){for(let i=0;i<48;i++)console.log('x'.repeat(65536));"));
  const { status, stdout, stderr } = spawnSync(process.execPath, [path.resolve(__dirname, '../tools/cli.js'), 'edition', 'noisy.cjs', '--out', 'one', '--json'], { cwd, encoding: 'utf8', maxBuffer: Infinity });
  assert.equal(status, 0, stderr.slice(0, 2000));
  assert.ok(stdout.length > 2 ** 20, 'the piece printed that much');
  assert.equal(JSON.parse(stdout.trim().split('\n').at(-1)).artworkDigest, createHash('sha256').update(read('one/art.svg')).digest('hex'));
  assert.equal((read('one/art.svg').match(/<path\b/g) || []).length, 2);
});

test('a save removes what a stopped save left, never a complete edition, a running save or a folder it cannot judge', async (t) => {
  const { cwd, run, file, read, write } = project(t);
  const stages = () => fs.readdirSync(cwd).filter((name) => name.startsWith('.edition-')).sort();
  const first = await run('my piece.cjs', '--out', 'one');
  assert.deepEqual(stages(), []);
  // Loading this piece waits, so its save stays in the middle until it is stopped.
  write('held.cjs', 'if (process.env.ARTIFEX_TEST_HOLD) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);\n' + read('my piece.cjs'));
  // The tool itself, not through cli.js: outside Windows, stopping cli.js leaves the tool it started running.
  async function hold(out) {
    const before = stages();
    const child = spawn(process.execPath, [path.resolve(__dirname, '../tools/edition.js'), 'held.cjs', '--out', out], { cwd, env: { ...process.env, ARTIFEX_TEST_HOLD: '1' }, stdio: 'ignore' });
    const closed = once(child, 'close');
    const stop = async () => { child.kill('SIGKILL'); await closed; };
    t.after(stop);
    for (const until = Date.now() + 30000; ; await new Promise((resolve) => setTimeout(resolve, 20))) {
      const stage = stages().find((name) => !before.includes(name));
      if (stage) return { stage, stop };
      assert.ok(child.exitCode === null && Date.now() < until, 'the save started its folder');
    }
  }
  const stopped = await hold('two'), running = await hold('three');
  await stopped.stop();
  fs.mkdirSync(file(stopped.stage + '/source'));
  write(stopped.stage + '/source/held.cjs', 'half');
  // The same stopped process's name on a whole edition, on another machine's folder, and a folder that names no process.
  const whole = stopped.stage.slice(0, -6) + 'whole1', elsewhere = stopped.stage.replace(/^\.edition-[0-9a-f]{8}/, '.edition-zzzzzzzz'), unnamed = '.edition-AbC123';
  fs.cpSync(file('one'), file(whole), { recursive: true });
  for (const name of [elsewhere, unnamed]) fs.mkdirSync(file(name));
  const kept = [whole, elsewhere, unnamed];
  await run('my piece.cjs', '--out', 'four');
  assert.deepEqual(stages(), [...kept, running.stage].sort());
  assert.equal((await run('--check', whole)).id, first.id);
  await running.stop();
  await run('--restore', 'one', '--out', 'back.svg');
  assert.deepEqual(stages(), kept.sort(), 'bringing a version back clears too');
});

test('an edition of an SVG counts its marks, and names a size it did not take from an imported file', async (t) => {
  const { read, write, run } = project(t);
  const saved = await run('my piece.cjs', '--out', 'one');
  assert.deepEqual(saved.checks, { marks: 2, failed: [] });
  write('blank.cjs', "module.exports = { name: 'blank', size: { w: 64, h: 64 }, outputs: ['raster', 'vector'], draw() {} };");
  const blank = await run('blank.cjs', '--out', 'blank');
  assert.deepEqual(blank.checks, { marks: 0, failed: ['the drawing is empty: it paints no mark'] });
  // The manifest of a still drawn twice as large, on the same drawing.
  const { withManifest } = require('./svg-manifest.js');
  const svg = read('one/art.svg'), { manifest } = require('../tools/replay.js').manifestOf(Buffer.from(svg), 'art.svg');
  write('large.svg', withManifest(svg, { ...manifest, scale: 2 }));
  const imported = await run('one/revision.cjs', '--settings', 'large.svg', '--set', 'n=3', '--out', 'two');
  assert.equal(imported.note, "The imported file was drawn at 128 x 128. An edition's still is drawn at the piece's own size, 64 x 64.");
  write('same.svg', svg);
  assert.equal((await run('one/revision.cjs', '--settings', 'same.svg', '--out', 'three')).note, undefined);
});

test('MP4 editions keep the picture of their soundtrack, revise the session a film played by itself, and guard CLI help past --', async (t) => {
  const replayMod = require('../tools/replay.js');
  const { VERSION } = require('../core/piece.js');
  const { optionsOf } = require('../tools/edition.js');
  const { file, read, write, run } = project(t);

  write('interactive.cjs', [
    'module.exports = {',
    "  name: 'tap', size: { w: 40, h: 40 }, outputs: ['raster'],",
    "  params: { n: { min: 1, max: 9, value: 2, meaning: 'count' } },",
    "  state: () => ({ hits: 0 }),",
    '  play: {',
    '    hz: 10,',
    "    targets: () => [{ name: 'go', label: 'Go', x: 4, y: 4, w: 24, h: 24 }],",
    "    step(s, inputs) { if (inputs.some((i) => i.kind === 'down')) s.hits++; },",
    '  },',
    '  draw(g, s) { g.fillRect(0, 0, s.params.n + s.hits, 4); },',
    '};',
  ].join('\n'));

  const autoSession = {
    artifex: VERSION, piece: 'tap', seed: 1, params: { n: 2 },
    size: { w: 40, h: 40 }, hz: 10, ticks: 2, log: [[1, 'down', 16, 16]],
  };
  const spawned = [];
  answerTool(t, (args) => {
    spawned.push(args);
    const outFile = args[args.indexOf('--out') + 1];
    const dir = path.dirname(outFile);
    const sessionIdx = args.indexOf('--session');
    fs.writeFileSync(outFile, Buffer.from('fake-mp4-' + (sessionIdx >= 0 ? 'revised' : 'auto')));
    fs.writeFileSync(outFile + '.json', '{"file":"temp"}');
    fs.writeFileSync(outFile + '.sound.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    // A session played for the film names the program it was played on, which is the folder's own revision.cjs.
    const { piece } = require('../tools/piece-input.js').loadExternal(args[1], dir);
    if (sessionIdx < 0) fs.writeFileSync(path.join(dir, 'art-auto.session.json'), JSON.stringify({ ...autoSession, sourceDigest: piece[Symbol.for('artifex.sourceDigest')] }));
    const record = { ok: true, tool: 'film', outputs: [], flashes: { general: 0, red: 0 }, sound: { codec: 'aac' }, decoded: { lufs: -20, dbtp: -3, peakDb: -3.5 } };
    return { status: 0, stdout: JSON.stringify(record) + '\n', stderr: '' };
  });
  t.mock.method(replayMod, 'replay', async (art, { piece: entry, cwd: dir }) => {
    const { piece } = require('../tools/piece-input.js').loadExternal(entry, dir);
    const sessionFile = fs.existsSync(path.join(dir, 'recording.session.json')) ? 'recording.session.json' : 'art-auto.session.json';
    const savedSession = JSON.parse(fs.readFileSync(path.join(dir, sessionFile), 'utf8'));
    return {
      match: true,
      detail: 'mocked mp4 replay',
      manifest: {
        artifex: VERSION,
        piece: piece.name,
        seed: savedSession.seed,
        params: savedSession.params,
        size: piece.size,
        outputs: piece.outputs,
        sourceDigest: piece[Symbol.for('artifex.sourceDigest')],
        session: { hz: 10, ticks: 2, digest: 'fnv1a32:00000001', file: sessionFile },
      },
    };
  });

  const first = await run('interactive.cjs', '--format', 'mp4', '--out', 'v1');
  assert.equal(Object.hasOwn(first.files, 'art.mp4.json'), false, 'the report, which names the temporary folder, is left out');
  assert.equal(Object.hasOwn(first.files, 'art.mp4.sound.png'), false);
  assert.equal(Object.hasOwn(first.files, 'sound.png'), true, 'the picture of the soundtrack is kept to look at');
  assert.equal(spawned.at(-1).includes('--check=strip'), false, 'a session film is checked by its replay alone');
  assert.deepEqual(first.checks, { flashes: { general: 0, red: 0 }, sound: { lufs: -20, dbtp: -3, peakDb: -3.5, silent: false }, failed: [] });
  assert.equal(Object.hasOwn(first.files, 'art-auto.session.json'), true, 'auto session is preserved in inventory');
  assert.equal(first.recipe.session.file, 'art-auto.session.json');

  const second = await run('v1/source/interactive.cjs', '--from', 'v1', '--expect', first.id, '--set', 'n=6', '--out', 'v2');
  assert.equal(second.recipe.params.n, 6);
  assert.equal(second.recipe.session.file, 'recording.session.json');
  assert.equal(JSON.parse(read('v2/recording.session.json')).params.n, 6);
  assert.equal(spawned.at(-1).includes('--session'), true);
  const third = await run('v2/source/interactive.cjs', '--from', 'v2', '--set', 'n=8', '--out', 'v3');
  assert.deepEqual(third.change.edits, ['n 6 → 8']);
  assert.deepEqual([JSON.parse(read('v3/recording.session.json')).params.n, JSON.parse(read('v3/recording.session.json')).log], [8, autoSession.log]);
  assert.equal((await run('--check', 'v2', '--expect', second.id)).pinned, true);

  // Fail closed when prior.recipe.session.file is missing or points outside the edition.
  for (const badFile of [undefined, '../escape.json', 'missing.session.json']) {
    const receipt = JSON.parse(read('v1/edition.json'));
    if (badFile === undefined) delete receipt.recipe.session.file;
    else receipt.recipe.session.file = badFile;
    write('v1/edition.json', JSON.stringify(receipt, null, 2) + '\n');
    await assert.rejects(run('v1/source/interactive.cjs', '--from', 'v1', '--set', 'n=5', '--out', 'bad-session'),
      /names no saved recording file/);
  }

  // A recording played on another program is refused, whoever recorded it.
  write('foreign.session.json', JSON.stringify({ ...autoSession, sourceDigest: 'f'.repeat(64) }));
  await assert.rejects(run('interactive.cjs', '--session', 'foreign.session.json', '--out', 'foreign'), /recording source differs, supply the original piece/);

  // CLI help guards: --help/-h only trigger before -- and never inside option values.
  assert.deepEqual(optionsOf(['--help']), { help: true, json: false });
  assert.deepEqual(optionsOf(['-h', '--json']), { help: true, json: true });
  assert.equal(optionsOf(['my piece.cjs', '--out', 'r1', '--reference=-h']).reference, '-h');
  assert.throws(() => optionsOf(['--', '--help']), /give one trusted piece and --out NEW_DIR/);
  assert.throws(() => optionsOf(['my piece.cjs', '--out', '--help']), /--out needs a value/);
});
