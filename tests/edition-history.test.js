'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { main, inspect } = require('../tools/edition.js');

function project(t) {
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-history-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = (name) => path.join(cwd, name);
  const write = (name, bytes) => fs.writeFileSync(file(name), bytes);
  const read = (name) => fs.readFileSync(file(name));
  const run = (...args) => main(args, cwd, () => {});
  const original = "module.exports = { name:'lines', size:{w:20,h:20}, outputs:['raster','vector'], time:{duration:1,hz:5},"
    + "params:{n:{min:1,max:9,value:2,meaning:'width'}},draw(g,s){g.fillRect(0,0,s.params.n,4)}};";
  write('old.cjs', original);
  return { file, write, read, run };
}

test('the portable copy budget includes everything the earlier folder holds before any copying', async (t) => {
  const { file, run } = project(t);
  const first = await run('old.cjs', '--out', 'one', '--frame', '1');
  const second = await run('old.cjs', '--from', 'one', '--out', 'two');
  // Each content counts once, and the artwork beside its earlier copy even when they are equal.
  const names = [...new Map(Object.entries(second.files).map(([name, digest]) => [name === 'previous.svg' ? name : digest, name])).values(), 'edition.json'];
  const bytes = names.reduce((n, name) => n + fs.statSync(file('two/' + name)).size, 0);
  const edit = (limit) => run('old.cjs', '--from', 'two', '--expect', second.id, '--out', 'three', '--history-bytes', String(limit));
  const copy = t.mock.method(fs, 'copyFileSync');
  for (const invalid of [0, '1.5', '9007199254740992']) await assert.rejects(edit(invalid), /use --history-bytes/);
  await assert.rejects(edit(bytes - 1), new RegExp('history needs ' + bytes + ' bytes'));
  assert.equal(copy.mock.callCount(), 0);
  assert.equal(fs.existsSync(file('three')), false);
  const third = await edit(bytes);
  assert.equal(third.files['archive/0.json'], first.id);
  assert.equal(third.files['archive/0.svg'], first.artworkDigest);
  fs.appendFileSync(file('three/archive/0.svg'), ' ');
  assert.equal(inspect(file('two'), second.id).id, second.id);
  assert.throws(() => inspect(file('three'), third.id), /0.svg differs/);
});

test('large approvals survive bounded reads and corrupted copies never pass', async (t) => {
  const { file, run, read, write } = project(t);
  await run('old.cjs', '--out', 'one', '--frame', '1');
  const bytes = Buffer.concat([read('one/art.svg'), Buffer.alloc(1024 * 1024 + 17, 32)]);
  const receipt = JSON.parse(read('one/edition.json'));
  receipt.files['art.svg'] = createHash('sha256').update(bytes).digest('hex');
  write('one/art.svg', bytes);
  write('one/edition.json', JSON.stringify(receipt));
  const originalRead = fs.readFileSync;
  const reads = t.mock.method(fs, 'readFileSync', (name, ...args) => {
    if (name === file('one/art.svg') || name === file('out.svg') || path.basename(String(name)) === 'previous.svg') {
      assert.fail('buffered historical artwork');
    }
    return originalRead(name, ...args);
  });
  const parent = inspect(file('one'));
  const edit = () => run('old.cjs', '--from', 'one', '--expect', parent.id, '--out', 'two');
  const restore = () => run('--restore', 'two', '--expect', parent.id, '--out', 'out.svg');
  const originalCopy = fs.copyFileSync;
  let corrupt = 'previous.svg';
  t.mock.method(fs, 'copyFileSync', (src, dest, flags) => {
    originalCopy(src, dest, flags);
    if (path.basename(dest) === corrupt) fs.appendFileSync(dest, '!');
  });
  await assert.rejects(edit(), /previous.svg differs/);
  assert.equal(fs.existsSync(file('two')), false);
  corrupt = 'out.svg';
  await edit();
  await assert.rejects(restore(), /artwork changed/);
  assert.equal(fs.existsSync(file('out.svg')), false);
  corrupt = null;
  const result = await restore();
  assert.equal(result.outputs[0].bytes, bytes.length);
  reads.mock.restore();
  assert.ok(read('out.svg').equals(bytes));
});
