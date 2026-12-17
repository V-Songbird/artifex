'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { work } = require('artifex-engine');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-work-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = (name) => path.join(root, name);
  const source = file('rows.cjs');
  fs.writeFileSync(source, `module.exports = {
    name:'rows',size:{w:64,h:64},outputs:['raster','vector'],seed:7,
    params:{n:{min:1,max:9,value:2,meaning:'row count'}},
    draw(g,s){for(let i=0;i<s.params.n;i++)g.fillRect(0,i*6,40,4)}
  };`);
  return { file, source };
}

const visible = { visible: (sample) => sample.paths.length > 0 };

test('package entry observes the selected state and staged file before publication', async (t) => {
  const { file, source } = project(t);
  const w = work(source);
  const edit = { params: { n: 3 } };
  assert.equal(w.sample(edit).paths.length, 3);
  const rows = await w.batch([{}, edit], { observe: (s) => s.paths.length });
  assert.deepEqual(rows.map((row) => row.value), [2, 3]);
  const dest = file('one');
  await assert.rejects(w.save(dest, edit, {}), /named checks/);
  await assert.rejects(w.save(dest, edit, { rows: () => 1 }), /rows/);
  await assert.rejects(w.save(dest, edit, { broken: async () => { throw new Error('broken'); } }), /broken/);
  assert.equal(fs.existsSync(dest), false);
  const first = await w.save(dest, edit, {
    rows: async (sample, stage) => {
      assert.equal(fs.existsSync(dest), false);
      const svg = fs.readFileSync(path.join(stage.directory, 'art.svg'), 'utf8');
      return sample.state.params.n === 3 && svg.match(/<path\b/g).length === 3;
    },
  }, 'svg');
  assert.deepEqual(first.checks, ['rows']);
  assert.match(first.scope, /byte for byte/);
  assert.equal(w.info.params.n, 2);
  assert.throws(() => work(dest), /receipt/);
  assert.throws(() => work(dest, 'a'.repeat(64)), /SHA-256/);
  const next = work(dest, first.id);
  assert.equal(next.sample().paths.length, 3);
  fs.writeFileSync(path.join(dest, first.source), 'throw Error("executed")');
  assert.throws(() => work(dest, first.id), /differs/);
  await assert.rejects(next.batch([{}, {}], { workers: 2 }), /differs/);
  await assert.rejects(next.save(file('two'), {}, visible), /differs/);
  assert.equal(fs.existsSync(file('two')), false);
});

test('a successful check cannot publish artwork changed during the check', async (t) => {
  const { file, source } = project(t);
  const dest = file('changed');
  await assert.rejects(work(source).save(dest, {}, {
    visible: async (sample, stage) => {
      await fs.promises.appendFile(path.join(stage.directory, 'art.svg'), ' ');
      return sample.paths.length === 2;
    },
  }), /art\.svg differs from the saved edition/);
  assert.equal(fs.existsSync(dest), false);
});

test('a timed edition without a playhead resumes and forks at frame one', async (t) => {
  const { file, source } = project(t);
  const timed = fs.readFileSync(source, 'utf8').replace('seed:7', 'seed:7,time:{duration:1,hz:5,loop:false}');
  fs.writeFileSync(source, timed);
  const first = await work(source).save(file('one'), { frame: 1 }, visible, 'svg');
  assert.equal(first.recipe.t, 0);
  const receipt = file('one/edition.json');
  const record = JSON.parse(fs.readFileSync(receipt, 'utf8'));
  delete record.recipe.t;
  const bytes = JSON.stringify(record);
  fs.writeFileSync(receipt, bytes);
  const id = createHash('sha256').update(bytes).digest('hex');
  const resumed = work(first.directory, id);
  assert.equal(resumed.info.frames, 5);
  assert.equal(resumed.sample().frame, 1);
  fs.writeFileSync(source, timed.replace('40,4', '24,4'));
  const fork = resumed.fork(source);
  assert.equal(fork.info.frame, 1);
  assert.equal((await fork.save(file('two'), {}, visible)).recipe.t, 0);
});

test('a changed program requires an explicit fork and keeps the checked settings', async (t) => {
  const { file, source } = project(t);
  const w = work(source);
  const first = await w.save(file('one'), { seed: 0, params: { n: 4 } }, visible);
  fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('40,4', '24,4'));
  await assert.rejects(w.save(file('late'), {}, visible), /differ|changed/);
  assert.equal(fs.existsSync(file('late')), false);
  const fork = work(first.directory, first.id).fork(source);
  const next = await fork.save(file('two'), {}, visible);
  assert.equal(next.pinnedParent, first.id);
  assert.equal(next.recipe.seed, 0);
  assert.equal(next.recipe.params.n, 4);
  assert.notEqual(next.sourceDigest, first.sourceDigest);
});

test('merge and selective undo respect intervening decisions', async (t) => {
  const { file, source } = project(t);
  const base = await work(source).save(file('base'), {}, visible);
  const start = work(base.directory, base.id);
  const left = await start.save(file('left'), { seed: 0 }, visible);
  const right = await start.save(file('right'), { params: { n: 5 } }, visible);
  const branch = work(left.directory, left.id);
  const edit = branch.merge(right.directory, right.id);
  const both = await branch.save(file('both'), edit, visible);
  assert.equal(both.recipe.seed, 0);
  assert.equal(both.recipe.params.n, 5);
  const current = work(both.directory, both.id);
  assert.throws(() => current.undo(base.id), /preceding edition/);
  assert.throws(() => current.undo(left.id, ['n']), /unknown fields n/);
  const undone = current.sample(current.undo(left.id, ['seed']));
  assert.equal(undone.seed, 7);
  assert.equal(undone.params.n, 5);
  const third = await branch.save(file('third'), { seed: 9, params: { n: 6 } }, visible);
  const divergent = work(third.directory, third.id);
  assert.throws(() => divergent.merge(right.directory, right.id), /conflict on params.n/);
  assert.throws(() => divergent.undo(left.id), /conflict on seed/);
  fs.appendFileSync(file('right/art.svg'), ' ');
  assert.throws(() => branch.merge(right.directory, right.id), /differs/);
});
