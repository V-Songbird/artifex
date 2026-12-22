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
  for (const [version, saved] of [[2, second], [1, first]]) {
    for (const [matchedBy, id] of [['receipt', saved.id], ['artwork', saved.artworkDigest]]) {
      const dest = version + '-' + matchedBy + '.svg';
      const result = edition(...restore(id.toUpperCase(), dest));
      assert.equal(result.version, version);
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
  refused('f'.repeat(64), 'stale.svg', /no version there matches/);
  refused(first.id, 'moved/source/new.svg', /outside the existing edition/);
  refused(first.id, 'wrong.png', /extension/);
  assert.equal(run(...restore(first.id, '2-artwork.svg')).status, 1);
  assert.equal(hash(read('2-artwork.svg')), second.artworkDigest);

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

test('a folder lists the versions it keeps and copies any of them out by number', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-versions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { main } = require('../tools/edition.js');
  const run = async (...args) => { const lines = []; const result = await main(args, dir, (line) => lines.push(line)); return { ...result, text: lines.join('\n') }; };
  const at = (...names) => fs.readFileSync(path.join(dir, ...names));
  const draw = (side) => `module.exports = { name: 'square', size: { w: 12, h: 12 }, outputs: ['raster', 'vector'],
    params: { side: { min: 1, max: 9, value: 4, meaning: 'square width' } }, draw(g, s) { g.fillRect(1, 1, s.params.side, ${side}); } };`;
  fs.writeFileSync(path.join(dir, 'square.cjs'), draw(4));
  await run('square.cjs', '--out', 'v1');
  await run('square.cjs', '--from', 'v1', '--set', 'side=6', '--out', 'v2');
  fs.writeFileSync(path.join(dir, 'square.cjs'), draw(7));
  await run('square.cjs', '--from', 'v2', '--out', 'v3');
  const originals = [1, 2, 3].map((n) => at('v' + n, 'art.svg'));
  for (const old of ['v1', 'v2']) fs.rmSync(path.join(dir, old), { recursive: true });

  await t.test('the check names each version by its number and what it changed', async () => {
    const checked = await run('--check', 'v3');
    assert.deepEqual(checked.versions.map(({ version, edits }) => [version, edits]), [[3, ['the program']], [2, ['side 4 → 6']], [1, undefined]]);
    assert.match(checked.text, /Versions in this folder, newest first:\n  3  [0-9a-f]{12}  the program\n  2  [0-9a-f]{12}  side 4 → 6\n  1  [0-9a-f]{12}  the first\n/);
    assert.match(checked.text, /To copy an earlier version out, run .*--restore .*--version 2 --out "<new file>\.svg"/);
  });
  await t.test('each number returns its own bytes, though the older folders are gone', async () => {
    for (const version of [1, 2, 3]) {
      const result = await run('--restore', 'v3', '--version', String(version), '--out', 'back' + version + '.svg');
      assert.equal(result.version, version);
      assert.equal(result.versions, 3);
      assert.equal(result.matchedBy, 'number');
      assert.ok(at('back' + version + '.svg').equals(originals[version - 1]));
    }
  });
  await t.test('without a number or a hash it is the folder\'s own version', async () => {
    assert.equal((await run('--restore', 'v3', '--out', 'own.svg')).version, 3);
    assert.ok(at('own.svg').equals(originals[2]));
  });
  await t.test('a number the folder lacks, a short hash and a number of another version are refused before a file is written', async () => {
    const { versions } = await run('--check', 'v3');
    for (const [args, why] of [
      [['--version', '4'], /^edition: version 4 is not in that folder, which keeps 1, 2, 3\n/],
      [['--version', '0'], /^edition: --version takes the number of a version, 1 for the first, got 0\n/],
      [['--expect', versions[0].artworkDigest.slice(0, 12)], /^edition: --expect takes the 64 characters of a saved SHA-256\. To choose by number, use --version N\n/],
      [['--version', '1', '--expect', versions[0].artworkDigest], /^edition: no version there matches that SHA-256/],
    ]) await assert.rejects(run('--restore', 'v3', ...args, '--out', 'no.svg'), (e) => why.test(e.message), args.join(' '));
    assert.equal(fs.existsSync(path.join(dir, 'no.svg')), false);
    await assert.rejects(run('square.cjs', '--from', 'v3', '--version', '2', '--out', 'v4'), /--version chooses what --restore DIR copies/);
  });
});
