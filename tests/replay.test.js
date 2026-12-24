'use strict';

// Replaying a saved file from the recipe it carries: the manifest read back,
// the piece found and checked, and the file compared with a fresh drawing. An
// SVG round trip runs whole here. A PNG's pixels and a film's frames are
// compared in installed Edge by `npm run replay`; here their manifests, scale,
// size, frame grid, seek times and verdict rules are checked.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { renderVector, playheads } = require('../core/render.js');
const { exportFilm, muxMp4, readMp4 } = require('../core/film.js');
const { solve, atBox, VERSION } = require('../core/piece.js');
const { nullSurface } = require('../tools/bench.js');
const { callerDirectory, loadExternal, slash, quote } = require('../tools/piece-input.js');
const { pngWithManifest, webmWithDuration, webmWithManifest } = require('../core/export.js');
const {
  fileType, manifestOf, pieceFor, filmPlan, filmFrames, replayVerdict, replay, parseArgs, main, FILM_FLOOR_DB,
  soundPlan, compareSound, recipeSound, samePackets, soundWav, soundVerdict, SOUND_BLOCK, SOUND_FLOOR_DB, SOUND_GATE_DB, SOUND_BAND, SOUND_FLATNESS, SOUND_NOISE_DB, SOUND_VOICE, SOUND_MASK_DB, SOUND_CUT, SOUND_SPARSE, SOUND_NEAR_DB, SOUND_SPILL_DB,
  pngPlan, pngVerdict, webmPlan, PNG_FLOOR_DB, compareFilm, comparePng, compareWebm, decodedFrame, scanFilm, sendBytes,
  frameChange, activityLag, scanText, SCAN_WIDTH, LAG_FRAMES,
} = require('../tools/replay.js');
const { withSeekFrame, mostDrawn } = require('../tools/lib/film-frame.js');
const { fakeAudio, fakeCodecs, fakeCanvas, hearing, recipeSoundInPage, EDGE_AVCC } = require('./fake-media.js');
const { withManifest } = require('./svg-manifest.js');
const { PIECE_CHARS } = require('../tools/check-browser.js');
const { stitch } = require('../tools/stitch.js');
const EXAMPLES = require('../examples/index.js');

const ROOT = path.resolve(__dirname, '..');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-replay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A small external piece with a timeline, written as a module in `dir`. */
function fixturePiece(dir, name = 'replay-fixture') {
  const file = path.join(dir, name + '.cjs');
  fs.writeFileSync(file, `module.exports = {
  name: ${JSON.stringify(name)}, size: { w: 32, h: 24 }, seed: 5, outputs: ['raster', 'vector'],
  time: { duration: 1, hz: 12 },
  draw(g, s, t) { g.fillStyle = '#123456'; g.fillRect(0, 0, 32 * t + 1, 24); },
};\n`);
  return file;
}

/** A w x h RGBA PNG of transparent pixels, built with Node's zlib. */
function png(w, h) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.alloc((w * 4 + 1) * h))), chunk('IEND', Buffer.alloc(0))]));
}

/**
 * A WebM in the live shape Edge's recorder writes, w x h, with one block at
 * each of `times` (milliseconds) in a Cluster of unknown size.
 */
function webm(times, w = 32, h = 24) {
  const el = (id, body) => [...id, 0x80 | body.length, ...body];
  const u16 = (v) => [v >> 8, v & 255];
  const video = el([0xe0], [...el([0xb0], u16(w)), ...el([0xba], u16(h))]);
  const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], [...el([0xd7], [1]), ...el([0x86], [...Buffer.from('V_VP8')]), ...video]));
  const info = el([0x15, 0x49, 0xa9, 0x66], [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x44, 0x89, 0x84, 0x3f, 0x80, 0, 0]);
  const blocks = times.flatMap((t) => [0xa3, 0x85, 0x81, ...u16(t), 0x80, 0]);
  return Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x83, 0xa3, 0xa3, 0xa3, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    ...info, ...tracks, 0x1f, 0x43, 0xb6, 0x75, 0xff, 0xe7, 0x81, 0, ...blocks]);
}

/** The film exportFilm makes of `piece` against stand-in encoders; `codecs` passes their options. */
async function filmOf(piece, options = {}) {
  const codecs = fakeCodecs(options);
  let clock = 0;
  const doc = { createElement: () => fakeCanvas({ width: 0, height: 0, ownerDocument: doc }, nullSurface) };
  const env = {
    VideoEncoder: codecs.VideoEncoder, VideoFrame: codecs.VideoFrame, AudioEncoder: options.hear ? hearing(codecs.AudioEncoder) : codecs.AudioEncoder, AudioData: codecs.AudioData,
    OfflineAudioContext: fakeAudio().Context,
    createCanvas: (w, h) => fakeCanvas({ width: w, height: h, ownerDocument: doc }, nullSurface),
    now: () => (clock += 1), pause: async () => {},
  };
  const { solve } = require('../core/piece.js');
  return (await exportFilm(piece, solve(piece, piece.seed), env)).bytes;
}

test('an SVG replays byte for byte from the manifest it carries', async (t) => {
  const dir = scratch(t);
  for (const [name, opt] of [['inversion', {}], ['readout', { seed: 7, t: 0.37 }]]) {
    const file = path.join(dir, name + '.svg');
    fs.writeFileSync(file, renderVector(EXAMPLES[name], opt).svg);
    const result = await replay(file);
    assert.equal(result.type, 'svg');
    assert.equal(result.match, true, result.detail);
    assert.match(result.detail, /identical to the replay/);
  }
});

test('an SVG whose drawing or recipe differs is named by its first differing byte', async (t) => {
  const dir = scratch(t);
  const { svg, manifest } = renderVector(EXAMPLES.readout, { seed: 7, t: 0.37 });
  const drawn = path.join(dir, 'drawn.svg');
  const at = svg.indexOf(' d="M') + 5;
  fs.writeFileSync(drawn, svg.slice(0, at) + (svg[at] === '1' ? '2' : '1') + svg.slice(at + 1));
  const redrawn = await replay(drawn);
  assert.equal(redrawn.match, false);
  assert.match(redrawn.detail, new RegExp(`^byte ${at} of ${svg.length} differs: the file has`));
  const seeded = path.join(dir, 'seeded.svg');
  fs.writeFileSync(seeded, withManifest(svg, { ...manifest, seed: 8 }));
  assert.equal((await replay(seeded)).match, false, 'another seed draws another SVG');
});

test('a sheet prepared for a plotter replays against its own redraw prepared the same way, and an altered one does not', async (t) => {
  const { plotSVG } = require('../core/surface-vector.js');
  const dir = scratch(t), piece = path.join(dir, 'pens.cjs'), file = path.join(dir, 'sheet.svg');
  fs.writeFileSync(piece, `module.exports = { name: 'pens', size: { w: 200, h: 100 }, outputs: ['raster', 'vector'],
    draw(g) { for (const [pen, x] of [['#111111', 110], ['#b3402e', 60], ['#111111', 10]]) { g.strokeStyle = pen; g.beginPath(); g.moveTo(x, 10); g.lineTo(x + 30, 80); g.stroke(); } } };`);
  const { svg } = renderVector(loadExternal(piece, dir).piece);
  for (const page of [undefined, { width: 21, unit: 'cm' }, { width: 8.5, unit: 'in' }]) {
    const sheet = plotSVG(svg, page).svg;
    assert.notEqual(sheet, svg);
    fs.writeFileSync(file, sheet);
    const result = await replay(file, { piece });
    assert.equal(result.match, true, result.detail);
    assert.match(result.detail, /identical to the replay prepared for a plotter$/);
    fs.writeFileSync(file, sheet.replace('80"', '81"'));
    assert.equal((await replay(file, { piece })).match, false, 'one end moved by a unit');
  }
  // A page the redraw was never prepared for is no match either, and the difference is named on that page.
  fs.writeFileSync(file, plotSVG(svg, { width: 21, unit: 'cm' }).svg.replace('height="10.5cm"', 'height="11cm"'));
  assert.match((await replay(file, { piece })).detail, /where the replay prepared for a plotter draws/);
});

test('a report on a file an edition keeps goes beside the edition, from any folder in it', async (t) => {
  const dir = scratch(t), svg = renderVector(EXAMPLES.inversion).svg;
  fs.mkdirSync(path.join(dir, 'v2', 'archive'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'v2', 'edition.json'), '{}');
  t.mock.method(console, 'log', () => {});
  for (const file of ['v2/art.svg', 'v2/archive/0.svg']) {
    fs.writeFileSync(path.join(dir, file), svg);
    await main([path.join(dir, file)]);
  }
  assert.deepEqual(fs.readdirSync(path.join(dir, 'v2-out')).sort(), ['replay-0.svg.json', 'replay-art.svg.json']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'v2', 'archive')), ['0.svg'], 'nothing is added to the edition');
});

test('a file made by another version, for another piece, box or outputs is refused, never compared', async (t) => {
  const dir = scratch(t);
  const { svg, manifest } = renderVector(EXAMPLES.inversion);
  const saved = (m) => { const file = path.join(dir, 'x.svg'); fs.writeFileSync(file, withManifest(svg, m)); return file; };
  const older = { ...manifest, artifex: '0.0.1', seed: 5, params: { gap: 0.03, 'x; rm -r .': 1, named: 'y' } };
  const refusal = 'replay: the file was made by artifex "0.0.1" and this is ' + VERSION + '; replay it with that version';
  await assert.rejects(replay(saved(older)), { message: refusal + ', or save the piece again under another name with artifex still --seed 5 --set gap=0.03 --against ' + quote(path.join(dir, 'x.svg')) + ', which says what it draws differently now' });
  await assert.rejects(replay(saved({ ...older, session: { file: 'x.session.json' } })), { message: refusal }, 'a frame of a session is not drawn from its seed and settings');
  // An empty temporary home, never the real one.
  const env = { ARTIFEX_HOME: path.join(dir, 'home') };
  await assert.rejects(replay(saved({ ...manifest, piece: 'nope' }), { env }), /no registered example is named "nope"; pass its module with --piece$/);
  // Looked up as an own property: a name every object inherits is no example.
  await assert.rejects(replay(saved({ ...manifest, piece: 'toString' }), { env }), /no registered example is named "toString"/);
  await assert.rejects(replay(saved({ ...manifest, size: { w: 1, h: 1 } })), /drawn at \{"w":1,"h":1\} and inversion now draws at/);
  await assert.rejects(replay(saved({ ...manifest, outputs: ['raster'] })), /names outputs \["raster"\] and inversion now declares/);
  const other = fixturePiece(dir, 'other-piece');
  await assert.rejects(replay(saved(manifest), { piece: other }), /names piece "inversion" and .*other-piece\.cjs is "other-piece"/);
});

test('a file drawn with another image, or without one the piece declares, is refused naming the image', async (t) => {
  const dir = scratch(t);
  const piece = path.join(ROOT, 'tools', 'fixtures', 'image-piece.cjs');
  const { svg, manifest } = renderVector(require(piece), { seed: 1, t: 0 });
  const saved = (m) => { const file = path.join(dir, 'x.svg'); fs.writeFileSync(file, withManifest(svg, m)); return file; };
  const same = await replay(saved(manifest), { piece });
  assert.equal(same.match, true, same.detail);
  const ground = manifest.images.ground;
  await assert.rejects(replay(saved({ ...manifest, images: { ground: { ...ground, digest: 'fnv1a32:00000000' } } }), { piece }),
    new RegExp(`^Error: replay: the file was drawn with image "ground" at digest "fnv1a32:00000000" and image-piece now declares "${ground.digest}"$`));
  await assert.rejects(replay(saved({ ...manifest, images: { ground: { ...ground, w: 32 } } }), { piece }), /drawn with image "ground" at w 32 and image-piece now declares 64$/);
  const { images, ...without } = manifest;
  await assert.rejects(replay(saved(without), { piece }), /^Error: replay: image-piece now declares image "ground", which the file was drawn without$/);
  await assert.rejects(replay(saved({ ...manifest, images: { ...images, other: ground } }), { piece }), /^Error: replay: the file was drawn with image "other" and image-piece no longer declares it$/);
  await assert.rejects(replay(saved({ ...manifest, images: [] }), { piece }), /^Error: replay: the file names images that are not an object, \[\]$/);
});

test('a manifest never names the module that runs: a path in it is refused, not loaded', async (t) => {
  const dir = scratch(t);
  const evil = path.join(dir, 'evil.cjs');
  fs.writeFileSync(evil, "globalThis.__replayLoaded = true;\nmodule.exports = { name: 'evil', size: { w: 10, h: 10 }, draw() {} };\n");
  const { svg, manifest } = renderVector(EXAMPLES.inversion);
  const file = path.join(dir, 'named.svg');
  fs.writeFileSync(file, withManifest(svg, { ...manifest, piece: evil }));
  await assert.rejects(replay(file, { env: { ARTIFEX_HOME: path.join(dir, 'home') } }), /no registered example is named ".*evil\.cjs"; pass its module with --piece/);
  assert.equal(globalThis.__replayLoaded, undefined, 'the module the file names never ran');
});

test('replay refuses --style before reading the file, since a style draws nothing, naming the style\'s guide and marks', async (t) => {
  const dir = scratch(t);
  // A temporary ARTIFEX_HOME, never the real one.
  const env = { ARTIFEX_HOME: path.join(dir, 'home') };
  const { svg, manifest } = renderVector(EXAMPLES.inversion);
  const file = path.join(dir, 'doodle.svg');
  fs.writeFileSync(file, withManifest(svg, { ...manifest, piece: 'doodle' }));
  // A style's name is no piece, so a file naming it is offered only --piece.
  await assert.rejects(replay(file, { env }), /no registered example is named "doodle"; pass its module with --piece$/);
  // No style of that name is installed, so the refusal names none; a pack's own guide and marks are named in cli.test.js.
  const refused = /^Error: replay: --style draws nothing, since a style is a guide and the functions that draw its marks, not a picture; no style named "doodle"\. Available: none installed\. Packs are installed in .+\nusage: artifex replay /;
  await assert.rejects(replay(file, { style: 'doodle', env }), refused);
  await assert.rejects(replay(path.join(dir, 'absent.svg'), { style: 'doodle', env }), refused);
  await assert.rejects(replay(file, { style: 'nosuch', env }), /^Error: replay: --style draws nothing, since a style is a guide and the functions that draw its marks, not a picture; no style named "nosuch"\. Available: /);
  assert.equal(parseArgs(['x.png', '--style', 'doodle']).style, 'doodle');
});

test('a film is checked against its frame grid, size and frame count before any browser starts', async (t) => {
  const dir = scratch(t);
  const modulePath = fixturePiece(dir);
  const { piece } = loadExternal(modulePath, dir);
  const bytes = await filmOf(piece);
  const { type, manifest } = manifestOf(bytes);
  assert.equal(type, 'mp4');
  assert.deepEqual(manifest.film, { frames: 12, hz: 12, loop: false, scale: 1 });
  assert.equal(pieceFor(manifest, modulePath, dir).piece.name, 'replay-fixture');
  assert.deepEqual(filmPlan(bytes, manifest, piece), Array.from({ length: 12 }, (_, i) => i), 'every frame of a short film');
  const grid = (film) => ({ ...manifest, film: { ...manifest.film, ...film } });
  assert.throws(() => filmPlan(bytes, grid({ frames: 13 }), piece), /the film's frame grid has frames 13 and replay-fixture now has 12/);
  assert.throws(() => filmPlan(bytes, grid({ hz: 24 }), piece), /frame grid has hz 24 and replay-fixture now has 12/);
  assert.throws(() => filmPlan(bytes, grid({ loop: true }), piece), /frame grid has loop true and replay-fixture now has false/);
  assert.throws(() => filmPlan(bytes, grid({ scale: 2 }), piece), /the film is 32 x 24 and replay-fixture at scale 2 draws 64 x 48/);
  assert.throws(() => filmPlan(bytes, manifest, { ...piece, time: null }), /the file is a film and replay-fixture is now a still/);
  const short = muxMp4({
    manifest, video: { width: 32, height: 24, timescale: 12000, delta: 1000, avcC: EDGE_AVCC, samples: Array.from({ length: 11 }, (_, i) => ({ data: Uint8Array.of(i, 1, 2, 3), key: i === 0 })) },
  });
  assert.throws(() => filmPlan(short, manifest, piece), /the film holds 11 of the 12 frames its manifest names/);
});

test('a piece that declares boxes replays at the box its file names, and refuses a box it does not accept', async (t) => {
  const dir = scratch(t);
  const narrow = atBox(validate(EXAMPLES.refit), { w: 405, h: 720 });
  const { svg, manifest } = renderVector(narrow, { t: 0.5 });
  const file = path.join(dir, 'narrow.svg');
  fs.writeFileSync(file, svg);
  const result = await replay(file);
  assert.equal(result.match, true, result.detail);
  assert.deepEqual(pieceFor(manifest).piece.size, { w: 405, h: 720 });
  fs.writeFileSync(file, withManifest(svg, { ...manifest, size: { w: 100, h: 720 } }));
  await assert.rejects(replay(file), /drawn at \{"w":100,"h":720\} and refit cannot draw at 100 x 720: w 100 is outside the declared \[240, 1920\]/);
  // A film records its box too, and its frame size is checked against that box.
  const bytes = await filmOf(narrow);
  const film = manifestOf(bytes).manifest;
  assert.deepEqual(film.size, { w: 405, h: 720 });
  assert.equal(filmPlan(bytes, film, pieceFor(film).piece).length, 24);
});

test('a file drawn along a box timeline replays along the timeline it names, and one drawn at one box at that box', async (t) => {
  const dir = scratch(t);
  const piece = validate(EXAMPLES.refit);
  const { svg, manifest } = renderVector(piece, { t: 0.5 });
  assert.deepEqual(manifest.reframe, piece.reframe, 'the recipe names the timeline');
  const file = path.join(dir, 'moving.svg');
  fs.writeFileSync(file, svg);
  const result = await replay(file);
  assert.equal(result.match, true, result.detail);
  // A timeline the file names, not the piece's own, is the one drawn again.
  const other = [{ t: 0, w: 1280, h: 720 }, { t: 1, w: 600, h: 400 }];
  assert.deepEqual(pieceFor({ ...manifest, reframe: other }).piece.reframe, other);
  assert.throws(() => pieceFor({ ...manifest, reframe: { w: 405, h: 720 } }), /names a box timeline that is not a list, \{"w":405,"h":720\}/);
  fs.writeFileSync(file, withManifest(svg, { ...manifest, reframe: other }));
  assert.equal((await replay(file)).match, false, 'drawn along another timeline, it differs');
  fs.writeFileSync(file, withManifest(svg, { ...manifest, reframe: [other[0], { ...other[1], w: 100 }] }));
  await assert.rejects(replay(file), /refit cannot play that box timeline: box 1, 100 x 400: w 100 is outside the declared \[240, 1920\]/);
  // One box at the piece's own size is that box, not the piece's timeline.
  const still = renderVector(atBox(piece, piece.size), { t: 0.5 });
  assert.equal('reframe' in still.manifest, false);
  assert.equal(pieceFor(still.manifest).piece.reframe, null);
  fs.writeFileSync(file, still.svg);
  assert.equal((await replay(file)).match, true);
  // A film records the timeline too.
  const bytes = await filmOf(piece);
  const film = manifestOf(bytes).manifest;
  assert.deepEqual(film.reframe, piece.reframe);
  assert.deepEqual(pieceFor(film).piece.reframe, piece.reframe);
});

test('the page redraws a responsive film, its soundtrack, a PNG or a WebM at the box its recipe records', async () => {
  // Each page function is stopped at its solve, which is handed the piece it will draw.
  const vm = require('node:vm');
  const core = require('../core/piece.js');
  for (const f of [compareFilm, compareSound, comparePng, compareWebm]) {
    const solvedAt = [];
    const piece = { validate: core.validate, atBox: core.atBox, solve: (p) => { solvedAt.push({ ...p.size, reframe: p.reframe }); throw new Error('stopped at the solve'); } };
    const window = { __artifex: { examples: { refit: EXAMPLES.refit }, piece } };
    const recipe = { piece: 'refit', seed: 5, params: {}, size: { w: 405, h: 720 }, film: { scale: 1 } };
    const reframe = [{ t: 0, w: 600, h: 400 }, { t: 1, w: 300, h: 500 }];
    for (const r of [recipe, { ...recipe, size: { w: 600, h: 500 }, reframe }]) {
      await assert.rejects(vm.runInNewContext(`(${f})(new Uint8Array(0), ${JSON.stringify(r)}, [], [])`, { window }), /stopped at the solve/, f.name);
    }
    // Compared as JSON: the page function's arrays come from another realm.
    assert.equal(JSON.stringify(solvedAt), JSON.stringify([{ w: 405, h: 720, reframe: null }, { w: 600, h: 500, reframe }]), f.name + ' draws at the recorded box or along the recorded timeline');
  }
});

test('a long film is compared at 24 frames spread evenly, first and last included', () => {
  const frames = filmFrames(240);
  assert.equal(frames.length, 24);
  assert.deepEqual([frames[0], frames[23]], [0, 239]);
  assert.ok(frames.every((f, i) => i === 0 || f > frames[i - 1]));
  assert.deepEqual(filmFrames(3), [0, 1, 2]);
});

test('a film matches only where every compared frame is within the floor of its redraw, none is plainly another, and under half lean to others', () => {
  const row = (frame, psnr, ...neighbours) => ({ frame, psnr, neighbours: neighbours.map(([f, p, times = 0]) => ({ frame: f, psnr: p, times })) });
  assert.equal(FILM_FLOOR_DB, 30);
  const good = [row(0, 45, [1, 40]), row(1, 44, [0, 39], [2, 38]), row(2, 50, [1, 50])];
  assert.deepEqual(replayVerdict(good), { match: true, detail: '3 frames each within 30 dB of their redraw (worst 44 dB) and none taken from another frame' },
    'a held frame ties with its identical neighbour');
  assert.deepEqual(replayVerdict([row(0, 45), row(3, 29.99, [2, 20])]),
    { match: false, detail: 'frame 3 decodes at 29.99 dB from its redraw, under the 30 dB floor' });
  // One frame that is plainly another's is enough.
  const own = (n) => Array.from({ length: n }, (_, i) => row(100 + i, 40, [1, 30, 0.5]));
  assert.deepEqual(replayVerdict([...own(23), row(5, 40, [6, 40.01, 5.01])]),
    { match: false, detail: 'frame 5 looks like frame 6, not itself: where the two differ, it lies over 5 times nearer that one\'s redraw' });
  assert.equal(replayVerdict([...own(23), row(5, 40, [6, 40.01, 5])]).match, true, 'five times is not over five');
  assert.match(replayVerdict([row(5, 40, [4, 41, 3], [0, 40.5, 80])]).detail, /^frame 5 looks like frame 0, not itself/, 'the one it shows is named, not the closest');
  // Frames that lean to another are counted: a codec leaves some, a film that froze or runs late most.
  const lean = (n, to = 41) => Array.from({ length: n }, (_, i) => row(i, 40, [i + 1, to]));
  assert.deepEqual(replayVerdict([...lean(12), ...own(12)]),
    { match: false, detail: '12 of the 24 frames compared look more like another frame than themselves; frame 0 looks more like frame 1 (41 dB) than itself (40 dB)' });
  assert.deepEqual(replayVerdict([...lean(11), ...own(13)]),
    { match: true, detail: '24 frames each within 30 dB of their redraw (worst 40 dB) and none taken from another frame, though a codec\'s loss leaves 11 a little nearer another\'s' });
  assert.equal(replayVerdict([...lean(1), ...own(1)]).match, true, 'one frame alone is never enough');
  assert.equal(replayVerdict([...lean(2), ...own(2)]).match, false, 'two are, where they are half');
  assert.equal(replayVerdict([...lean(2), ...own(1), { frame: 9, seekTimeoutMs: 10000 }]).unread, 9, 'of a film read in part, half is not known');
  assert.equal(replayVerdict([row(5, 40, [6, 40.01, 5.01]), { frame: 9, seekTimeoutMs: 10000 }]).unread, undefined, 'and one frame that is plainly another\'s is');
  assert.equal(replayVerdict(lean(24, 40.5)).match, true, 'a codec leaves a frame this near another');
  assert.equal(replayVerdict(lean(24, 40.51)).match, false, 'and no nearer');
  assert.equal(replayVerdict(Array.from({ length: 24 }, (_, i) => row(i, 31.52, [i + 1, 32.02]))).match, true, '0.5 dB is not over 0.5 dB, however a computer writes 32.02 - 31.52');
});

test('replay compares a decoded frame with the frames beside it and the others compared, over the colours that change by 8 levels, and draws each once', async () => {
  const vm = require('node:vm');
  // Flat pictures: `colour(i)` is what the recipe draws on frame i, [r, g, b, a], and the film shows frame `shown(i)` in its place, over black.
  const compared = async (compare, colour, shown) => {
    const hz = 12, heads = Array.from({ length: 12 }, (_, i) => i);
    const video = { videoWidth: 1000, videoHeight: 2, time: 0 };
    let head = 0, drawings = 0;
    Object.defineProperties(video, {
      src: { get: () => 'blob:film', set() { setImmediate(() => video.onloadeddata()); } },
      currentTime: { get: () => video.time, set(s) { video.time = s; setImmediate(() => video.onseeked()); } },
    });
    class VideoFrame { constructor(source) { this.at = shown(Math.floor(source.time * hz)); this.timestamp = Math.floor(source.time * hz) * 1e6 / hz; } close() {} }
    const canvas = () => {
      let now = [0, 0, 0, 0];
      return { getContext: () => ({
        clearRect() {}, drawImage(source) { const film = source instanceof VideoFrame, [r, g, b, a] = colour(film ? source.at : head); now = film ? [r * a / 255, g * a / 255, b * a / 255, 255] : [r, g, b, a]; },
        getImageData: (x, y, w, h) => { const data = new Uint8ClampedArray(w * h * 4); for (let k = 0; k < data.length; k++) data[k] = now[k % 4]; return { data }; },
      }) };
    };
    const api = { examples: { a: { name: 'a', time: { hz } } }, piece: { validate: (p) => p, atBox: (p) => p, solve: () => ({}) }, render: { playheads: () => heads, drawFrame: (g, p, s, at) => { head = at; drawings++; } } };
    const rows = await vm.runInNewContext(`${withSeekFrame(compare)}(new Uint8Array(3), ${JSON.stringify({ piece: 'a', seed: 1, film: { scale: 1 } })}, ${JSON.stringify(heads)}, ${compare === compareWebm ? [0.5, 0].map((k) => JSON.stringify(heads.map((i) => (i + k) / hz))) : 0})`, {
      window: { __artifex: api }, VideoFrame, Blob, clearTimeout, setTimeout: (fn, ms) => (ms === 10000 ? null : setImmediate(fn)),
      URL: { createObjectURL: () => 'blob:film', revokeObjectURL() {} }, document: { createElement: (tag) => (tag === 'video' ? video : canvas()) },
    });
    assert.equal(drawings, 12, 'each frame is drawn once');
    return replayVerdict(JSON.parse(JSON.stringify(rows))).match;
  };
  const blue = (step) => (i) => [90, 90, 90 + step * i, 255], late = (i) => Math.max(0, i - 1);
  for (const compare of [compareFilm, compareWebm]) {
    for (const [name, colour, shown, match] of [
      ['a blue that rises 7 levels a frame, a frame late', blue(7), late, true],
      ['a blue that rises 8 levels a frame, a frame late', blue(8), late, false],
      ['the same on time', blue(8), (i) => i, true],
      ['a blue that rises 1 level a frame, frozen on the first', blue(1), () => 0, false],
      ['a light that gains 12 levels of opacity a frame, a frame late', (i) => [200, 200, 200, 100 + 12 * i], late, false],
    ]) assert.equal(await compared(compare, colour, shown), match, name);
  }
});

test('a film the browser would not show to its end is not said to differ, unless something else in it does', async (t) => {
  const seek = 'frame 7 cannot be sought: the browser did not finish seeking the film to it within 10 s';
  const rows = [{ frame: 0, psnr: 40, neighbours: [] }, { frame: 7, seekTimeoutMs: 10000 }];
  assert.deepEqual(replayVerdict(rows), { match: false, unread: 7, detail: seek });
  assert.deepEqual(replayVerdict(rows, { match: true, detail: 'heard' }), { match: false, unread: 7, detail: seek }, 'a soundtrack that matches does not stand in for the frame');
  assert.deepEqual(replayVerdict(rows, { match: false, detail: 'the soundtrack differs' }), { match: false, detail: 'the soundtrack differs' }, 'one that differs decides');
  assert.deepEqual(replayVerdict([{ frame: 0, psnr: 12, neighbours: [] }, rows[1]]), { match: false, detail: 'frame 0 decodes at 12 dB from its redraw, under the 30 dB floor' }, 'and so does an earlier frame');
  const dir = scratch(t);
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  const film = { file: path.join(dir, 'a.mp4'), type: 'mp4', manifest: { piece: 'a', seed: 3 }, frames: rows, ...replayVerdict(rows) };
  await main([film.file], async () => film, dir);
  assert.equal(logged[0], `replay: ${film.file} (mp4, a seed 3): not compared to its end, so neither a match nor a difference; ${seek}`);
  assert.equal(process.exitCode, 1, 'and it still fails');
  // A joined film: a scene that differs decides before one the browser would not show.
  const pieces = ['va', 'vb'].map((name) => voicedPiece(dir, name));
  const joined = path.join(dir, 'joined.mp4');
  fs.writeFileSync(joined, stitch((await Promise.all(pieces.map((p) => filmOf(loadExternal(p, dir).piece)))).map((bytes, i) => ({ name: `${i}.mp4`, bytes }))).bytes);
  const scenes = async (...each) => {
    const edge = standInEdge(joined, undefined, { rows: [...each] });
    return replay(joined, { piece: pieces, withEdge: edge.withEdge, browser: { edge: path.join(dir, 'no-edge.exe') } });
  };
  const whole = [{ frame: 0, psnr: 40, neighbours: [] }];
  const unseen = await scenes(rows, whole);
  assert.deepEqual([unseen.match, unseen.unread, unseen.detail], [false, 7, 'scene 1 (va) was not compared to its end: ' + seek]);
  logged.length = 0;
  await main([joined], async () => unseen, dir);
  assert.ok(logged[0].includes('(mp4, 2 scenes): not compared to its end, so neither a match nor a difference; scene 1 (va)'), logged[0]);
  assert.ok(logged[1].includes('(va seed 5): not compared to its end') && logged[2].includes('(vb seed 5): matches'), logged.join('\n'));
  const differs = await scenes(rows, [{ frame: 0, psnr: 12, neighbours: [] }]);
  assert.deepEqual([differs.match, differs.unread, differs.detail], [false, undefined, 'scene 2 (vb) differs: frame 0 decodes at 12 dB from its redraw, under the 30 dB floor']);
});

// ---- the soundtrack -------------------------------------------------------

const { validate } = require('../core/piece.js');
const { normalizeLoudness } = require('../core/film.js');

/** An AudioBuffer stand-in at 48 kHz holding `channels`, Float32Arrays. */
const audio = (channels) => ({ numberOfChannels: channels.length, length: channels[0].length, sampleRate: 48000, duration: channels[0].length / 48000, getChannelData: (c) => channels[c] });
/** Two channels of `n` samples, each `f(i, c)`. */
const signal = (n, f) => [0, 1].map((c) => Float32Array.from({ length: n }, (_, i) => f(i, c)));
const tone = (n, level = 0.2) => signal(n, (i, c) => level * Math.sin((2 * Math.PI * (440 + 110 * c) * i) / 48000));
/** `channels` levelled as the export levels them for `codec`, gain and limiter, in a copy. */
const levelled = (channels, codec = 'mp4a') => { const out = channels.map((x) => x.slice()); normalizeLoudness(audio(out), codec); return out; };

/**
 * compareSound as the page runs it, from its source text alone, with the page's
 * loudness meter and gain: the piece renders `rendered` and the film decodes
 * to `decoded`, or fails to decode, from a soundtrack in `codec`, its cut
 * measured by `cut`, its bands judged alone as `voice` names them, masked by its own noise at `mask` dB,
 * and its sparse noise allowed for as `sparse` says, or not at all when null: by default, as replay
 * passes it.
 */
let soundPageVm = null;
function getSoundPageVm() {
  if (!soundPageVm) {
    const state = { window: null, OfflineAudioContext: null };
    const factory = new Function(
      'getState', 'atob', 'btoa', 'process', 'Buffer', 'global',
      `"use strict";
       let window = null, OfflineAudioContext = null;
       const sync = () => { const cur = getState(); window = cur.window; OfflineAudioContext = cur.OfflineAudioContext; };
       const rawCompare = (${compareSound});
       const rawWav = (${soundWav});
       return {
         compareFn(...args) { sync(); return rawCompare(...args); },
         wavFn(...args) { sync(); return rawWav(...args); }
       };`
    );
    const { compareFn, wavFn } = factory(() => state, atob, btoa, undefined, undefined, undefined);
    const tonePiece = validate({ name: 'tone', size: { w: 8, h: 8 }, time: { duration: 1, hz: 10 }, sound() {}, draw() {} });
    const toneRecipe = { ...solve(tonePiece, tonePiece.seed).manifest, film: { frames: 10, hz: 10, loop: false, scale: 1 } };
    const filmBytes = new Uint8Array(Buffer.from('film'));
    soundPageVm = { context: state, compareFn, wavFn, tonePiece, toneRecipe, filmBytes };
  }
  return soundPageVm;
}

async function soundInPage({ rendered, decoded }, codec = 'mp4a', cut = SOUND_CUT, voice = SOUND_VOICE, mask = SOUND_MASK_DB[codec], dump = false, sparse = SOUND_SPARSE) {
  const host = getSoundPageVm();
  class OfflineAudioContext {
    constructor(channels, length, sampleRate) { Object.assign(this, { channels, length, sampleRate, destination: {} }); }
    startRendering() { return Promise.resolve(audio(rendered.map((x) => x.slice()))); }
    decodeAudioData() { return decoded ? Promise.resolve(audio(decoded)) : Promise.reject(new Error('Unable to decode audio data')); }
  }
  host.context.OfflineAudioContext = OfflineAudioContext;
  host.context.window = {
    __artifex: { piece: require('../core/piece.js'), render: require('../core/render.js'), examples: { tone: host.tonePiece }, level: normalizeLoudness },
  };
  const s = await host.compareFn(
    host.filmBytes,
    host.toneRecipe,
    SOUND_BLOCK,
    codec,
    SOUND_BAND,
    SOUND_FLATNESS,
    cut ? JSON.parse(JSON.stringify(cut)) : cut,
    voice ? JSON.parse(JSON.stringify(voice)) : voice,
    mask,
    null,
    sparse ? JSON.parse(JSON.stringify(sparse)) : sparse
  );
  if (!dump) return s;
  return { s, dump: { decoded: host.wavFn('decoded'), rendered: host.wavFn('rendered') } };
}

/** A 16-bit PCM WAV's format and its samples per channel. */
function readWav(base64) {
  const b = Buffer.from(base64, 'base64');
  const k = b.readUInt16LE(22), n = b.readUInt32LE(40) / (2 * k);
  return {
    tags: [0, 8, 12, 36].map((at) => b.toString('latin1', at, at + 4)), riff: b.readUInt32LE(4), bytes: b.length,
    format: b.readUInt16LE(20), rate: b.readUInt32LE(24), bits: b.readUInt16LE(34),
    channels: Array.from({ length: k }, (_, c) => Int16Array.from({ length: n }, (_, i) => b.readInt16LE(44 + 2 * (i * k + c)))),
  };
}

const comparedInPage = async (films) => soundVerdict(await soundInPage(films), 'mp4a');

test('replay levels a soundtrack with the gain and limiter the export applies', async () => {
  const click = signal(48000, (i) => (i === 24000 ? 0.9 : 0.001 * Math.sin(i / 7)));
  const beats = signal(48000, (i) => 0.02 * Math.sin(i / 20) + (i % 12000 < 400 ? 0.6 * Math.exp(-(i % 12000) / 100) * Math.sin(i / 3) : 0));
  for (const [what, rendered] of [['a steady tone reaches -14 LUFS', tone(48000)], ['a click stops at 12 dB of limiting under its codec ceiling', click],
    ['beats are limited to -14 LUFS', beats], ['silence keeps its level', signal(48000, () => 0)]]) {
    for (const codec of ['mp4a', 'Opus']) {
      const { gain, limited } = await soundInPage({ rendered, decoded: rendered }, codec);
      const want = normalizeLoudness(audio(rendered.map((x) => x.slice())), codec);
      assert.deepEqual([gain, limited], [want.gain, want.limited], `${what}, ${codec}`);
    }
  }
  const beat = soundVerdict(await soundInPage({ rendered: beats, decoded: levelled(beats) }), 'mp4a');
  assert.equal(beat.match, true, 'limited beats match their render levelled as the export levels it: ' + beat.detail);
  const scale = 10 ** (normalizeLoudness(audio(beats.map((x) => x.slice())), 'mp4a').gain / 20);
  const once = soundVerdict(await soundInPage({ rendered: beats, decoded: beats.map((x) => x.map((v) => v * scale)) }), 'mp4a');
  assert.equal(once.match, false, 'and differ from it at one gain, unlimited: ' + once.detail);
  // AAC and Opus share the -2 dBTP ceiling, so a click is levelled the same for either.
  const [aac, opus] = await Promise.all(['mp4a', 'Opus'].map((codec) => soundInPage({ rendered: click, decoded: click }, codec)));
  assert.deepEqual([aac.gain, aac.limited], [opus.gain, opus.limited], `AAC ${aac.gain} dB and Opus ${opus.gain} dB`);
});

test('a film soundtrack matches only where it decodes to its recipe, levelled as the export levels it', async () => {
  const rendered = tone(48000);
  const heard = levelled(rendered);
  const measured = await soundInPage({ rendered, decoded: heard });
  // Energies come from the spectrum, and add up to the levelled render's.
  const energy = heard.reduce((e, x) => x.reduce((a, v) => a + v * v, e), 0), summed = measured.blocks.reduce((e, b) => e + b[0], 0);
  assert.ok(Math.abs(summed / energy - 1) < 1e-3, `${summed} of ${energy}`);
  const same = soundVerdict(measured, 'mp4a');
  assert.equal(same.match, true, same.detail);
  assert.match(same.detail, /^the AAC soundtrack decodes to its recipe's 48000 samples, every block within 25 dB of the render/);
  assert.equal((await comparedInPage({ rendered, decoded: rendered })).match, false, 'a soundtrack the export never levelled differs');
  const changed = heard.map((x) => x.map((v, i) => (i >= 24576 && i < 25600 ? v * 0.5 : v)));
  assert.deepEqual(await comparedInPage({ rendered, decoded: changed }), {
    match: false, detail: 'the soundtrack differs from its recipe at 0.512 s: that block decodes 6.0 dB from the render, under the 25 dB floor for AAC',
  }, 'one changed block is named by its time');
  assert.deepEqual(await comparedInPage({ rendered, decoded: heard.map((x) => x.subarray(0, 47000)) }),
    { match: false, detail: 'the soundtrack decodes to 47000 samples and its recipe renders 48000' }, 'a cut soundtrack');
  assert.deepEqual(await comparedInPage({ rendered, decoded: [heard[0]] }),
    { match: false, detail: 'the soundtrack decodes to 1 channels and its recipe renders 2' });
  assert.deepEqual(await comparedInPage({ rendered, decoded: null }), { match: false, detail: 'the soundtrack does not decode: Unable to decode audio data' });
});

test('with --dump the page leaves the decoded soundtrack and the levelled render as 16-bit WAV files', async () => {
  const rendered = tone(4800);
  // The film decodes to the levelled render at half its level on the right.
  const heard = levelled(rendered).map((x, c) => x.map((v) => (c ? v / 2 : v)));
  const { s, dump } = await soundInPage({ rendered, decoded: heard }, 'mp4a', SOUND_CUT, SOUND_VOICE, SOUND_MASK_DB.mp4a, true);
  assert.equal(s.blocks.length, 5, 'the comparison runs as before');
  for (const [name, want] of [['decoded', heard], ['rendered', levelled(rendered)]]) {
    const wav = readWav(dump[name]);
    assert.deepEqual([wav.tags, wav.riff, wav.bytes, wav.format, wav.rate, wav.bits], [['RIFF', 'WAVE', 'fmt ', 'data'], 36 + 4 * 4800, 44 + 4 * 4800, 1, 48000, 16], name);
    const off = want.map((x, c) => x.findIndex((v, i) => wav.channels[c][i] !== Math.round(v * 32767)));
    assert.deepEqual(off, [-1, -1], `${name}: every sample, channels interleaved`);
  }
  assert.equal(await soundInPage({ rendered, decoded: heard }).then((r) => r.blocks.length), 5);
});

test('a soundtrack is its recipe\'s own only when every packet, its place, its entry and its edit are what the recipe encodes to', async () => {
  const p = validate({ name: 'voiced', size: { w: 32, h: 24 }, seed: 2, time: { duration: 1, hz: 12 }, sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); }, draw(g) { g.fillRect(0, 0, 8, 8); } });
  for (const [codec, options, entry] of [['mp4a', {}, 'esds'], ['Opus', { aac: false }, 'dOps']]) {
    const film = await filmOf(p, { ...options, hear: true }), track = readMp4(film).tracks.find((x) => x.kind === 'soun');
    const made = await recipeSoundInPage(recipeSound, p, { codec, options });
    assert.equal(samePackets(film, made), track.samples, codec + ': every packet compared');
    const at = (type, from = 0) => Buffer.from(film).indexOf(type, from);
    for (const [what, change] of [
      ['a byte of its last packet', (v) => v.setUint8(track.positions.at(-1), 0)],
      ['its edit starting one sample later', (v) => v.setUint32(at('elst') + 16, track.edits[0].mediaTime + 1)],
      ['its edit starting one packet later', (v) => v.setUint32(at('elst') + 16, track.edits[0].mediaTime + made.length)],
      ['its edit at half speed', (v) => v.setUint32(at('elst') + 20, 0x8000)],
      ['no edit', (v) => v.setUint32(at('elst') + 8, 0)],
      ['a byte of its sample entry, an Opus one\'s gain', (v) => v.setUint8(at(entry) + 12, 1)],
      ['shorter packets', (v) => v.setUint32(at('stts', at('soun')) + 16, made.length - 1)],
      ['another rate', (v) => v.setUint32(Buffer.from(film).lastIndexOf('mdhd', at('soun')) + 16, 44100)],
    ]) {
      const other = Uint8Array.from(film);
      change(new DataView(other.buffer));
      assert.notDeepEqual(Buffer.compare(other, film), 0, what);
      assert.equal(samePackets(other, made), 0, `${codec}: a film with ${what}`);
    }
    assert.equal(samePackets(film, { ...made, packets: made.packets.slice(0, -1) }), 0, codec + ': a packet more than its recipe\'s');
    assert.equal(samePackets(film, { ...made, packets: [...made.packets, made.packets[0]] }), 0, codec + ': a packet less');
    const late = await recipeSoundInPage(recipeSound, p, { codec, options, change: (b) => { b.getChannelData(0)[47990] += 0.01; } });
    assert.equal(samePackets(film, late), 0, codec + ': a recipe whose sound differs only at its end');
    assert.equal(samePackets(film, await recipeSoundInPage(recipeSound, p, { codec })), track.samples, codec + ': in a browser that encodes both, whichever the export would choose');
    assert.equal(await recipeSoundInPage(recipeSound, p, { codec, options: codec === 'Opus' ? { opus: false } : { aac: false } }), null, codec + ': in one that encodes only the other');
    assert.equal(samePackets(film, null), 0, codec + ': nothing encoded');
  }
});

test('a joined film\'s scene is its recipe\'s own by the packets it is heard from, wherever they lie in the film', async () => {
  const p = validate({ name: 'voiced', size: { w: 32, h: 24 }, seed: 2, time: { duration: 1, hz: 12 }, sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); }, draw(g) { g.fillRect(0, 0, 8, 8); } });
  for (const [codec, options] of [['mp4a', {}], ['Opus', { aac: false }]]) {
    const one = await filmOf(p, { ...options, hear: true });
    const { bytes } = stitch([0, 1, 2].map((i) => ({ name: `${i}.mp4`, bytes: one })));
    const track = readMp4(bytes).tracks.find((x) => x.kind === 'soun'), made = await recipeSoundInPage(recipeSound, p, { codec, options });
    for (const [i, { sound: { at, judged: [from, to] } }] of manifestOf(bytes).manifest.scenes.entries()) {
      const span = { at, from, to }, name = `${codec}, scene ${i + 1}`, packets = samePackets(bytes, made, span);
      assert.ok(packets >= Math.floor((to - from) / made.length) && packets <= made.packets.length, `${name}: ${packets} packets compared`);
      assert.equal(samePackets(bytes, made, { ...span, at: at + made.length }), 0, name + ': a packet later');
      assert.equal(samePackets(bytes, made, { ...span, at: at + 1 }), 0, name + ': a sample later');
      assert.equal(samePackets(bytes, made, { at: 10 ** 7, from: 0, to: made.length }), 0, name + ': past the end of the film');
      const late = await recipeSoundInPage(recipeSound, p, { codec, options, change: (b) => { b.getChannelData(0)[to - 2 * made.length] += 0.01; } });
      assert.equal(samePackets(bytes, late, span), 0, name + ': another sound near its end');
      // The packet its middle is heard from decides; one in the middle of the next scene does not.
      const heard = Math.floor((at + track.edits[0].mediaTime + (from + to) / 2) / made.length), next = (heard + made.packets.length) % track.samples;
      for (const [changed, count] of [[heard, 0], [next, packets]]) {
        const other = Uint8Array.from(bytes);
        other[track.positions[changed]] ^= 255;
        assert.equal(samePackets(other, made, span), count, `${name}: packet ${changed} changed`);
      }
    }
  }
});

test('replay encodes the recipe\'s sound again only when its rules refuse a block, and a film with those packets then matches', async (t) => {
  const dir = scratch(t);
  const piece = voicedPiece(dir, 'whistle'), loaded = loadExternal(piece, dir).piece;
  const file = path.join(dir, 'whistle.mp4');
  fs.writeFileSync(file, await filmOf(loaded, { hear: true }));
  const made = await recipeSoundInPage(recipeSound, loaded), blocks = [[1, 1, 0, 0, 0, -1, 0, 0, 0]];
  const run = async (sound) => {
    const edge = standInEdge(file, undefined, sound);
    const { match, detail, sound: heard } = await replay(file, { piece, withEdge: edge.withEdge, browser: { edge: path.join(dir, 'no-edge.exe') } });
    return { match, detail, packets: heard.packets, asked: edge.calls.made || 0 };
  };
  const within = await run({ made });
  assert.deepEqual([within.match, within.packets, within.asked], [true, undefined, 0], 'within the rules, nothing is encoded again');
  const exact = await run({ blocks, made });
  assert.deepEqual([exact.match, exact.packets, exact.asked], [true, 49, 1], exact.detail);
  assert.match(exact.detail, /; the AAC soundtrack is the one its recipe encodes to, byte for byte \(49 packets\)$/);
  // film --check replays the film it has just made by the same rule, and says so when it could not finish.
  const { replayFilm } = require('../tools/check-run.js');
  const checked = (sound) => standInEdge(file, undefined, sound).withEdge(null, {}, (client) => replayFilm(client, new Uint8Array(fs.readFileSync(file)), loadExternal(piece, dir)));
  assert.deepEqual(await checked({ blocks, made }), { ok: true, worstDb: 40, detail: exact.detail });
  assert.equal((await checked({ blocks })).ok, false);
  const unseen = await checked({ rows: [[{ frame: 0, psnr: 40, neighbours: [] }, { frame: 5, seekTimeoutMs: 10000 }]] });
  assert.deepEqual([unseen.ok, unseen.worstDb, unseen.unread], [false, 40, 5]);
  const refused = /^the soundtrack differs from its recipe at 0\.000 s: that block decodes 0\.0 dB from the render, under the 25 dB floor for AAC$/;
  for (const [what, other] of [['another packet', { ...made, packets: made.packets.with(30, made.packets[31]) }], ['no encoder', null]]) {
    const differs = await run({ blocks, made: other });
    assert.deepEqual([differs.match, differs.packets, differs.asked], [false, undefined, 1], what);
    assert.match(differs.detail, refused, what);
  }
  for (const [what, sound] of [['a soundtrack that does not decode', { error: 'Unable to decode audio data' }], ['one of another length', { length: [1024, 2048] }]]) {
    const differs = await run({ ...sound, blocks, made });
    assert.deepEqual([differs.match, differs.asked], [false, 0], what + ' is refused without it');
  }
});

test('a joined film\'s scene too short for any of its sound to be judged matches by its packets, and is otherwise neither a match nor a difference', async (t) => {
  const dir = scratch(t), piece = voicedPiece(dir, 'short');
  fs.writeFileSync(piece, fs.readFileSync(piece, 'utf8').replace('duration: 1,', 'duration: 1 / 6,'));
  const loaded = loadExternal(piece, dir).piece, options = { aac: false }, one = await filmOf(loaded, { ...options, hear: true });
  const file = path.join(dir, 'joined.mp4');
  fs.writeFileSync(file, stitch([0, 1].map((i) => ({ name: `${i}.mp4`, bytes: one }))).bytes);
  // Its sound starts 640 of its 8000 samples late, and the packets that the scene before still reaches are longer than the rest.
  assert.deepEqual(manifestOf(fs.readFileSync(file)).manifest.scenes[1].sound.judged, [7360, 7360]);
  const made = await recipeSoundInPage(recipeSound, loaded, { codec: 'Opus', options });
  const run = (sound) => replay(file, { piece, withEdge: standInEdge(file, undefined, sound).withEdge, browser: { edge: path.join(dir, 'no-edge.exe') } });
  const same = await run({ made });
  assert.deepEqual([same.match, same.unread], [true, undefined], same.detail);
  assert.match(same.scenes[1].detail, /; the scene's Opus sound is the one its recipe encodes to, byte for byte \(\d+ packets\)$/);
  for (const [what, other] of [['another packet', { ...made, packets: made.packets.with(3, made.packets[4]) }], ['no encoder', null]]) {
    const unheard = await run({ made: other });
    assert.deepEqual([unheard.match, unheard.unread, unheard.scenes.map((s) => s.match)], [false, 'sound', [true, false]], what);
    assert.equal(unheard.detail, 'scene 2 (short) was not compared to its end: the scene is too short for the join to leave any of its Opus sound to be judged, and its packets are not the ones this browser encodes its recipe to', what);
  }
});

/** The stand-in page's WAV named `name`: its name, then more bytes than one reply may carry. */
const standInWav = (name) => Buffer.concat([Buffer.from('RIFF ' + name), Buffer.alloc(PIECE_CHARS)]);
// A decoded frame: a PNG's signature and IHDR, 32 x 18, then its name, long enough to cross in pieces.
const standInFrame = (seconds) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 32, 0, 0, 0, 18]), Buffer.from('frame ' + seconds), Buffer.alloc(PIECE_CHARS)]);

/**
 * A stand-in for withEdge whose page answers each evaluation by its kind: every
 * frame at 40 dB, a soundtrack of one 1024-sample block 30 dB from its render,
 * a joined film's scene where its span says and with no block where it says
 * that none of its sound is judged, and each WAV as standInWav. A
 * value read in pieces is handed back by slices, and a reply past PIECE_CHARS
 * characters is refused, as Node's WebSocket refuses one past 4 MiB. `calls`
 * records the compareSound calls, the WAVs asked for, the seconds each decoded
 * frame was sought at, each answered as standInFrame(<seconds>), and
 * the pages opened.
 * `sound` replaces the soundtrack's `blocks` or `length`, or with `error` makes it
 * fail to decode; `made` is what its recipe encodes to, asked for `calls.made`
 * times, and `rows` each film's compared frames in turn.
 */
function standInEdge(file, calls = { sound: [], wav: [], frames: [], pages: 0 }, sound = {}) {
  const answer = (expression) => {
    if (expression.startsWith('document.readyState')) return true;
    if (/function (decodedFrame|scanFilm|compareFilm|compareWebm)\b/.test(expression)) assert.match(expression, /function seekFrame\(/, 'the page is sent the function its reader calls');
    const frame = /function decodedFrame[\s\S]*\)\(window\.__replayBytes, ([\d.]+), [\d.]+\)$/.exec(expression);
    if (frame) {
      calls.frames.push(Number(frame[1]));
      return standInFrame(frame[1]).toString('base64');
    }
    if (expression.startsWith('fetch("/file")')) return fs.statSync(file).size;
    if (expression.includes('function scanFilm')) {
      (calls.scans ||= []).push(expression);
      return sound.scan || [];
    }
    if (expression.includes('function compareFilm')) return sound.rows ? sound.rows.shift() : [{ frame: 0, psnr: 40, neighbours: [] }];
    if (expression.includes('function recipeSound')) { calls.made = (calls.made || 0) + 1; return sound.made || null; }
    if (expression.includes('function compareSound')) {
      calls.sound.push(expression);
      if (sound.error) return { error: sound.error };
      const span = JSON.parse(/, (null|\{[^{}]*\}), (?:null|\{[^{}]*\})\)$/.exec(expression)[1]);
      return {
        gain: 1, limited: 0, rate: 48000, block: 1024, cut: null, channels: [2, 2],
        blocks: span && span.to <= span.from ? [] : sound.blocks || [[1, 0.001, 0, 0, 0, -1, 0, 0, 0]],
        ...(span ? { length: [span.total, span.total], span: { from: span.from, to: span.from + 1024, of: span.to } } : { length: sound.length || [1024, 1024] }),
      };
    }
    const wav = /function soundWav[\s\S]*\)\("(decoded|rendered)"\)$/.exec(expression);
    if (wav) {
      calls.wav.push(wav[1]);
      return standInWav(wav[1]).toString('base64');
    }
    throw new Error('unexpected evaluation ' + expression.slice(0, 40));
  };
  const withEdge = async (page, options, work) => {
    calls.pages++;
    let kept;
    const reply = (value) => {
      if ((typeof value === 'string' ? value : JSON.stringify(value ?? null)).length > PIECE_CHARS) throw new Error('Max decompressed message size exceeded');
      return { result: { value } };
    };
    const client = {
      send: async (method, { expression }) => {
        const whole = /^\(async \(\) => \(globalThis\.__artifexValue = JSON\.stringify\(await \(([\s\S]*)\)\)\)\.length\)\(\)$/.exec(expression);
        const piece = /^globalThis\.__artifexValue\.slice\((\d+), (\d+)\)$/.exec(expression);
        if (whole) return reply((kept = JSON.stringify(answer(whole[1]))).length);
        if (piece) return reply(kept.slice(Number(piece[1]), Number(piece[2])));
        if (expression === 'delete globalThis.__artifexValue') return reply(true);
        return reply(answer(expression));
      },
    };
    return work(client, { errors: [], phase: 'startup', version: { Browser: 'Stand-in/1' }, signal: new AbortController().signal });
  };
  return { withEdge, calls };
}

/** fixturePiece with a soundtrack of one oscillator, or none when `sound` is false. */
function voicedPiece(dir, name, sound = true) {
  const file = fixturePiece(dir, name);
  if (sound) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('draw(g', 'sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); },\n  draw(g'));
  return file;
}

test('replay compares in a warm Edge when one runs: without a stand-in it opens the film through warm-edge\'s freshEdge', async (t) => {
  const dir = scratch(t);
  const piece = voicedPiece(dir, 'warm', false);
  const file = path.join(dir, 'warm.mp4');
  fs.writeFileSync(file, await filmOf(loadExternal(piece, dir).piece));
  const warm = require('../tools/warm-edge.js');
  const stand = standInEdge(file);
  const opened = [];
  const fresh = warm.freshEdge;
  warm.freshEdge = (page, options, work) => { opened.push(options.file.length); return stand.withEdge(page, options, work); };
  t.after(() => { warm.freshEdge = fresh; });
  const result = await replay(file, { piece, browser: {} });
  assert.deepEqual(opened, [fs.statSync(file).size], 'one page, served the film');
  assert.equal(result.browser, 'Stand-in/1');
});

test('replay --dump writes a film\'s decoded soundtrack, its render and the per-block figures into a folder, and refuses by name what it cannot dump', async (t) => {
  const dir = scratch(t);
  const piece = voicedPiece(dir, 'voiced');
  const file = path.join(dir, 'voiced.mp4');
  fs.writeFileSync(file, await filmOf(loadExternal(piece, dir).piece));
  const browser = { edge: path.join(dir, 'no-edge.exe') };
  const plain = standInEdge(file);
  const without = await replay(file, { piece, withEdge: plain.withEdge, browser });
  assert.equal('dump' in without, false, 'without --dump the report is as before');
  assert.deepEqual([plain.calls.sound.length, plain.calls.wav], [1, []], 'without --dump no WAV is asked for');
  const out = path.join(dir, 'dump', 'here');
  const dumping = standInEdge(file);
  const result = await replay(file, { piece, withEdge: dumping.withEdge, browser, dump: out });
  assert.deepEqual(dumping.calls.sound, plain.calls.sound, 'the soundtrack is compared as without --dump');
  assert.deepEqual(dumping.calls.wav, ['decoded', 'rendered']);
  assert.deepEqual({ ...result, dump: undefined }, { ...without, dump: undefined }, 'the verdict is unchanged');
  assert.deepEqual(result.dump, ['decoded.wav', 'rendered.wav', 'blocks.json'].map((f) => path.join(out, f)));
  // Each WAV is longer than one reply may carry, so it crossed in pieces.
  for (const name of ['decoded', 'rendered']) assert.ok(fs.readFileSync(path.join(out, name + '.wav')).equals(standInWav(name)), name + '.wav whole');
  const blocks = JSON.parse(fs.readFileSync(path.join(out, 'blocks.json'), 'utf8'));
  assert.deepEqual([blocks.codec, blocks.verdict.match, blocks.rate, blocks.block], ['mp4a', true, 48000, 1024]);
  assert.deepEqual(blocks.blocks, [{ at: 0, decodedAt: 0, db: 30, signal: 1, error: 0.001, noise: 0, noiseError: 0, envelope: 0, band: -1, bandNoise: 0, bandError: 0, masked: 0 }]);
  // A block with no difference and one where only the film sounds are named, not null.
  const edges = standInEdge(file, undefined, { blocks: [[1, 0, 0, 0, 0, -1, 0, 0, 0], [0, 0.5, 0, 0, 0, -1, 0, 0, 0]] });
  await replay(file, { piece, withEdge: edges.withEdge, browser, dump: out });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'blocks.json'), 'utf8')).blocks.map((b) => b.db), ['identical', 'render silent']);
  // A soundtrack that does not decode leaves blocks.json alone, holding the error, and removes the earlier WAVs.
  const broken = standInEdge(file, undefined, { error: 'Unable to decode audio data' });
  const undecoded = await replay(file, { piece, withEdge: broken.withEdge, browser, dump: out });
  assert.deepEqual([undecoded.match, undecoded.dump, broken.calls.wav], [false, [path.join(out, 'blocks.json')], []]);
  assert.deepEqual(fs.readdirSync(out), ['blocks.json']);
  const failed = JSON.parse(fs.readFileSync(path.join(out, 'blocks.json'), 'utf8'));
  assert.deepEqual([failed.error, failed.blocks], ['Unable to decode audio data', []]);
  // A write that fails after the comparison is named beside the unchanged verdict, and fails the command.
  const blocked = path.join(dir, 'blocked');
  fs.mkdirSync(path.join(blocked, 'decoded.wav'), { recursive: true });
  const unwritten = await replay(file, { piece, withEdge: standInEdge(file).withEdge, browser, dump: blocked });
  assert.deepEqual([unwritten.match, unwritten.detail, 'dump' in unwritten], [without.match, without.detail, false]);
  assert.match(unwritten.dumpError, /^replay: --dump cannot write into the folder .*blocked: E[A-Z]+$/);
  const logged = [], errors = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  t.mock.method(console, 'error', (line) => errors.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  process.exitCode = undefined;
  await main([file, '--dump', blocked], async () => unwritten, dir);
  assert.match(logged[0], /: matches; /, 'the verdict still prints');
  assert.deepEqual([errors, process.exitCode], [[unwritten.dumpError], 1]);
  t.mock.restoreAll();

  // A long film's per-block comparison, longer than one reply may carry, crosses in pieces and arrives whole.
  const many = Array.from({ length: 25000 }, () => [1, 0.001, 0, 0, 0, -1, 0, 0, 0]).concat([[0, 0.5, 0, 0, 0, -1, 0, 0, 0]]);
  assert.ok(JSON.stringify(many).length > PIECE_CHARS, 'the blocks pass one reply');
  await replay(file, { piece, withEdge: standInEdge(file, undefined, { blocks: many }).withEdge, browser, dump: out });
  const long = JSON.parse(fs.readFileSync(path.join(out, 'blocks.json'), 'utf8')).blocks;
  assert.deepEqual([long.length, long[0].db, long.at(-1).db], [many.length, 30, 'render silent'], 'every block, the last one included');

  // Refused before any page opens: a film without sound, a folder that is a file, a file that is no MP4 film.
  const refused = standInEdge(file);
  const silent = path.join(dir, 'silent.mp4');
  fs.writeFileSync(silent, await filmOf(loadExternal(fixturePiece(dir), dir).piece));
  await assert.rejects(replay(silent, { piece: fixturePiece(dir), withEdge: refused.withEdge, browser, dump: out }),
    /^Error: replay: --dump writes a film's soundtrack, and the film carries none and its piece declares none$/);
  const taken = path.join(dir, 'taken');
  fs.writeFileSync(taken, '');
  await assert.rejects(replay(file, { piece, withEdge: refused.withEdge, browser, dump: taken }), /^Error: replay: --dump cannot use the folder .*taken: E[A-Z]+$/);
  assert.equal(refused.calls.pages, 0, 'no page opened');
  const svg = path.join(dir, 'still.svg');
  fs.writeFileSync(svg, renderVector(EXAMPLES.inversion).svg);
  await assert.rejects(replay(svg, { dump: out }), /--dump writes an MP4 film's soundtrack, and .*still\.svg is SVG$/);
  assert.equal(parseArgs(['a.mp4', '--dump', 'out/d']).dump, 'out/d');
  assert.throws(() => parseArgs(['a.mp4', '--dump']), /--dump needs a folder to write the soundtracks and their blocks into/);
  assert.throws(() => parseArgs(['a.mp4', '--dump', '--json']), /--dump needs a folder/);
});

test('replay --save-frames writes the decoded frames it names, by number or seconds, sought at their middles, as full-size PNG files beside the film, and refuses by name what it cannot write', async (t) => {
  const dir = scratch(t);
  const piece = fixturePiece(dir);
  const file = path.join(dir, 'film.mp4');
  fs.writeFileSync(file, await filmOf(loadExternal(piece, dir).piece));
  const browser = { edge: path.join(dir, 'no-edge.exe') };
  const plain = await replay(file, { piece, withEdge: standInEdge(file).withEdge, browser });
  assert.equal('frameFiles' in plain, false, 'without --save-frames the report is as before');
  const edge = standInEdge(file);
  const result = await replay(file, { piece, withEdge: edge.withEdge, browser, saveFrames: '0,11,0.5s,6' });
  assert.deepEqual(edge.calls.frames, [0.5 / 12, 11.5 / 12, 6.5 / 12], 'each frame sought once, at its middle; 0.5 s is frame 6');
  const folder = path.join(dir, 'film.mp4-frames');
  assert.deepEqual(result.frameFiles, ['frame-00.png', 'frame-11.png', 'frame-06.png'].map((f) => ({ path: path.join(folder, f), width: 32, height: 18 })));
  // Each picture is longer than one reply may carry, so it crossed in pieces.
  for (const [i, { path: f }] of result.frameFiles.entries()) assert.ok(fs.readFileSync(f).equals(standInFrame(edge.calls.frames[i])), f + ' whole');
  assert.deepEqual({ ...result, frameFiles: undefined }, { ...plain, frameFiles: undefined }, 'the verdict is unchanged');
  assert.equal(edge.calls.pages, 1, 'decoded on the replay\'s own page');
  // Refused before any page opens: a frame past the film, a bare decimal, a file that is no MP4 film.
  const refused = standInEdge(file);
  await assert.rejects(replay(file, { piece, withEdge: refused.withEdge, browser, saveFrames: '3,12' }),
    /^Error: replay: --save-frames names 12, and the film holds frames 0 to 11 \(1\.000 s\)$/);
  await assert.rejects(replay(file, { piece, withEdge: refused.withEdge, browser, saveFrames: '1.5' }),
    /^Error: replay: --save-frames takes frame numbers or seconds ending in s, such as 0,24,2\.5s, and got "1\.5"$/);
  assert.equal(refused.calls.pages, 0, 'no page opened');
  const svg = path.join(dir, 'still.svg');
  fs.writeFileSync(svg, renderVector(EXAMPLES.inversion).svg);
  await assert.rejects(replay(svg, { saveFrames: '0' }), /--save-frames writes an MP4 film's decoded frames, and .*still\.svg is SVG$/);
  assert.equal(parseArgs(['a.mp4', '--save-frames', '0,2.5s']).saveFrames, '0,2.5s');
  assert.throws(() => parseArgs(['a.mp4', '--save-frames']), /--save-frames needs frame numbers or seconds ending in s/);
});

test('replay --dump on a joined film writes each scene\'s files under its number, placed in the decoded soundtrack, and refuses any scene before the first page opens', async (t) => {
  const dir = scratch(t);
  // Two external pieces, so the scenes are compared on two pages.
  const pieces = ['va', 'vb'].map((name) => voicedPiece(dir, name));
  const file = path.join(dir, 'joined.mp4');
  const films = await Promise.all(pieces.map((p) => filmOf(loadExternal(p, dir).piece)));
  const { bytes } = stitch(films.map((b, i) => ({ name: `${i}.mp4`, bytes: b })));
  fs.writeFileSync(file, bytes);
  const second = manifestOf(bytes).manifest.scenes[1].sound;
  const browser = { edge: path.join(dir, 'no-edge.exe') };
  const out = path.join(dir, 'dump');
  const edge = standInEdge(file);
  const result = await replay(file, { piece: pieces, withEdge: edge.withEdge, browser, dump: out, saveFrames: '13' });
  assert.equal(edge.calls.pages, 2);
  // --save-frames numbers the joined film's frames and decodes them once, on the first page.
  assert.deepEqual([edge.calls.frames, result.frameFiles], [[13.5 / 12], [{ path: path.join(dir, 'joined.mp4-frames', 'frame-13.png'), width: 32, height: 18 }]]);
  // One decoded.wav for the whole joined soundtrack, with the first scene's files.
  assert.deepEqual(result.scenes.map((s) => s.dump), [['decoded.wav', 'scene-1-rendered.wav', 'scene-1-blocks.json'], ['scene-2-rendered.wav', 'scene-2-blocks.json']].map((l) => l.map((f) => path.join(out, f))));
  assert.deepEqual(edge.calls.wav, ['decoded', 'rendered', 'rendered']);
  const blocks = JSON.parse(fs.readFileSync(path.join(out, 'scene-2-blocks.json'), 'utf8')).blocks;
  assert.deepEqual([blocks[0].at, blocks[0].decodedAt], [second.judged[0] / 48000, (second.at + second.judged[0]) / 48000], 'a later scene\'s block is placed in the whole decoded soundtrack');
  assert.ok(second.at > 0);

  // Keep a copy from before scene recipes carried source digests.
  const legacy = { ...loadExternal(pieces[1], dir).piece };
  delete legacy[Symbol.for('artifex.sourceDigest')];
  const older = stitch([{ name: '0.mp4', bytes: films[0] }, { name: '1.mp4', bytes: await filmOf(legacy) }]);
  assert.equal(manifestOf(older.bytes).manifest.scenes[1].recipe.sourceDigest, undefined);

  // Changing the second piece must fail the source check first. Older films
  // still detect the missing sound before either page opens.
  voicedPiece(dir, 'vb', false);
  const refused = standInEdge(file);
  await assert.rejects(replay(file, { piece: pieces, withEdge: refused.withEdge, browser, dump: path.join(dir, 'other') }),
    /^Error: replay: sourceDigest mismatch for vb: saved "[a-f0-9]{64}", current [a-f0-9]{64}; pass the original module with --piece$/);
  fs.writeFileSync(file, older.bytes);
  await assert.rejects(replay(file, { piece: pieces, withEdge: refused.withEdge, browser, dump: path.join(dir, 'other') }),
    /^Error: replay: --dump writes a film's soundtrack, and the film carries a soundtrack and vb declares none$/);
  assert.equal(refused.calls.pages, 0, 'no page opened');
  assert.equal(fs.existsSync(path.join(dir, 'other')), false, 'no folder made');
});

test('the sparse-noise allowance is passed to the page for an AAC film and an Opus film alike', async (t) => {
  const dir = scratch(t);
  const piece = voicedPiece(dir, 'voiced');
  const browser = { edge: path.join(dir, 'no-edge.exe') };
  const passed = async (codec, aac) => {
    const file = path.join(dir, `${codec}.mp4`);
    fs.writeFileSync(file, await filmOf(loadExternal(piece, dir).piece, { aac }));
    const edge = standInEdge(file);
    await replay(file, { piece, withEdge: edge.withEdge, browser });
    assert.equal(edge.calls.sound.length, 1, codec);
    return edge.calls.sound[0];
  };
  assert.match(await passed('mp4a', true), /, "mp4a", 16, 0\.4, \{[^{}]*\}, \{[^{}]*\}, -6, null, \{"near":0\.2,"onset":6,"envelope":12\}\)$/);
  assert.match(await passed('Opus', false), /, "Opus", 16, 0\.4, \{[^{}]*\}, \{[^{}]*\}, -3, null, \{"near":0\.2,"onset":6,"envelope":12\}\)$/);
});

const whiteNoiseCache = new Map();
/** `n` samples of seeded white noise in [-1, 1). */
function whiteNoise(n, seed) {
  const key = `${n}:${seed >>> 0}`;
  let out = whiteNoiseCache.get(key);
  if (!out) {
    let a = seed >>> 0;
    out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
      out[i] = a / 2 ** 31 - 1;
    }
    whiteNoiseCache.set(key, out);
  }
  return out;
}

/** `x` through the cookbook band-pass biquad at `hz`, quality `q`, at 48 kHz. */
function bandPass(x, hz, q) {
  const w = (2 * Math.PI * hz) / 48000, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha;
  const twoCosW = 2 * Math.cos(w), oneMinusAlpha = 1 - alpha;
  const len = x.length, out = new Float32Array(len);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < len; i++) {
    const v = x[i];
    const y = (alpha * v - alpha * x2 + twoCosW * y1 - oneMinusAlpha * y2) / a0;
    x2 = x1; x1 = v; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

/**
 * One second of a tone under two noise voices, `low` band-passed at 2 kHz and
 * `high` at 8 kHz, and a `hat` band-passed broadly at 12 kHz, reaching past
 * 20 kHz, each { seed, hz, level }, or null for a missing voice; the hat is
 * missing unless given. Each channel draws its own noise. `filmOfNoise` is that
 * soundtrack as the export levels it and a perceptual codec keeps it: each
 * voice's waveform only 10 dB under it, as another noise in the same band adds,
 * and its level nearly whole; then, given `cut` in Hz, low-passed there.
 */
const noiseVoiceCache = new Map();
const noiseTrackCache = new Map();
const filmNoiseCache = new Map();

function noiseSoundtrack(opts = {}) {
  const cacheKey = JSON.stringify(opts);
  let cached = noiseTrackCache.get(cacheKey);
  if (cached) return cached;
  const { toneHz = 440, low = {}, high = {}, hat = null } = opts;
  const voices = [low && { seed: 1, hz: 2000, level: 1, q: 1.5, ...low }, high && { seed: 3, hz: 8000, level: 1, q: 1.5, ...high },
    hat && { seed: 5, hz: 12000, level: 0.3, q: 0.5, ...hat }].filter(Boolean);
  const voice = (v, c, seed = v.seed) => {
    const vk = `${seed * 2 + c}:${v.hz}:${v.q}`;
    let base = noiseVoiceCache.get(vk);
    if (!base) {
      base = bandPass(whiteNoise(48000, seed * 2 + c), v.hz, v.q);
      noiseVoiceCache.set(vk, base);
    }
    const out = new Float32Array(48000);
    const lvl = v.level;
    for (let i = 0; i < 48000; i++) out[i] = lvl * base[i];
    return out;
  };
  const sound = (coded) => [0, 1].map((c) => {
    const noise = voices.map((v) => voice(v, c));
    const errScale = 10 ** (-10 / 20);
    const error = coded ? voices.map((v) => {
      const ev = voice(v, c, v.seed + 50);
      for (let i = 0; i < 48000; i++) ev[i] *= errScale;
      return ev;
    }) : [];
    const all = [...noise, ...error];
    const ch = new Float32Array(48000);
    const step = (2 * Math.PI * (toneHz + 110 * c)) / 48000;
    for (let i = 0; i < 48000; i++) {
      let sum = 0.05 * Math.sin(step * i);
      for (let m = 0; m < all.length; m++) sum += all[m][i];
      ch[i] = sum;
    }
    return ch;
  });
  cached = { sound: sound(false), coded: sound(true) };
  noiseTrackCache.set(cacheKey, cached);
  return cached;
}

function filmOfNoise(opts = {}) {
  const cacheKey = JSON.stringify(opts);
  let cached = filmNoiseCache.get(cacheKey);
  if (cached) return cached;
  const { cut, ...options } = opts;
  const { sound, coded } = noiseSoundtrack(options);
  const scale = 10 ** (normalizeLoudness(audio(sound.map((x) => x.slice())), 'mp4a').gain / 20);
  cached = coded.map((x) => {
    const src = cut ? lowPass(x, cut) : x;
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = src[i] * scale;
    return out;
  });
  filmNoiseCache.set(cacheKey, cached);
  return cached;
}

const lowPassKernelCache = new Map();
/** `x` through a linear-phase low-pass at `hz`: a 511-tap Blackman-windowed sinc, as steep as a codec's cut. */
function lowPass(x, hz) {
  const M = 255;
  let h = lowPassKernelCache.get(hz);
  if (!h) {
    const w = (2 * hz) / 48000;
    h = new Float64Array(2 * M + 1);
    for (let j = 0; j <= 2 * M; j++) {
      const t = j - M, blackman = 0.42 - 0.5 * Math.cos((Math.PI * j) / M) + 0.08 * Math.cos((2 * Math.PI * j) / M);
      h[j] = (t ? Math.sin(Math.PI * w * t) / (Math.PI * t) : w) * blackman;
    }
    lowPassKernelCache.set(hz, h);
  }
  const len = x.length;
  const out = new Float32Array(len);
  const taps = 2 * M;
  for (let i = 0; i < len; i++) {
    let y = 0;
    const jMin = i < M ? M - i : 0;
    const jMax = i + M >= len ? len - 1 - i + M : taps;
    for (let j = jMin; j <= jMax; j++) {
      y += h[j] * x[i + j - M];
    }
    out[i] = y;
  }
  return out;
}

test('a noise voice replays by what a perceptual codec keeps of it, and a different one still differs', async () => {
  const rendered = noiseSoundtrack().sound;
  const own = await soundInPage({ rendered, decoded: filmOfNoise() });
  const [noise, total] = own.blocks.reduce(([n, s], b) => [n + b[2], s + b[0]], [0, 0]);
  assert.ok(noise > 0.9 * total, `the noise voices are noise-like bands: ${noise / total} of the energy`);
  // Each codec's film is compared as replay compares it: the sparse-noise allowance for AAC only.
  for (const codec of ['mp4a', 'Opus']) {
    const heard = soundVerdict(await soundInPage({ rendered, decoded: filmOfNoise() }, codec), codec);
    assert.equal(heard.match, true, `${codec}: ${heard.detail}`);
    assert.match(heard.detail, /in its noise-like bands, within 3 dB of its waveform, together and in each band under 14 kHz within 25 dB of its block, and 18 dB of its levels \(47 blocks, worst /);
  }
  const waveOnly = own.blocks.map(([signal, error]) => 10 * Math.log10(signal / error));
  assert.ok(Math.max(...waveOnly) < 15, `every block misses the waveform floor: ${Math.max(...waveOnly).toFixed(1)} dB at best`);

  // A chord keeps its waveform floor: through a Hann window its partials stand
  // out, where unwindowed leakage would fill the bands between them.
  const chord = signal(48000, (i, c) => Array.from({ length: 12 }, (_, k) => (0.1 / (k + 1)) * Math.sin((2 * Math.PI * (220 + 55 * c) * (k + 1) * i) / 48000 + k))
    .reduce((s, v) => s + v, 0));
  const [chordNoise, chordTotal] = (await soundInPage({ rendered: chord, decoded: chord })).blocks.reduce(([n, s], b) => [n + b[2], s + b[0]], [0, 0]);
  assert.ok(chordNoise < 0.01 * chordTotal, `a chord is not noise-like: ${chordNoise / chordTotal} of its energy`);

  for (const [what, options] of [['a tone moved from 440 to 466 Hz', { toneHz: 466 }], ['another noise', { low: { seed: 7 } }], ['a missing voice', { low: null }],
    ['a voice in another band', { high: { hz: 5000 } }], ['a voice 6 dB louder', { high: { level: 2 } }], ['a voice 6 dB quieter', { high: { level: 0.5 } }]]) {
    for (const codec of ['mp4a', 'Opus']) {
      const heard = soundVerdict(await soundInPage({ rendered, decoded: filmOfNoise(options) }, codec), codec);
      assert.equal(heard.match, false, `${what}, ${codec}: ${heard.detail}`);
      assert.match(heard.detail, /^the soundtrack differs from its recipe at \d+\.\d{3} s: /);
    }
  }
});

test('a soundtrack is judged below the band its codec kept, measured from the film, and a different one still differs', async () => {
  assert.deepEqual(SOUND_CUT, { kept: 2, lost: 10, quiet: 60, above: 12000 });
  // A hi-hat reaching past 20 kHz, and a film whose codec cut it at 18.6 kHz.
  const rendered = noiseSoundtrack({ hat: {} }).sound;
  const own = await soundInPage({ rendered, decoded: filmOfNoise({ hat: {}, cut: 18600 }) });
  assert.equal(own.cut, 18000, 'judged up to the band edge under the cut');
  for (const codec of ['mp4a', 'Opus']) {
    const heard = soundVerdict(await soundInPage({ rendered, decoded: filmOfNoise({ hat: {}, cut: 18600 }) }, codec), codec);
    assert.equal(heard.match, true, `${codec}: ${heard.detail}`);
    assert.match(heard.detail, /decodes to its recipe's 48000 samples and, below 18\.00 kHz, where its codec kept the render, every block within /);
  }
  // Judged over the whole band, the same film differs: the cut is the cause.
  const whole = soundVerdict(await soundInPage({ rendered, decoded: filmOfNoise({ hat: {}, cut: 18600 }) }, 'mp4a', { ...SOUND_CUT, above: 24000 }), 'mp4a');
  assert.equal(whole.match, false, whole.detail);
  assert.equal((await soundInPage({ rendered, decoded: filmOfNoise({ hat: {} }) })).cut, null, 'a film that kept every band has no cut');

  // A cut under SOUND_CUT.above, one with no kept band under it, or one that
  // falls over more than a band, is no codec's.
  const gentle = (x) => {
    const w = (2 * Math.PI * 16000) / 48000, alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha, b = (1 - Math.cos(w)) / 2;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return x.map((v) => { const y = (b * v + 2 * b * x1 + b * x2 + 2 * Math.cos(w) * y1 - (1 - alpha) * y2) / a0; [x2, x1, y2, y1] = [x1, v, y1, y]; return y; });
  };
  for (const [what, film] of [['a cut at 9 kHz', filmOfNoise({ hat: {}, cut: 9000 })], ['a missing hat', filmOfNoise({ hat: { level: 0 }, cut: 18600 })],
    ['a gentle low-pass at 16 kHz', filmOfNoise({ hat: {} }).map(gentle)]]) {
    const s = await soundInPage({ rendered, decoded: film });
    assert.equal(s.cut, null, what);
    assert.equal(soundVerdict(s, 'mp4a').match, false, what);
  }

  // 159's refusals under a cut, then the hat's own, where it leads the noise.
  const loud = noiseSoundtrack({ hat: { level: 1 } }).sound;
  for (const [what, options, recipe = rendered] of [['a tone moved from 440 to 466 Hz', { toneHz: 466 }], ['another noise', { low: { seed: 7 } }], ['a missing voice', { low: null }],
    ['a voice in another band', { high: { hz: 5000 } }], ['a voice 6 dB louder', { high: { level: 2 } }], ['a voice 6 dB quieter', { high: { level: 0.5 } }],
    ['another hat', { hat: { seed: 9, level: 1 } }, loud], ['a hat 6 dB louder', { hat: { level: 2 } }, loud], ['a hat 6 dB quieter', { hat: { level: 0.5 } }, loud]]) {
    for (const codec of ['mp4a', 'Opus']) {
      const s = await soundInPage({ rendered: recipe, decoded: filmOfNoise({ hat: {}, ...options, cut: 18600 }) }, codec);
      assert.equal(s.cut, 18000, `${what}, ${codec}: judged under the cut`);
      const heard = soundVerdict(s, codec);
      assert.equal(heard.match, false, `${what}, ${codec}: ${heard.detail}`);
      assert.match(heard.detail, /^the soundtrack differs from its recipe at \d+\.\d{3} s: /);
    }
  }
});

test('each noise-like band and the rest of a block keep their own waveform, so a quiet voice replaced or a tone moved under loud noise still differs', async () => {
  // The hat alone at 0.3 comes 8.3 dB under the two other noise voices.
  const hat = (under) => ({ level: 0.3 * 10 ** ((8.3 - under) / 20) });
  const judged = async (recipe, film, codec) => soundVerdict(await soundInPage({ rendered: noiseSoundtrack(recipe).sound, decoded: filmOfNoise(film) }, codec), codec);
  for (const codec of ['mp4a', 'Opus']) {
    for (const under of [8, 10, 14]) {
      const own = await judged({ hat: hat(under) }, { hat: hat(under) }, codec);
      assert.equal(own.match, true, `a hat ${under} dB under the other noise, ${codec}: ${own.detail}`);
      const other = await judged({ hat: hat(under) }, { hat: { ...hat(under), seed: 9 } }, codec);
      assert.equal(other.match, false, `a hat ${under} dB under the other noise, from another seed, ${codec}`);
      assert.match(other.detail, /, and its noise-like band at \d+\.\d\d to \d+\.\d\d kHz follows the render's waveform at -?\d+\.\d dB, under 3 dB$/);
    }
    // A tone 21 dB under a hat, alone.
    const loud = { low: null, high: null, hat: { level: 0.97 } };
    assert.equal((await judged(loud, loud, codec)).match, true, `a tone under a loud hat, ${codec}`);
    const moved = await judged(loud, { ...loud, toneHz: 466 }, codec);
    assert.equal(moved.match, false, `a tone moved from 440 to 466 Hz under a hat 21 dB louder, ${codec}`);
    // AAC's floor already names it; Opus's 15 dB passed it before the rest was judged on its own.
    if (codec === 'Opus') assert.match(moved.detail, /, and outside its noise-like bands it follows the render's waveform at -?\d+\.\d dB, under 10 dB$/);
  }
});

test('a noise-like band a codec may not keep is judged only with the others: 41 dB under its block, or above 14 kHz', async () => {
  // A tone over a noise bed from 1.5 to 6 kHz, a quiet noise across 9.75 to
  // 10.5 kHz and another across 18 to 18.75 kHz, each cut wider than those
  // bands so they stay noise-like; the film holds each noise with another 10 dB under it.
  const bands = new Map();
  const band = (seed, lo, hi) => {
    const key = [seed, lo, hi].join();
    if (!bands.has(key)) { const w = whiteNoise(48000, seed), under = lowPass(w, lo); bands.set(key, lowPass(w, hi).map((v, i) => v - under[i])); }
    return bands.get(key);
  };
  const voices = [[1, 1500, 6000, 0.5], [3, 9500, 10750, 0.02], [5, 17750, 19000, 0.15]];
  // Voice `other` comes from another seed.
  const mix = (coded, other = -1) => [0, 1].map((c) => Float32Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * (440 + 110 * c) * i) / 48000)
    + voices.reduce((s, [seed, lo, hi, level], v) => {
      const at = v === other ? seed + 20 : seed;
      return s + level * (band(at * 2 + c, lo, hi)[i] + (coded ? 10 ** (-10 / 20) * band((at + 50) * 2 + c, lo, hi)[i] : 0));
    }, 0)));
  const rendered = mix(false), scale = 10 ** (normalizeLoudness(audio(rendered.map((x) => x.slice())), 'Opus').gain / 20);
  for (const [what, other] of [['its own film', -1], ['the quiet noise from another seed', 1], ['the noise above 14 kHz from another seed', 2]]) {
    const heard = soundVerdict(await soundInPage({ rendered, decoded: mix(true, other).map((x) => x.map((v) => v * scale)) }, 'Opus'), 'Opus');
    assert.equal(heard.match, true, `${what}: ${heard.detail}`);
    assert.match(heard.detail, /in its noise-like bands, .* \(47 blocks, /, `${what} is judged by its noise-like bands`);
  }
});

test('a soundtrack is judged without its mean, which Opus removes', async () => {
  const rendered = tone(48000).map((x) => x.map((v, i) => (i < 24000 ? v + 0.05 : v)));
  const scale = 10 ** (normalizeLoudness(audio(rendered.map((x) => x.slice())), 'Opus').gain / 20);
  const heard = soundVerdict(await soundInPage({ rendered, decoded: tone(48000).map((x) => x.map((v) => v * scale)) }, 'Opus'), 'Opus');
  assert.equal(heard.match, true, heard.detail);
});

test('tones a noise bed masks may keep their waveform only under that noise, and a different soundtrack still differs', async () => {
  assert.deepEqual(SOUND_MASK_DB, { mp4a: -6, Opus: -3 });
  // Short chirps every 40 ms, rising in 1 ms and falling to -60 dB over 30 ms,
  // each at its own pitch, over a noise bed in their band. As a codec's error
  // under the noise that masks it, the film adds another noise `error` dB under
  // the bed and the chirps again 18 dB under them, which alone leaves blocks at 18 dB.
  const pitches = [1300, 2100, 1700, 2400, 1500, 1900];
  const grains = ({ skip = -1, shift = 1 } = {}) => signal(48000, (i, c) => {
    const k = Math.floor(i / 1920), t = i - k * 1920;
    if (k === skip || t >= 1440) return 0;
    return (0.08 + 0.02 * c) * Math.min(1, t / 48) * Math.exp((-Math.log(1000) * t) / 1440) * Math.sin((2 * Math.PI * pitches[k % 6] * shift * t) / 48000);
  });
  const bed = (seed) => [0, 1].map((c) => bandPass(whiteNoise(48000, seed * 2 + c), 1800, 1).map((v) => 0.1 * v));
  const mix = (...parts) => [0, 1].map((c) => Float32Array.from({ length: 48000 }, (_, i) => parts.reduce((s, p) => s + p[c][i], 0)));
  const rendered = mix(grains(), bed(1));
  const scale = 10 ** (normalizeLoudness(audio(rendered.map((x) => x.slice())), 'mp4a').gain / 20);
  const film = (parts, error = 14, tone = 18) => mix(...parts, bed(40).map((x) => x.map((v) => v * 10 ** (-error / 20))), grains().map((x) => x.map((v) => v * 10 ** (-tone / 20)))).map((x) => x.map((v) => v * scale));
  const own = await soundInPage({ rendered, decoded: film([grains(), bed(1)]) });
  const heard = soundVerdict(own, 'mp4a');
  assert.equal(heard.match, true, heard.detail);
  assert.match(heard.detail, / or, in its other bands, 6 dB under the render's own noise \(\d+ blocks\)$/);
  assert.equal(soundVerdict(await soundInPage({ rendered, decoded: film([grains(), bed(1)]) }, 'mp4a', SOUND_CUT, SOUND_VOICE, -Infinity), 'mp4a').match, false,
    'without the mask the same film differs');
  for (const [what, parts, error] of [['its bed from another seed', [grains(), bed(9)]], ['one chirp missing', [grains({ skip: 12 }), bed(1)]],
    ['its chirps a semitone higher', [grains({ shift: 2 ** (1 / 12) }), bed(1)]], ['the codec error 3 dB under the bed', [grains(), bed(1)], 3]]) {
    const other = soundVerdict(await soundInPage({ rendered, decoded: film(parts, error) }), 'mp4a');
    assert.equal(other.match, false, `${what}: ${other.detail}`);
  }
});

test('an Opus block leaves out a tonal band only where its difference lies 3 dB or more under the render\'s own noise there', async () => {
  // Whole blocks of a tone 10 dB over 16 fixed sines in its own band, 1.5 to
  // 2.25 kHz, and a quiet noise elsewhere; the film adds 16 other sines in that
  // band, `under` dB under the render's.
  const n = 46 * SOUND_BLOCK, sines = (seed, level, c) => { const phase = whiteNoise(16, seed * 2 + c); return (i) => phase.reduce((s, p, k) => s + level * Math.sin((2 * Math.PI * (32 + k) * i) / SOUND_BLOCK + Math.PI * p), 0); };
  const quiet = [0, 1].map((c) => whiteNoise(n, 90 + c)), noise = [0, 1].map((c) => sines(1, 0.01, c));
  const rendered = signal(n, (i, c) => 0.01 * Math.sqrt(160) * Math.sin((2 * Math.PI * 40 * i) / SOUND_BLOCK) + noise[c](i) + 1e-4 * quiet[c][i]);
  const scale = 10 ** (normalizeLoudness(audio(rendered.map((x) => x.slice())), 'Opus').gain / 20);
  const film = (under) => { const extra = [0, 1].map((c) => sines(5, 0.01 * 10 ** (-under / 20), c)); return levelled(rendered, 'Opus').map((x, c) => x.map((v, i) => v + scale * extra[c](i))); };
  const judged = async (under, mask) => soundVerdict(await soundInPage({ rendered, decoded: film(under) }, 'Opus', SOUND_CUT, SOUND_VOICE, mask), 'Opus');
  const own = await judged(4.5);
  assert.equal(own.match, true, own.detail);
  assert.match(own.detail, / or, in its other bands, 3 dB under the render's own noise \(46 blocks\)$/);
  assert.equal((await judged(4.5, SOUND_MASK_DB.mp4a)).match, false, 'at the AAC mask the same film differs');
  const above = await judged(1.5);
  assert.equal(above.match, false, above.detail);
  assert.match(above.detail, /^the soundtrack differs from its recipe at 0\.000 s: that block decodes \d+\.\d dB from the render, under the 15 dB floor for Opus$/);
});

/** `film`, a coded copy of `rendered`, as the export levels it for `codec`: the render levelled, and the codec's difference at the render's gain. */
const levelledFilm = (rendered, film, codec = 'mp4a') => {
  const scale = 10 ** (normalizeLoudness(audio(rendered.map((x) => x.slice())), codec).gain / 20);
  return levelled(rendered, codec).map((x, c) => x.map((v, i) => v + scale * (film[c][i] - rendered[c][i])));
};
/** The sparse-noise rules hold for both codecs: each judged with its own levelling and mask. */
const CODECS = ['mp4a', 'Opus'];

test('a band of noise just under the noise-like flatness, between noise-like bands, is judged as noise, and a tone there moved, dropped or 6 dB quieter still differs', async () => {
  assert.deepEqual(SOUND_SPARSE, { near: 0.2, onset: 6, envelope: 12 });
  // A noise voice about 3 kHz with a tone in its 3 to 3.75 kHz band, a little
  // louder than the noise there; the film adds another noise 9 dB under the
  // voice, as AAC codes a noise by its levels. Plain noise falls under the
  // flatness in some bands by chance, and so does the tone's band.
  const voice = (seed) => [0, 1].map((c) => bandPass(whiteNoise(48000, seed * 2 + c), 3000, 0.9).map((v) => 0.3 * v));
  const noise = voice(1), error = voice(50);
  const mix = (amp, hz = 3093.75, coded = true) => [0, 1].map((c) => Float32Array.from({ length: 48000 }, (_, i) => noise[c][i]
    + amp * Math.sin((2 * Math.PI * hz * i) / 48000) + (coded ? 10 ** (-9 / 20) * error[c][i] : 0)));
  const rendered = mix(0.065, undefined, false);
  const own = await soundInPage({ rendered, decoded: levelledFilm(rendered, mix(0.065)) });
  assert.ok(own.blocks.filter((b) => b[10] === 4).length >= 10, 'the tone\'s band is near in many blocks');
  const heard = soundVerdict(own, 'mp4a');
  assert.equal(heard.match, true, heard.detail);
  // As the seams' films were judged before: a band under the flatness counts as
  // a tone, and its difference misses the floor or its own 10 dB.
  const before = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, mix(0.065)) }, 'mp4a', SOUND_CUT, SOUND_VOICE, SOUND_MASK_DB.mp4a, false, null), 'mp4a');
  assert.equal(before.match, false, 'without the allowance the same film differs');
  assert.match(before.detail, /under the 25 dB floor for AAC(, and outside its noise-like bands it follows the render's waveform at \d\.\d dB, under 10 dB)?$/);
  for (const codec of CODECS) {
    const itself = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, mix(0.065), codec) }, codec), codec);
    assert.equal(itself.match, true, `${codec}: ${itself.detail}`);
    for (const [what, film, named] of [['the tone moved a bin', mix(0.065, 3140.625), /follows? the render's waveform at -?\d+\.\d dB, under 3 dB$/], ['the tone dropped', mix(0), /follows? the render's waveform at -?\d+\.\d dB, under 3 dB$/],
      ['the tone 6 dB quieter', mix(0.0325), /its band at 3\.00 to 3\.75 kHz, nearly noise-like, keeps the render's level at \d+\.\d dB, under 12 dB$/]]) {
      const other = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, film, codec) }, codec), codec);
      assert.equal(other.match, false, `${what}, ${codec}: ${other.detail}`);
      assert.match(other.detail, named, `${what}, ${codec}`);
    }
  }
});

test('a near band under 25 dB of its block is judged only with the other noise-like bands, as a quiet noise-like band is', async () => {
  // The voice and tone of the test above, 24 dB quieter, under a loud noise
  // voice about 10 kHz whose film adds another noise `under` dB under it, so
  // the block lies under the codec's floor. The film moves the quiet tone a
  // bin, which its band alone would refuse.
  const steep = (x) => bandPass(bandPass(bandPass(x, 10000, 2), 10000, 2), 10000, 2);
  const voice = (seed, hz, amp) => [0, 1].map((c) => bandPass(whiteNoise(48000, seed * 2 + c), hz, 0.9).map((v) => amp * v));
  const loud = (seed) => [0, 1].map((c) => steep(whiteNoise(48000, seed * 2 + c)));
  const noise = voice(1, 3000, 0.3), error = voice(50, 3000, 0.3), high = loud(5), highError = loud(60);
  const quiet = 10 ** (-24 / 20);
  for (const [codec, under] of [['mp4a', 20], ['Opus', 12]]) {
    const mix = (hz, coded) => [0, 1].map((c) => Float32Array.from({ length: 48000 }, (_, i) => high[c][i] + quiet * (noise[c][i] + 0.065 * Math.sin((2 * Math.PI * hz * i) / 48000))
      + (coded ? 10 ** (-under / 20) * highError[c][i] + quiet * 10 ** (-9 / 20) * error[c][i] : 0)));
    const rendered = mix(3093.75, false), decoded = levelledFilm(rendered, mix(3140.625, true), codec);
    const anyShare = await soundInPage({ rendered, decoded }, codec, SOUND_CUT, { ...SOUND_VOICE, share: -100 });
    const quietNear = anyShare.blocks.filter((b) => b[10] === 4 && b[11] < b[0] * 10 ** (SOUND_VOICE.share / 10)).length;
    assert.ok(quietNear >= 10, `${codec}: the tone's band is near and under 25 dB of its block in ${quietNear} blocks`);
    assert.equal(soundVerdict(anyShare, codec).match, false, `${codec}: judged alone, the moved tone differs`);
    const own = await soundInPage({ rendered, decoded }, codec);
    const heard = soundVerdict(own, codec);
    assert.equal(heard.match, true, `${codec}: ${heard.detail}`);
    assert.equal(own.blocks.filter((b) => b[10] === 4).length, 0, `${codec}: the quiet near band is never judged alone`);
  }
});

test('a near band beside an onset is still judged on its own, so a tone there moved, dropped or 6 dB quieter differs beside a click', async () => {
  // The voice and tone of the near-band test, with a click in every block: an
  // eighth of a block of steep noise about 10 kHz, 12 times the voice's
  // amplitude, the same in the render and the film, so every block lies
  // beside an onset. The click's bands carry no difference, so the noise-like
  // bands together keep their waveform and their levels, and only the tone's
  // band judged on its own refuses a changed tone: judged with the others, as
  // a noise-like band is beside an onset, the moved tone would match.
  const steep = (x) => bandPass(bandPass(bandPass(x, 10000, 2), 10000, 2), 10000, 2);
  const voice = (seed) => [0, 1].map((c) => bandPass(whiteNoise(48000, seed * 2 + c), 3000, 0.9).map((v) => 0.3 * v));
  const noise = voice(1), error = voice(50);
  const click = [0, 1].map((c) => steep(whiteNoise(48000, 10 + c)).map((v, i) => { const t = (i % SOUND_BLOCK) - 448; return t >= 0 && t < 128 ? 12 * v * Math.sin((Math.PI * t) / 128) : 0; }));
  const mix = (amp, hz = 3093.75, coded = true) => [0, 1].map((c) => Float32Array.from({ length: 48000 }, (_, i) => noise[c][i] + click[c][i]
    + amp * Math.sin((2 * Math.PI * hz * i) / 48000) + (coded ? 10 ** (-9 / 20) * error[c][i] : 0)));
  const rendered = mix(0.065, undefined, false);
  const own = await soundInPage({ rendered, decoded: levelledFilm(rendered, mix(0.065)) });
  assert.ok(own.blocks.every((b) => b[9] >= 1), 'every block lies beside an onset');
  assert.ok(own.blocks.filter((b) => b[10] === 4).length >= 10, 'the tone\'s band is near and judged on its own in many blocks');
  const heard = soundVerdict(own, 'mp4a');
  assert.equal(heard.match, true, heard.detail);
  const byWaveform = /its noise-like band at 3\.00 to 3\.75 kHz follows the render's waveform at -?\d+\.\d dB, under 3 dB$/;
  const byItself = /its (?:noise-like band at 3\.00 to 3\.75 kHz follows the render's waveform at -?\d+\.\d dB, under 3|band at 3\.00 to 3\.75 kHz, nearly noise-like, keeps the render's level at \d+\.\d dB, under 12) dB$/;
  for (const codec of CODECS) {
    const itself = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, mix(0.065), codec) }, codec), codec);
    assert.equal(itself.match, true, `${codec}: ${itself.detail}`);
    for (const [what, film, named] of [['the tone moved a bin', mix(0.065, 3140.625), byWaveform], ['the tone dropped', mix(0), byWaveform], ['the tone 6 dB quieter', mix(0.0325), byItself]]) {
      const other = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, film, codec) }, codec), codec);
      assert.equal(other.match, false, `${what}, ${codec}: ${other.detail}`);
      assert.match(other.detail, named, `${what}, ${codec}`);
    }
  }
});

test('beside an onset noise-like bands are judged together, and their levels under 14 kHz within 12 dB, as AAC coded the seams\' sparse noise contacts, and a changed contact still differs', async () => {
  // Contacts as the site's seams sound them: twenty 4 ms bursts of seeded
  // noise falling to -60 dB, band-passed about `hz`, over a quiet bed, and a
  // loud breath that stops at a block's start. As AAC coded the seams' films
  // beside an onset, the film adds another burst train 12 dB under the
  // contacts, keeps their band from 5.25 to 6 kHz only in part, at 0 to 3 dB
  // and up to 3 dB off in level, and puts a quiet 16.5 kHz tone, louder than
  // the render there, in the block after the breath stops.
  const N = 48000, stop = 36 * SOUND_BLOCK;
  const contacts = ({ hz = 3500, level = 0.5, seed = 1, moved = -1, by = 0, dropped = -1, q = 0.9, passes = 1 } = {}) => [0, 1].map((c) => {
    const x = new Float32Array(N), jitter = whiteNoise(20, 7), n = whiteNoise(N, seed * 2 + c);
    for (let k = 0; k < 20; k++) {
      if (k === dropped) continue;
      const at = Math.round((0.02 + 0.045 * k + 0.01 * jitter[k]) * 48000) + (k === moved ? by : 0);
      for (let i = 0; i < 192 && at + i < N; i++) x[at + i] += level * Math.min(1, i / 48) * Math.exp((-Math.log(1000) * i) / 192) * n[at + i];
    }
    return Array.from({ length: passes }).reduce((y) => bandPass(y, hz, q), x);
  });
  const bed = [0, 1].map((c) => bandPass(whiteNoise(N, 40 + c), 1500, 0.7).map((v) => 0.004 * v));
  const breath = [0, 1].map((c) => bandPass(whiteNoise(N, 60 + c), 2000, 0.5).map((v, i) => (i >= 28 * SOUND_BLOCK && i < stop ? 0.4 * v : 0)));
  const mix = (...parts) => [0, 1].map((c) => Float32Array.from({ length: N }, (_, i) => parts.reduce((s, p) => s + p[c][i], 0)));
  const narrow = (x) => x.map((ch) => bandPass(ch, 5625, 7.5));
  const coded = (options = {}) => {
    const own = contacts(options), kept = narrow(own), other = narrow(contacts({ seed: 90 }));
    const error = contacts({ seed: 70 }).map((x) => x.map((v) => v * 10 ** (-12 / 20)));
    const birdie = [0, 1].map(() => Float32Array.from({ length: N }, (_, i) => (i >= stop && i < stop + SOUND_BLOCK ? 0.004 * Math.sin((2 * Math.PI * 16500 * i) / 48000) * Math.sin((Math.PI * (i - stop)) / SOUND_BLOCK) : 0)));
    return mix(own, bed, breath, error, birdie).map((x, c) => x.map((v, i) => v - 0.45 * kept[c][i] + 0.5 * other[c][i]));
  };
  const rendered = mix(contacts(), bed, breath);
  const own = await soundInPage({ rendered, decoded: levelledFilm(rendered, coded()) });
  const heard = soundVerdict(own, 'mp4a');
  assert.equal(heard.match, true, heard.detail);
  assert.match(heard.detail, /, beside an onset 12 dB of its levels under 14 kHz \(\d+ of those blocks, worst \d+\.\d dB\)$/);
  // Judged as before, a band alone, the levels within 18 dB and the tone after the breath each refuse it.
  const before = await soundInPage({ rendered, decoded: levelledFilm(rendered, coded()) }, 'mp4a', SOUND_CUT, SOUND_VOICE, SOUND_MASK_DB.mp4a, false, null);
  const refused = before.blocks.map((b, i) => [i, soundVerdict({ ...before, blocks: [b], length: [SOUND_BLOCK, SOUND_BLOCK] }, 'mp4a')]).filter(([, v]) => !v.match);
  assert.ok(refused.some(([, v]) => / and its noise-like band at 5\.25 to 6\.00 kHz follows the render's waveform at -?\d+\.\d dB, under 3 dB$/.test(v.detail)), 'a band alone');
  const after = refused.find(([i]) => i === 36);
  assert.ok(after, 'the block after the breath stops');
  const levels = /, and its noise-like bands keep the render's levels at (\d+\.\d) dB, under 18 dB$/.exec(after[1].detail);
  assert.ok(levels && Number(levels[1]) < SOUND_SPARSE.envelope, `by its levels above 14 kHz, under 12 dB: ${after[1].detail}`);
  for (const codec of CODECS) {
    const itself = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, coded(), codec) }, codec), codec);
    assert.equal(itself.match, true, `${codec}: ${itself.detail}`);
    for (const [what, options, named] of [['a contact 5 ms late', { moved: 6, by: 240 }, /its noise-like bands follow the render's waveform at -?\d+\.\d dB, under 3 dB$/],
      ['a contact dropped', { dropped: 6 }, /its noise-like bands follow the render's waveform at -?\d+\.\d dB, under 3 dB$/],
      ['the contacts an octave higher', { hz: 7000 }, /its noise-like bands follow the render's waveform at -?\d+\.\d dB, under 3 dB$/],
      ['the contacts from another seed', { seed: 3 }, /its noise-like bands follow the render's waveform at -?\d+\.\d dB, under 3 dB$/],
      ['the contacts 3 dB quieter', { level: 0.5 / Math.SQRT2 }, /, and beside an onset its noise-like bands under 14 kHz keep the render's levels at \d+\.\d dB, under 12 dB$/]]) {
      const other = soundVerdict(await soundInPage({ rendered, decoded: levelledFilm(rendered, coded(options), codec) }, codec), codec);
      assert.equal(other.match, false, `${what}, ${codec}: ${other.detail}`);
      assert.match(other.detail, named, `${what}, ${codec}`);
    }
  }
  // Each contact with a bright transient above 14 kHz, about ten times its
  // energy, the same in the film: noise-like energy beside the onset that no
  // level judges. The levels below 14 kHz are held to their own energy, not
  // to the block's, so the contacts 3 dB quieter still differ there.
  const bright = contacts({ hz: 18000, level: 2.8, seed: 11, q: 2, passes: 3 });
  const lit = mix(rendered, bright);
  const litOwn = await soundInPage({ rendered: lit, decoded: levelledFilm(lit, mix(coded(), bright)) });
  const onsetNoise = (s) => s.blocks.filter((b) => b[9] === 1).reduce((e, b) => e + b[2], 0);
  assert.ok(onsetNoise(litOwn) > 8 * onsetNoise(own), `the bright transients add noise-like energy beside the onsets: ${(onsetNoise(litOwn) / onsetNoise(own)).toFixed(1)} times`);
  for (const codec of CODECS) {
    const litHeard = soundVerdict(codec === 'mp4a' ? litOwn : await soundInPage({ rendered: lit, decoded: levelledFilm(lit, mix(coded(), bright), codec) }, codec), codec);
    assert.equal(litHeard.match, true, `${codec}: ${litHeard.detail}`);
    const litQuieter = soundVerdict(await soundInPage({ rendered: lit, decoded: levelledFilm(lit, mix(coded({ level: 0.5 / Math.SQRT2 }), bright), codec) }, codec), codec);
    assert.equal(litQuieter.match, false, `the contacts 3 dB quieter under bright transients, ${codec}: ${litQuieter.detail}`);
    assert.match(litQuieter.detail, /, and beside an onset its noise-like bands under 14 kHz keep the render's levels at \d+\.\d dB, under 12 dB$/, codec);
  }
});

test('a block under its floor matches only where the rest keeps it and its noise-like bands keep their waveform and levels', () => {
  assert.equal(SOUND_BAND, 16);
  assert.equal(SOUND_FLATNESS, 0.4);
  assert.deepEqual(SOUND_NOISE_DB, { waveform: 3, envelope: 18, rest: 10 });
  assert.deepEqual(SOUND_VOICE, { share: -25, below: 14000 });
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  // A block of energy 1 whose noise-like bands hold `noise` of it: the error
  // outside them `rest` dB under the block, and inside them `wave` dB under
  // their energy, with their levels `level` dB from the render's; its band 7,
  // holding half the noise, `alone` dB under its own energy.
  const noisy = ({ noise = 0.9, rest = 30, wave = 10, level = 25, alone = 10 } = {}) => {
    const inside = noise * 10 ** (-wave / 10);
    return [1, 10 ** (-rest / 10) + inside, noise, inside, noise * 10 ** (-level / 10), 7, noise / 2, (noise / 2) * 10 ** (-alone / 10)];
  };
  const differs = 'the soundtrack differs from its recipe at 0.000 s: that block decodes 10.4 dB from the render, under the 25 dB floor for AAC';
  assert.deepEqual(soundVerdict(at(noisy()), 'mp4a'), { match: true, detail: 'the AAC soundtrack decodes to its recipe\'s 1024 samples, every block within 25 dB of the render'
    + ' or, in its noise-like bands, within 3 dB of its waveform, together and in each band under 14 kHz within 25 dB of its block, and 18 dB of its levels (1 blocks, worst 10.0, 10.0 and 25.0 dB)' });
  assert.deepEqual(soundVerdict(at(noisy({ alone: 2.9 })), 'mp4a'),
    { match: false, detail: `${differs}, and its noise-like band at 5.25 to 6.00 kHz follows the render's waveform at 2.9 dB, under 3 dB` }, 'each band on its own');
  assert.match(soundVerdict(at(noisy().slice(0, 5).concat([-1, 0, 0])), 'mp4a').detail, /\(1 blocks, worst 10\.0, no band and 25\.0 dB\)$/, 'no band holds enough of its block');
  // The rest keeps its own waveform too, unless its difference is under the gate:
  // here it holds 1 of a block of 100, and differs from it by 0.2, 27 dB under the block.
  const restOf = (restError) => [100, restError + 9.9, 99, 9.9, 99 * 10 ** -2.5, -1, 0, 0];
  assert.deepEqual(soundVerdict(at(restOf(0.2)), 'mp4a'), { match: false, detail: 'the soundtrack differs from its recipe at 0.000 s: that block decodes 10.0 dB from the render,'
    + ' under the 25 dB floor for AAC, and outside its noise-like bands it follows the render\'s waveform at 7.0 dB, under 10 dB' }, 'a rest 7 dB from its render');
  assert.equal(soundVerdict(at(restOf(0.09)), 'mp4a').match, true, 'a rest 10.5 dB from its render');
  assert.equal(soundVerdict(at([1, 0.101, 1, 0.1, 1e-3, -1, 0, 0]), 'mp4a').match, true, 'a rest silent in the render, with a difference under the gate');
  assert.deepEqual(soundVerdict(at(noisy({ rest: 24.9 })), 'mp4a'), { match: false, detail: differs.replace('10.4', '10.3') }, 'the rest of the block keeps the codec floor');
  assert.equal(soundVerdict(at(noisy({ noise: 0.5, rest: 15.1 })), 'Opus').match, true, 'the Opus floor for the rest of an Opus block');
  assert.deepEqual(soundVerdict(at(noisy({ wave: 2.9 })), 'mp4a'),
    { match: false, detail: 'the soundtrack differs from its recipe at 0.000 s: that block decodes 3.3 dB from the render, under the 25 dB floor for AAC, and its noise-like bands follow the render\'s waveform at 2.9 dB, under 3 dB' });
  assert.deepEqual(soundVerdict(at(noisy({ level: 17.9 })), 'mp4a'),
    { match: false, detail: `${differs}, and its noise-like bands keep the render's levels at 17.9 dB, under 18 dB` });
  assert.deepEqual(soundVerdict(at([1, 0.091, 0, 0, 0]), 'mp4a'), { match: false, detail: differs }, 'a block without noise-like bands keeps the floor');
  // All the error in noise-like bands, the rest a rounding under zero.
  const rounded = soundVerdict(at([1, 0.09, 0.9, 0.09 * (1 + 1e-12), 0]), 'mp4a');
  assert.equal(rounded.match, true, rounded.detail);
  assert.doesNotMatch(rounded.detail, /other bands/, 'and no band needed the noise under it');
  // A block without noise-like bands, 20 dB from its render: the part of its
  // difference under the render's noise leaves it out of the floor, the rest not.
  const tonal = (masked) => [1, 0.01, 0, 0, 0, -1, 0, 0, masked];
  assert.match(soundVerdict(at(tonal(0.007)), 'mp4a').detail, /every block within 25 dB of the render or, in its other bands, 6 dB under the render's own noise \(1 blocks\)$/);
  assert.deepEqual(soundVerdict(at(tonal(0.0065)), 'mp4a'), { match: false, detail: 'the soundtrack differs from its recipe at 0.000 s: that block decodes 20.0 dB from the render, under the 25 dB floor for AAC' });
  // Opus leaves them out too, and names its own mask.
  const opus = [1, 0.08, 0, 0, 0, -1, 0, 0, 0.079];
  assert.equal(soundVerdict(at(opus), 'mp4a').match, true, 'AAC leaves the masked bands out');
  assert.match(soundVerdict(at(opus), 'Opus').detail, /every block within 15 dB of the render or, in its other bands, 3 dB under the render's own noise \(1 blocks\)$/);
  assert.deepEqual(soundVerdict(at([1, 0.08, 0, 0, 0, -1, 0, 0, 0.04]), 'Opus'), { match: false, detail: 'the soundtrack differs from its recipe at 0.000 s: that block decodes 11.0 dB from the render, under the 15 dB floor for Opus' });
  assert.match(soundVerdict(at([1, 0.2, 0, 0, 0, -1, 0, 0, 0.2]), 'mp4a').detail, /and outside its noise-like bands it follows the render's waveform at 7\.0 dB, under 10 dB$/, 'the masked rest still keeps its own waveform');
  const plain = [100, 0.1];
  assert.match(soundVerdict(at(plain, noisy()), 'mp4a').detail, /every block within 25 dB of the render \(worst 30\.0 dB\) or, in its noise-like bands, .* \(1 blocks, worst 10\.0, 10\.0 and 25\.0 dB\)$/);
});

test('a block within 1 dB over the AAC floor is judged by the noise rules too, so a crack\'s onset block reads the same either side of the floor', () => {
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  // A crack's onset block as AAC codes it, of energy 10, its plain figure `db`
  // by how much of the crack it holds: noise-like bands holding 0.6 of it
  // beside an onset, with 0.7 of the difference, their levels 20 dB from the
  // render's. Each difference here lies over the gate.
  const crack = (db) => { const e = 10 ** (1 - db / 10); return [10, e, 6, 0.7 * e, 0.06, -1, 0, 0, 0, 1, -1, 0, 0]; };
  const tone = [100, 0.01];
  const worst = (block) => {
    const heard = soundVerdict(at(tone, block), 'mp4a');
    assert.equal(heard.match, true, heard.detail);
    return /every block within 25 dB of the render \(worst (-?[\d.]+) dB\)/.exec(heard.detail)[1];
  };
  // The same crack's block either side of the floor, as frame phase moves it.
  for (const db of [24.6, 25.16, 25.68, 25.94]) assert.equal(worst(crack(db)), '40.0', `a crack's block at ${db} dB leaves the plain worst to the tone`);
  assert.match(soundVerdict(at(tone, crack(25.5)), 'mp4a').detail, /\(1 blocks, 1 of them within 1 dB over the floor, worst 24\.8, no band and no block away from an onset\), beside an onset 12 dB of its levels under 14 kHz \(1 of those blocks, worst 20\.0 dB\)$/);
  assert.equal(worst(crack(26)), '26.0', 'a block 1 dB over the floor is judged by the floor alone');
  // So a block whose noise-like bands lose their waveform differs just over the floor as it does just under it.
  const lost = (db) => { const e = 10 ** (1 - db / 10); return [10, e, 0.03, 0.02, 1e-3, -1, 0, 0]; };
  assert.deepEqual(soundVerdict(at(lost(25.5)), 'mp4a'), { match: false, detail: 'the soundtrack differs from its recipe at 0.000 s: that block decodes 25.5 dB from the render,'
    + ' within 1 dB over the 25 dB floor for AAC, and its noise-like bands follow the render\'s waveform at 1.8 dB, under 3 dB' });
  assert.match(soundVerdict(at(lost(24.5)), 'mp4a').detail, /under the 25 dB floor for AAC, and its noise-like bands follow the render's waveform at 1\.8 dB, under 3 dB$/);
  assert.equal(soundVerdict(at(lost(26.5)), 'mp4a').match, true, 'over the band, the floor alone');
  // A near block whose noise-like bands keep their waveform still differs when the rest of it does not keep its own.
  const astray = (db) => [10, 10 ** (1 - db / 10), 9.9, 0.001, 0.01, -1, 0, 0, 0, 1];
  assert.match(soundVerdict(at(astray(25.5)), 'mp4a').detail, /within 1 dB over the 25 dB floor for AAC, and outside its noise-like bands it follows the render's waveform at 5\.7 dB, under 10 dB$/);
  assert.equal(soundVerdict(at(astray(26.5)), 'mp4a').match, true, 'over the band, the floor alone');
  // A block with no noise-like band has nothing else to be judged by. Opus takes the same 1 dB over its own floor.
  assert.equal(worst([10, 10 ** -1.55]), '25.5');
  const opus = soundVerdict(at(lost(15.5)), 'Opus');
  assert.equal(opus.match, false, 'an Opus block within 1 dB over its floor is judged by its noise-like bands');
  assert.match(opus.detail, /within 1 dB over the 15 dB floor for Opus/);
  assert.equal(soundVerdict(at(lost(16.5)), 'Opus').match, true, 'an Opus block over the band, by the floor alone');
  assert.deepEqual(SOUND_NEAR_DB, { mp4a: 1, Opus: 1 });
});

test('a near band keeps its own level within 12 dB, and beside an onset the noise-like bands keep theirs together within 12 dB instead of 18', () => {
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  // A block of energy 1, its noise-like bands 0.9 of it, 10 dB from their waveform, their levels `level` dB
  // from the render's; beside an onset or not; its near band 4 holding 0.1 of it, its level `near` dB off.
  const block = ({ level = 25, onset = 0, near = null } = {}) => [1, 0.091, 0.9, 0.09, 0.9 * 10 ** (-level / 10), -1, 0, 0, 0, onset,
    ...(near === null ? [-1, 0, 0] : [4, 0.1, 0.1 * 10 ** (-near / 10)])];
  const differs = 'the soundtrack differs from its recipe at 0.000 s: that block decodes 10.4 dB from the render, under the 25 dB floor for AAC';
  assert.equal(soundVerdict(at(block({ near: 12.1 })), 'mp4a').match, true, 'a near band 12.1 dB from its level');
  assert.deepEqual(soundVerdict(at(block({ near: 11.9 })), 'mp4a'),
    { match: false, detail: `${differs}, and its band at 3.00 to 3.75 kHz, nearly noise-like, keeps the render's level at 11.9 dB, under 12 dB` });
  assert.deepEqual(soundVerdict(at(block({ level: 15 })), 'mp4a'), { match: false, detail: `${differs}, and its noise-like bands keep the render's levels at 15.0 dB, under 18 dB` });
  assert.deepEqual(soundVerdict(at(block({ level: 15, onset: 1 })), 'mp4a'), { match: true, detail: 'the AAC soundtrack decodes to its recipe\'s 1024 samples, every block within 25 dB of the render'
    + ' or, in its noise-like bands, within 3 dB of its waveform, together and in each band under 14 kHz within 25 dB of its block, and 18 dB of its levels (1 blocks, worst 10.0, no band and no block away from an onset),'
    + ' beside an onset 12 dB of its levels under 14 kHz (1 of those blocks, worst 15.0 dB)' });
  assert.deepEqual(soundVerdict(at(block({ level: 11.9, onset: 1 })), 'mp4a'),
    { match: false, detail: `${differs}, and beside an onset its noise-like bands under 14 kHz keep the render's levels at 11.9 dB, under 12 dB` });
  assert.match(soundVerdict(at(block(), block({ level: 20, onset: 1 })), 'mp4a').detail, /\(2 blocks, worst 10\.0, no band and 25\.0 dB\), beside an onset 12 dB of its levels under 14 kHz \(1 of those blocks, worst 20\.0 dB\)$/);
  // Beside an onset with every noise-like band above 14 kHz, compareSound judged no level: the verdict says so.
  assert.match(soundVerdict(at(block({ onset: 2 })), 'mp4a').detail, /\(1 blocks, worst 10\.0, no band and no block away from an onset\), beside an onset 12 dB of its levels under 14 kHz \(1 with no noise-like band under 14 kHz, so no level judged\)$/);
  assert.match(soundVerdict(at(block({ level: 20, onset: 1 }), block({ level: 5, onset: 2 })), 'mp4a').detail, /beside an onset 12 dB of its levels under 14 kHz \(1 of those blocks, worst 20\.0 dB; 1 with no noise-like band under 14 kHz, so no level judged\)$/);
});

test('in an AAC film, a quiet block beside a block 12 dB or more louder matches where its difference lies 30 dB under that block, as AAC spreads a grain\'s noise into it', () => {
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  // Blocks of the AAC film of tests/fixtures/grain-film.cjs as installed Edge
  // 154 decoded them: a 20 ms grain's loudest block, the block after it, where
  // only its end and the codec's noise sound, and silence; then a 50 ms grain's.
  const twenty = [[97.26, 0.1164, 3.824, 0.008675, 0.0004669, 3, 1.734, 0.005681, 0.1077, 0, 4, 2.067, 0.0004192],
    [0.1845, 0.002697, 0.006041, 0.00006517, 0.000022, -1, 0, 0, 0, 1, -1, 0, 0], [0, 7.513e-9, 0, 0, 0, -1, 0, 0, 0, 2, -1, 0, 0]];
  const fifty = [[28.4, 0.01513, 0.01688, 0.0003964, 0.00007851, -1, 0, 0, 0.01473, 0, -1, 0, 0],
    [0.8482, 0.007793, 0.00751, 0.00002237, 0.00001092, -1, 0, 0, 0, 1, -1, 0, 0], [72.07, 0.002207, 0.02267, 0.00003512, 1.433e-7, -1, 0, 0, 0.002172, 0, -1, 0, 0]];
  const film = soundVerdict(at(...twenty, ...fifty), 'mp4a');
  assert.equal(film.match, true, film.detail);
  assert.match(film.detail, / or, beside a block 12 dB or more louder, differing 30 dB or more under it, whose noise AAC spreads \(2 blocks\)$/);
  // Judged as before, the film differed at the 20 ms grain's quiet block.
  const before = 'the soundtrack differs from its recipe at 0.021 s: that block decodes 18.3 dB from the render, under the 25 dB floor for AAC';
  assert.deepEqual(SOUND_SPILL_DB, { under: { mp4a: 30, Opus: 25 }, louder: 12 });
  assert.equal(soundVerdict(at(...twenty), 'Opus').match, true, 'over the Opus floor of 15 dB');
  // The quiet block `louder` dB under the loud one, its difference `difference` dB under it.
  const quiet = (difference, louder) => [twenty[0], [97.26 * 10 ** (-louder / 10), 97.26 * 10 ** (-difference / 10), 0, 0, 0], twenty[2]];
  assert.equal(soundVerdict(at(...quiet(26, 13)), 'Opus').match, true, 'Opus takes 25 dB');
  assert.deepEqual(soundVerdict(at(...quiet(24, 13)), 'Opus'), { match: false, detail: before.replace('18.3', '11.0').replace('25 dB floor for AAC', '15 dB floor for Opus') }, 'its difference 24 dB under the loud block');
  assert.equal(soundVerdict(at(...quiet(31, 13)), 'mp4a').match, true);
  assert.deepEqual(soundVerdict(at(...quiet(29, 13)), 'mp4a'), { match: false, detail: before.replace('18.3', '16.0') }, 'its difference 29 dB under the loud block');
  assert.deepEqual(soundVerdict(at(...quiet(35, 11)), 'mp4a'), { match: false, detail: before.replace('18.3', '24.0') }, 'the loud block 11 dB over its render');
  assert.deepEqual(soundVerdict(at(quiet(35, 13)[1], ...quiet(35, 13)), 'mp4a').match, true, 'a loud block after it counts too');
});

test('an Opus film of ambience grains replays: its bands beside an onset judged by the sparse-noise rules, and a grain\'s noise in the quiet block beside it 25 dB under that block', () => {
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  // Blocks of the Opus films of tests/fixtures/grain-film.cjs as installed Edge
  // 155 decoded them. At seed 3, 3.627 to 3.669 s: grains chirping over a faint
  // bed, the middle block between two only 10.3 dB louder, judged without the
  // sparse-noise rules, as an Opus film was judged before, then with them.
  const plain = [[22.29, 0.2498, 15.89, 0.2205, 0.0137, 4, 1.093, 0.05601, 0.02933, 0, -1, 0, 0],
    [2.064, 0.1031, 2.06, 0.1031, 0.01335, 8, 0.01404, 0.02335, 0, 0, -1, 0, 0],
    [18.53, 0.07851, 14.3, 0.07012, 0.00124, 4, 0.07037, 0.006824, 0.008394, 0, -1, 0, 0]];
  const sparse = [[22.29, 0.2498, 22.29, 0.2498, 0.01417, 3, 6.405, 0.02933, 0, 1, 3, 6.405, 0.0004788],
    [2.064, 0.1031, 2.06, 0.1031, 0.01338, -1, 0, 0, 0, 1, -1, 0, 0],
    [18.53, 0.07851, 18.53, 0.07851, 0.001613, 3, 4.226, 0.008394, 0, 1, 3, 4.226, 0.0003768]];
  assert.deepEqual(soundVerdict(at(...plain), 'Opus'), { match: false, detail: 'the soundtrack differs from its recipe at 0.021 s: that block decodes 13.0 dB from the render, under the 15 dB floor for Opus, and its noise-like band at 6.00 to 6.75 kHz follows the render\'s waveform at -2.2 dB, under 3 dB' });
  // At seed 1, 8.789 to 8.832 s, and at seed 6, 9.707 to 9.749 s: a quiet block
  // between two grains with no bed, its difference 42.7 and 28.2 dB under the
  // louder of them, the second the least of any of those films.
  const spread = [[40.38, 0.01318, 0.01516, 0.00002812, 0.000002022, -1, 0, 0, 0.01316, 0, -1, 0, 0],
    [0.01703, 0.00218, 0.0006069, 0.00003633, 0.000004131, -1, 0, 0, 0, 1, -1, 0, 0],
    [38.05, 0.003698, 0.01309, 0.000007371, 6.789e-7, -1, 0, 0, 0.00369, 0, -1, 0, 0]];
  const least = [[32.91, 0.1883, 32.91, 0.1883, 0.003157, 3, 0.1976, 0.003851, 0, 1, 3, 0.1976, 0.00002729],
    [0.3351, 0.05018, 0.008655, 0.00004807, 0.00000278, -1, 0, 0, 0, 1, -1, 0, 0],
    [30.7, 0.006751, 30.04, 0.006525, 0.003055, -1, 0, 0, 0.0002252, 1, -1, 0, 0]];
  const film = soundVerdict(at(...sparse, ...spread, ...least), 'Opus');
  assert.equal(film.match, true, film.detail);
  assert.match(film.detail, /, beside an onset 12 dB of its levels under 14 kHz \(1 of those blocks, worst \d+\.\d dB\) or, beside a block 12 dB or more louder, differing 25 dB or more under it, whose noise Opus spreads \(2 blocks\)$/);
  // The same blocks as AAC, whose rule takes 30 dB, still differ at the least.
  assert.deepEqual(soundVerdict(at(...least), 'mp4a'), { match: false, detail: 'the soundtrack differs from its recipe at 0.021 s: that block decodes 8.2 dB from the render, under the 25 dB floor for AAC' });
  // The quiet block's difference twice as loud, 25.2 dB under, still passes; four times, 22.2 dB under, differs.
  const louder = (k) => [least[0], [least[1][0], least[1][1] * k, ...least[1].slice(2)], least[2]];
  assert.equal(soundVerdict(at(...louder(2)), 'Opus').match, true);
  assert.deepEqual(soundVerdict(at(...louder(4)), 'Opus'), { match: false, detail: 'the soundtrack differs from its recipe at 0.021 s: that block decodes 2.2 dB from the render, under the 15 dB floor for Opus' });
});

test('a grain\'s coding noise in the quiet block after it replays as AAC, and a moved grain or louder noise there still differs', async () => {
  // Grains alone: a 20 ms sine at 1800 Hz rising over 1 ms and falling to
  // -60 dB, then out over 5 ms, starting 200 samples into every fourth block,
  // so its faint end rings into the next. The film adds noise over the whole
  // block after each grain's loudest one, `under` dB under that block, as AAC
  // spread a grain's noise.
  const period = 4 * SOUND_BLOCK, start = 200;
  const grains = (shift = 0) => signal(48000, (i, c) => {
    const t = (i % period) - start - shift;
    return t < 0 || t >= 1200 ? 0 : (0.3 - 0.05 * c) * Math.min(1, t / 48, (1200 - t) / 240) * Math.exp((-Math.log(1000) * Math.min(t, 960)) / 960) * Math.sin((2 * Math.PI * 1800 * t) / 48000);
  });
  // The noise is set against the render as the export levels and limits it.
  const rendered = grains(), noise = [0, 1].map((c) => whiteNoise(48000, 30 + c));
  const loud = levelled(rendered).reduce((e, x) => e + x.subarray(0, SOUND_BLOCK).reduce((a, v) => a + v * v, 0), 0);
  const film = (under, from = grains()) => levelled(from).map((x, c) => x.map((v, i) => v
    + ((i % period) >= SOUND_BLOCK && (i % period) < 2 * SOUND_BLOCK ? Math.sqrt((3 * loud * 10 ** (-under / 10)) / (2 * SOUND_BLOCK)) * noise[c][i] : 0)));
  const own = await soundInPage({ rendered, decoded: film(40) });
  const heard = soundVerdict(own, 'mp4a');
  assert.equal(heard.match, true, heard.detail);
  assert.match(heard.detail, /, whose noise AAC spreads \(12 blocks\)$/);
  assert.match(soundVerdict(own, 'Opus').detail, /, whose noise Opus spreads \(12 blocks\)$/);
  for (const [what, decoded] of [['the noise 24 dB under the grain', film(24)], ['the grains 1 ms late', film(40, grains(48))]]) {
    const s = await soundInPage({ rendered, decoded });
    for (const codec of ['mp4a', 'Opus']) {
      const other = soundVerdict(s, codec);
      assert.equal(other.match, false, `${what}, ${codec}: ${other.detail}`);
    }
  }
});

/**
 * A page served by check-browser's loopback server with `file`: `run`
 * evaluates each message in a context of its own whose fetch resolves against
 * the page's address, and records each message's length.
 */
async function pageFor(t, file) {
  const vm = require('node:vm');
  const { servePage } = require('../tools/check-browser.js');
  const server = await servePage('<title>replay</title>', file);
  t.after(() => server.close());
  const page = vm.createContext({ window: {}, fetch: (url) => fetch(new URL(url, server.url)) });
  const sent = [];
  const run = async (client, expression) => { sent.push(expression.length); return vm.runInContext(expression, page); };
  return { server, page, sent, run };
}

test('a replayed file reaches the page whole in one fetch from the loopback server, not in DevTools messages', async (t) => {
  const bytes = new Uint8Array(5 * 1024 * 1024 + 7).map((_, i) => (i * 131 + (i >> 9)) & 255);
  const { server, page, sent, run } = await pageFor(t, bytes);
  await sendBytes(null, bytes, run);
  assert.ok(Buffer.from(page.window.__replayBytes).equals(Buffer.from(bytes)), 'the page holds every byte, in order');
  assert.equal(sent.length, 1, 'one message');
  assert.ok(sent[0] < 200, 'which carries none of the file');
  // The server still serves nothing else, and the file only to GET.
  assert.equal((await fetch(server.url + 'package.json')).status, 404);
  assert.equal((await fetch(server.url + 'file', { method: 'POST' })).status, 404);
  // A page served without the file receives none of it, and the replay stops.
  const bare = await pageFor(t, null);
  await assert.rejects(sendBytes(null, bytes, bare.run), /^Error: replay: the page received 0 of the file's 5242887 bytes$/);
});

test('every page function refuses a piece name that is not its own the same way', async () => {
  const vm = require('node:vm');
  const window = { __artifex: { examples: Object.assign(Object.create({ inherited: {} }), { tone: {} }), piece: require('../core/piece.js') } };
  for (const f of [compareFilm, compareSound, comparePng, compareWebm]) {
    for (const name of ['constructor', 'inherited', 'missing']) {
      await assert.rejects(vm.runInNewContext(`(${f})(new Uint8Array(0), ${JSON.stringify({ piece: name })}, [], [])`, { window }),
        (e) => e.message === 'replay: the page has no piece named ' + JSON.stringify(name), f.name + ' refuses ' + name);
    }
  }
});

test('a soundtrack block is judged against its codec floor unless the difference is under the gate', () => {
  assert.deepEqual(SOUND_FLOOR_DB, { mp4a: 25, Opus: 15 });
  assert.equal(SOUND_GATE_DB, -60);
  const n = SOUND_BLOCK * 2;
  // Per block: the rendered energy and the difference's, over both channels.
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  const db = (snr, error) => [error * 10 ** (snr / 10), error];
  const loud = n * 10 ** (-40 / 10);
  assert.equal(soundVerdict(at(db(30, loud), db(20, loud)), 'Opus').match, true, 'Opus passes a block at 20 dB');
  assert.deepEqual(soundVerdict(at(db(30, loud), db(20, loud)), 'mp4a'),
    { match: false, detail: 'the soundtrack differs from its recipe at 0.021 s: that block decodes 20.0 dB from the render, under the 25 dB floor for AAC' });
  const quiet = n * 10 ** (-61 / 10);
  assert.equal(soundVerdict(at(db(30, loud), [quiet / 100, quiet]), 'mp4a').match, true, 'a difference under -60 dBFS is left to the codec');
  assert.deepEqual(soundVerdict(at([0, loud]), 'mp4a'),
    { match: false, detail: 'the soundtrack differs from its recipe at 0.000 s: the render is silent in that block and the film is not' },
    'sound where the recipe is silent');
});

test('a verdict says a silent render or an exact match in words, never as an infinite dB', async (t) => {
  const at = (block) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK, SOUND_BLOCK], blocks: [block] });
  const start = 'the soundtrack differs from its recipe at 0.000 s: ';
  // Energy 1 with noise-like bands holding `noise` of it, `waveError` of
  // difference inside them and `envelope` of level error, `band` naming the
  // worst band; 0.01 of difference outside them lies 0.007 under the render's
  // noise, so the block passes.
  const exact = (noise, waveError, envelope, band = [-1, 0, 0]) => [1, 0.01 + waveError, noise, waveError, envelope, ...band, 0.007];
  await t.test('the render is silent in a block that differs', () => {
    const heard = soundVerdict(at([0, 1]), 'mp4a');
    assert.deepEqual(heard, { match: false, detail: start + 'the render is silent in that block and the film is not' });
    assert.doesNotMatch(heard.detail, /Infinity/);
  });
  await t.test('the render holds nothing outside its noise-like bands and the rest differs', () => {
    // The whole block is noise-like, and the difference outside it, 0.003, is above the gate.
    const heard = soundVerdict(at([1, 0.013, 1, 0.01, 1e-3, -1, 0, 0]), 'mp4a');
    assert.deepEqual(heard, { match: false, detail: start + 'that block decodes 18.9 dB from the render, under the 25 dB floor for AAC, and outside its noise-like bands the render is silent and the film is not' });
    assert.doesNotMatch(heard.detail, /Infinity/);
  });
  await t.test('the noise-like bands and their levels match exactly', () => {
    const heard = soundVerdict(at(exact(0.5, 0, 0)), 'mp4a');
    assert.equal(heard.match, true, heard.detail);
    assert.match(heard.detail, /\(1 blocks, worst no difference, no band and no difference\)/);
    assert.doesNotMatch(heard.detail, /Infinity/);
  });
  await t.test('a noise-like band matches exactly', () => {
    const heard = soundVerdict(at(exact(0.5, 0, 0.5 * 10 ** -2.5, [7, 0.25, 0])), 'mp4a');
    assert.equal(heard.match, true, heard.detail);
    assert.match(heard.detail, /\(1 blocks, worst no difference, no difference and 25\.0 dB\)/);
    assert.doesNotMatch(heard.detail, /Infinity/);
  });
});

test('a film and its piece must agree on whether there is a soundtrack, in a codec the export writes', async (t) => {
  const dir = scratch(t);
  const silent = loadExternal(fixturePiece(dir), dir).piece;
  const voiced = validate({ ...silent, sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const aac = await filmOf(voiced);
  assert.deepEqual(soundPlan(aac, voiced), { codec: 'mp4a' });
  assert.deepEqual(soundPlan(await filmOf(voiced, { aac: false }), voiced), { codec: 'Opus' });
  assert.equal(soundPlan(await filmOf(silent), silent), null, 'a film without sound replays as before');
  assert.deepEqual(soundPlan(await filmOf(silent), voiced), { match: false, detail: 'the film carries no soundtrack and replay-fixture declares one' });
  assert.deepEqual(soundPlan(aac, silent), { match: false, detail: 'the film carries a soundtrack and replay-fixture declares none' });
  const other = Buffer.from(aac);
  other.write('ac-3', other.indexOf('mp4a'), 'latin1');
  assert.deepEqual(soundPlan(new Uint8Array(other), voiced), { match: false, detail: 'the film\'s soundtrack is "ac-3", and the export writes AAC or Opus' });
});

test('a film whose pictures match still differs by its soundtrack, and pictures are named first', () => {
  const rows = [{ frame: 0, psnr: 45, neighbours: [] }];
  const heard = { match: true, detail: 'the AAC soundtrack decodes to its recipe\'s 96 samples, every block within 25 dB of the render (worst 30.0 dB)' };
  assert.deepEqual(replayVerdict(rows, heard), {
    match: true, detail: '1 frames each within 30 dB of their redraw (worst 45 dB) and none taken from another frame; ' + heard.detail,
  });
  const lost = { match: false, detail: 'the film carries no soundtrack and tone declares one' };
  assert.deepEqual(replayVerdict(rows, lost), lost);
  assert.match(replayVerdict([{ frame: 0, psnr: 12, neighbours: [] }], lost).detail, /^frame 0 decodes at 12 dB/);
});

test('a file drawn from a saved session is drawn again from the session beside it, and refused by name with another log, ticks or piece, or no session', async (t) => {
  const play = require('../core/play.js');
  const dir = scratch(t);
  // The play fixture claiming vector output, so its frames replay as SVG in Node.
  const modulePath = path.join(dir, 'vector-game.cjs');
  fs.writeFileSync(modulePath, `module.exports = Object.assign({}, require(${JSON.stringify(path.join(ROOT, 'tools', 'fixtures', 'play-piece.cjs'))}), { outputs: ['raster', 'vector'] });\n`);
  const { piece } = loadExternal(modulePath, dir);
  const s = play.session(piece, 2);
  s.advance([{ kind: 'down', x: 40, y: 50 }]);
  for (let i = 0; i < 5; i++) s.advance([]);
  const saved = JSON.parse(JSON.stringify(s.save()));
  // Each case in its own folder: the file, and beside it the session `session` as text, or none.
  const drawn = (name, session, film = play.film(piece, saved, 'game.session.json')) => {
    const where = path.join(dir, name);
    fs.mkdirSync(where);
    if (session !== null) fs.writeFileSync(path.join(where, 'game.session.json'), typeof session === 'string' ? session : JSON.stringify(session));
    const file = path.join(where, 'game.svg');
    fs.writeFileSync(file, renderVector(film, { t: 1 }).svg);
    return { file, beside: slash(path.join(where, 'game.session.json')) };
  };
  const ok = await replay(drawn('kept', saved).file, { piece: modulePath, cwd: dir });
  assert.equal(ok.match, true, ok.detail);
  assert.deepEqual(ok.manifest.session, { hz: 60, ticks: 6, digest: play.digest(saved.log), file: 'game.session.json' });
  const refused = async (name, session, pattern, film) => {
    const { file, beside } = drawn(name, session, film);
    await assert.rejects(replay(file, { piece: modulePath, cwd: dir }), (e) => pattern(beside).test(e.message));
  };
  const moved = { ...saved, log: [[1, 'down', 41, 50]] };
  await t.test('another log', () => refused('moved', moved, (beside) => new RegExp('^replay: the file was drawn from a session whose log has digest "' + play.digest(saved.log) + '", and ' + beside + ' holds another log, digest ' + play.digest(moved.log) + '; replay it beside the session it was played from$')));
  await t.test('other ticks', () => refused('longer', { ...saved, ticks: 7 }, (beside) => new RegExp('^replay: the file was drawn from 6 ticks of its session, and ' + beside + ' holds 7$')));
  await t.test('another piece', () => refused('other', { ...saved, piece: 'other' }, (beside) => new RegExp('^replay: ' + beside + ': session: the session is of piece "other", not play-piece$')));
  await t.test('not JSON', () => refused('broken', '{', (beside) => new RegExp('^replay: ' + beside + ' is not a session: ')));
  await t.test('no session beside it', () => refused('missing', null, (beside) => new RegExp('^replay: the file was drawn from the session game\\.session\\.json, and no file of that name is beside it at ' + beside + '; put the session file there$')));
  await t.test('no session named', () => refused('unnamed', saved, () => /^replay: the file was drawn from a session and names no session file, \{"hz":60,"ticks":6,"digest":"fnv1a32:[0-9a-f]{8}"\}; artifex film and artifex still with --session make one that replay can check$/, play.film(piece, saved)));
});

test('a PNG from the page is checked against its scale, size and playhead before any browser starts', async (t) => {
  const dir = scratch(t);
  const modulePath = fixturePiece(dir);
  const { piece } = loadExternal(modulePath, dir);
  const heads = playheads(piece);
  const recipe = { ...solve(piece, 9).manifest, t: heads[5], scale: 2 };
  const saved = pngWithManifest(png(64, 48), recipe);
  const { type, manifest } = manifestOf(saved);
  assert.equal(type, 'png');
  assert.deepEqual(manifest, recipe, 'the page\'s iTXt recipe, scale included');
  assert.deepEqual(pngPlan(saved, manifest, piece), { heads, at: 5, frames: [4, 5, 6] }, 'its own frame and both neighbours');
  assert.throws(() => pngPlan(pngWithManifest(png(32, 24), recipe), manifest, piece), /the PNG is 32 x 24 and replay-fixture at scale 2 draws 64 x 48/);
  assert.throws(() => pngPlan(saved, { ...manifest, scale: undefined }, piece), /names no scale it was drawn at/);
  assert.throws(() => pngPlan(saved, { ...manifest, t: 0.5 }, piece), /the PNG's playhead 0\.5 is not a frame of replay-fixture/);
  // A still has one frame, and no neighbours to be mistaken for.
  assert.deepEqual(pngPlan(png(32, 24), { scale: 1, t: 0 }, { ...piece, time: null }).frames, [0]);
});

test('a PNG matches when identical to its redraw, or within the floor and closest to its own frame', () => {
  const row = (frame, psnr, pixels, max = pixels ? 1 : 0) => ({ frame, psnr, pixels, max });
  const size = { w: 64, h: 48 };
  assert.equal(PNG_FLOOR_DB, 40);
  assert.deepEqual(pngVerdict([row(4, 30, 900), row(5, 99, 0), row(6, 99, 0)], 5, size), { match: true, detail: '64 x 48 pixels, identical to the redraw' },
    'a held frame is identical to its neighbour too');
  assert.deepEqual(pngVerdict([row(5, 52.1, 6, 3), row(6, 31, 800)], 5, size),
    { match: true, detail: '6 pixels differ from the redraw, by up to 3 levels: 52.1 dB, and closest to its own frame' });
  assert.deepEqual(pngVerdict([row(5, 39.99, 70, 40)], 5, size),
    { match: false, detail: '70 pixels differ from the redraw, by up to 40 levels: 39.99 dB, under the 40 dB floor' });
  assert.deepEqual(pngVerdict([row(4, 60, 3), row(5, 45, 5)], 5, size),
    { match: false, detail: 'the PNG looks more like frame 4 (60 dB) than its own frame 5 (45 dB)' });
});

// How the neighbour rule of a PNG replay can fail on a GPU canvas, where one list of draw calls
// rasters a few pixels apart from one draw to the next:
// F1 A correct PNG of a held frame fails because noise put a neighbour's redraw closer.
// F2 A neighbour with a real change in few pixels is taken for noise.
// F3 A neighbour with a faint change over many pixels is taken for noise.
// F4 A neighbour is judged by the step on the other side of the frame.
// F5 A match on a held frame claims the PNG is closest to its own frame.
// F6 comparePng does not measure each redraw against the one before it.
// F7 A row with no measured step counts as noise.
const heldRow = (frame, psnr, pixels, step) => ({ frame, psnr, pixels, max: 1, ...(step && { step }) });
const millionPixels = { w: 1000, h: 1000 };

test('PNG replay bounds the saved frame itself even at high PSNR', () => {
  const check = (pixels, max) => pngVerdict([{ frame: 0, psnr: 75, pixels, max }], 0, millionPixels).match;
  assert.equal(check(2000, 4), true);
  assert.equal(check(2001, 1), false);
  assert.equal(check(1, 5), false);
  // The limits are what a GPU usually varies, not proof that something changed the file.
  assert.deepEqual(pngVerdict([{ frame: 0, psnr: 75, pixels: 3000, max: 6 }], 0, millionPixels),
    { match: false, detail: '3000 pixels differ from the redraw, by up to 6 levels, more than a GPU usually varies by itself (4 levels on 0.2% of pixels)' });
});

test('browser replay refuses a failed build before decoding or drawing', async () => {
  const piece = {
    validate: (p) => p, atBox: (p) => p,
    solve: () => ({ stages: { error: { stage: 'layout', message: 'bad input' } } }),
  };
  const window = { __artifex: { examples: { broken: {} }, piece } };
  for (const compare of [comparePng, compareFilm, compareWebm, compareSound]) {
    const run = require('node:vm').runInNewContext(`(${compare})`, { window });
    await assert.rejects(run(null, { piece: 'broken' }), /replay: build stage "layout" threw: bad input/, compare.name);
  }
});

test('F1 guard: a held frame whose neighbour is closer only by GPU noise matches', () => {
  const verdict = pngVerdict([heldRow(4, 106, 2), heldRow(5, 99, 18, { pixels: 2000, max: 4 }), heldRow(6, 103, 6, { pixels: 12, max: 1 })], 5, millionPixels);
  assert.equal(verdict.match, true, verdict.detail);
});

test('F2 guard: a neighbour changed past the noise level in few pixels still fails the PNG', () => {
  const verdict = pngVerdict([heldRow(4, 60, 3), heldRow(5, 45, 20, { pixels: 3, max: 5 })], 5, millionPixels);
  assert.deepEqual(verdict, { match: false, detail: 'the PNG looks more like frame 4 (60 dB) than its own frame 5 (45 dB)' });
});

test('F3 guard: a neighbour changed faintly over more pixels than noise touches still fails the PNG', () => {
  const verdict = pngVerdict([heldRow(4, 60, 3), heldRow(5, 45, 20, { pixels: 2001, max: 1 })], 5, millionPixels);
  assert.equal(verdict.match, false, verdict.detail);
});

test('F4 guard: each neighbour is judged by the step between it and the frame', () => {
  const noiseBefore = pngVerdict([heldRow(4, 50, 3), heldRow(5, 45, 20, { pixels: 2, max: 1 }), heldRow(6, 60, 3, { pixels: 900, max: 80 })], 5, millionPixels);
  assert.match(noiseBefore.detail, /looks more like frame 6/);
  const noiseAfter = pngVerdict([heldRow(4, 60, 3), heldRow(5, 45, 20, { pixels: 900, max: 80 }), heldRow(6, 50, 3, { pixels: 2, max: 1 })], 5, millionPixels);
  assert.match(noiseAfter.detail, /looks more like frame 4/);
});

test('F5 guard: a match on a held frame says its neighbours differ only by GPU noise', () => {
  const held = pngVerdict([heldRow(4, 106, 2), heldRow(5, 99, 18, { pixels: 2, max: 1 })], 5, millionPixels);
  assert.equal(held.detail, '18 pixels differ from the redraw, by up to 1 levels: 99 dB, on a held frame whose neighbours differ only by GPU noise');
  const moving = pngVerdict([heldRow(4, 50, 2), heldRow(5, 99, 18, { pixels: 900, max: 80 })], 5, millionPixels);
  assert.equal(moving.detail, '18 pixels differ from the redraw, by up to 1 levels: 99 dB, and closest to its own frame');
});

test('F6 guard: comparePng measures each redraw against the one before it', async () => {
  const vm = require('node:vm');
  // Four pixels. Frame 1 moves one channel of one pixel by 3 from frame 0; frame 2 moves two pixels by 9 from frame 1.
  const pictures = { 0: [10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40, 40, 255] };
  pictures[1] = pictures[0].slice(); pictures[1][0] = 13;
  pictures[2] = pictures[1].slice(); pictures[2][4] = 29; pictures[2][8] = 39;
  const context = () => ({
    frame: null,
    drawImage() {},
    getImageData() { return { data: Uint8ClampedArray.from(pictures[this.frame ?? 1]) }; },
  });
  const window = { __artifex: {
    examples: { held: {} },
    piece: { validate: (p) => ({ ...p, size: { w: 2, h: 2 } }), atBox: (p) => p, solve: () => ({}) },
    render: { drawFrame(g, p, solved, head) { g.frame = head; } },
  } };
  const globals = { window, Blob, createImageBitmap: async () => ({}), document: { createElement: () => ({ getContext: context }) } };
  const rows = await vm.runInNewContext(`(${comparePng})(new Uint8Array(0), { piece: 'held', scale: 1 }, [0, 1, 2], [0, 1, 2])`, globals);
  assert.deepEqual(JSON.parse(JSON.stringify(rows.map((r) => r.step ?? null))), [null, { pixels: 1, max: 3 }, { pixels: 2, max: 9 }]);
});

test('F7 guard: a neighbour with no measured step is not taken for noise', () => {
  const verdict = pngVerdict([heldRow(4, 60, 3), heldRow(5, 45, 20)], 5, millionPixels);
  assert.equal(verdict.match, false, verdict.detail);
});

test('a WebM from the page is checked like a film, and each frame is sought within its own block', async (t) => {
  const dir = scratch(t);
  const modulePath = fixturePiece(dir);
  const { piece } = loadExternal(modulePath, dir);
  // The recorder's clock: frame 1 came late and frame 2 right after it, so
  // (i + 0.5) / hz would seek frame 1 at 125 ms, inside frame 2's block.
  const times = [0, 40, 60, 250, 333, 417, 500, 583, 667, 750, 833, 917];
  const recipe = { ...solve(piece, 9).manifest, film: { frames: 12, hz: 12, loop: false, scale: 1 } };
  const saved = webmWithManifest(webmWithDuration(webm(times), 1), recipe);
  const { type, manifest } = manifestOf(saved);
  assert.equal(type, 'webm');
  assert.deepEqual(manifest, recipe, 'the page\'s Tags recipe, frame grid included');
  const plan = webmPlan(saved, manifest, piece);
  assert.deepEqual(plan.frames, Array.from({ length: 12 }, (_, i) => i));
  assert.equal(plan.seeks[1], 0.05, 'midway between frame 1\'s block and frame 2\'s');
  plan.frames.forEach((i, n) => assert.ok(plan.seeks[n] * 1000 > times[i] && (i === 11 || plan.seeks[n] * 1000 < times[i + 1]), `frame ${i} is sought inside its own block`));
  assert.ok((1 + 0.5) / 12 * 1000 >= times[2], 'the frame grid alone would have landed on frame 2');
  const tagged = (bytes) => webmWithManifest(webmWithDuration(bytes, 1), recipe);
  assert.throws(() => webmPlan(tagged(webm(times.slice(0, 11))), manifest, piece), /the film holds 11 of the 12 frames its manifest names/);
  assert.throws(() => webmPlan(tagged(webm(times, 64, 48)), manifest, piece), /the film is 64 x 48 and replay-fixture at scale 1 draws 32 x 24/);
  assert.throws(() => webmPlan(saved, { ...manifest, film: { ...manifest.film, hz: 24 } }, piece), /the film's frame grid has hz 24 and replay-fixture now has 12/);
  assert.throws(() => webmPlan(saved, manifest, { ...piece, time: null }), /the file is a film and replay-fixture is now a still/);
});

test('a film may take 60 seconds to compare, and 250 ms for each frame that judging it can draw, unless --timeout-ms says how long', async (t) => {
  const dir = scratch(t), modulePath = fixturePiece(dir), { piece } = loadExternal(modulePath, dir);
  const recipe = { ...solve(piece, 9).manifest, film: { frames: 12, hz: 12, loop: false, scale: 1 } };
  const webmFile = path.join(dir, 'a.webm'), mp4File = path.join(dir, 'a.mp4');
  fs.writeFileSync(webmFile, webmWithManifest(webmWithDuration(webm(Array.from({ length: 12 }, (_, i) => Math.round(i * 1000 / 12))), 1), recipe));
  const voiced = voicedPiece(dir, 'limit', false);
  fs.writeFileSync(mp4File, await filmOf(loadExternal(voiced, dir).piece));
  const given = async (file, module, browser) => {
    let options = null;
    await assert.rejects(replay(file, { piece: module, browser, withEdge: async (page, asked) => { options = asked; throw new Error('opened'); } }), /opened/);
    return options.timeoutMs;
  };
  const frames = manifestOf(fs.readFileSync(mp4File)).manifest.film.frames;
  for (const [file, module, count] of [[webmFile, modulePath, 12], [mp4File, voiced, frames]]) {
    const limit = 60000 + 250 * mostDrawn(filmFrames(count));
    assert.deepEqual([await given(file, module), await given(file, module, {}), await given(file, module, { timeoutMs: 5000 })], [limit, limit, 5000], path.basename(file));
  }
});

test('a film of blank frames the browser stops seeking at frame 7 is a named mismatch, not a timeout', async () => {
  const vm = require('node:vm');
  const hz = 12, heads = Array.from({ length: 12 }, (_, i) => i / hz);
  // The page's 10 s wait for a seek runs out only when the element ignores the
  // seek, so no clock races the stand-in's seeks under load.
  let expire = null;
  // Every frame decodes blank and every redraw is blank, as a piece that starts
  // dark draws; the element never reports seeking to frame 7, as Edge did.
  const video = () => {
    const v = { videoWidth: 32, videoHeight: 24 };
    Object.defineProperties(v, {
      src: { get: () => 'blob:film', set() { setTimeout(() => v.onloadeddata(), 0); } },
      currentTime: { get: () => v.time, set(s) { v.time = s; setTimeout(Math.floor(s * hz) !== 7 ? () => v.onseeked() : expire, 0); } },
    });
    return v;
  };
  const canvas = () => ({ getContext: () => ({ clearRect() {}, drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }) });
  const api = { examples: { a: { name: 'a', time: { hz } } }, piece: { validate: (p) => p, atBox: (p) => p, solve: () => ({}) }, render: { playheads: () => heads, drawFrame() {} } };
  const recipe = JSON.stringify({ piece: 'a', seed: 1, film: { scale: 1 } });
  const frames = heads.map((_, i) => i), seeks = frames.map((i) => (i + 0.5) / hz);
  for (const [name, call] of [['compareFilm', `${withSeekFrame(compareFilm)}(new Uint8Array(3), ${recipe}, ${JSON.stringify(frames)}, 0)`],
    ['compareWebm', `${withSeekFrame(compareWebm)}(new Uint8Array(3), ${recipe}, ${JSON.stringify(frames)}, ${JSON.stringify(seeks)}, ${JSON.stringify(heads)})`]]) {
    const globals = {
      window: { __artifex: api }, VideoFrame: class { constructor(source) { this.timestamp = Math.floor(source.time * hz) * 1e6 / hz; } close() {} }, Blob, clearTimeout,
      setTimeout: (fn, ms) => (ms === 10000 ? (expire = fn, null) : setTimeout(fn, ms)),
      URL: { createObjectURL: () => 'blob:film', revokeObjectURL() {} },
      document: { createElement: (tag) => (tag === 'video' ? video() : canvas()) },
    };
    const rows = JSON.parse(JSON.stringify(await vm.runInNewContext(call, globals)));
    assert.deepEqual(rows.map((r) => [r.frame, r.psnr]), [...frames.slice(0, 7).map((i) => [i, 99]), [7, undefined]], name + ' stops at the frame it cannot seek');
    assert.deepEqual(rows[7], { frame: 7, seekTimeoutMs: 10000 }, name);
    assert.deepEqual(replayVerdict(rows), { match: false, unread: 7, detail: 'frame 7 cannot be sought: the browser did not finish seeking the film to it within 10 s' }, name);
  }
});

/**
 * compareFilm run against a film of blank frames whose element reports every
 * seek done with readyState 4 and seeking false, as Edge 158 did, while its
 * VideoFrame throws `fail(frame, reads)`, the error of the `reads`th read since
 * the seek to `frame`, or none. Resolves to the rows, or rejects with the
 * page's error, and `count`: frames made and closed, and retry waits (20 ms) asked.
 * With `differs` the film's frames are white, and `lose` loses the canvas that the
 * recipe is drawn on: 'flag' as the canvas says when asked, 'event' as it says
 * itself, only once the page waits for it; `settles()` counts those waits (100 ms).
 */
function filmOfUnreadyFrames(fail, { differs = false, lose } = {}) {
  const vm = require('node:vm');
  const hz = 12, heads = Array.from({ length: 12 }, (_, i) => i / hz);
  const count = { made: 0, closed: 0, waits: 0 };
  const video = { videoWidth: 32, videoHeight: 24, readyState: 4, seeking: false, time: 0, reads: 0 };
  Object.defineProperties(video, {
    src: { get: () => 'blob:film', set() { setTimeout(() => video.onloadeddata(), 0); } },
    currentTime: { get: () => video.time, set(s) { video.time = s; video.reads = 0; setTimeout(() => video.onseeked(), 0); } },
  });
  class VideoFrame {
    constructor(source) {
      const error = fail(Math.floor(source.time * hz), ++source.reads);
      if (error) throw error;
      count.made++;
      this.timestamp = Math.floor(source.time * hz) * 1e6 / hz;
    }
    close() { count.closed++; }
  }
  let settles = 0, say = () => {}, white = false;
  const canvas = () => ({
    addEventListener: (type, heard) => { if (type === 'contextlost' && lose === 'event') say = heard; },
    getContext: () => ({
      clearRect() {}, drawImage: (source) => { white = differs && source instanceof VideoFrame; }, isContextLost: () => lose === 'flag',
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(white ? 255 : 0) }),
    }),
  });
  const api = { examples: { a: { name: 'a', time: { hz } } }, piece: { validate: (p) => p, atBox: (p) => p, solve: () => ({}) }, render: { playheads: () => heads, drawFrame() {} } };
  const recipe = JSON.stringify({ piece: 'a', seed: 1, film: { scale: 1 } });
  // Every wait runs at once and is counted by its length, so no clock decides a
  // result; the 10 s seek wait never runs out, since the element always seeks.
  const globals = {
    window: { __artifex: api }, VideoFrame, Blob, clearTimeout,
    setTimeout: (fn, ms) => { if (ms === 10000) return null; if (ms === 20) count.waits++; if (ms === 100) { settles++; say(); } return setTimeout(fn, 0); },
    URL: { createObjectURL: () => 'blob:film', revokeObjectURL() {} },
    document: { createElement: (tag) => (tag === 'video' ? video : canvas()) },
  };
  const frames = heads.map((_, i) => i);
  return { count, settles: () => settles, rows: vm.runInNewContext(`${withSeekFrame(compareFilm)}(new Uint8Array(3), ${recipe}, ${JSON.stringify(frames)}, 0)`, globals).then((rows) => JSON.parse(JSON.stringify(rows))) };
}

const NOT_READY = () => Object.assign(new Error('Failed to construct \'VideoFrame\': Invalid source state'), { name: 'InvalidStateError' });

test('a film frame the browser holds nothing to read yet is read again, and one it never holds is a named mismatch, not an InvalidStateError', async () => {
  // Three reads of every frame throw before the fourth succeeds: all 12 frames compare.
  const late = filmOfUnreadyFrames((frame, reads) => (reads <= 3 ? NOT_READY() : null));
  const rows = await late.rows;
  assert.deepEqual(rows.map((r) => [r.frame, r.psnr]), Array.from({ length: 12 }, (_, i) => [i, 99]), 'every frame is compared once it can be read');
  assert.deepEqual(late.count, { made: 12, closed: 12, waits: 36 }, 'three waits a frame, and every frame made is closed');
  assert.deepEqual(replayVerdict(rows), { match: true, detail: `12 frames each within ${FILM_FLOOR_DB} dB of their redraw (worst 99 dB) and none taken from another frame` });
  // Frame 7 is never readable: the comparison ends at it, as a row of its own.
  const never = filmOfUnreadyFrames((frame) => (frame === 7 ? NOT_READY() : null));
  const ended = await never.rows;
  assert.deepEqual(ended.slice(0, 7).map((r) => [r.frame, r.psnr]), Array.from({ length: 7 }, (_, i) => [i, 99]));
  assert.deepEqual(ended.slice(7), [{ frame: 7, readTimeoutMs: 2000, error: 'Failed to construct \'VideoFrame\': Invalid source state', readyState: 4, currentTime: 0.625 }], 'the comparison stops at frame 7');
  assert.deepEqual(never.count, { made: 7, closed: 7, waits: 99 }, 'a hundred reads of frame 7, a wait between each');
  assert.deepEqual(replayVerdict(ended), {
    match: false,
    unread: 7,
    detail: 'frame 7 cannot be read: the browser did not hold it 2 s after it finished seeking to it (Failed to construct \'VideoFrame\': Invalid source state; readyState 4, currentTime 0.625)',
  });
});

test('a film whose recipe was drawn on a canvas that the browser lost is not called different: the page says that it lost it', async () => {
  for (const lose of ['event', 'flag']) {
    await assert.rejects(filmOfUnreadyFrames(() => null, { differs: true, lose }).rows, { message: 'replay: the browser lost the canvas it drew the recipe on' }, lose);
  }
  const differs = filmOfUnreadyFrames(() => null, { differs: true });
  assert.deepEqual([(await differs.rows).map((r) => r.psnr), differs.settles()], [Array(12).fill(0), 1], 'the browser is given time to say so once');
  const same = filmOfUnreadyFrames(() => null);
  assert.deepEqual([(await same.rows).map((r) => r.psnr), same.settles()], [Array(12).fill(99), 0], 'and none when no frame differs');
});

test('a film frame whose read fails for any other reason than holding no frame yet fails at once and is not read again', async () => {
  const refused = filmOfUnreadyFrames(() => Object.assign(new Error('the frame\'s format is not supported'), { name: 'NotSupportedError' }));
  await assert.rejects(refused.rows, /the frame's format is not supported/);
  assert.deepEqual(refused.count, { made: 0, closed: 0, waits: 0 }, 'no read is repeated');
});

test('compareWebm retries InvalidStateError up to 100 times, names an unread frame as a mismatch, and fails at once on other errors', async () => {
  const vm = require('node:vm');
  const run = (fail) => {
    const hz = 12, heads = Array.from({ length: 12 }, (_, i) => i / hz);
    const count = { made: 0, closed: 0, waits: 0, revoked: 0 };
    const video = { videoWidth: 32, videoHeight: 24, readyState: 4, seeking: false, time: 0, reads: 0 };
    Object.defineProperties(video, {
      src: { get: () => 'blob:film', set() { setTimeout(() => video.onloadeddata(), 0); } },
      currentTime: { get: () => video.time, set(s) { video.time = s; video.reads = 0; setTimeout(() => video.onseeked(), 0); } },
    });
    class VideoFrame {
      constructor(source) {
        const error = fail(Math.floor(source.time * hz), ++source.reads);
        if (error) throw error;
        count.made++;
        this.timestamp = Math.floor(source.time * hz) * 1e6 / hz;
      }
      close() { count.closed++; }
    }
    const canvas = () => ({ getContext: () => ({ clearRect() {}, drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }) });
    const api = { examples: { a: { name: 'a', time: { hz } } }, piece: { validate: (p) => p, atBox: (p) => p, solve: () => ({}) }, render: { playheads: () => heads, drawFrame() {} } };
    const recipe = JSON.stringify({ piece: 'a', seed: 1, film: { scale: 1 } });
    const frames = heads.map((_, i) => i), seeks = frames.map((i) => (i + 0.5) / hz);
    const globals = {
      window: { __artifex: api }, VideoFrame, Blob, clearTimeout,
      setTimeout: (fn, ms) => { if (ms === 10000) return null; if (ms === 20) count.waits++; return setTimeout(fn, 0); },
      URL: { createObjectURL: () => 'blob:film', revokeObjectURL() { count.revoked++; } },
      document: { createElement: (tag) => (tag === 'video' ? video : canvas()) },
    };
    return { count, rows: vm.runInNewContext(`${withSeekFrame(compareWebm)}(new Uint8Array(3), ${recipe}, ${JSON.stringify(frames)}, ${JSON.stringify(seeks)}, ${JSON.stringify(heads)})`, globals).then((rows) => JSON.parse(JSON.stringify(rows))) };
  };
  const late = run((frame, reads) => (reads <= 3 ? NOT_READY() : null));
  const rows = await late.rows;
  assert.deepEqual(rows.map((r) => [r.frame, r.psnr]), Array.from({ length: 12 }, (_, i) => [i, 99]));
  assert.deepEqual(late.count, { made: 12, closed: 12, waits: 36, revoked: 1 });
  const never = run((frame) => (frame === 7 ? NOT_READY() : null));
  const ended = await never.rows;
  assert.deepEqual(ended.slice(7), [{ frame: 7, readTimeoutMs: 2000, error: 'Failed to construct \'VideoFrame\': Invalid source state', readyState: 4, currentTime: 0.625 }]);
  assert.deepEqual(never.count, { made: 7, closed: 7, waits: 99, revoked: 1 });
  assert.deepEqual(replayVerdict(ended), {
    match: false,
    unread: 7,
    detail: 'frame 7 cannot be read: the browser did not hold it 2 s after it finished seeking to it (Failed to construct \'VideoFrame\': Invalid source state; readyState 4, currentTime 0.625)',
  });
  const refused = run(() => Object.assign(new Error('the frame\'s format is not supported'), { name: 'NotSupportedError' }));
  await assert.rejects(refused.rows, /the frame's format is not supported/);
  assert.deepEqual(refused.count, { made: 0, closed: 0, waits: 0, revoked: 0 });
});

test('decodedFrame retries InvalidStateError up to 100 times, refuses by name when never ready, and fails at once on other errors', async () => {
  const vm = require('node:vm');
  const run = (fail) => {
    const count = { made: 0, closed: 0, waits: 0 };
    const video = { videoWidth: 32, videoHeight: 24, readyState: 4, seeking: false, time: 0, reads: 0 };
    Object.defineProperties(video, {
      src: { get: () => 'blob:film', set() { setTimeout(() => video.onloadeddata(), 0); } },
      currentTime: { get: () => video.time, set(s) { video.time = s; video.reads = 0; setTimeout(() => video.onseeked(), 0); } },
    });
    class VideoFrame {
      constructor(source) {
        const error = fail(++source.reads);
        if (error) throw error;
        count.made++;
        this.timestamp = 5e5;
      }
      close() { count.closed++; }
    }
    const canvas = () => ({
      getContext: () => ({ drawImage() {} }),
      toBlob: (cb) => cb({ arrayBuffer: async () => Uint8Array.of(1, 2, 3).buffer }),
    });
    const globals = {
      window: {}, VideoFrame, Blob, clearTimeout, btoa,
      setTimeout: (fn, ms) => { if (ms === 10000) return null; if (ms === 20) count.waits++; return setTimeout(fn, 0); },
      URL: { createObjectURL: () => 'blob:film', revokeObjectURL() {} },
      document: { createElement: (tag) => (tag === 'video' ? video : canvas()) },
    };
    return { count, png: vm.runInNewContext(`${withSeekFrame(decodedFrame)}(new Uint8Array(3), 0.625, 0.5)`, globals) };
  };
  const late = run((reads) => (reads <= 3 ? NOT_READY() : null));
  assert.equal(await late.png, 'AQID');
  assert.deepEqual(late.count, { made: 1, closed: 1, waits: 3 });
  const never = run(() => NOT_READY());
  await assert.rejects(never.png, {
    message: 'replay: the browser did not hold the frame of the film at 0.625 s 2 s after it finished seeking to it (Failed to construct \'VideoFrame\': Invalid source state; readyState 4, currentTime 0.625)',
  });
  assert.deepEqual(never.count, { made: 0, closed: 0, waits: 99 });
  const refused = run(() => Object.assign(new Error('the frame\'s format is not supported'), { name: 'NotSupportedError' }));
  await assert.rejects(refused.png, /the frame's format is not supported/);
  assert.deepEqual(refused.count, { made: 0, closed: 0, waits: 0 });
});

test('scanFilm retries InvalidStateError up to 100 times, refuses by name when never ready, and fails at once on other errors', async () => {
  const vm = require('node:vm');
  const run = (fail) => {
    const hz = 12;
    const count = { made: 0, closed: 0, waits: 0, revoked: 0 };
    const video = { videoWidth: 32, videoHeight: 24, readyState: 4, seeking: false, time: 0, reads: 0 };
    Object.defineProperties(video, {
      src: { get: () => 'blob:film', set() { setTimeout(() => video.onloadeddata(), 0); } },
      currentTime: { get: () => video.time, set(s) { video.time = s; video.reads = 0; setTimeout(() => video.onseeked(), 0); } },
    });
    class VideoFrame {
      constructor(source) {
        const error = fail(Math.floor(source.time * hz), ++source.reads);
        if (error) throw error;
        count.made++;
        this.timestamp = Math.floor(source.time * hz) * 1e6 / hz;
      }
      close() { count.closed++; }
    }
    const canvas = () => ({ getContext: () => ({ drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }) });
    const globals = {
      VideoFrame, Blob, clearTimeout, frameChange: () => 0,
      setTimeout: (fn, ms) => { if (ms === 10000) return null; if (ms === 20) count.waits++; return setTimeout(fn, 0); },
      URL: { createObjectURL: () => 'blob:film', revokeObjectURL() { count.revoked++; } },
      document: { createElement: (tag) => (tag === 'video' ? video : canvas()) },
    };
    return { count, steps: vm.runInNewContext(`${withSeekFrame(scanFilm)}(new Uint8Array(3), ${hz}, 3, 32, null)`, globals).then((s) => Array.from(s)) };
  };
  const late = run((frame, reads) => (reads <= 3 ? NOT_READY() : null));
  assert.deepEqual(await late.steps, [0, 0]);
  assert.deepEqual(late.count, { made: 3, closed: 3, waits: 9, revoked: 1 });
  const never = run((frame) => (frame === 1 ? NOT_READY() : null));
  await assert.rejects(never.steps, {
    message: 'replay: frame 1 cannot be read: the browser did not hold it 2 s after it finished seeking to it (Failed to construct \'VideoFrame\': Invalid source state; readyState 4, currentTime 0.125)',
  });
  assert.deepEqual(never.count, { made: 1, closed: 1, waits: 99, revoked: 1 });
  const refused = run(() => Object.assign(new Error('the frame\'s format is not supported'), { name: 'NotSupportedError' }));
  await assert.rejects(refused.steps, /the frame's format is not supported/);
  assert.deepEqual(refused.count, { made: 0, closed: 0, waits: 0, revoked: 0 });
});

test('a WebM frame whose read throws still closes the VideoFrame it was read through', async () => {
  const vm = require('node:vm');
  const count = { made: 0, closed: 0 };
  class VideoFrame {
    constructor() { count.made++; this.timestamp = 0; }
    close() { count.closed++; }
  }
  const video = { videoWidth: 32, videoHeight: 24 };
  Object.defineProperties(video, {
    src: { get: () => 'blob:film', set() { setTimeout(() => video.onloadeddata(), 0); } },
    currentTime: { set() { setTimeout(() => video.onseeked(), 0); } },
  });
  // Reading a frame fails where it is drawn onto the small canvas.
  const canvas = () => ({ getContext: () => ({ clearRect() {}, drawImage() { throw new Error('the frame could not be read'); } }) });
  const api = { examples: { a: { name: 'a' } }, piece: { validate: (p) => p, atBox: (p) => p, solve: () => ({}) }, render: { playheads: () => [0, 1], drawFrame() {} } };
  const globals = {
    window: { __artifex: api }, VideoFrame, Blob, setTimeout, clearTimeout, atob,
    URL: { createObjectURL: () => 'blob:film', revokeObjectURL() {} },
    document: { createElement: (tag) => (tag === 'video' ? video : canvas()) },
  };
  await assert.rejects(vm.runInNewContext(`${withSeekFrame(compareWebm)}('AQID', ${JSON.stringify({ piece: 'a', seed: 1, film: { scale: 1 } })}, [0], [0.04], [0])`, globals),
    /the frame could not be read/);
  assert.deepEqual([count.made, count.closed], [1, 1], 'the frame is closed although its read threw');
});

test('replay reads every file type it knows by its bytes and names a file that carries no recipe', async (t) => {
  const dir = scratch(t);
  assert.equal(fileType(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'png');
  assert.equal(fileType(Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0)), 'webm');
  assert.equal(fileType(Uint8Array.of(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70)), 'mp4');
  assert.equal(fileType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'svg');
  assert.equal(fileType(Buffer.from('hello')), null);
  assert.throws(() => manifestOf(png(1, 1), 'a.png'), { message: 'replay: a.png carries no replay manifest, so it cannot say what made it; another program that saves a file again drops it' });
  // With the piece at hand, the refusal names what can still be learned.
  const bare = path.join(dir, 'bare.png');
  fs.writeFileSync(bare, png(1, 1));
  await assert.rejects(replay(bare, { piece: null }), /another program that saves a file again drops it$/);
  await assert.rejects(replay(bare, { piece: './any.cjs' }), (error) => error.message.endsWith('drops it; save the piece again under another name with artifex still --against ' + quote(bare) + ', which says what it draws differently now'));
  const webmFile = path.join(dir, 'bare.webm');
  fs.writeFileSync(webmFile, webm([0]));
  await assert.rejects(replay(webmFile, { piece: './any.cjs' }), /another program that saves a file again drops it$/, 'no command saves a WebM film');
  assert.throws(() => manifestOf(webm([0]), 'a.webm'), /a\.webm carries no replay manifest/);
  assert.throws(() => manifestOf(Buffer.from('hello'), 'a.txt'), /a\.txt is not an SVG, MP4, PNG or WebM file/);
  assert.throws(() => manifestOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'bare.svg'), /bare\.svg carries no replay manifest/);
  assert.throws(() => parseArgs([]), /usage: artifex replay/);
  assert.throws(() => parseArgs(['a.svg', 'b.svg']), /usage/);
  assert.throws(() => parseArgs(['a.svg', '--piece']), /usage/);
  assert.throws(() => parseArgs(['a.mp4', '--timeout-ms', '5']), /--timeout-ms takes an integer from 100 to 3600000 milliseconds per film \(default 60000\), got 5/);
  assert.equal(parseArgs(['a.mp4', '--timeout-ms', '900000']).browser.timeoutMs, 900000);
  assert.equal(parseArgs(['a.mp4', '--timeout-ms', '3600000']).browser.timeoutMs, 3600000);
  assert.throws(() => parseArgs(['a.mp4', '--timeout-ms', '3600001']), /--timeout-ms takes an integer from 100 to 3600000 milliseconds per film \(default 60000\), got 3600001/);
  assert.deepEqual(parseArgs(['a.mp4', '--piece', './p.cjs', '--headed']), { file: 'a.mp4', piece: './p.cjs', browser: { headed: true } });
  assert.equal(parseArgs(['a.svg', '--json']).json, true);
  const env = { npm_lifecycle_event: 'replay', npm_package_json: path.join(ROOT, 'package.json'), INIT_CWD: dir };
  assert.equal(callerDirectory(path.join(dir, 'elsewhere'), env), dir, 'npm run replay resolves paths from where it was called');
});

test('by default replay prints its verdict, naming the first difference, and the path of its full report, and --json prints the report alone on stdout', async (t) => {
  const dir = scratch(t);
  const logged = [];
  const errors = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  t.mock.method(console, 'error', (line) => errors.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  const result = { file: path.join(dir, 'a.svg'), type: 'svg', manifest: { piece: 'a', seed: 3 }, match: false, detail: 'first difference at byte 12' };
  await main([result.file], async () => result, dir);
  const verdict = `replay: ${result.file} (svg, a seed 3): DIFFERS: the file is not what its recipe draws on Artifex ${VERSION}, so it was changed after export, made by another version, or its piece has changed since; first difference at byte 12`;
  const file = path.join(dir, 'replay-a.svg.json');
  assert.deepEqual(logged, [verdict, 'report: ' + file.split(path.sep).join('/')]);
  assert.deepEqual(errors, [], 'without --json nothing goes to stderr');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), result);
  assert.equal(process.exitCode, 1, 'a file that differs still fails');
  logged.length = 0;
  fs.rmSync(file);
  process.exitCode = undefined;
  await main([result.file, '--json'], async () => ({ ...result, match: true, detail: 'identical' }), dir);
  assert.equal(logged.length, 1, 'stdout holds the report alone');
  assert.equal(JSON.parse(logged[0]).match, true);
  assert.deepEqual(errors, [`replay: ${result.file} (svg, a seed 3): matches; identical`]);
  assert.equal(fs.existsSync(file), false, '--json writes no file');
  assert.equal(process.exitCode, undefined);
});

test('replay writes its report beside a file outside the library and under the library\'s out/ for one inside', async (t) => {
  const dir = scratch(t);
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  const stub = (file) => async () => ({ file, type: 'svg', manifest: { piece: 'a', seed: 3 }, match: true, detail: 'identical' });
  // The report of a file saved in a folder of the user's own, which in an installed plugin must not land in the plugin.
  const outside = path.join(dir, 'strata.png');
  await main([outside], stub(outside));
  assert.deepEqual(fs.readdirSync(dir), ['replay-strata.png.json'], 'the report sits beside the replayed file');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'replay-strata.png.json'), 'utf8')).file, outside, 'its content is unchanged');
  assert.equal(fs.existsSync(path.join(ROOT, 'out', 'replay-strata.png.json')), false, 'nothing lands in the library');
  assert.ok(logged.includes('report: ' + slash(path.join(dir, 'replay-strata.png.json'))), 'its report line prints that path');
  // A file inside the library keeps its report under out/.
  const name = `artifex-replay-location-${process.pid}.svg`;
  const inside = path.join(ROOT, 'tests', name), report = path.join(ROOT, 'out', `replay-${name}.json`);
  t.after(() => fs.rmSync(report, { force: true }));
  await main([inside], stub(inside));
  assert.equal(fs.existsSync(report), true, 'the report is written under out/');
  assert.equal(fs.existsSync(path.join(ROOT, 'tests', `replay-${name}.json`)), false, 'and not beside the file');
  assert.ok(logged.includes('report: ' + slash(report)), 'its report line prints the out/ path');
});

test('under --json a joined film\'s verdict and scene lines go to stderr and stdout parses as JSON', async (t) => {
  const dir = scratch(t);
  const logged = [];
  const errors = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  t.mock.method(console, 'error', (line) => errors.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  const scenes = [{ scene: 1, piece: 'a', seed: 3, range: [0, 30], match: true, detail: 'fine' }];
  const joined = { file: 'j.mp4', type: 'mp4', manifest: { scenes: [] }, scenes, match: true, detail: 'identical' };
  await main(['j.mp4', '--json'], async () => joined, dir);
  assert.deepEqual(JSON.parse(logged.join('\n')), { ok: true, tool: 'replay', ...joined });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^replay: j\.mp4 \(mp4, 1 scenes\): matches; identical$/);
  assert.equal(errors[1], '  scene 1, frames 0 to 29 (a seed 3): matches; fine');
  logged.length = 0;
  errors.length = 0;
  await main(['j.mp4'], async () => joined, dir);
  assert.equal(logged.length, 3,'without --json the verdict, the scene line and the report path stay on stdout');
  assert.deepEqual(errors, []);
});

test('a DIFFERS verdict names a browser, a GPU and --raster as causes only for a file a browser replays, and --bitrate only for a film saved at one', async (t) => {
  const dir = scratch(t);
  const logged = [];
  const errors = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  t.mock.method(console, 'error', (line) => errors.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  // An external SVG with one byte of its drawing changed, replayed in Node.
  const modulePath = fixturePiece(dir);
  const file = path.join(dir, 'changed.svg');
  fs.writeFileSync(file, renderVector(loadExternal(modulePath, dir).piece, { t: 0.5 }).svg.replace('#123456', '#123457'));
  await main([file, '--piece', modulePath], replay, dir);
  assert.match(logged[0], /: DIFFERS: .*, made by another version, or its piece has changed since; byte \d+ of \d+ differs/);
  for (const [type, rate] of [['png', ''], ['mp4', ', saved at too low a --bitrate'], ['webm', '']]) {
    errors.length = 0;
    await main(['a.' + type, '--json'], async () => ({ file: 'a.' + type, type, manifest: { piece: 'a', seed: 3 }, match: false, detail: 'd' }), dir);
    assert.ok(errors[0].endsWith(', made by another version or browser, drawn with another --raster or differently by the GPU' + rate + ', or its piece has changed since; d'), errors[0]);
  }
});

/**
 * tests/fixtures/activity-film.cjs at `seed`, every frame painted in Node at its
 * own size, 480 x 270, as RGBA: it draws only opaque whole-unit fillRect in rgb().
 */
function activityFrames(seed) {
  const piece = loadExternal(path.join(__dirname, 'fixtures', 'activity-film.cjs')).piece;
  const { state } = solve(piece, seed);
  const { w: W, h: H } = piece.size;
  return playheads(piece).map((t, frame) => {
    const data = new Uint8ClampedArray(W * H * 4);
    const g = {
      fillStyle: '',
      fillRect(x, y, w, h) {
        const rgba = [.../rgb\((\d+), (\d+), (\d+)\)/.exec(this.fillStyle).slice(1).map(Number), 255];
        for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) data.set(rgba, (j * W + i) * 4);
      },
    };
    piece.draw(g, state, t, { frame });
    return { data, width: W, height: H };
  });
}

/** The activity curve scanInEdge returns, as the page compares the frames it decodes, over painted `frames`. */
function activityOf(frames, region = null) {
  return [0, ...frames.slice(1).map((f, i) => frameChange(frames[i], f, region))];
}

test('the lag between two films is the peak of their activity curves\' correlation, later or earlier alike', () => {
  const box = { x: 320, y: 20, w: 120, h: 120 };
  const curve = (seed) => activityOf(activityFrames(seed), box);
  const [base, late, control] = [1, 2, 3].map(curve);
  assert.equal(base.length, 144);
  assert.equal(activityLag(activityOf(activityFrames(1)), activityOf(activityFrames(2)), 60).lag, 5, 'over the whole frame too');
  assert.equal(activityLag(base, late, 60).lag, 5, 'the beat keyed 5 frames later');
  assert.equal(activityLag(late, base, 65).lag, -5, 'and the other way round, earlier');
  assert.equal(activityLag(base, control, 60).lag, 0, 'the control, in other colours');
  // Synthetic curves: a pulse moved by 5, -5 or 0 frames, a flat window, a lag past LAG_FRAMES.
  const pulse = (at) => Array.from({ length: 80 }, (_, i) => Math.exp(-((i - at) ** 2) / 4));
  assert.deepEqual([5, -5, 0].map((d) => activityLag(pulse(40), pulse(40 + d), 40).lag), [5, -5, 0]);
  assert.deepEqual(activityLag(new Array(80).fill(0), pulse(40), 40), { lag: null, correlation: null });
  assert.notEqual(activityLag(pulse(40), pulse(40 + LAG_FRAMES + 5), 40).lag, LAG_FRAMES + 5);
});

test('replay --lag scans both MP4 films in pages of their own beside the verdict, and refuses by name what it cannot scan', async (t) => {
  const dir = scratch(t);
  const piece = fixturePiece(dir);
  const file = path.join(dir, 'film.mp4'), other = path.join(dir, 'other.mp4');
  const bytes = await filmOf(loadExternal(piece, dir).piece);
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(other, bytes);
  const browser = { edge: path.join(dir, 'no-edge.exe') };
  const plain = await replay(file, { piece, withEdge: standInEdge(file).withEdge, browser });
  assert.equal('lag' in plain, false, 'without --lag the report is as before');
  // Eleven steps of twelve frames with a pulse at frame 5.
  const steps = Array.from({ length: 11 }, (_, i) => (i === 4 || i === 5 ? 0.3 : 0.01));
  const whole = standInEdge(file, undefined, { scan: steps });
  const same = await replay(file, { piece, withEdge: whole.withEdge, browser, lag: other, at: '6' });
  assert.deepEqual({ ...same, lag: undefined }, { ...plain, lag: undefined }, 'the verdict is unchanged');
  assert.equal(whole.calls.pages, 3, 'each film scanned in a page of its own');
  assert.match(whole.calls.scans[0], new RegExp(`\\)\\(window\\.__replayBytes, 12, 12, ${Math.min(SCAN_WIDTH, 32)}, null\\); \\}\\)\\(\\)$`), 'frame rate, frames, width, no region');
  const lagged = standInEdge(file, undefined, { scan: steps });
  const pair = await replay(file, { piece, withEdge: lagged.withEdge, browser, lag: other, at: '0.5s', region: '0,0,16,12' });
  assert.equal(lagged.calls.scans.length, 2, 'both films scanned');
  assert.deepEqual([pair.lag.lag, pair.lag.at, pair.lag.region], [0, 6, '0,0,16,12']);
  assert.match(scanText(pair)[0], /^lag: .*other\.mp4 runs in step with the file around frame 6 in region 0,0,16,12, correlation 1 \(a check, not part of the verdict\)$/);
  // Refused before any page opens.
  const refused = standInEdge(file);
  const refuse = (options, pattern) => assert.rejects(replay(file, { piece, withEdge: refused.withEdge, browser, ...options }), pattern);
  await refuse({ lag: other, at: '12' }, /^Error: replay: --at names 12, and the film holds frames 0 to 11 \(1\.000 s\)$/);
  await refuse({ lag: other, at: '1.5' }, /^Error: replay: --at takes a frame number or seconds ending in s, such as 60 or 2\.5s, and got "1\.5"$/);
  await refuse({ lag: path.join(dir, 'none.mp4'), at: '0' }, /^Error: replay: no film at .*none\.mp4 for --lag; name an MP4 film of the same piece$/);
  await refuse({ lag: other, at: '0', region: '0,0,0,5' }, /^Error: replay: --region takes x,y,w,h in the piece's units, such as 100,80,200,150, and got "0,0,0,5"$/);
  await refuse({ lag: other, at: '0', region: '40,0,5,5' }, /^Error: replay: --region 40,0,5,5 lies outside the film's 32 x 24 units$/);
  assert.equal(refused.calls.pages, 0, 'no page opened');
  const svg = path.join(dir, 'still.svg');
  fs.writeFileSync(svg, renderVector(EXAMPLES.inversion).svg);
  await assert.rejects(replay(svg, { lag: other, at: '0' }), /^Error: replay: --lag scans an MP4 film's frames, and .*still\.svg is SVG$/);
  await assert.rejects(replay(file, { piece, lag: svg, at: '0' }), /^Error: replay: --lag compares two MP4 films, and .*still\.svg is SVG$/);
  assert.deepEqual(parseArgs(['a.mp4', '--lag', 'b.mp4', '--at', '2.5s', '--region', '1,2,3,4']), { file: 'a.mp4', piece: null, browser: {}, lag: 'b.mp4', at: '2.5s', region: '1,2,3,4' });
  assert.throws(() => parseArgs(['a.mp4', '--activity']), /unknown option --activity/);
  assert.throws(() => parseArgs(['a.mp4', '--lag', 'b.mp4']), /--lag needs --at, the frame or seconds of the beat to align/);
  assert.throws(() => parseArgs(['a.mp4', '--at', '3']), /--at goes with --lag, the film to align with/);
  assert.throws(() => parseArgs(['a.mp4', '--region', '1,2,3,4']), /--region goes with --lag/);
});

test('a matching soundtrack reports the lowest value each sound rule met, with its threshold and its second, and the mask of its codec', () => {
  const at = (...blocks) => ({ rate: 48000, block: SOUND_BLOCK, channels: [2, 2], length: [SOUND_BLOCK * blocks.length, SOUND_BLOCK * blocks.length], blocks });
  // A clean block 40 dB from the render, then one under the floor that its noise-like bands carry: waveform 10 dB, levels 25 dB, band 7 alone 10 dB.
  const inside = 0.9 * 10 ** -1;
  const noisy = [1, 10 ** -3 + inside, 0.9, inside, 0.9 * 10 ** -2.5, 7, 0.45, 0.45 * 10 ** -1];
  const report = {};
  const heard = soundVerdict(at([1e6, 1e2, 0, 0, 0, -1, 0, 0], noisy), 'mp4a', report);
  assert.deepEqual(Object.keys(heard), ['match', 'detail'], 'the verdict keeps its two fields');
  assert.equal(heard.match, true);
  assert.deepEqual(report, {
    margins: {
      floor: { db: 40, threshold: 25, at: 0 },
      waveform: { db: 10, threshold: 3, at: 0.021 },
      band: { db: 10, threshold: 3, at: 0.021 },
      level: { db: 25, threshold: 18, at: 0.021 },
    },
    mask: -6,
  });
  const opus = {};
  soundVerdict(at([1e6, 1e2, 0, 0, 0, -1, 0, 0]), 'Opus', opus);
  assert.deepEqual(opus, { margins: { floor: { db: 40, threshold: 15, at: 0 } }, mask: -3 });
  const refused = {};
  assert.equal(soundVerdict(at([1, 1, 0, 0, 0, -1, 0, 0]), 'mp4a', refused).match, false);
  assert.deepEqual(refused, {}, 'a soundtrack that differs reports its first difference, not margins');
});

test('a codec the floor names and another sound table lacks is an error, not a comparison against nothing', async (t) => {
  const dir = scratch(t);
  const silent = loadExternal(fixturePiece(dir), dir).piece;
  const voiced = validate({ ...silent, sound(ctx) { const o = ctx.createOscillator(); o.connect(ctx.destination); o.start(0); } });
  const film = await filmOf(voiced, { aac: false });
  const kept = SOUND_MASK_DB.Opus;
  delete SOUND_MASK_DB.Opus;
  try {
    assert.throws(() => soundPlan(film, voiced), { message: 'replay: SOUND_MASK_DB has no entry for the codec "Opus", which SOUND_FLOOR_DB names: give it one before a Opus film is compared' });
  } finally { SOUND_MASK_DB.Opus = kept; }
  assert.deepEqual(soundPlan(film, voiced), { codec: 'Opus' });
});

test('a silent stretch lies beside no onset', async () => {
  const silence = [new Float32Array(48000 / 10 * 10), new Float32Array(48000 / 10 * 10)];
  const s = await soundInPage({ rendered: silence, decoded: silence.map((x) => x.slice()) });
  assert.ok(s.blocks.length > 0);
  assert.deepEqual([...new Set(s.blocks.map((b) => b[9]))], [0], 'no block of silence is marked beside an onset');
});

test('replay --seed redraws the recipe at another seed and reports the difference without failing', async (t) => {
  assert.equal(parseArgs(['a.svg', '--seed', '7']).seed, 7);
  assert.throws(() => parseArgs(['a.svg', '--seed', '1.5']), /--seed takes a whole number, 0 or more/);
  assert.throws(() => parseArgs(['a.svg', '--seed']), /--seed needs the seed to redraw the recipe at/);
  const dir = scratch(t);
  const { piece } = loadExternal(fixturePiece(dir), dir);
  const file = path.join(dir, 'made.svg');
  fs.writeFileSync(file, require('../core/render.js').renderVector(piece, { seed: 3 }).svg);
  const own = await replay(file, { piece: fixturePiece(dir), cwd: dir, seed: 3 });
  assert.deepEqual([own.match, own.manifest.seed, own.manifest.savedSeed], [true, 3, undefined], 'its own seed draws the file');
  const other = await replay(file, { piece: fixturePiece(dir), cwd: dir, seed: 4 });
  assert.deepEqual([other.manifest.seed, other.manifest.savedSeed], [4, 3]);
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  process.exitCode = undefined;
  await main([file, '--seed', '4'], async () => other, dir);
  assert.equal(process.exitCode, undefined, 'a comparison is no failure');
  assert.match(logged[0], /against its recipe at seed 4 instead of its own seed 3: (differs|the same picture); /);
  assert.equal(logged[1], 'report: ' + path.join(dir, 'replay-made.svg-seed4.json').split(path.sep).join('/'));
});

test('an Opus film of chirps over a noise bed replays, and a wrong soundtrack still differs at the Opus mask', async () => {
  // The masked-tones case above, levelled and judged as an Opus film: short
  // chirps every 40 ms over a noise bed in their band; the film adds another
  // noise `error` dB under the bed and the chirps again 18 dB under them.
  const pitches = [1300, 2100, 1700, 2400, 1500, 1900];
  const grains = ({ skip = -1, shift = 1 } = {}) => signal(48000, (i, c) => {
    const k = Math.floor(i / 1920), t = i - k * 1920;
    if (k === skip || t >= 1440) return 0;
    return (0.08 + 0.02 * c) * Math.min(1, t / 48) * Math.exp((-Math.log(1000) * t) / 1440) * Math.sin((2 * Math.PI * pitches[k % 6] * shift * t) / 48000);
  });
  const bed = (seed) => [0, 1].map((c) => bandPass(whiteNoise(48000, seed * 2 + c), 1800, 1).map((v) => 0.1 * v));
  const mix = (...parts) => [0, 1].map((c) => Float32Array.from({ length: 48000 }, (_, i) => parts.reduce((s, p) => s + p[c][i], 0)));
  const rendered = mix(grains(), bed(1));
  const scale = 10 ** (normalizeLoudness(audio(rendered.map((x) => x.slice())), 'Opus').gain / 20);
  const film = (parts, error = 14) => mix(...parts, bed(40).map((x) => x.map((v) => v * 10 ** (-error / 20))), grains().map((x) => x.map((v) => v * 10 ** (-18 / 20)))).map((x) => x.map((v) => v * scale));
  const judged = async (parts, error) => soundVerdict(await soundInPage({ rendered, decoded: film(parts, error) }, 'Opus'), 'Opus');
  const own = await judged([grains(), bed(1)]);
  assert.equal(own.match, true, own.detail);
  assert.match(own.detail, /^the Opus soundtrack decodes to its recipe's 48000 samples, every block within 15 dB of the render/);
  for (const [what, parts, error] of [['its bed from another seed', [grains(), bed(9)]], ['one chirp missing', [grains({ skip: 12 }), bed(1)]],
    ['its chirps a semitone higher', [grains({ shift: 2 ** (1 / 12) }), bed(1)]], ['the codec error 3 dB under the bed', [grains(), bed(1)], 3]]) {
    const other = await judged(parts, error);
    assert.equal(other.match, false, `${what}: ${other.detail}`);
    assert.match(other.detail, /under the 15 dB floor for Opus/, what);
  }
});

test('replay rebuilds custom-fps session films from manifest.session.fps, keeps older manifests at play.hz, and passes export: true with recipe.shutter ?? null in comparePng', async (t) => {
  const vm = require('node:vm');
  const play = require('../core/play.js');
  const dir = scratch(t);
  const modulePath = path.join(dir, 'smooth-vector.cjs');
  fs.writeFileSync(modulePath, [
    'module.exports = {',
    '  name: "smooth-vector", size: { w: 40, h: 30 }, outputs: ["raster", "vector"],',
    '  state: () => ({ n: 0 }),',
    '  finish: { grain: 0.25, shutter: 4 },',
    '  play: { hz: 30, step(s) { s.n++; } },',
    '  draw(g, s, t) { g.fillStyle = "#445566"; g.beginPath(); g.rect(Math.round(t * 30 * 2), 4, 8, 8); g.fill(); },',
    '};',
  ].join('\n'));
  const { piece } = loadExternal(modulePath, dir);
  const s = play.session(piece, 3);
  for (let i = 0; i < 4; i++) s.advance([]);
  const saved = JSON.parse(JSON.stringify(s.save()));
  const sessFile = path.join(dir, 'run.session.json');
  fs.writeFileSync(sessFile, JSON.stringify(saved));

  // Custom fps (60 fps on 30 hz session) SVG frame at mid-tick playhead replays cleanly.
  const f60 = play.film(piece, saved, 'run.session.json', { fps: 60 });
  const heads60 = playheads(f60);
  const svg60 = path.join(dir, 'mid.svg');
  fs.writeFileSync(svg60, renderVector(f60, { t: heads60[1] }).svg);
  const ok60 = await replay(svg60, { piece: modulePath, cwd: dir });
  assert.equal(ok60.match, true, ok60.detail);
  assert.equal(ok60.manifest.session.fps, 60);

  // MP4 session film at 60 fps forwards { fps: 60 } to window.__artifex.session() in Edge replay,
  // while an older manifest without session.fps calls window.__artifex.session(file, name) at play.hz.
  const mp460 = path.join(dir, 'run-60.mp4');
  fs.writeFileSync(mp460, await filmOf(f60));
  const seenCalls60 = [];
  const edge60 = async (_page, _browser, work) => work({
    send: async (_method, { expression }) => {
      seenCalls60.push(expression);
      if (expression.startsWith('fetch("/file")')) return { result: { value: fs.statSync(mp460).size } };
      if (expression.includes('compareFilm')) return { result: { value: playheads(f60).map((_, i) => ({ frame: i, psnr: 50, neighbours: [] })) } };
      return { result: { value: true } };
    },
  }, { errors: [], version: { Browser: 'stub' } });
  const r60 = await replay(mp460, { piece: modulePath, cwd: dir, withEdge: edge60 });
  assert.equal(r60.match, true, r60.detail);
  assert.ok(seenCalls60.some((e) => e.includes('window.__artifex.session(') && e.includes('{"fps":60}')), 'useSession forwards { fps: 60 }');

  const f30 = play.film(piece, saved, 'run.session.json');
  const mp430 = path.join(dir, 'run-30.mp4');
  fs.writeFileSync(mp430, await filmOf(f30));
  const seenCalls30 = [];
  const edge30 = async (_page, _browser, work) => work({
    send: async (_method, { expression }) => {
      seenCalls30.push(expression);
      if (expression.startsWith('fetch("/file")')) return { result: { value: fs.statSync(mp430).size } };
      if (expression.includes('compareFilm')) return { result: { value: playheads(f30).map((_, i) => ({ frame: i, psnr: 50, neighbours: [] })) } };
      return { result: { value: true } };
    },
  }, { errors: [], version: { Browser: 'stub' } });
  const r30 = await replay(mp430, { piece: modulePath, cwd: dir, withEdge: edge30 });
  assert.equal(r30.match, true, r30.detail);
  assert.equal('fps' in r30.manifest.session, false);
  assert.equal(r30.manifest.session.subTick, true, 'declared finish.shutter writes subTick: true on manifest.session');
  assert.ok(seenCalls30.some((e) => e.includes('window.__artifex.session(') && !e.includes('"fps"') && !e.includes('"subTick"')), 'new shuttered default-fps session omits 3rd arg (subTick defaults true)');

  // Legacy pre-1519 --session --shutter 4 MP4 (no finish.shutter, no session.subTick or session.fps) replays with { subTick: false } (frame-held t).
  const plainPath = path.join(dir, 'plain-shutter.cjs');
  fs.writeFileSync(plainPath, [
    'module.exports = {',
    '  name: "plain-shutter", size: { w: 40, h: 30 }, outputs: ["raster", "vector"],',
    '  state: () => ({ n: 0 }),',
    '  play: { hz: 30, step(s) { s.n++; } },',
    '  draw(g, s, t) { g.fillStyle = "#445566"; g.fillRect(Math.round(t * 30 * 2), 4, 8, 8); },',
    '};',
  ].join('\n'));
  const { piece: plainPiece } = loadExternal(plainPath, dir);
  const ps = play.session(plainPiece, 3);
  for (let i = 0; i < 4; i++) ps.advance([]);
  const plainSaved = JSON.parse(JSON.stringify(ps.save()));
  fs.writeFileSync(path.join(dir, 'plain.session.json'), JSON.stringify(plainSaved));
  const fPlain = play.film(plainPiece, plainSaved, 'plain.session.json');
  const legacyShutterBytes = await (async () => {
    const codecs = fakeCodecs({});
    let clock = 0;
    const doc = { createElement: () => fakeCanvas({ width: 0, height: 0, ownerDocument: doc }, nullSurface) };
    const env = {
      VideoEncoder: codecs.VideoEncoder, VideoFrame: codecs.VideoFrame, AudioEncoder: codecs.AudioEncoder, AudioData: codecs.AudioData,
      OfflineAudioContext: fakeAudio().Context,
      createCanvas: (w, h) => fakeCanvas({ width: w, height: h, ownerDocument: doc }, nullSurface),
      now: () => (clock += 1), pause: async () => {},
    };
    return (await exportFilm(fPlain, solve(fPlain, fPlain.seed), env, { shutter: 4 })).bytes;
  })();
  const mp4LegacyShutter = path.join(dir, 'legacy-shutter.mp4');
  fs.writeFileSync(mp4LegacyShutter, legacyShutterBytes);
  const seenLegacy = [];
  const edgeLegacy = async (_page, _browser, work) => work({
    send: async (_method, { expression }) => {
      seenLegacy.push(expression);
      if (expression.startsWith('fetch("/file")')) return { result: { value: fs.statSync(mp4LegacyShutter).size } };
      if (expression.includes('compareFilm')) return { result: { value: playheads(fPlain).map((_, i) => ({ frame: i, psnr: 50, neighbours: [] })) } };
      return { result: { value: true } };
    },
  }, { errors: [], version: { Browser: 'stub' } });
  const rLegacy = await replay(mp4LegacyShutter, { piece: plainPath, cwd: dir, withEdge: edgeLegacy });
  assert.equal(rLegacy.match, true, rLegacy.detail);
  assert.equal(rLegacy.manifest.film.shutter, 4);
  assert.equal('subTick' in rLegacy.manifest.session, false);
  assert.ok(seenLegacy.some((e) => e.includes('window.__artifex.session(') && e.includes('{"subTick":false}')), 'legacy shuttered session forwards { subTick: false }');

  // New shuttered session exports via core/export.js png() and mp4() record session.subTick: true (without mutating the default non-shutter manifest).
  const { png: exportPng, mp4: exportMp4, pngManifest } = require('../core/export.js');
  const origGlobals = {
    document: globalThis.document, VideoEncoder: globalThis.VideoEncoder, VideoFrame: globalThis.VideoFrame,
    AudioEncoder: globalThis.AudioEncoder, AudioData: globalThis.AudioData, OfflineAudioContext: globalThis.OfflineAudioContext,
  };
  try {
    const stubDoc = {
      createElement: () => {
        const c = fakeCanvas({ width: 40, height: 30, ownerDocument: stubDoc }, nullSurface);
        c.toBlob = (cb) => cb(new Blob([png(c.width, c.height)], { type: 'image/png' }));
        return c;
      },
    };
    const codecs = fakeCodecs({});
    Object.assign(globalThis, {
      document: stubDoc, VideoEncoder: codecs.VideoEncoder, VideoFrame: codecs.VideoFrame,
      AudioEncoder: codecs.AudioEncoder, AudioData: codecs.AudioData, OfflineAudioContext: fakeAudio().Context,
    });
    const plainSolved = solve(fPlain, fPlain.seed);
    const pngNoShutter = new Uint8Array(await (await exportPng(fPlain, plainSolved, 0, 1)).arrayBuffer());
    const pngWithShutter = new Uint8Array(await (await exportPng(fPlain, plainSolved, 0, 1, { shutter: 4 })).arrayBuffer());
    assert.equal('subTick' in pngManifest(pngNoShutter).session, false, 'non-shutter PNG keeps legacy session keys');
    assert.equal(pngManifest(pngWithShutter).shutter, 4);
    assert.equal(pngManifest(pngWithShutter).session.subTick, true, 'shuttered session PNG marks session.subTick: true');
    const mp4NoShutter = await exportMp4(fPlain, plainSolved, 'plain-shutter', { scale: 1 });
    const mp4WithShutter = await exportMp4(fPlain, plainSolved, 'plain-shutter', { scale: 1, shutter: 4 });
    assert.equal('subTick' in mp4NoShutter.manifest.session, false, 'non-shutter MP4 keeps legacy session keys');
    assert.equal(mp4WithShutter.manifest.film.shutter, 4);
    assert.equal(mp4WithShutter.manifest.session.subTick, true, 'shuttered session MP4 marks session.subTick: true');
  } finally {
    Object.assign(globalThis, origGlobals);
  }

  // Invalid manifest.session.fps and manifest.session.subTick are refused before Edge starts.
  const badSvg = path.join(dir, 'bad-fps.svg');
  const rendered60 = renderVector(f60, { t: 0 });
  fs.writeFileSync(badSvg, withManifest(rendered60.svg, { ...rendered60.manifest, session: { ...rendered60.manifest.session, fps: 0 } }));
  await assert.rejects(replay(badSvg, { piece: modulePath, cwd: dir }), /replay: the file names an invalid session frame rate, 0/);
  const badSubTickSvg = path.join(dir, 'bad-subtick.svg');
  fs.writeFileSync(badSubTickSvg, withManifest(rendered60.svg, { ...rendered60.manifest, session: { ...rendered60.manifest.session, subTick: 'yes' } }));
  await assert.rejects(replay(badSubTickSvg, { piece: modulePath, cwd: dir }), /replay: the file names an invalid session subTick flag, "yes"/);

  // comparePng passes export: true and shutter: recipe.shutter ?? null so tick-0 play stills apply finish without enabling an unrecorded shutter.
  const drawOpts = [];
  const px = [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255];
  const ctxStub = () => ({ drawImage() {}, getImageData: () => ({ data: Uint8ClampedArray.from(px) }) });
  const api = {
    examples: { pf: {} },
    piece: { validate: (p) => ({ ...p, size: { w: 2, h: 2 } }), atBox: (p) => p, solve: () => ({}) },
    render: { drawFrame(_g, _p, _s, _h, opts) { drawOpts.push(opts); } },
  };
  const globals = { window: { __artifex: api }, Blob, createImageBitmap: async () => ({}), document: { createElement: () => ({ getContext: ctxStub }) } };
  await vm.runInNewContext(`(${comparePng})(new Uint8Array(0), { piece: 'pf', scale: 1 }, [0], [0])`, globals);
  await vm.runInNewContext(`(${comparePng})(new Uint8Array(0), { piece: 'pf', scale: 2, shutter: 4 }, [0], [0])`, globals);
  assert.deepEqual(JSON.parse(JSON.stringify(drawOpts)), [
    { scale: 1, shutter: null, export: true },
    { scale: 2, shutter: 4, export: true },
  ]);
});

test('live-button-style session SVGs at tick 0 and tick N replay cleanly beside <name>-<seed>-t<ticks>.session.json and refuse missing or mismatched sessions', async (t) => {
  const play = require('../core/play.js');
  const { svg: exportSvg, fileName } = require('../core/export.js');
  const dir = scratch(t);
  const modulePath = path.join(dir, 'vec-live.cjs');
  fs.writeFileSync(modulePath, [
    'module.exports = {',
    '  name: "vec-live", size: { w: 60, h: 40 }, seed: 5, outputs: ["raster", "vector"],',
    '  state: () => ({ n: 0 }),',
    '  play: { hz: 30, step(s, inputs) { s.n += 1 + inputs.length; } },',
    '  draw(g, s) { g.fillStyle = "#224466"; g.fillRect(2, 2, 10 + s.n * 2, 12); },',
    '};',
  ].join('\n'));
  const piece = require(modulePath);
  const s = play.session(piece, 5);

  // Tick-0 export at t = 1 quantizes to t = 0 and replays byte-for-byte beside vec-live-5-t0.session.json.
  const sess0Name = fileName('session', piece.name, '5-t0');
  const saved0 = JSON.parse(JSON.stringify(s.save()));
  fs.writeFileSync(path.join(dir, sess0Name), JSON.stringify(saved0));
  const f0 = play.film(piece, saved0, sess0Name);
  const svg0File = path.join(dir, fileName('svg', piece.name, '5-t0'));
  fs.writeFileSync(svg0File, exportSvg(f0, solve(f0, saved0.seed, saved0.params), 1), 'utf8');
  const res0 = await replay(svg0File, { piece: modulePath, cwd: dir });
  assert.equal(res0.match, true, res0.detail);
  assert.equal(res0.manifest.t, 0);
  assert.deepEqual(res0.manifest.session, { hz: 30, ticks: 0, digest: play.digest([]), file: sess0Name });

  // Multi-tick export at t = 1 replays byte-for-byte beside vec-live-5-t2.session.json in the SAME folder (no collision with tick 0).
  s.advance([{ kind: 'down', x: 10, y: 10 }]);
  s.advance([]);
  const sess2Name = fileName('session', piece.name, '5-t2');
  const saved2 = JSON.parse(JSON.stringify(s.save()));
  fs.writeFileSync(path.join(dir, sess2Name), JSON.stringify(saved2));
  const f2 = play.film(piece, saved2, sess2Name);
  const svg2File = path.join(dir, fileName('svg', piece.name, '5-t2'));
  fs.writeFileSync(svg2File, exportSvg(f2, solve(f2, saved2.seed, saved2.params), 1), 'utf8');
  const res2 = await replay(svg2File, { piece: modulePath, cwd: dir });
  assert.equal(res2.match, true, res2.detail);
  assert.equal(res2.manifest.t, 1);
  assert.equal(res2.manifest.session.ticks, 2);
  // Tick-0 SVG in the same folder is still replayable alongside tick-2 SVG.
  assert.equal((await replay(svg0File, { piece: modulePath, cwd: dir })).match, true);

  // Refuses mismatched tick count (e.g. a later save overwritten onto the companion file).
  fs.writeFileSync(path.join(dir, sess2Name), JSON.stringify({ ...saved2, ticks: 5 }));
  await assert.rejects(replay(svg2File, { piece: modulePath, cwd: dir }), /drawn from 2 ticks of its session, and .* holds 5/);

  // Refuses mismatched input log digest.
  fs.writeFileSync(path.join(dir, sess2Name), JSON.stringify({ ...saved2, log: [] }));
  await assert.rejects(replay(svg2File, { piece: modulePath, cwd: dir }), /log has digest .* holds another log/);

  // Refuses missing companion session.
  fs.rmSync(path.join(dir, sess2Name));
  await assert.rejects(replay(svg2File, { piece: modulePath, cwd: dir }), /no file of that name is beside it/);
});

test('replay --json emits ok: false on mismatch or dumpError while keeping ok: true on --seed comparisons', async (t) => {
  const savedExit = process.exitCode;
  t.after(() => { process.exitCode = savedExit; });

  const runJson = async (args, result) => {
    const out = [], err = [];
    t.mock.method(console, 'log', (line) => out.push(String(line)));
    t.mock.method(console, 'error', (line) => err.push(String(line)));
    process.exitCode = undefined;
    try { await main(args, async () => result); } finally { t.mock.restoreAll(); }
    const code = process.exitCode;
    process.exitCode = undefined;
    return { record: JSON.parse(out.at(-1)), code, err };
  };

  await t.test('matching replay sets ok: true and leaves exit code unset', async () => {
    const r = await runJson(['a.svg', '--json'], { file: 'a.svg', type: 'svg', manifest: { piece: 'a', seed: 1 }, match: true, detail: 'same' });
    assert.equal(r.code, undefined);
    assert.equal(r.record.ok, true);
    assert.equal(r.record.match, true);
  });

  await t.test('differing replay sets ok: false and exit code 1', async () => {
    const r = await runJson(['a.svg', '--json'], { file: 'a.svg', type: 'svg', manifest: { piece: 'a', seed: 1 }, match: false, detail: 'byte 4 differs' });
    assert.equal(r.code, 1);
    assert.equal(r.record.ok, false);
    assert.equal(r.record.match, false);
  });

  await t.test('dumpError on a matching replay sets ok: false and exit code 1', async () => {
    const r = await runJson(['a.mp4', '--json'], { file: 'a.mp4', type: 'mp4', manifest: { piece: 'a', seed: 1 }, match: true, detail: 'same', dumpError: 'replay: EACCES' });
    assert.equal(r.code, 1);
    assert.equal(r.record.ok, false);
  });

  await t.test('scene dumpError on a joined film sets ok: false and exit code 1', async () => {
    const r = await runJson(['joined.mp4', '--json'], {
      file: 'joined.mp4', type: 'mp4', manifest: { scenes: [] }, match: true, detail: 'same',
      scenes: [{ scene: 1, piece: 'a', seed: 1, range: [0, 10], match: true, detail: 'same', dumpError: 'replay: EACCES' }],
    });
    assert.equal(r.code, 1);
    assert.equal(r.record.ok, false);
  });

  await t.test('--seed comparison keeps ok: true and exit code 0 even when match is false', async () => {
    const r = await runJson(['a.svg', '--seed', '4', '--json'], {
      file: 'a.svg', type: 'svg', manifest: { piece: 'a', seed: 4, savedSeed: 1 }, match: false, detail: 'differs',
    });
    assert.equal(r.code, undefined);
    assert.equal(r.record.ok, true);
    assert.equal(r.record.match, false);
  });

  await t.test('--seed on a film not compared to its end says neither, with ok: false and exit code 1', async () => {
    const film = { file: path.join(scratch(t), 'a.mp4'), type: 'mp4', manifest: { piece: 'a', seed: 4, savedSeed: 1 }, match: false, unread: 7, detail: 'frame 7 cannot be sought' };
    const r = await runJson([film.file, '--seed', '4', '--json'], film);
    assert.deepEqual([r.code, r.record.ok, r.record.unread], [1, false, 7]);
    assert.match(r.err[0], /instead of its own seed 1: not compared to its end; frame 7 cannot be sought$/);
  });

  await t.test('--seed --dump fails closed (ok: false, exit code 1, error on stderr) when dumpError is present', async () => {
    const dir = scratch(t);
    const dumpErr = 'replay: --dump cannot write into the folder /nope: EACCES';
    const seedDump = {
      file: path.join(dir, 'a.mp4'), type: 'mp4', manifest: { piece: 'a', seed: 4, savedSeed: 1 },
      match: false, detail: 'differs', dumpError: dumpErr,
    };
    const jsonRes = await runJson([seedDump.file, '--seed', '4', '--dump', 'd', '--json'], seedDump);
    assert.equal(jsonRes.code, 1);
    assert.equal(jsonRes.record.ok, false);
    assert.equal(jsonRes.record.dumpError, dumpErr);
    assert.ok(jsonRes.err.includes(dumpErr), 'dumpError is printed to stderr under --json');

    const plainOut = [], plainErr = [];
    t.mock.method(console, 'log', (line) => plainOut.push(String(line)));
    t.mock.method(console, 'error', (line) => plainErr.push(String(line)));
    process.exitCode = undefined;
    try { await main([seedDump.file, '--seed', '4', '--dump', 'd'], async () => seedDump, dir); } finally { t.mock.restoreAll(); }
    assert.equal(process.exitCode, 1);
    process.exitCode = undefined;
    assert.deepEqual(plainErr, [dumpErr]);
    assert.match(plainOut[0], /against its recipe at seed 4 instead of its own seed 1: differs;/);
  });
});

test('replay parseArgs refuses duplicate flags and non-integer --seed encodings, and supports --help --json', async (t) => {
  for (const [args, pattern] of [
    [['a.mp4', '--edge', 'a', '--edge', 'b'], /replay: give --edge only once/],
    [['a.mp4', '--timeout-ms', '100', '--timeout-ms', '200'], /replay: give --timeout-ms only once/],
    [['a.mp4', '--seed', '1', '--seed', '2'], /replay: give --seed only once/],
    [['a.mp4', '--dump', 'd1', '--dump', 'd2'], /replay: give --dump only once/],
    [['a.mp4', '--save-frames', '0', '--save-frames', '1'], /replay: give --save-frames only once/],
    [['a.mp4', '--lag', 'b.mp4', '--lag', 'c.mp4', '--at', '1'], /replay: give --lag only once/],
    [['a.mp4', '--lag', 'b.mp4', '--at', '1', '--at', '2'], /replay: give --at only once/],
    [['a.mp4', '--lag', 'b.mp4', '--at', '1', '--region', '0,0,1,1', '--region', '0,0,2,2'], /replay: give --region only once/],
    [['a.svg', '--seed', '1e2'], /replay: --seed takes a whole number, 0 or more/],
    [['a.svg', '--seed', '4294967296'], /replay: --seed takes a whole number, 0 or more/],
  ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));

  const out = [];
  t.mock.method(console, 'log', (line) => out.push(String(line)));
  try { await main(['--help', '--json']); } finally { t.mock.restoreAll(); }
  const rec = JSON.parse(out[0]);
  assert.equal(rec.ok, true);
  assert.equal(rec.tool, 'replay');
  assert.match(rec.usage, /^usage: artifex replay /);
});
