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

test('a changed program requires an explicit fork, keeps the settings someone chose and takes its own new defaults', async (t) => {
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
  assert.deepEqual([next.change.unit, next.change.kept, next.change.edits], ['marks', 0, ['the program']]);
  // The seed was chosen and stays. A default nobody chose follows the program.
  const plain = await work(source).save(file('plain'), { seed: 3 }, visible);
  fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('value:2', 'value:5'));
  const { info } = work(plain.directory, plain.id).fork(source);
  assert.deepEqual([info.seed, { ...info.params }], [3, { n: 5 }]);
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

test('a pending fork accepts explicit replacements and never borrows approval', async t => {
  const { file, source } = project(t);
  const first = await work(source).save(file('base'), { params: { n: 8 } }, visible);
  const base = work(first.directory, first.id);
  fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('max:9', 'max:4'));
  assert.throws(() => base.fork(source), /finite number/);
  assert.throws(() => base.fork(source, { frames: 1 }), /fork edit/);
  const pending = base.fork(source, { params: { n: 3 }, seed: 0 });
  assert.equal(pending.info.id, undefined);
  assert.equal(pending.info.pending, true);
  assert.equal(pending.info.parentId, first.id);
  assert.throws(() => pending.undo(first.id), /pending fork/);
  assert.throws(() => pending.merge(first.directory, first.id), /pending fork/);
  const saved = await pending.save(file('narrow'), {}, visible);
  assert.equal(saved.recipe.params.n, 3);
  const current = work(saved.directory, saved.id);
  assert.throws(() => current.undo(saved.id), /conflict on params.n/);
  assert.equal(current.undo(saved.id, ['seed']).seed, 7);
});

test('settings cross program boundaries and newly introduced controls have no approved predecessor', async t => {
  const { file, source } = project(t);
  const first = await work(source).save(file('base'), {}, visible);
  const base = work(first.directory, first.id);
  const old = await base.save(file('old'), { params: { n: 4 } }, visible);
  const extra = "params:{gap:{min:0,max:6,value:3,meaning:'spacing'},";
  fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('params:{', extra));
  const fork = base.fork(source);
  const left = await fork.save(file('left'), { seed: 8 }, visible);
  const right = await fork.save(file('right'), { params: { n: 6, gap: 5 } }, visible);
  const branch = work(left.directory, left.id);
  assert.deepEqual(branch.merge(old.directory, old.id), { params: { n: 4 } });
  const fields = ['params.n', 'params.gap'];
  assert.deepEqual(branch.merge(old.directory, old.id, fields), { params: { n: 4 } });
  assert.throws(() => branch.merge(old.directory, old.id, [...fields, 'params.typo']), /unknown fields params.typo/);
  const newer = await work(old.directory, old.id).fork(source).save(file('newer'), { params: { gap: 5 } }, visible);
  const current = work(newer.directory, newer.id);
  assert.deepEqual(current.undo(old.id, ['params.gap']), { params: {} });
  assert.equal(current.sample(current.undo(old.id, fields)).params.gap, 5);
  assert.throws(() => branch.merge(right.directory, right.id), /conflict on params.gap/);
  assert.deepEqual(branch.merge(right.directory, right.id, ['params.n']), { params: { n: 6 } });
  assert.deepEqual(branch.undo(left.id), { seed: 7, params: {} });
  assert.throws(() => branch.undo(left.id, ['params.gap']), /no earlier setting/);
  assert.throws(() => branch.undo(left.id, 'seed'), /field names/);
  fs.appendFileSync(file('left/art.svg'), ' ');
  assert.equal(branch.sample().seed, 8);
  assert.throws(() => branch.merge(old.directory, old.id), /art.svg differs/);
  assert.throws(() => branch.undo(left.id), /art.svg differs/);
  await assert.rejects(branch.save(file('bad'), {}, visible), /art.svg differs/);
  fs.appendFileSync(file('left/edition.json'), ' ');
  assert.throws(() => branch.sample(), /SHA-256/);
  await assert.rejects(branch.batch([{}]), /SHA-256/);
});

test('rejects uncloneable checks input before export and invalid trial options', async t => {
  const { file, source } = project(t);
  fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('seed:7', 'seed:7,state:()=>({ f(){} })'));
  const w = work(source);
  await assert.rejects(w.batch([{}], { worker: 2 }), /workers/);
  await assert.rejects(w.save(file('bad'), {}, visible, 'png'), /structured-cloneable/);
  assert.equal(fs.existsSync(file('bad')), false);
});
