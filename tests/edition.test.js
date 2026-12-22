'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { main } = require('../tools/edition.js');
const { replay } = require('../tools/replay.js');

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex edition '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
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

test('a moved edition redraws using its own inputs, preserves the exact prior studio and never implies approval', async (t) => {
  const { cwd, file, read, write, run } = project(t);
  const first = await run('./my piece.cjs', '--out', 'one', '--seed', '0', '--reference', '<b>42</b>');
  assert.equal(first.id, createHash('sha256').update(read('one/edition.json')).digest('hex'));
  assert.equal(first.recipe.seed, 0);
  assert.deepEqual(first.recipe.params, { n: 2 });
  assert.deepEqual(Object.keys(first.files).filter((name) => name.startsWith('source/')).sort(),
    ['source/helpers/grid.js', 'source/helpers/size.json', 'source/my piece.cjs']);
  assert.match(first.scope, /byte for byte/);
  assert.doesNotMatch(read('one/edition.json'), /edition-|artifex edition /);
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

test('a studio export carries back both the seed and a separately named seed parameter', async (t) => {
  const { run, file, read, write } = project(t);
  const name = 'my piece.cjs';
  write(name, read(name).replace('params:{', "time:{duration:1,hz:5,loop:false},params:{seed:{min:1,max:10,value:5,meaning:'spacing'},"));
  await run(name, '--out', 'first', '--seed', '7');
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

test('MP4 editions omit art.mp4.sound.png, resolve prior.recipe.session.file, and guard CLI help past --', async (t) => {
  const childProcess = require('node:child_process');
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
  t.mock.method(childProcess, 'spawnSync', (cmd, args) => {
    spawned.push(args);
    const outFile = args[args.indexOf('--out') + 1];
    const dir = path.dirname(outFile);
    const sessionIdx = args.indexOf('--session');
    fs.writeFileSync(outFile, Buffer.from('fake-mp4-' + (sessionIdx >= 0 ? 'revised' : 'auto')));
    fs.writeFileSync(outFile + '.json', '{"file":"temp"}');
    fs.writeFileSync(outFile + '.sound.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (sessionIdx < 0) fs.writeFileSync(path.join(dir, 'art-auto.session.json'), JSON.stringify(autoSession));
    return { status: 0, stdout: '', stderr: '' };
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
  assert.equal(Object.hasOwn(first.files, 'art.mp4.sound.png'), false, 'diagnostic sound PNG is omitted from inventory');
  assert.equal(Object.hasOwn(first.files, 'art.mp4.json'), false, 'temporary JSON sidecar is omitted from inventory');
  assert.equal(fs.existsSync(file('v1/art.mp4.sound.png')), false, 'diagnostic sound PNG is removed from disk');
  assert.equal(Object.hasOwn(first.files, 'art-auto.session.json'), true, 'auto session is preserved in inventory');
  assert.equal(first.recipe.session.file, 'art-auto.session.json');

  const second = await run('v1/source/interactive.cjs', '--from', 'v1', '--expect', first.id, '--set', 'n=6', '--out', 'v2');
  assert.equal(second.recipe.params.n, 6);
  assert.equal(second.recipe.session.file, 'recording.session.json');
  assert.equal(Object.hasOwn(second.files, 'art.mp4.sound.png'), false);
  assert.equal(fs.existsSync(file('v2/art.mp4.sound.png')), false);
  assert.equal(JSON.parse(read('v2/recording.session.json')).params.n, 6);
  assert.equal(spawned.at(-1).includes('--session'), true);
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

  // CLI help guards: --help/-h only trigger before -- and never inside option values.
  assert.deepEqual(optionsOf(['--help']), { help: true, json: false });
  assert.deepEqual(optionsOf(['-h', '--json']), { help: true, json: true });
  assert.equal(optionsOf(['my piece.cjs', '--out', 'r1', '--reference=-h']).reference, '-h');
  assert.throws(() => optionsOf(['--', '--help']), /give one trusted piece and --out NEW_DIR/);
  assert.throws(() => optionsOf(['my piece.cjs', '--out', '--help']), /--out needs a value/);
});
