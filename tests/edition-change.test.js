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
const { svgChange, pngChange, filmChange, filmBoxes, compareFiles, describe } = require('../tools/lib/changes.js');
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
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-change-'));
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
  assert.deepEqual(second.change, { edits: ['the program'], unit: 'marks', before: 9, after: 9, kept: 8, reordered: false });
  assert.match(said.at(-1), /\nChanged: the program\.\nCompared with v1: 8 of its 9 marks stayed exactly the same, 1 removed, 1 added\.\n/);
  assert.match(page('v2'), /Changed: the program\..*Compared with the previous version: 8 of its 9 marks/);
  assert.equal(second.history[0].id, first.id);
  const third = await run('--from', 'v2', '--set', 'drops=10', '--out', 'v3');
  assert.deepEqual(third.change, { edits: ['drops 8 → 10'], unit: 'marks', before: 9, after: 11, kept: 9, reordered: false });
  assert.match(said.at(-1), /Compared with v2: all 9 marks stayed exactly the same, 2 added\./);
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

test('a version saved by another Artifex can be changed, and the reply names both', async (t) => {
  const { run, file } = project(t);
  await run('--out', 'v1');
  const receipt = JSON.parse(fs.readFileSync(file('v1/edition.json'), 'utf8'));
  receipt.recipe.artifex = '0.0.1';
  fs.writeFileSync(file('v1/edition.json'), JSON.stringify(receipt));
  const next = await run('--from', 'v1', '--set', 'drops=9', '--out', 'v2');
  assert.match(next.change.edits[0], /^Artifex 0\.0\.1 → \d/);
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
  assert.deepEqual(svgChange(before, more), { unit: 'marks', before: 2, after: 4, kept: 2, reordered: false });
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

const film = ({ frames = 60, from = frames, tone = 1, width = 64, hz = 30, still = false } = {}) => Buffer.from(muxMp4({
  video: { width, height: 48, timescale: hz * 1000, delta: 1000, avcC: EDGE_AVCC, samples: Array.from({ length: frames }, (_, i) => ({ data: Uint8Array.of(0, 0, 0, 4, 0x41, i & 255, i >= from ? 7 : 0, 9), key: i === 0 })) },
  audio: still ? null : { sampleRate: 48000, channels: 2, asc: aacConfig(48000, 2), bitrate: 128000, priming: 0, samples: Array.from({ length: Math.ceil(frames / hz * 48000 / 1024) }, (_, i) => Uint8Array.of(0x21, i & 255, tone)) },
}));

test('films say how much is byte for byte the same before a browser is asked for the rest', async () => {
  const asked = [];
  // Stands for the page: the named frames from 40 on differ, in one tile.
  const open = async (page, options, work) => work({ send: async (method, { expression } = {}) => {
    if (method !== 'Runtime.evaluate') return {};
    if (!expression.includes('filmBoxes')) return { result: { value: true } };
    const frames = JSON.parse(/\)\(\d+, (\[[^\]]*\])/.exec(expression)[1]);
    asked.push({ frames, bytes: options.file.length });
    return { result: { value: frames.map((f) => (f >= 40 ? [16, 8, 23, 15] : null)) } };
  }, on() {}, off() {} }, { errors: [], version: {} });
  const none = () => assert.fail('no browser is needed');
  assert.equal(describe(await filmChange(film(), film(), none), 'v1'), 'Compared with v1: every frame is identical. The soundtrack is identical.');
  assert.equal(describe(await filmChange(film({ frames: 30 }), film(), none), 'v1'),
    'Compared with v1: the 30 frames they share are identical. It runs 2.00 s instead of 1.00 s. The soundtrack changed or was encoded again.');
  assert.match(describe(await filmChange(film(), film({ width: 32 }), none), 'v1'), /went from 64 x 48 to 32 x 48 pixels, so nothing in it was compared/);
  assert.match(describe(await filmChange(film(), film({ hz: 24 }), none), 'v1'), /from 30 to 24 frames a second, so its frames were not compared\. It runs 2\.50 s instead of 2\.00 s/);
  assert.match(describe(await filmChange(film({ still: true }), film(), none), 'v1'), /every frame is identical\. It gained a soundtrack\./);
  const change = await filmChange(film(), film({ from: 20, tone: 2 }), open);
  assert.equal(change.identical, 20);
  assert.equal(change.compared, 24);
  assert.deepEqual([asked[0].frames[0], asked[0].frames.at(-1), asked[0].bytes], [20, 59, film().length + film({ from: 20, tone: 2 }).length]);
  assert.ok(change.changed.every((f) => f > 40) && change.changed.includes(60));
  assert.equal(describe(change, 'v1'), `Compared with v1: the first 20 frames are identical. Of 24 later frames compared, ${change.changed.length} changed by more than 7 levels of 255, inside x 16 to 23, y 8 to 15. The soundtrack changed or was encoded again.`);
  // A film drawn at 2.5 pixels for each of the piece's own units names the place in those units, rounded outwards.
  assert.deepEqual((await filmChange(film(), film({ from: 20 }), open, 25.6)).box, [6, 3, 9, 6]);
  assert.equal(describe({ ...change, identical: 0, compared: 3, changed: [], box: null, sound: 'none' }, 'v1'), 'Compared with v1: of 3 frames compared, none changed by more than 7 levels of 255.');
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-unknown-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  const broken = await compareFiles('mp4', file('a.mp4', 'not a film'), file('b.mp4', 'nor this'));
  assert.match(describe(broken, 'v1'), /^Compared with v1: UNKNOWN, the two were not measured: film: /);
  const large = await compareFiles('svg', file('a.svg', '<svg/>'), file('b.svg', '<svg/>'), { limit: 11 });
  assert.equal(describe(large, 'v1'), 'Compared with v1: UNKNOWN, the two were not measured: the two files hold 12 bytes, over the limit of 11.');
  assert.equal((await compareFiles('svg', path.join(dir, 'a.svg'), path.join(dir, 'b.svg'), { limit: 12 })).unit, 'marks');
});
