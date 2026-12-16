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
  await assert.rejects(run('my piece.cjs', '--from', 'moved', '--out', 'two'), /source differs/);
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
