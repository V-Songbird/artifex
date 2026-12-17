'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const cli = path.resolve(__dirname, '../tools/cli.js');

test('edition recovers exact files by saved hashes without executing source or trusting rewritten history', (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-restore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (...names) => path.join(dir, ...names);
  const read = (...names) => fs.readFileSync(file(...names));
  const hash = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const run = (...args) => spawnSync(process.execPath, [cli, 'edition', ...args], {
    cwd: dir, encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  const edition = (...args) => {
    const result = run(...args, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  fs.writeFileSync(file('sample.cjs'), `module.exports = { name: 'square', size: { w: 12, h: 12 }, outputs: ['raster', 'vector'],
    draw(g) { g.fillRect(1, 1, 4, 4); } };`);
  const first = edition(file('sample.cjs'), '--seed', '1', '--out', file('first'));
  const second = edition(file('sample.cjs'), '--from', file('first'), '--seed', '2', '--out', file('second'));
  fs.renameSync(file('second'), file('moved'));
  const restore = (id, name) => ['--restore', file('moved'), '--expect', id, '--out', file(name)];
  for (const [slot, saved] of [['current', second], ['previous', first]]) {
    for (const [matchedBy, id] of [['receipt', saved.id], ['artwork', saved.artworkDigest]]) {
      const dest = slot + '-' + matchedBy + '.svg';
      const result = edition(...restore(id.toUpperCase(), dest));
      assert.equal(result.slot, slot);
      assert.equal(result.matchedBy, matchedBy);
      assert.equal(hash(read(dest)), saved.artworkDigest);
    }
  }
  assert.ok(edition('--help').examples.some((line) => line.includes('--restore')));
  const refused = (id, dest, reason) => {
    const r = run(...restore(id, dest));
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
    assert.equal(fs.existsSync(file(dest)), false);
  };
  refused('f'.repeat(64), 'stale.svg', /no current or previous match/);
  refused(first.id, 'moved/source/new.svg', /outside the existing edition/);
  refused(first.id, 'wrong.png', /extension/);
  assert.equal(run(...restore(first.id, 'current-artwork.svg')).status, 1);
  assert.equal(hash(read('current-artwork.svg')), second.artworkDigest);

  const receipt = JSON.parse(read('moved', 'edition.json'));
  fs.writeFileSync(file('moved', 'revision.cjs'), "throw Error('must never run')");
  receipt.files['revision.cjs'] = hash(read('moved', 'revision.cjs'));
  fs.writeFileSync(file('moved', 'edition.json'), JSON.stringify(receipt));
  assert.equal(edition(...restore(first.id, 'safe.svg')).artworkDigest, first.artworkDigest);
  fs.copyFileSync(file('moved', 'art.svg'), file('moved', 'previous.svg'));
  refused(first.id, 'altered.svg', /previous.svg differs/);
  receipt.files['previous.svg'] = second.artworkDigest;
  fs.writeFileSync(file('moved', 'edition.json'), JSON.stringify(receipt));
  refused(first.id, 'substitute.svg', /differs from the pinned receipt/);
  delete receipt.files['previous.json'];
  fs.unlinkSync(file('moved', 'previous.json'));
  fs.writeFileSync(file('moved', 'edition.json'), JSON.stringify(receipt));
  refused(first.id, 'history.svg', /no current or previous match/);
});
