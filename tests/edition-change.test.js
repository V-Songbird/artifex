'use strict';

// What a saved version says about the one before it: which marks, pixels, frames
// and sound stayed, and whether the change someone asked for reached the picture.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { main } = require('../tools/edition.js');
const { svgFacts, framesToSee, svgChange, pngChange, filmChange, filmBoxes, compareFiles, describe } = require('../tools/lib/changes.js');
const { withSeekFrame } = require('../tools/lib/film-frame.js');
const { VectorSurface } = require('../core/surface-vector.js');
const { muxMp4, aacConfig } = require('../core/film.js');
const { png } = require('../tools/lib/native-write.js');
const { EDGE_AVCC } = require('./fake-media.js');

const PIECE = `module.exports = { name: 'rain', size: { w: 60, h: 80 }, outputs: ['raster', 'vector'],
  params: { drops: { value: 8, min: 0, max: 40, meaning: 'rain drops' }, wind: { value: 1, min: 0, max: 9, meaning: 'slant' } },
  draw(g, s) {
    g.fillStyle = '#2b3a55'; g.fillRect(0, 0, 60, 80);
    for (let i = 0; i < s.params.drops; i++) { g.fillStyle = '#c9d6ea'; g.fillRect(i * 1.5, i * 2 + s.params.wind, 1, 3); }
  } };`;

function project(t, source = PIECE) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'art-change-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const said = [];
  const file = (name) => path.join(cwd, name);
  const write = (text) => fs.writeFileSync(file('rain.cjs'), text);
  const run = (...args) => main(['./rain.cjs', ...args], cwd, (text) => said.push(text));
  write(source);
  return { cwd, said, file, write, run, page: (name) => fs.readFileSync(file(name + '/index.html'), 'utf8') };
}

test('an edited program is saved from the version before it in one call, and the reply says what stayed', async (t) => {
  const { said, write, run, page } = project(t);
  const first = await run('--out', 'v1');
  assert.equal(first.change, undefined);
  assert.match(said.at(-1), /For a change, edit the piece or add --set key=value, then run node ".*edition\.js" ".*rain\.cjs" --from ".*v1" --out "<new folder>"/);
  write(PIECE.replace('#2b3a55', '#141c2b'));
  const second = await run('--from', 'v1', '--out', 'v2');
  const everywhere = { shown: 1, places: [[0, 0, 60, 80]], box: [0, 0, 60, 80] };
  assert.deepEqual(second.change, { edits: ['the program'], unit: 'marks', before: 9, after: 9, kept: 8, reordered: false, removed: everywhere, added: everywhere });
  assert.match(said.at(-1), /\nChanged: the program\.\nCompared with v1: 8 of its 9 marks stayed exactly the same, 1 removed, 1 added\. Removed: inside x 0 to 60, y 0 to 80\. Added: inside x 0 to 60, y 0 to 80\.\n/);
  assert.match(page('v2'), /Changed: the program\..*Compared with the previous version: 8 of its 9 marks/);
  assert.equal(second.history[0].id, first.id);
  const third = await run('--from', 'v2', '--set', 'drops=10', '--out', 'v3');
  assert.deepEqual(third.change, { edits: ['drops 8 → 10'], unit: 'marks', before: 9, after: 11, kept: 9, reordered: false, added: { shown: 2, places: [[12, 17, 13, 20], [13, 19, 15, 22]], box: [12, 17, 15, 22] } });
  assert.match(said.at(-1), /Compared with v2: all 9 marks stayed exactly the same, 2 added\. Added: inside x 12 to 13, y 17 to 20; inside x 13 to 15, y 19 to 22\./);
});

test('a value changed in the code is the value drawn, and one someone set by hand stays set', async (t) => {
  const { said, write, run } = project(t);
  await run('--out', 'v1', '--set', 'wind=4');
  write(PIECE.replace('value: 8', 'value: 20').replace("value: 1,", 'value: 2,'));
  const next = await run('--from', 'v1', '--out', 'v2');
  assert.deepEqual(next.recipe.params, { drops: 20, wind: 4 });
  assert.deepEqual(next.change.edits, ['the program', 'drops 8 → 20']);
  assert.equal(next.change.after - next.change.before, 12);
  // The same rule for the seed, and a control the program no longer has is left behind.
  write(PIECE.replace("name: 'rain',", "name: 'rain', seed: 9,").replace(/, wind: \{[^}]*\}/, '').replace('+ s.params.wind', ''));
  const last = await run('--from', 'v2', '--out', 'v3');
  assert.equal(last.recipe.seed, 9);
  assert.deepEqual(last.recipe.params, { drops: 8 });
  assert.deepEqual(last.change.edits, ['the program', 'seed 1 → 9', 'drops 20 → 8', 'wind removed']);
  // A value set by hand that the program no longer takes names the flag that settles it.
  await run('--from', 'v3', '--set', 'drops=30', '--out', 'v4');
  write(PIECE.replace('max: 40', 'max: 12'));
  await assert.rejects(run('--from', 'v4', '--out', 'v5'), /drops must be in \[0, 12\], and the version before set it to 30\. Add --set drops=N/);
  assert.equal(said.length, 4);
});

test('an edit that draws nothing different says the picture did not change', async (t) => {
  const { said, write, run } = project(t);
  await run('--out', 'v1');
  write(PIECE + '\n// a note\n');
  await run('--from', 'v1', '--out', 'v2');
  assert.match(said.at(-1), /Compared with v1: all 9 marks are the same\. The picture did not change\./);
  await run('--from', 'v2', '--set', 'drops=8', '--out', 'v3');
  assert.match(said.at(-1), /Changed: nothing\.\n/);
});

test('a longer or slower timeline is a change like any other, and a still past its start names its frame again', async (t) => {
  const timed = PIECE.replace("outputs:", "time: { duration: 1, hz: 5 }, outputs:");
  const { write, run, page } = project(t, timed);
  await run('--out', 'v1', '--frame', '4');
  write(timed.replace('duration: 1', 'duration: 2'));
  await assert.rejects(run('--from', 'v1', '--out', 'v2'), /the timeline changed, so name the frame to save with --frame, from 1 to 10/);
  const next = await run('--from', 'v1', '--frame', '6', '--out', 'v2');
  assert.deepEqual(next.change.edits, ['the program', 'the timeline', 'frame 4 → 6']);
  assert.match(page('v2'), /<dd>4 of 5<\/dd>.*<dd>6 of 10<\/dd>/);
  const later = await run('--from', 'v2', '--frame', '1', '--out', 'v3');
  assert.deepEqual(later.history.map((row) => row.t), [0.75, 5 / 9]);
});

test('a version saved by another A·R·T can be changed, and the reply names both', async (t) => {
  const { run, file } = project(t);
  await run('--out', 'v1');
  const receipt = JSON.parse(fs.readFileSync(file('v1/edition.json'), 'utf8')), { art, ...recipe } = receipt.recipe;
  // Before 0.8.0 the field was `artifex`.
  for (const [name, out] of [['art', 'v2'], ['artifex', 'v3']]) {
    fs.writeFileSync(file('v1/edition.json'), JSON.stringify({ ...receipt, recipe: { [name]: '0.0.1', ...recipe } }));
    const next = await run('--from', 'v1', '--set', 'drops=9', '--out', out);
    assert.equal(next.change.edits[0], `A·R·T 0.0.1 → ${art}`, name);
  }
});

test('marks are matched by what they paint, whatever number their gradient or clip was given', () => {
  const draw = (steps) => {
    const g = new VectorSurface({ w: 40, h: 40 });
    steps(g);
    return g.toSVG();
  };
  const glow = (g, colour) => { const p = g.createLinearGradient(0, 0, 40, 0); p.addColorStop(0, colour); p.addColorStop(1, '#000'); g.fillStyle = p; g.fillRect(0, 0, 40, 10); };
  const cut = (g, w) => { g.save(); g.beginPath(); g.rect(0, 10, w, 10); g.clip(); g.fillStyle = '#0a0'; g.fillRect(0, 10, 40, 10); g.restore(); };
  const before = draw((g) => { glow(g, '#f00'); cut(g, 20); });
  // One more gradient and clip in front renumber the others: nothing but the two new marks is new.
  const more = draw((g) => { glow(g, '#00f'); cut(g, 5); glow(g, '#f00'); cut(g, 20); });
  assert.deepEqual(svgChange(before, more), { unit: 'marks', before: 2, after: 4, kept: 2, reordered: false, added: { shown: 2, places: [[0, 0, 40, 10], [0, 10, 5, 20]], box: [0, 0, 40, 20] } });
  // The mark inside a clip changes with its clip, and a mark with its gradient, although their own tags read the same.
  const clip = svgChange(before, draw((g) => { glow(g, '#f00'); cut(g, 30); }));
  assert.deepEqual([clip.kept, clip.after], [1, 2]);
  assert.equal(svgChange(before, draw((g) => { glow(g, '#0f0'); cut(g, 20); })).kept, 1);
  const swapped = svgChange(before, draw((g) => { cut(g, 20); glow(g, '#f00'); }));
  assert.deepEqual([swapped.kept, swapped.reordered], [2, true]);
  assert.equal(describe(swapped, 'v1'), 'Compared with v1: all 2 marks are the same. Some are painted in another order.');
  const twice = svgChange(draw((g) => { cut(g, 20); cut(g, 20); }), draw((g) => cut(g, 20)));
  assert.deepEqual([twice.before, twice.after, twice.kept], [2, 1, 1]);
});

test('marks removed and added are placed by the ink they leave on the sheet', () => {
  const draw = (...steps) => { const g = new VectorSurface({ w: 200, h: 100 }); for (const step of [(s) => s.fillRect(0, 0, 5, 5), ...steps]) { g.save(); step(g); g.restore(); } return g.toSVG(); };
  const line = (width, ...pts) => (g) => { g.lineWidth = width; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); };
  for (const [what, step, box] of [
    ['a disc, by its round and not by its radii', (g) => { g.beginPath(); g.arc(100, 50, 19.5, 0, 7); g.fill(); }, [80, 30, 120, 70]],
    ['a line, by its width and no mitre it does not have', line(4, [50, 50], [90, 50]), [48, 48, 92, 52]],
    ['a right corner, by its mitre', line(10, [50, 80], [50, 40], [90, 40]), [42, 32, 98, 88]],
    ['the part a clip lets through', (g) => { g.beginPath(); g.rect(20, 20, 10, 10); g.clip(); g.fillRect(0, 0, 200, 100); }, [20, 20, 30, 30]],
    ['the part on the sheet', (g) => g.fillRect(190, -20, 50, 40), [190, 0, 200, 20]],
    ['a turned square', (g) => { g.translate(100, 50); g.rotate(Math.PI / 4); g.fillRect(-10, -10, 20, 20); }, [85, 35, 115, 65]],
  ]) {
    const place = { shown: 1, places: [box], box }, gone = svgChange(draw(step), draw()), come = svgChange(draw(), draw(step));
    assert.deepEqual([gone.removed, gone.added, come.removed, come.added], [place, undefined, undefined, place], what);
  }
  const square = (x) => (g) => g.fillRect(x, 10, 4, 4), off = (g) => g.fillRect(300, 0, 9, 9);
  assert.equal(describe(svgChange(draw(square(20), off, square(90)), draw(square(90), square(40))), 'v1'),
    'Compared with v1: 2 of its 4 marks stayed exactly the same, 2 removed, 1 added. Removed: inside x 20 to 24, y 10 to 14; 1 out of sight. Added: inside x 40 to 44, y 10 to 14.');
  assert.match(describe(svgChange(draw(off), draw()), 'v1'), /1 removed\. Removed: none shows on the sheet\.$/);
  // Many marks: the sentence names six and gives one box round all of them.
  const many = svgChange(draw(), draw(...Array.from({ length: 8 }, (_, i) => square(10 + 20 * i))));
  assert.deepEqual([many.added.shown, many.added.places.length, many.added.box], [8, 6, [10, 10, 154, 14]]);
  assert.match(describe(many, 'v1'), /; inside x 110 to 114, y 10 to 14; and 2 more, all inside x 10 to 154, y 10 to 14\.$/);
  // Paths this library does not write are placed no closer than the sheet, and never stop the comparison.
  const other = (d) => `<svg viewBox="0 0 9 9"><path d="${d}"/></svg>`;
  assert.deepEqual(svgChange(other('m1,1h3v3z'), other('m2,2h3v3z')).removed.box, [0, 0, 9, 9]);
});

test('a sheet that changed size is said to have changed, though every mark on it stayed', () => {
  const sheet = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="M1 1L9 9"/></svg>`;
  const change = svgChange(sheet(60, 80), sheet(60, 90));
  assert.deepEqual([change.kept, change.resizedFrom, change.size], [1, ['60', '80'], ['60', '90']]);
  assert.equal(describe(change, 'v1'), 'Compared with v1: its one mark is the same. The sheet went from 60 x 80 to 60 x 90.');
  assert.equal(describe(svgChange(sheet(60, 80), sheet(60, 80)), 'v1'), 'Compared with v1: its one mark is the same. The picture did not change.');
});

test('pixels are compared past the noise of a redraw, and the box holds every change', () => {
  const picture = (w, h, set) => {
    const rgba = new Uint8Array(w * h * 4).fill(255);
    for (const [x, y, v] of set) rgba[4 * (y * w + x)] = v;
    return png(w, h, { rgba });
  };
  const before = picture(20, 10, []);
  assert.deepEqual(pngChange(before, picture(20, 10, [[3, 2, 251], [9, 9, 252]])), { unit: 'pixels', size: [20, 10], changed: 0, near: 2, box: null });
  const change = pngChange(before, picture(20, 10, [[3, 2, 250], [11, 7, 0]]));
  assert.deepEqual(change, { unit: 'pixels', size: [20, 10], changed: 2, near: 0, box: [3, 2, 11, 7] });
  // "exactly" is said only when it is so: one pixel that moved by a level or two makes it a tolerance, which the reply names.
  assert.equal(describe(change, 'v1'), 'Compared with v1: 99.0% of the pixels stayed exactly the same, and every change is inside x 3 to 11, y 2 to 7.');
  assert.equal(describe(pngChange(before, picture(20, 10, [[3, 2, 250], [9, 9, 252]])), 'v1'),
    'Compared with v1: 99.5% of the pixels stayed the same to within 4 levels of 255, and every larger change is inside x 3 to 3, y 2 to 2.');
  assert.equal(describe(pngChange(before, picture(20, 10, [[9, 9, 252]])), 'v1'), 'Compared with v1: no pixel changed by more than 4 levels of 255.');
  assert.equal(describe(pngChange(before, picture(20, 10, [])), 'v1'), 'Compared with v1: every pixel is exactly the same.');
  const resized = pngChange(before, picture(10, 20, []));
  assert.equal(describe(resized, 'v1'), 'Compared with v1: the picture went from 20 x 10 to 10 x 20 pixels, so nothing in it was compared.');
});

const film = ({ frames = 60, from = frames, odd = (i) => i >= from, gop = frames, tone = 1, width = 64, hz = 30, still = false } = {}) => Buffer.from(muxMp4({
  video: { width, height: 48, timescale: hz * 1000, delta: 1000, avcC: EDGE_AVCC, samples: Array.from({ length: frames }, (_, i) => ({ data: Uint8Array.of(0, 0, 0, 4, 0x41, i & 255, odd(i) ? 7 : 0, 9), key: i % gop === 0 })) },
  audio: still ? null : { sampleRate: 48000, channels: 2, asc: aacConfig(48000, 2), bitrate: 128000, priming: 0, samples: Array.from({ length: Math.ceil(frames / hz * 48000 / 1024) }, (_, i) => Uint8Array.of(0x21, i & 255, tone)) },
}));

// Stands for the page: `boxOf` gives what differs in each frame it is asked for, noted in `asked`.
const pageWhere = (boxOf, asked = []) => async (page, options, work) => work({ send: async (method, { expression } = {}) => {
  if (method !== 'Runtime.evaluate') return {};
  if (!expression.includes('filmBoxes')) return { result: { value: true } };
  const frames = JSON.parse(/\)\(\d+, (\[[^\]]*\])/.exec(expression)[1]);
  asked.push({ frames, bytes: options.file.length });
  return { result: { value: frames.map(boxOf) } };
}, on() {}, off() {} }, { errors: [], version: {} });

test('films say how much is byte for byte the same before a browser is asked for the rest', async () => {
  const asked = [];
  const open = pageWhere((f) => (f >= 40 ? [16, 8, 23, 15] : null), asked);
  const none = () => assert.fail('no browser is needed');
  assert.equal(describe(await filmChange(film(), film(), none), 'v1'), 'Compared with v1: every frame is identical. The soundtrack is identical.');
  assert.equal(describe(await filmChange(film({ frames: 30 }), film(), none), 'v1'),
    'Compared with v1: the 30 frames they share are identical. It runs 2.00 s instead of 1.00 s. The soundtrack changed or was encoded again.');
  assert.match(describe(await filmChange(film(), film({ width: 32 }), none), 'v1'), /went from 64 x 48 to 32 x 48 pixels, so nothing in it was compared/);
  assert.match(describe(await filmChange(film(), film({ hz: 24 }), none), 'v1'), /from 30 to 24 frames a second, so its frames were not compared\. It runs 2\.50 s instead of 2\.00 s/);
  assert.match(describe(await filmChange(film({ still: true }), film(), none), 'v1'), /every frame is identical\. It gained a soundtrack\./);
  const change = await filmChange(film(), film({ from: 20, tone: 2 }), open);
  assert.equal(change.identical, 20);
  assert.deepEqual([change.compared, change.unseen], [40, 0]);
  assert.deepEqual([asked[0].frames[0], asked[0].frames.at(-1), asked[0].bytes], [20, 59, film().length + film({ from: 20, tone: 2 }).length]);
  assert.deepEqual(change.stretches, [{ from: 41, to: 60, seen: 20, box: [16, 8, 23, 15] }]);
  assert.equal(describe(change, 'v1'), 'Compared with v1: the first 20 frames are identical. Of 40 later frames compared, 20 changed by more than 7 levels of 255: frames 41 to 60 inside x 16 to 23, y 8 to 15. The soundtrack changed or was encoded again.');
  // A film drawn at 2.5 pixels for each of the piece's own units names the place in those units, rounded outwards.
  const scaled = await filmChange(film(), film({ from: 20 }), open, 25.6);
  assert.deepEqual([scaled.box, scaled.stretches[0].box], [[6, 3, 9, 6], [6, 3, 9, 6]]);
  assert.equal(describe({ ...change, identical: 0, same: 0, compared: 3, changed: [], stretches: [], box: null, sound: 'none' }, 'v1'), 'Compared with v1: of 3 frames compared, none changed by more than 7 levels of 255.');
});

// A film of 480 frames with a key frame every 60, as Edge wrote one of 16 s: a
// wanted change in frames 0 to 29 and an accident in frames 210 to 227.
const WANTED = [32, 0, 39, 7], ACCIDENT = [8, 40, 15, 47];
const twoChanges = (f) => (f < 30 ? WANTED : f >= 210 && f < 228 ? ACCIDENT : null);

test('a second change far from the wanted one is named with its own frames and place', async () => {
  const asked = [], calm = { frames: 480, gop: 60, still: true };
  // Edge wrote other bytes only where a change starts or ends.
  const change = await filmChange(film(calm), film({ ...calm, odd: (i) => [0, 1, 30, 210, 228].includes(i) }), pageWhere(twoChanges, asked));
  assert.deepEqual(change.stretches.map(({ from, to, box }) => ({ from, to, box })), [{ from: 1, to: 30, box: WANTED }, { from: 211, to: 228, box: ACCIDENT }]);
  assert.deepEqual([change.identical, change.same, change.compared, change.unseen], [0, 390, 48, 42]);
  // Pictures in doubt end at the next key frame, so no frame is asked for past it.
  assert.ok(asked[0].frames.every((f) => f < 60 || (f >= 210 && f < 240)));
  assert.match(describe(change, 'v1'), /^Compared with v1: 390 of the 480 frames are identical\. Of \d+ other frames compared, \d+ changed by more than 7 levels of 255: frames 1 to 30 \(\d+ looked at\) inside x 32 to 39, y 0 to 7; frames 211 to 228 \(\d+ looked at\) inside x 8 to 15, y 40 to 47\. Another 42 frames that may differ were not looked at, so a change that lasts \d frames or fewer can be missed\.$/);
  // Every frame in doubt is looked at when they fit, so a change in one of them alone is seen, wherever it lies.
  const few = { frames: 48, still: true };
  for (const only of [23, 47]) {
    const one = await filmChange(film(few), film({ ...few, odd: (i) => i === 0 }), pageWhere((f) => (f === only ? WANTED : null)));
    assert.deepEqual([one.compared, one.unseen, one.changed], [48, 0, [only + 1]]);
  }
  // Without a key frame, equal bytes after an unequal frame still draw over another picture.
  const open = await filmChange(film({ still: true }), film({ still: true, odd: (i) => i === 5 }), pageWhere((f) => (f >= 5 ? WANTED : null)));
  assert.deepEqual([open.identical, open.same, open.stretches], [5, 5, [{ from: 6, to: 60, seen: 48, box: WANTED }]]);
});

test('a film whose bytes differ everywhere is compared at a bounded number of frames, and the reply says how short a change can be missed', async () => {
  const noisy = (frames) => ({ frames, gop: 60, still: true }), grain = (i) => i % 60 !== 0;
  const change = await filmChange(film(noisy(480)), film({ ...noisy(480), odd: grain }), pageWhere(twoChanges));
  assert.deepEqual([change.compared, change.unseen, change.gap], [48, 472 - 48, 9]);
  assert.deepEqual(change.stretches.map(({ box }) => box), [WANTED, ACCIDENT]);
  assert.match(describe(change, 'v1'), /Another 424 frames that may differ were not looked at, so a change that lasts 9 frames or fewer can be missed\.$/);
  // Two changes on either side of frames not looked at read as one stretch, which says how few of its frames were.
  const apart = await filmChange(film(noisy(480)), film({ ...noisy(480), odd: grain }), pageWhere((f) => (f === 1 || f === 10 ? WANTED : null)));
  assert.deepEqual(apart.stretches, [{ from: 2, to: 11, seen: 2, box: WANTED }]);
  assert.match(describe(apart, 'v1'), /: frames 2 to 11 \(2 looked at\) inside x 32 to 39, y 0 to 7\. Another/);
  // Wherever a change one frame longer than that lies, a frame of it is looked at.
  const asked = [];
  await filmChange(film(noisy(480)), film({ ...noisy(480), odd: grain }), pageWhere(() => null, asked));
  for (let at = 0; at + 10 <= 480; at++) {
    if (Array.from({ length: 10 }, (_, i) => at + i).some((f) => f % 60 === 0)) continue;
    assert.ok(asked[0].frames.some((f) => f >= at && f < at + 10), 'a change from frame ' + at);
  }
  // More stretches between key frames than frames to look at: whole ones are passed over, and that is said.
  const long = await filmChange(film(noisy(6000)), film({ ...noisy(6000), odd: grain }), pageWhere(() => null));
  assert.deepEqual([long.compared, long.unseen, long.gap], [48, 5900 - 48, 59]);
  assert.match(describe(long, 'v1'), /none changed by more than 7 levels of 255\. Another 5852 frames .* 59 frames or fewer can be missed\.$/);
  // Forty-eight stretches of one frame and one of a thousand: the long one gets its share.
  const runs = [...Array.from({ length: 48 }, (_, i) => [2 * i, 2 * i]), [100, 1099]];
  const seen = framesToSee({ runs, edges: runs.flatMap(([first, last]) => [first, last]) });
  assert.equal(seen.length, 48);
  assert.ok(seen.filter((f) => f >= 100).length > 40);
  // Many stretches: the sentence names six and counts the rest, and the record holds each.
  const blinks = await filmChange(film({ frames: 48, still: true }), film({ frames: 48, still: true, odd: () => true }), pageWhere((f) => (f % 6 < 3 ? WANTED : null)));
  assert.equal(blinks.stretches.length, 8);
  assert.match(describe(blinks, 'v1'), /; frames 31 to 33 inside x 32 to 39, y 0 to 7; and 2 more up to frame 45, all inside x 32 to 39, y 0 to 7\.$/);
});

test('an SVG whose marks cannot show is told from one that shows any', () => {
  const facts = (steps) => { const g = new VectorSurface({ w: 40, h: 30 }); steps(g); return svgFacts(g.toSVG()); };
  const cut = (g, x) => { g.beginPath(); g.rect(x, 0, 10, 10); g.clip(); };
  for (const [what, steps, marks, showing] of [
    ['no mark', () => {}, 0],
    ['right of the sheet', (g) => { g.fillRect(40, 0, 9, 9); g.fillRect(90, 0, 9, 9); }, 2, 0],
    ['over its last column', (g) => g.fillRect(39, 0, 9, 9), 1],
    ['above the sheet', (g) => g.fillRect(0, -9, 9, 9), 1, 0],
    ['one of two on the sheet', (g) => { g.fillRect(90, 0, 9, 9); g.fillRect(1, 1, 2, 2); }, 2],
    ['a line beside the sheet, too thin to reach it', (g) => { g.lineWidth = 1; g.beginPath(); g.moveTo(-6, 0); g.lineTo(-6, 30); g.stroke(); }, 1, 0],
    ['a line beside the sheet, wide enough to reach it', (g) => { g.lineWidth = 14; g.beginPath(); g.moveTo(-6, 0); g.lineTo(-6, 30); g.stroke(); }, 1],
    ['a disc far off', (g) => { g.beginPath(); g.arc(-50, 15, 10, 0, 7); g.fill(); }, 1, 0],
    ['a disc whose ends lie off the sheet and whose body crosses it', (g) => { g.beginPath(); g.arc(-10, 15, 12, Math.PI / 2, -Math.PI / 2, true); g.fill(); }, 1],
    ['cut away by a clip', (g) => { cut(g, 0); g.fillRect(20, 0, 9, 9); }, 1, 0],
    ['kept by its clip', (g) => { cut(g, 20); g.fillRect(20, 0, 9, 9); }, 1],
    ['wholly transparent', (g) => { g.globalAlpha = 0; g.fillRect(1, 1, 9, 9); }, 1, 0],
  ]) assert.deepEqual(facts(steps), { marks, ...(showing === 0 && { showing }) }, what);
  assert.equal(svgFacts(new VectorSurface({ w: 40, h: 30 }, { background: '#fff' }).toSVG()).showing, undefined);
  assert.equal(svgFacts(new VectorSurface({ w: 40, h: 30 }, { background: 'transparent' }).toSVG()).showing, 0);
  // A line another program wrote without its width is one unit wide.
  assert.deepEqual(svgFacts('<svg viewBox="0 0 9 9"><path d="M1 1L8 8" fill="none" stroke="#000"/></svg>'), { marks: 1 });
});

test('a version that shows nothing is saved, and the reply says so', async (t) => {
  const { said, file, run } = project(t, PIECE.replace("g.fillStyle = '#2b3a55'", "g.translate(500, 0); g.fillStyle = '#2b3a55'"));
  const saved = await run('--out', 'v1');
  assert.deepEqual(saved.checks.failed, ['the drawing is empty: none of its 9 marks shows on the sheet']);
  assert.match(said.at(-1), /edition: checks: 9 marks\. Failed: the drawing is empty: none of its 9 marks shows on the sheet\./);
  assert.ok(fs.existsSync(file('v1/art.svg')));
});

test('a soundtrack is identical when its packets, its decoder settings and when it is heard are, whichever tool wrote the film around them', async () => {
  // The sample entry FFmpeg 9.1 writes when it copies this library's AAC: another bitrate, and one more box.
  const copied = ('0000006b 6d703461 00000000 00000001 00000000 00000000 00020010 00000000 bb800000 00000033 65736473 00000000 03808080 22000200 04808080 14401500 '
    + '00000002 ee980002 ee980580 80800211 90068080 80010200 00001462 74727400 00000000 02ee9800 02ee98').replaceAll(' ', '');
  const film = ({ entry, timescale = 30000, priming = 2112, packets = 94, gain } = {}) => {
    const opus = gain !== undefined, head = Buffer.from('4f70757348656164' + '0102' + '3801' + '80bb0000' + '0000' + '00', 'hex');
    if (opus) head.writeInt16LE(gain, 16);
    return Buffer.from(muxMp4({
      video: { width: 64, height: 48, timescale, delta: timescale / 30, avcC: EDGE_AVCC, samples: Array.from({ length: 60 }, (_, i) => ({ data: Uint8Array.of(0, 0, 0, 4, 0x41, i, 0, 9), key: i === 0 })) },
      audio: { ...(opus && { codec: 'opus', head }), entry: entry && Buffer.from(entry, 'hex'), sampleRate: 48000, channels: 2, asc: aacConfig(48000, 2), bitrate: 192000, priming, samples: Array.from({ length: packets }, (_, i) => Uint8Array.of(opus ? 0xfc : 0x21, i, 1)) },
    }));
  };
  // Only the sound has an edit list: its duration, the time it starts at in the track and its rate follow the box's version and count.
  const edited = (bytes, change) => { const out = Buffer.from(bytes); change(out, out.lastIndexOf('elst') + 12); return out; };
  const DURATION = 0, START = 4, RATE = 8, whole = 94 * 1024 * 30000 / 48000;
  const fromStart = film({ priming: 0 }), all = edited(fromStart, (b, at) => b.writeUInt32BE(whole, at + DURATION));
  for (const [what, before, after, sound] of [
    ['the same film', film(), film(), 'identical'],
    ['a copy by another tool, which counts time in other units', film(), film({ entry: copied, timescale: 240000 }), 'identical'],
    ['a copy whose sound starts a millisecond off, as rounding leaves it', film(), film({ priming: 2112 + 48 }), 'identical'],
    ['the same packets heard more than a millisecond early', film(), film({ priming: 2112 + 49 }), 'changed'],
    ['the same packets heard for half as long', film(), edited(film(), (b, at) => b.writeUInt32BE(30000, at + DURATION)), 'changed'],
    ['the same packets played twice as fast', film(), edited(film(), (b, at) => b.writeInt16BE(2, at + RATE)), 'changed'],
    ['silence for as long as the sound', fromStart, edited(fromStart, (b, at) => b.writeInt32BE(-1, at + START)), 'changed'],
    ['no edit list, which plays all of the sound as an edit of its whole length does', all, edited(all, (b, at) => b.write('free', at - 20, 'latin1')), 'identical'],
    ['one packet more', film(), film({ packets: 95 }), 'changed'],
    ['a decoder told of one channel', film(), film({ entry: copied.replace('05808080021190', '05808080021188') }), 'changed'],
    ['the same Opus', film({ gain: 0 }), film({ gain: 0 }), 'identical'],
    ['Opus played louder', film({ gain: 0 }), film({ gain: 256 }), 'changed'],
  ]) {
    for (const [a, b] of [[before, after], [after, before]]) assert.equal((await filmChange(a, b, () => assert.fail('no browser is needed'))).sound, sound, what);
  }
});

test('a decoded frame counts as changed by the averaged colours of a tile, not by a pixel or a grain a codec moved', async () => {
  const W = 24, H = 16;
  // Two films of three frames: the second film moves one pixel far in frame 0, a whole cell by 16 levels in frame 1, and every pixel by 20, up and down in turn, in frame 2.
  const pixels = (which, frame) => {
    const data = new Uint8ClampedArray(W * H * 4).fill(100);
    if (which === 1 && frame === 0) data[4 * (3 * W + 3)] = 255;
    if (which === 1 && frame === 1) for (let y = 8; y < 16; y++) for (let x = 16; x < 24; x++) for (let c = 0; c < 3; c++) data[4 * (y * W + x) + c] = 116;
    if (which === 1 && frame === 2) for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) data[4 * i + c] = 100 + ((i + Math.floor(i / W)) % 2 ? 20 : -20);
    return data;
  };
  let made = 0, shown = null;
  const video = () => {
    const which = made++;
    const v = { videoWidth: W, videoHeight: H, which, time: 0, reads: 0 };
    Object.defineProperties(v, {
      src: { set() { setTimeout(() => v.onloadeddata(), 0); } },
      currentTime: { set(s) { v.time = s; v.reads = 0; setTimeout(() => v.onseeked(), 0); } },
    });
    return v;
  };
  class VideoFrame {
    constructor(v) {
      if (++v.reads < 3) throw Object.assign(new Error('Invalid source state'), { name: 'InvalidStateError' });
      this.of = [v.which, Math.floor(v.time * 10)];
      this.timestamp = this.of[1] * 1e5;
    }
    close() {}
  }
  const canvas = { getContext: () => ({ drawImage(f) { shown = f.of; }, getImageData: () => ({ data: pixels(...shown) }) }) };
  const globals = {
    VideoFrame, Blob, clearTimeout, fetch: async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }),
    setTimeout: (fn, ms) => (ms === 10000 ? null : setTimeout(fn, 0)),
    URL: { createObjectURL: () => 'blob:film' },
    document: { createElement: (tag) => (tag === 'video' ? video() : canvas) },
  };
  const rows = await vm.runInNewContext(`${withSeekFrame(filmBoxes)}(4, [0, 1, 2], 10, 16, 7)`, globals);
  assert.equal(JSON.stringify(rows), JSON.stringify([null, [16, 8, 23, 15], null]));
});

test('a comparison that cannot run is said to be unknown and never stops the save', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-unknown-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  const broken = await compareFiles('mp4', file('a.mp4', 'not a film'), file('b.mp4', 'nor this'));
  assert.match(describe(broken, 'v1'), /^Compared with v1: UNKNOWN, the two were not measured: film: /);
  const large = await compareFiles('svg', file('a.svg', '<svg/>'), file('b.svg', '<svg/>'), { limit: 11 });
  assert.equal(describe(large, 'v1'), 'Compared with v1: UNKNOWN, the two were not measured: the two files hold 12 bytes, over the limit of 11.');
  assert.equal((await compareFiles('svg', path.join(dir, 'a.svg'), path.join(dir, 'b.svg'), { limit: 12 })).unit, 'marks');
});
