'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { main, inspect } = require('../tools/edition.js');

function project(t) {
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-fork-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = (name) => path.join(cwd, name);
  const write = (name, bytes) => fs.writeFileSync(file(name), bytes);
  const read = (name) => fs.readFileSync(file(name));
  const run = (...args) => main(args, cwd, () => {});
  const original = "module.exports = { name:'lines', size:{w:20,h:20}, outputs:['raster','vector'], time:{duration:1,hz:5},"
    + "params:{n:{min:1,max:9,value:2,meaning:'width'}},draw(g,s){g.fillRect(0,0,s.params.n,4)}};";
  const replacement = original.replace('lines', 'bars').replace('params:{', "params:{gap:{min:0,max:6,value:3,meaning:'space'},")
    .replace('fillRect(0,0', 'fillRect(0,s.params.gap');
  write('old.cjs', original);
  write('new.cjs', replacement);
  return { cwd, file, write, read, run, replacement };
}

test('a changed program preserves state and exact approvals through later edits and moves', async (t) => {
  const { file, write, read, run } = project(t);
  const first = await run('old.cjs', '--out', 'one', '--seed', '0', '--set', 'n=8', '--frame', '4');
  const second = await run('new.cjs', '--from', 'one', '--expect', first.id, '--out', 'two');
  assert.equal(second.fork, true);
  assert.notEqual(second.sourceDigest, first.sourceDigest);
  assert.equal(second.recipe.seed, 0);
  assert.equal(second.recipe.t, 0.75);
  assert.deepEqual(second.recipe.params, { n: 8, gap: 3 });
  assert.equal(second.history[0].sourceDigest, first.sourceDigest);
  assert.equal(second.history[0].artworkDigest, first.artworkDigest);
  const third = await run('new.cjs', '--from', 'two', '--out', 'three', '--set', 'n=4');
  const fourth = await run('new.cjs', '--from', 'three', '--out', 'four', '--frame', '1');
  assert.equal(fourth.recipe.t, 0);
  const originals = [read('one/art.svg'), read('two/art.svg'), read('three/art.svg')];
  for (const name of ['one', 'two', 'three']) fs.rmSync(file(name), { recursive: true });
  fs.renameSync(file('four'), file('moved'));
  assert.deepEqual(inspect(file('moved'), fourth.id).history.map((row) => row.id), [first.id, second.id, third.id]);
  const receipt = JSON.parse(read('moved/edition.json'));
  const replace = (name, bytes) => {
    write('moved/' + name, bytes);
    receipt.files[name] = createHash('sha256').update(bytes).digest('hex');
    write('moved/edition.json', JSON.stringify(receipt));
  };
  replace('revision.cjs', "throw Error('do not run')");
  for (const [i, saved] of [first, second].entries()) {
    for (const [kind, pin] of [['receipt', saved.id], ['artwork', saved.artworkDigest]]) {
      const dest = kind + i + '.svg';
      const result = await run('--restore', 'moved', '--expect', pin, '--out', dest);
      assert.equal(result.matchedBy, kind);
      assert.equal(result.version, i + 1);
      assert.ok(read(dest).equals(originals[i]));
    }
  }
  const restore = () => run('--restore', 'moved', '--expect', first.id, '--out', 'bad.svg');
  replace('archive/0.svg', originals[2]);
  await assert.rejects(restore(), /pinned receipt/);
  replace('archive/0.svg', originals[0]);
  receipt.history[0].seed = 33;
  write('moved/edition.json', JSON.stringify(receipt));
  await assert.rejects(restore(), /history/);
  assert.ok(!fs.existsSync(file('bad.svg')));
});

test('a changed program is refused before publication for a stale pin, mixed inputs or a value it no longer takes', async (t) => {
  const { run, file, write, replacement } = project(t);
  const parent = await run('old.cjs', '--out', 'one', '--frame', '1', '--set', 'n=8');
  const args = ['--from', 'one', '--out', 'two', '--expect', parent.id];
  await assert.rejects(run('new.cjs', ...args, '--settings', 'one/art.svg'), /program changed too.*one\/source\/old\.cjs/);
  // The folder's other program files are its own: this one would load the saved source a second time.
  await assert.rejects(run('one/revision.cjs', ...args), /belongs to the saved version.*one\/source\/old\.cjs/);
  write('bad.cjs', "throw Error('must never run')");
  await assert.rejects(run('bad.cjs', '--from', 'one', '--out', 'two', '--expect', 'f'.repeat(64)), /separately saved/);
  write('bad.cjs', replacement.replace('max:9', 'max:5'));
  await assert.rejects(run('bad.cjs', ...args), /n must be in \[1, 5\], and the version before set it to 8/);
  assert.ok(!fs.existsSync(file('two')));
  const next = await run('bad.cjs', ...args, '--set', 'n=4', '--seed', '9', '--frame', '3');
  assert.equal(next.recipe.seed, 9);
  assert.equal(next.recipe.params.n, 4);
  assert.equal(next.recipe.t, 0.5);
});

test('publication waits for review and checks both inventories again', async (t) => {
  const { cwd, file, run, write } = project(t);
  const parent = await run('old.cjs', '--out', 'one', '--frame', '1');
  const publish = (review) => main(['new.cjs', '--from', 'one', '--expect', parent.id, '--out', 'two'], cwd, () => {}, review);
  await assert.rejects(publish(async ({ directory, id }) => {
    assert.equal(inspect(directory, id).fork, true);
    throw Error('cancelled');
  }), /cancelled/);
  await assert.rejects(publish(({ directory }) => fs.appendFileSync(path.join(directory, 'edition.json'), ' ')), /separately saved/);
  await assert.rejects(publish(({ directory }) => fs.appendFileSync(path.join(directory, 'art.svg'), ' ')), /art.svg differs/);
  await assert.rejects(publish(() => write('one/art.svg', 'changed')), /art.svg differs/);
  assert.ok(!fs.existsSync(file('two')));
  assert.ok(!fs.readdirSync(cwd).some((name) => name.startsWith('.edition-')));
});

test('restore keeps an unchecked copy private and leaves a competing output intact', async (t) => {
  const { file, run, read } = project(t);
  const first = await run('old.cjs', '--out', 'one', '--frame', '1');
  const dest = file('exports/result.svg');
  const restore = () => run('--restore', 'one', '--expect', first.id, '--out', dest);
  const { copyFileSync, linkSync } = fs;
  const corrupt = t.mock.method(fs, 'copyFileSync', (source, copy, flags) => {
    copyFileSync(source, copy, flags);
    assert.equal(fs.existsSync(dest), false);
    fs.appendFileSync(copy, '!');
  });
  await assert.rejects(restore(), /artwork changed/);
  assert.deepEqual(fs.readdirSync(file('exports')), []);
  corrupt.mock.restore();

  const race = t.mock.method(fs, 'linkSync', (copy, target) => {
    fs.writeFileSync(dest, 'other export', { flag: 'wx' });
    linkSync(copy, target);
  });
  await assert.rejects(restore(), { code: 'EEXIST' });
  assert.equal(read('exports/result.svg').toString(), 'other export');
  assert.deepEqual(fs.readdirSync(file('exports')), ['result.svg']);
  race.mock.restore();
});

test('restore reports the checked bytes even when the destination is replaced after publication', async (t) => {
  const { file, run, read, write } = project(t);
  const first = await run('old.cjs', '--out', 'one', '--frame', '1');
  const original = read('one/art.svg');
  const { linkSync } = fs;
  t.mock.method(fs, 'linkSync', (copy, target) => {
    linkSync(copy, target);
    fs.renameSync(target, file('saved.svg'));
    write('result.svg', 'replacement');
  });
  const result = await run('--restore', 'one', '--expect', first.artworkDigest, '--out', 'result.svg');
  assert.deepEqual(result.outputs, [{ path: file('result.svg'), bytes: original.length }]);
  assert.ok(read('saved.svg').equals(original));
  assert.equal(read('result.svg').toString(), 'replacement');
});

test('legacy artwork without a receipt survives edits by its own digest alone', async (t) => {
  const { file, write, read, run } = project(t);
  const first = await run('old.cjs', '--out', 'one', '--frame', '4');
  const original = read('one/art.svg');
  await run('old.cjs', '--from', 'one', '--out', 'two', '--frame', '1');
  const legacy = JSON.parse(read('two/edition.json'));
  delete legacy.clock;
  delete legacy.history[0].artworkDigest;
  delete legacy.history[0].sourceDigest;
  delete legacy.files['previous.json'];
  fs.unlinkSync(file('two/previous.json'));
  // Nor did a folder that old keep the rest of the version before it.
  for (const name of Object.keys(legacy.files).filter((name) => name.startsWith('archive/files/'))) { delete legacy.files[name]; fs.unlinkSync(file('two/' + name)); }
  write('two/edition.json', JSON.stringify(legacy));
  const next = await run('old.cjs', '--from', 'two', '--out', 'three');
  assert.equal(next.recipe.t, 0);
  await assert.rejects(run('new.cjs', '--from', 'two', '--out', 'four'), /older folder has no saved timeline/);
  await run('new.cjs', '--from', 'three', '--expect', next.id, '--out', 'four');
  for (const name of ['one', 'two', 'three']) fs.rmSync(file(name), { recursive: true });
  fs.renameSync(file('four'), file('moved'));
  const restore = (pin) => run('--restore', 'moved', '--expect', pin, '--out', 'original.svg');
  await assert.rejects(restore(first.id), /no version there matches/);
  const result = await restore(first.artworkDigest);
  assert.equal(result.matchedBy, 'artwork');
  assert.equal(result.version, 1);
  assert.ok(read('original.svg').equals(original));
  // Its program is gone, so the folder says so and returns no half of a version.
  const { versions } = await run('--check', 'moved');
  assert.deepEqual(versions.map(({ version, whole }) => [version, whole]), [[4, true], [3, true], [2, true], [1, false]]);
  await assert.rejects(run('--restore', 'moved', '--version', '1', '--out', 'whole'), /^Error: edition: that folder keeps only the artwork of version 1, so give --out a \.svg file\n/);
  assert.equal(fs.existsSync(file('whole')), false);
});
