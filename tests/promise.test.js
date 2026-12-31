'use strict';

// The promise of docs/knowledge/artifex.md, kept the way someone new keeps it:
// from a folder outside the library, with the commands the README prints. Each
// part plants the fault it prevents. A browser draws the PNG and MP4 files, so
// npm run browser checks those.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { renderVector } = require('../core/render.js');
const { rng } = require('../core/rand.js');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-promise-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', timeout: 60000, windowsHide: true });
  return { at: (...names) => path.join(dir, ...names), run, artifex: (...args) => run(CLI, ...args) };
}

/** A README command as the words after `node`, with the library's folder filled in. */
const words = (line) => {
  const [, ...rest] = line.match(/"[^"]*"|\S+/g).map((word) => word.replaceAll('"', ''));
  return rest.map((word) => word.replace('/path/to/artifex', ROOT));
};

test('the README commands keep the four promises from a folder outside the library', async (t) => {
  const text = read('README.md');
  const section = text.slice(text.indexOf('\n## Write a piece'), text.indexOf('\n## ', text.indexOf('\n## Write a piece') + 4));
  const blocks = [...section.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map(([, kind, body]) => ({ kind, body: body.trim() }));
  assert.deepEqual(blocks.map(({ kind }) => kind), ['javascript', 'shell', 'shell', 'text', 'shell']);
  const [piece, draw, change, reply, after] = blocks.map(({ body }) => body);
  const red = section.match(/\(`(#[0-9a-f]{6})`\)/)[1];
  const { at, run } = folder(t);
  const ok = (line) => { const result = run(...words(line)); assert.equal(result.status, 0, line + '\n' + result.stderr); return result.stdout; };
  fs.writeFileSync(at('first.cjs'), piece);

  await t.test('you ask: the file arrives with its recipe inside', () => {
    for (const line of draw.split('\n')) ok(line);
    assert.match(fs.readFileSync(at('first.svg'), 'utf8'), /<metadata id="artifex-manifest">.*first/);
  });
  await t.test('you correct it: the reply says what changed and what stayed, in the words the README prints', () => {
    assert.ok(piece.includes('#295c7b'));
    fs.writeFileSync(at('first.cjs'), piece.replace('#295c7b', red));
    assert.ok(ok(change).includes(reply), 'the reply no longer reads as the README shows it');
    assert.ok(fs.readFileSync(at('v2', 'art.svg'), 'utf8').includes(red));
  });
  const [restore, replay] = after.split('\n');
  await t.test('you come back: the first version returns byte for byte from the last folder alone, and the next change starts from it', () => {
    fs.renameSync(at('v1'), at('kept-elsewhere'));
    ok(restore);
    const files = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())
      .map((item) => path.join(item.parentPath, item.name)).map((file) => [path.relative(dir, file), fs.readFileSync(file, 'base64')]));
    assert.deepEqual(files(at('blue')), files(at('kept-elsewhere')));
    const next = run(CLI, 'edition', './blue/source/first.cjs', '--from', './blue', '--set', 'width=160', '--out', './v3');
    assert.match(next.stdout, /\nChanged: width 100 → 160\.\nCompared with blue: 1 of its 2 marks stayed exactly the same/);
  });
  await t.test('you doubt it: the file passes its redraw, and a copy with one mark moved does not', () => {
    ok(replay);
    const args = words(replay), copy = at('moved.svg');
    const art = fs.readFileSync(at('v2', 'art.svg'), 'utf8');
    fs.writeFileSync(copy, art.replace('M50 60', 'M51 60'));
    assert.notEqual(fs.readFileSync(copy, 'utf8'), art);
    const result = run(...args.map((word) => (word.endsWith('art.svg') ? './moved.svg' : word)));
    assert.equal(result.status, 1);
    assert.match(result.stdout, /differs/);
  });
});

test('twenty more leaves leave every bird where it was', async (t) => {
  // The same scene twice: each thing asks for its own numbers by name, or all of them share one running list.
  const scene = (leaves, addressed) => ({
    name: 'grove', size: { w: 400, h: 300 }, outputs: ['raster', 'vector'], state: (seed) => ({ seed }),
    draw(g, state) {
      const R = rng(state.seed);
      let running = 7;
      const next = () => (running = (running * 16807) % 2147483647) / 2147483647;
      const dots = (kind, count, y, r) => {
        for (let i = 0; i < count; i++) {
          const [u, v] = addressed ? [R(kind, 'x', i), R(kind, 'y', i)] : [next(), next()];
          g.beginPath(); g.arc(20 + 360 * u, y + 90 * v, r, 0, 6); g.fill();
        }
      };
      g.fillStyle = '#4d6b3c'; dots('leaf', leaves, 180, 3);
      g.fillStyle = '#1c2230'; dots('bird', 12, 20, 5);
    },
  });
  const marks = (leaves, addressed) => {
    const all = renderVector(scene(leaves, addressed), { seed: 3 }).svg.match(/<path[^>]*>/g);
    return { leaves: all.slice(0, leaves), birds: all.slice(leaves) };
  };
  const kept = (addressed) => {
    const before = marks(40, addressed), after = marks(60, addressed);
    return Object.keys(before).map((kind) => before[kind].filter((mark, i) => mark === after[kind][i]).length);
  };
  await t.test('with a number for each name, all 40 leaves and 12 birds stay', () => assert.deepEqual(kept(true), [40, 12]));
  await t.test('with one running list, the leaves stay and all 12 birds jump', () => assert.deepEqual(kept(false), [40, 0]));
});

test('everything the identity page says Artifex makes is made here', async (t) => {
  const page = read('docs/knowledge/artifex.md');
  const table = page.slice(page.indexOf('\n## What it makes'), page.indexOf('\n## What it does not do'));
  const promised = [...table.matchAll(/^\| ([^|]+) \|/gm)].map(([, name]) => name.trim()).filter((name) => name !== 'Work' && !name.startsWith('---'));
  const made = [];
  const { at, artifex } = folder(t);
  const ok = (...args) => { const result = artifex(...args); assert.equal(result.status, 0, result.stderr); return result.stdout; };
  const piece = (name, source) => { fs.writeFileSync(at(name), source); return './' + name; };
  const text = (name) => fs.readFileSync(at(name), 'utf8');
  /** The addresses a page would fetch on its own when it opens. */
  const loads = (html) => [...html.matchAll(/<(?:script|img|iframe|audio|video|source|link)\b[^>]*?\b(?:src|href)=["'](?!data:|blob:|#)([^"']+)|@import\s|url\(\s*["']?https?:/gi)].map(([all]) => all);

  await t.test('Picture', () => {
    made.push('Picture');
    ok('still', piece('sun.cjs', `module.exports = { name: 'sun', size: { w: 90, h: 60 }, outputs: ['raster', 'vector'],
      draw(g) { g.fillStyle = '#d9a441'; g.beginPath(); g.arc(45, 30, 20, 0, Math.PI * 2); g.fill(); } };`), '--out', './sun.svg');
    ok('replay', './sun.svg', '--piece', './sun.cjs');
  });
  await t.test('Pen plotter sheet', () => {
    made.push('Pen plotter sheet');
    ok('still', piece('pens.cjs', `module.exports = { name: 'pens', size: { w: 200, h: 100 }, outputs: ['raster', 'vector'],
      draw(g) { for (const [pen, x] of [['#111111', 10], ['#b3402e', 60], ['#111111', 110]]) {
        g.strokeStyle = pen; g.beginPath(); g.moveTo(x, 10); g.lineTo(x + 30, 80); g.stroke(); } } };`), '--out', './pens.svg', '--plot', '21cm');
    const svg = text('pens.svg');
    assert.match(svg, /width="21cm" height="10\.5cm"/);
    assert.deepEqual([...svg.matchAll(/inkscape:groupmode="layer" inkscape:label="(#\w+)"/g)].map(([, pen]) => pen), ['#111111', '#b3402e']);
    ok('replay', './pens.svg', '--piece', './pens.cjs');
    fs.writeFileSync(at('bent.svg'), svg.replace('L40 80', 'L41 80'));
    assert.equal(artifex('replay', './bent.svg', '--piece', './pens.cjs').status, 1);
  });
  await t.test('Animation', () => {
    made.push('Animation');
    ok('page', piece('roll.cjs', `module.exports = { name: 'roll', size: { w: 90, h: 60 }, time: { duration: 2, hz: 12 }, outputs: ['raster', 'vector'],
      draw(g, s, t) { g.beginPath(); g.arc(10 + 70 * t, 30, 8, 0, Math.PI * 2); g.fill(); } };`), '--player');
    assert.match(text('roll-page.html'), /<canvas/);
    const frame = (t) => renderVector(require('../tools/piece-input.js').loadExternal(at('roll.cjs')).piece, { t }).svg;
    assert.notEqual(frame(0), frame(0.5));
    assert.equal(frame(0.5), frame(0.5));
  });
  await t.test('Film with sound', () => {
    made.push('Film with sound');
    // npm run browser films these, decodes each soundtrack and redraws the frames.
    const examples = Object.entries(require('../examples')).map(([name, { sound, time, reframe }]) => ({ name, sound: Boolean(sound), time: Boolean(time), reframe: Boolean(reframe) }));
    const filmed = require('../tools/check-browser.js').filmsToExport(examples);
    assert.ok(filmed.some((name) => examples.find((example) => example.name === name).sound), 'npm run browser films no example that has sound');
  });
  await t.test('Self-contained page', () => {
    made.push('Self-contained page');
    ok('page', piece('alone.cjs', text('sun.cjs')));
    assert.deepEqual(loads(text('alone-page.html')), []);
    for (const fault of ['<script src="https://cdn.example/a.js">', '<link rel="stylesheet" href="site.css">', '<style>@import "a.css"', 'src: url(https://f.example/a.woff)']) {
      assert.equal(loads(text('alone-page.html') + fault).length, 1, fault);
    }
  });
  await t.test('Interactive piece', () => {
    made.push('Interactive piece');
    const fixture = path.join(ROOT, 'tools', 'fixtures', 'play-piece.cjs');
    ok('page', piece('game.cjs', fs.readFileSync(fixture, 'utf8')));
    assert.deepEqual(loads(text('game-page.html')), []);
    // The same inputs play the same session, which is what lets a page's saved session become a film.
    const { session } = require('../core/play.js');
    const press = [{ kind: 'down', x: 40, y: 40 }];
    const play = (inputs) => JSON.stringify(session(require(fixture), 1, {}).advance(inputs).advance().state);
    assert.equal(play(press), play(press));
    assert.notEqual(play(press), play([]));
  });
  await t.test('3D object', () => {
    made.push('3D object');
    ok('still', piece('cube.cjs', `const { box, camera, outlines } = require('artifex/core/solid.js');
      module.exports = { name: 'cube', size: { w: 200, h: 200 }, outputs: ['raster', 'vector'], draw(g) {
        const cam = camera({ eye: [4, -6, 3], target: [0, 0, 0], lens: 40, frame: [0, 0, 200, 200] });
        for (const { points } of outlines([box([1, 1, 1])], cam)) { g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); } } };`), '--out', './cube.svg');
    assert.ok(text('cube.svg').match(/<path/g).length >= 3, 'an outline and its creases');
    const { box } = require('../core/solid.js');
    const glb = require('../core/gltf.js').toGlb([require('../core/raster3d.js').solidToMesh(box([1, 1, 1]), { color: '#336699' })]);
    assert.equal(Buffer.from(glb.subarray(0, 4)).toString(), 'glTF');
    assert.equal(Buffer.from(glb).readUInt32LE(8), glb.length);
  });
  await t.test('New takes of a recorded sound', () => {
    made.push('New takes of a recorded sound');
    // Two knocks, as a phone or a recorder would save them.
    const knocks = Float64Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin(i * 0.05) * Math.exp(-(i % 24000) / 2000));
    fs.writeFileSync(at('knocks.wav'), require('../tools/lib/native-write.js').wav(48000, [knocks]));
    const { events, outputs } = JSON.parse(ok('sound', './knocks.wav', '--takes', '2', '--json'));
    assert.deepEqual(events.map((s) => Math.round(s * 10) / 10), [0, 0.5]);
    assert.deepEqual(outputs.map((o) => path.basename(o.path)), ['knocks-changed-1.wav', 'knocks-changed-2.wav', 'knocks-imitated-1.wav', 'knocks-imitated-2.wav']);
    for (const o of outputs) {
      const take = require('../tools/lib/native-read.js').wav(fs.readFileSync(o.path)), [heard] = take.samples();
      assert.equal(take.sampleRate, 48000);
      assert.ok(Math.abs(take.seconds - o.seconds) < 0.01, `${o.path} lasts ${take.seconds} s`);
      // Both knocks ring on for 100 ms and die away evenly, with no jump from one sample to the next.
      const steep = heard.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - heard[i - 1])) : m), 0);
      assert.ok(steep < 0.25, `${o.path} jumps by ${steep} between two samples`);
      assert.equal(o.parts.length, 2);
      for (const { at: start } of o.parts) for (let k = 0, before = 0.1; k < 10; k++) {
        const from = Math.round((start + 0.01 * k) * 48000), level = Math.hypot(...heard.slice(from, from + 480)) / Math.sqrt(480);
        assert.ok(level > 0.4 * before, `${o.path} falls from ${before} to ${level} ${10 * k} ms into the knock at ${start} s`);
        before = level;
      }
    }
  });
  await t.test('the page promises these and nothing else', () => assert.deepEqual(promised, made));
});
