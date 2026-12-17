'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { trials } = require('../tools/trials.js');
const { renderVector } = require('../core/render.js');
const { loadExternal } = require('../tools/piece-input.js');

function fixture(t, vector = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-trials-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'work.cjs');
  fs.writeFileSync(path.join(dir, 'unit.json'), '2');
  fs.writeFileSync(file, `
    const unit = require('./unit.json');
    module.exports = {
      name: 'trial', size: { w: 16, h: 16 },
      outputs: ${JSON.stringify(vector ? ['raster', 'vector'] : ['raster'])},
      time: { duration: 1, hz: 4, loop: ${vector} },
      params: { n: { min: 1, max: 4, value: 2, meaning: 'Number of copies' } },
      build: [['count', s => {
        if (s.params.n === 4) throw new Error('too many');
        s.copies = Array(s.params.n).fill(unit);
      }, ['n']], ['order', s => { s.reverse = !s.seed; }]],
      draw(g, s, t) {
        const xs = [...s.copies, 5];
        if (s.reverse) xs.reverse();
        for (const x of xs) g.fillRect(x, t * 4, 1, 1);
      }
    };
  `);
  return file;
}

test('inspect without building, resolve base settings and match the exported frame', t => {
  const source = fixture(t);
  const work = trials(source, { seed: 0, params: { n: 4 }, t: 1 });
  const { info } = work;
  assert.equal(info.frame, 1);
  assert.equal(info.frames, 4);
  assert.equal(info.params.n, 4);
  assert.equal(info.controls.n.value, 2);
  assert.deepEqual(info.build, [{ name: 'count', reads: ['n'] }, { name: 'order', reads: null }]);
  assert.ok(info.dependencies.files.includes('unit.json'));
  assert.throws(() => work.sample(), /count: too many/);
  const sample = work.sample({ params: { n: 1 }, frame: 4 });
  assert.equal(sample.t, 0.75);
  assert.equal(sample.seed, 0);
  assert.deepEqual(sample.state.copies, [2]);
  assert.equal(sample.svg, renderVector(loadExternal(source).piece, { seed: 0, params: { n: 1 }, t: 0.75 }).svg);
  assert.equal(sample.paths.length, 2);
  assert.match(sample.paths[0], /^<path /);
});

test('batch separates reordering from duplicate changes and preserves failures across worker counts', async t => {
  const work = trials(fixture(t));
  const edits = [{ seed: 0 }, { params: { n: 1 } }, { params: { n: 4 } }, { params: { n: 3 } }, {}];
  const rows = await work.batch(edits);
  assert.deepEqual(await work.batch(edits, { workers: 2 }), rows);
  assert.deepEqual(rows[0].value.paths, { count: 3, orderedChanged: true, added: 0, removed: 0 });
  assert.deepEqual(rows[1].value.paths, { count: 2, orderedChanged: true, added: 0, removed: 1 });
  assert.deepEqual(rows[2], { ok: false, error: 'count: too many' });
  assert.equal(rows[3].value.paths.added, 1);
  assert.equal(rows[4].value.paths.orderedChanged, false);
  assert.deepEqual(rows[4].value.stateChanged, []);
});

test('state-only observations leave pixels unknown and run projections in input order', async t => {
  const work = trials(fixture(t, false));
  const last = work.sample();
  assert.equal(last.frame, 4);
  assert.equal(last.t, 1);
  assert.equal(last.paths, null);
  assert.equal(last.svg, null);
  assert.equal(last.scope.pixels, false);
  const [row] = await work.batch([{ params: { n: 1 } }]);
  assert.equal(row.value.paths, null);
  assert.ok(row.value.stateChanged.includes('copies'));
  const seen = [];
  const rows = await work.batch([{ frame: 3 }, { frame: 1 }, { frame: 2 }], {
    workers: 2,
    observe({ frame, state }) {
      seen.push(frame);
      if (frame === 1) throw new Error('skip');
      return state.copies.length;
    },
  });
  assert.deepEqual(seen, [3, 1, 2]);
  assert.deepEqual(rows, [{ ok: true, value: 2 }, { ok: false, error: 'skip' }, { ok: true, value: 2 }]);
});

test('reject unsupported edits and unsafe ranges before drawing', async t => {
  const work = trials(fixture(t));
  for (const edit of [null, [], { t: 0 }, { frame: 0 }, { frame: 5 }, { seed: Infinity }, { seed: -1 },
    { params: null }, { params: { missing: 1 } }, { params: { n: NaN } }, { params: { n: 5 } }]) {
    assert.throws(() => work.sample(edit), /edit|frame|seed|param|finite/);
  }
  await assert.rejects(work.batch([], { workers: 9 }), /workers/);
});

test('base.frame uses the same grid as edits and refuses a conflicting playhead', t => {
  const file = fixture(t);
  const work = trials(file, { frame: 2 });
  assert.equal(work.info.frame, 2);
  assert.equal(work.sample().t, 0.25);
  assert.equal(work.sample({ frame: 1 }).t, 0);
  assert.throws(() => trials(file, { frame: 0 }), /frame/);
  assert.throws(() => trials(file, { frame: 2, t: 0 }), /conflict/);
});

test('detect changed helper bytes before workers can execute the replacement', async t => {
  const file = fixture(t);
  const helper = path.join(path.dirname(file), 'unit.js');
  fs.writeFileSync(helper, 'module.exports = 2;');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('./unit.json', './unit.js'));
  const work = trials(file);
  fs.writeFileSync(helper, 'throw new Error("replacement executed");');
  assert.throws(() => work.sample(), /trial source changed/);
  await assert.rejects(work.batch([{}]), /trial source changed/);
  await assert.rejects(work.batch([{}, {}], { workers: 2 }), /trial source changed/);
});
