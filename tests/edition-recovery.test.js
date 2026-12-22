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
  refused(first.id, 'wrong.png', /--out takes a new folder, its name without an extension, for the whole version, or a \.svg file for its artwork alone, got wrong\.png/);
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

/** Every file under `dir` by its name there, in base64. */
const contents = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
  .map((item) => path.join(item.parentPath, item.name)).sort().map((file) => [path.relative(dir, file), fs.readFileSync(file, 'base64')]));

test('the last folder alone brings any version back whole, and work goes on from it', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'artifex-whole-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { main, inspect } = require('../tools/edition.js');
  const at = (...names) => path.join(dir, ...names);
  const said = [];
  const run = (...args) => main(args, dir, (text) => said.push(text));
  const draw = (helper) => `const { side } = require('./side.cjs'); module.exports = { name: 'square', size: { w: 12, h: 12 }, outputs: ['raster', 'vector'],
    params: { side: { min: 1, max: 9, value: 4, meaning: 'square width' } }, draw(g, s) { g.fillRect(1, 1, s.params.side, side + ${helper}); } };`;
  fs.writeFileSync(at('side.cjs'), 'module.exports = { side: 3 };');
  fs.writeFileSync(at('square.cjs'), draw(0));
  await run('square.cjs', '--out', 'v1');
  await run('square.cjs', '--from', 'v1', '--set', 'side=6', '--out', 'v2');
  fs.writeFileSync(at('square.cjs'), draw(2));
  await run('square.cjs', '--from', 'v2', '--out', 'v3');
  await run('square.cjs', '--from', 'v3', '--set', 'side=8', '--out', 'v4');
  const originals = [1, 2, 3, 4].map((n) => contents(at('v' + n)));
  // Only the last folder is kept, and the working copy of the program is gone.
  for (const lost of ['v1', 'v2', 'v3', 'square.cjs', 'side.cjs']) fs.rmSync(at(lost), { recursive: true });
  assert.deepEqual((await run('--check', 'v4')).versions.map(({ version, whole }) => [version, whole]), [[4, true], [3, true], [2, true], [1, true]]);

  await t.test('each folder returns file by file, its program and studio included, and passes its own check', async () => {
    for (const n of [1, 2, 3, 4]) {
      const back = await run('--restore', 'v4', '--version', String(n), '--out', 'back' + n);
      assert.deepEqual(contents(at('back' + n)), originals[n - 1]);
      assert.equal(back.directory, at('back' + n));
      inspect(at('back' + n));
    }
    assert.match(said.at(-1), /copied version 4 of 4 to .*, its whole folder, as the folder recorded it\. No piece code ran\.[^]*\nTo change it, run node ".*edition\.js" ".*square\.cjs" --from ".*back4" --set key=value --out "<new folder>"/);
  });
  await t.test('the next version is saved from the one brought back, with what stayed the same', async () => {
    const next = await run('back1/source/square.cjs', '--from', 'back1', '--set', 'side=2', '--out', 'other');
    assert.deepEqual(next.change.edits, ['side 4 → 2']);
    assert.equal(next.history.length, 1);
  });
  await t.test('a folder that names a file outside itself, or holds one no version recorded, writes nothing', async () => {
    const receipt = JSON.parse(fs.readFileSync(at('v4', 'edition.json')));
    const hash = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const stray = Buffer.from('nobody recorded this');
    fs.writeFileSync(at('v4', 'archive', 'files', hash(stray)), stray);
    receipt.files['archive/files/' + hash(stray)] = hash(stray);
    fs.writeFileSync(at('v4', 'edition.json'), JSON.stringify(receipt));
    await assert.rejects(run('--restore', 'v4', '--version', '1', '--out', 'stray'), /unexpected edition history/);
    // A first version whose own receipt, rewritten together with every hash above it, names a path outside.
    fs.cpSync(at('back1'), at('evil'), { recursive: true });
    const own = JSON.parse(fs.readFileSync(at('evil', 'edition.json')));
    own.files['../../escaped.txt'] = own.files['art.svg'];
    const bytes = JSON.stringify(own), id = hash(bytes);
    fs.rmSync(at('evil'), { recursive: true });
    fs.cpSync(at('back2'), at('evil'), { recursive: true });
    const outer = JSON.parse(fs.readFileSync(at('evil', 'edition.json')));
    fs.writeFileSync(at('evil', 'previous.json'), bytes);
    outer.files['previous.json'] = outer.history[0].id = id;
    fs.writeFileSync(at('evil', 'edition.json'), JSON.stringify(outer));
    await assert.rejects(run('--restore', 'evil', '--version', '1', '--out', 'deep/taken'), /the receipt names a file outside the edition, \.\.\/\.\.\/escaped\.txt/);
    assert.deepEqual([fs.existsSync(at('escaped.txt')), fs.existsSync(at('stray')), fs.existsSync(at('deep', 'taken'))], [false, false, false]);
  });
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
    assert.match(checked.text, /To bring an earlier version back whole, run .*--restore .*--version 2 --out "<new folder>"\. For its artwork alone, name a new \.svg file/);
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
