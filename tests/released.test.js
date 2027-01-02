'use strict';

// What the last release drew, sounded and solved, held to bit for bit.
//
// RELEASE below is a commit. The test reads core/*.js as that commit had them
// (through `git cat-file`), loads them beside the working files, runs
// both on the same fixed inputs and requires every output to be identical,
// down to the bits of every number, the order of every key and the bytes of
// every buffer. A change that turns up here changed what an old piece makes:
// either restore the release's output, or, when the change is meant, decide so
// out loud (a new option that leaves the old call alone, or a version bump and
// a new RELEASE). Never edit a case to the new output to make it pass.
//
// The release is the last published version, so RELEASE moves only with a
// version bump, to the commit that bump's tag names: v0.8.0 is 1a87943, v0.7.0 was 063e2a4, v0.6.1 was 477a31a, v0.6.0 was d3b0849, v0.5.0 was 3e00433, v0.4.0 was b0ce726,
// v0.3.0 was f087fef, v0.2.0 was 6795a90 and 0.1.0 was e24cff7. What the test covers and what it needs from a continuous
// integration checkout is in docs/knowledge/verification.md.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fakeAudio, fakeCanvas } = require('./fake-media.js');
const { nullSurface } = require('../tools/bench.js');
const { VERSION } = require('../core/piece.js');

const RELEASE = '1a87943ff963ec34ec5419137c9fffbfd059536a';
const RELEASE_NAME = 'v0.8.0';

const ROOT = path.join(__dirname, '..');
// The mutation suite copies the tree without its history; every other checkout has it.
const NO_HISTORY = fs.existsSync(path.join(ROOT, '.git')) ? false : 'no Git history in this copy of the tree, so the release cannot be read';

function git(args, input) {
  return execFileSync('git', args, { cwd: ROOT, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
}

/** The release's core/*.js written to a folder of their own, so each one requires the release's siblings. */
function extract() {
  try {
    git(['cat-file', '-e', `${RELEASE}^{commit}`]);
  } catch (error) {
    const why = error.code === 'ENOENT' ? 'git is not installed' : 'the object is not in this clone';
    throw new Error(`released: release ${RELEASE_NAME} (${RELEASE}) cannot be read: ${why}. A shallow clone does not hold it: fetch the history (git fetch --unshallow, or fetch-depth: 0 in the CI checkout) and run again.`);
  }
  const files = git(['ls-tree', '-r', '-z', RELEASE, '--', 'core/']).toString('utf8').split('\0').filter(Boolean)
    .map((line) => /^\d+ blob ([0-9a-f]+)\t(core\/[^/]+\.js)$/.exec(line)).filter(Boolean)
    .map(([, oid, file]) => ({ oid, file }));
  assert.ok(files.length > 20, `released: ${RELEASE_NAME} lists only ${files.length} files under core/`);
  const blobs = git(['cat-file', '--batch'], files.map((f) => f.oid).join('\n') + '\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-released-'));
  fs.mkdirSync(path.join(dir, 'core'));
  let at = 0;
  for (const { oid, file } of files) {
    const eol = blobs.indexOf(10, at);
    const [got, type, size] = blobs.toString('latin1', at, eol).split(' ');
    assert.ok(got === oid && type === 'blob', `released: git cat-file answered ${blobs.toString('latin1', at, eol)} for ${file}`);
    fs.writeFileSync(path.join(dir, file), blobs.subarray(eol + 1, eol + 1 + Number(size)));
    at = eol + 1 + Number(size) + 1;
  }
  return dir;
}

let folder = null, refusal = null;
/** The release's files, read once; a release that cannot be read refuses the same way every time it is asked. */
function releaseDir() {
  if (refusal) throw refusal;
  try { return folder || (folder = extract()); } catch (error) { refusal = error; throw error; }
}
test.after(() => { if (folder) fs.rmSync(folder, { recursive: true, force: true }); });

// A module set: `load('sim.js')` is core/sim.js as that set has it.
const SETS = {
  released: (name) => require(path.join(releaseDir(), 'core', name)),
  working: (name) => require(path.join(ROOT, 'core', name)),
};

const show = (v) => {
  const s = typeof v === 'string' ? JSON.stringify(v) : Object.is(v, -0) ? '-0' : String(v);
  return s.length > 70 ? `${s.slice(0, 67)}...` : s;
};
const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : ArrayBuffer.isView(v) ? v.constructor.name : typeof v);

/**
 * Where `b` first differs from `a`, or null. Numbers are compared as bits (-0 is not 0), a typed
 * array by its first differing index, an audio buffer by its channels, and an object by its keys in
 * order; functions are not compared, and an object seen twice must be the same one on both sides.
 */
function differ(a, b, at = '$', seen = new Map()) {
  if (Object.is(a, b)) return null;
  if (kind(a) !== kind(b)) return `${at}: released ${kind(a)} ${show(a)}, working ${kind(b)} ${show(b)}`;
  if (typeof a === 'function') return null;
  if (typeof a !== 'object') return `${at}: released ${show(a)}, working ${show(b)}`;
  if (seen.has(a)) return seen.get(a) === b ? null : `${at}: an object the release shares elsewhere is another one here`;
  seen.set(a, b);
  if (ArrayBuffer.isView(a)) {
    if (a.length !== b.length) return `${at}: released ${a.length} entries, working ${b.length}`;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return `${at}[${i}]: released ${a[i]}, working ${b[i]}`;
    return null;
  }
  if (typeof a.getChannelData === 'function') {
    for (const key of ['numberOfChannels', 'length', 'sampleRate']) if (a[key] !== b[key]) return `${at}.${key}: released ${a[key]}, working ${b[key]}`;
    for (let c = 0; c < a.numberOfChannels; c++) {
      const why = differ(a.getChannelData(c), b.getChannelData(c), `${at}.channel${c}`, seen);
      if (why) return why;
    }
    return null;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return `${at}: released ${a.length} entries, working ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const why = differ(a[i], b[i], `${at}[${i}]`, seen);
      if (why) return why;
    }
    return null;
  }
  const [ka, kb] = [Object.keys(a), Object.keys(b)];
  if (ka.join() !== kb.join()) return `${at}: released keys ${show(ka.join(','))}, working keys ${show(kb.join(','))}`;
  for (const key of ka) {
    const why = differ(a[key], b[key], `${at}.${key}`, seen);
    if (why) return why;
  }
  return null;
}

const outcome = (run, load) => {
  try { return { value: run(load) }; } catch (error) { return { threw: `${error.constructor.name}: ${String(error.message).slice(0, 120)}` }; }
};

/** Run each [name, run] case on the release and on the working files, and list each one whose outputs differ. */
function compare(cases, sets = SETS) {
  // Outside the cases' own catch: a clone without the release refuses here, by name.
  if (sets === SETS) releaseDir();
  const failures = [];
  for (const [name, run] of cases) {
    const was = outcome(run, sets.released), now = outcome(run, sets.working);
    if (was.threw) failures.push(`${name}: the release refuses this input (${was.threw}), so the case proves nothing`);
    else if (now.threw) failures.push(`${name}: the working files throw ${now.threw}; the release returned a value`);
    else {
      const why = differ(was.value, now.value);
      if (why) failures.push(`${name}: ${why}`);
    }
  }
  assert.strictEqual(failures.length, 0, `${failures.length} of ${cases.length} cases differ from ${RELEASE_NAME} (${RELEASE.slice(0, 7)}):\n${failures.join('\n')}`);
}

const opts = { skip: NO_HISTORY };

// What this code draws otherwise than the release on purpose, each with a call that shows it. Emptied when RELEASE moves.
const MEANT = [];

test('code that draws otherwise than the last release does not carry its number, since a file names the version that made it', opts, () => {
  for (const [what, run] of MEANT) {
    const was = outcome(run, SETS.released), now = outcome(run, SETS.working);
    assert.ok(!was.threw && !now.threw && differ(was.value, now.value), `${what}: this code draws it as ${RELEASE_NAME} did, so it does not belong in MEANT`);
    assert.notEqual(`v${VERSION}`, RELEASE_NAME, `${what}: a file that this code saves would say that ${RELEASE_NAME} made it`);
  }
});

test(`the release ${RELEASE_NAME} is in this clone`, opts, () => {
  assert.ok(fs.existsSync(path.join(releaseDir(), 'core', 'render.js')));
});

// ---- render: the shutter ----

const FRAME = { w: 24, h: 6 };

/** Three frames of a small film (or a still) drawn through drawFrame on a stand-in canvas: each frame's playhead, the instants draw saw, and its pixels. */
function film(load, { timed = true, shutter, finish, exported = false }) {
  const { validate, solve } = load('piece.js');
  const { drawFrame, playheads } = load('render.js');
  const seen = [];
  const piece = validate({
    name: 'released-shutter',
    size: FRAME,
    ...(timed ? { time: { duration: 1, hz: 24, loop: false } } : {}),
    ...(finish ? { finish } : {}),
    draw(g, _state, t, clock) {
      seen.push([t, clock.seconds, clock.frame]);
      g.fillStyle = '#101820';
      g.fillRect(0, 0, FRAME.w, FRAME.h);
      g.fillStyle = '#f0e0c0';
      g.fillRect(2 + 16 * t, 1, 4, 4);
    },
  });
  const solved = solve(piece, 1);
  const canvas = fakeCanvas({ width: FRAME.w, height: FRAME.h }, nullSurface);
  const g = canvas.getContext('2d');
  const createCanvas = (w, h) => fakeCanvas({ width: w, height: h }, nullSurface);
  const heads = playheads(piece);
  return [heads[0], heads[7], heads[heads.length - 1]].map((t) => {
    seen.length = 0;
    g.clearRect(0, 0, FRAME.w, FRAME.h);
    const drawn = drawFrame(g, piece, solved, t, { ...(shutter === undefined ? {} : { shutter }), ...(exported ? { export: true } : {}), createCanvas });
    return { t: drawn, seen: seen.map((s) => s.slice()), pixels: canvas.pixels.slice() };
  });
}

test('drawFrame with a bare shutter count draws what the release drew', opts, () => {
  const bare = [];
  for (const n of [2, 3, 4, 16]) bare.push([`a bare count of ${n} on a film`, (load) => film(load, { shutter: n })]);
  compare([
    ...bare,
    ['a bare count on a still', (load) => film(load, { timed: false, shutter: 4 })],
    ['a bare count declared in finish.shutter, drawn for export', (load) => film(load, { shutter: undefined, finish: { shutter: 4 }, exported: true })],
    ['the same declared shutter, drawn live', (load) => film(load, { finish: { shutter: 4 } })],
    ['the object form over 270 degrees', (load) => film(load, { shutter: { samples: 4, angle: 270 } })],
    ['the object form without jitter', (load) => film(load, { shutter: { samples: 5, angle: 180, jitter: false } })],
    ['the object form with half jitter', (load) => film(load, { shutter: { samples: 3, angle: 90, jitter: 0.5 } })],
    ['no shutter', (load) => film(load, {})],
    ['the shutter an export records', (load) => {
      const { exportShutter } = load('render.js');
      return [4, 1, { samples: 6 }, { samples: 6, angle: 90, jitter: 0.25 }, null, undefined]
        .map((override) => exportShutter({ finish: { shutter: { samples: 3, angle: 120 } } }, override));
    }],
  ]);
});

// ---- geometry ----

const WAVE = [[0, 0], [1.3, 0.2], [2.1, 1.4], [2.2, 1.45], [3.7, 0.9], [5, 2.5], [4.2, 4], [1.1, 3.6]];
const HAIRPIN = [[0, 0], [3, 0], [3, 0.4], [0, 0.4], [0, 0.4], [0, 2]];
const KEYS = [
  [[0, 0], [2, 0], [2, 1], [1, 2], [0, 1], [0.5, 0.5]],
  [[0, 0], [3, 0.5], [3, 2], [1.5, 3], [-1, 1.5], [0.5, 0.5]],
  [[0.2, -0.3], [2.5, -0.5], [4, 1], [2, 2.5], [0, 2], [1, 1]],
];

test('resample, spline, offsetPolyline and keyOutline give what the release gave', opts, () => {
  compare([
    ['resample an open line', (load) => load('geom.js').resample(WAVE, 0.7)],
    ['resample a closed ring', (load) => load('geom.js').resample(WAVE, 0.7, true)],
    ['resample at a spacing past the length', (load) => load('geom.js').resample(WAVE, 100)],
    ['resample a repeated point and a short segment', (load) => load('geom.js').resample([[0, 0], [0, 0], [0.1, 0], [1, 1]], 0.3)],
    ['spline through points', (load) => load('geom.js').spline(WAVE, 0.4)],
    ['spline with corners, closed', (load) => load('geom.js').spline(WAVE, 0.4, { corners: [0, 4], close: true })],
    ['spline with alpha', (load) => load('geom.js').spline(WAVE, 0.3, { alpha: 0.5 })],
    ['spline of two points', (load) => load('geom.js').spline(WAVE.slice(0, 2), 0.5)],
    ['offsetPolyline to the left', (load) => load('geom.js').offsetPolyline(WAVE, 0.3)],
    ['offsetPolyline to the right', (load) => load('geom.js').offsetPolyline(WAVE, -0.3)],
    ['offsetPolyline round a hairpin, miter limit 2', (load) => load('geom.js').offsetPolyline(HAIRPIN, 0.5, 2)],
    ['offsetPolyline cleaned', (load) => load('geom.js').offsetPolyline(HAIRPIN, 0.5, { miterLimit: 2, clean: true })],
    ['offsetPolyline by nothing', (load) => load('geom.js').offsetPolyline(WAVE, 0)],
    ...[0, 0.3, 1, 1.75, -2, 9].map((v) => [`keyOutline at ${v}`, (load) => load('geom.js').keyOutline(KEYS, v)]),
    ['keyOutline with weights', (load) => load('geom.js').keyOutline(KEYS, [0, 1, 2], [[1, 0, 0], [1, 0, 0], [0.5, 0.5, 0], [0, 1, 0], [0, 0.5, 0.5], [0, 0, 1]])],
  ]);
});

// ---- mesh and bend ----

const SHAPE = [[0, 0], [4, 0], [4, 1.5], [2.5, 1.5], [2.5, 3], [0, 3]];

/** The mesh of SHAPE as `shapeMesh` makes it, and what `deformer`'s bend gives for each list of pins. */
function bent(load, make, pinsFor, bendOpts) {
  const { shapeMesh, deformer } = load('deform.js');
  const mesh = make(shapeMesh);
  const last = mesh.points.length - 1, mid = mesh.outline[Math.floor(mesh.outline.length / 2)];
  return { mesh, bent: pinsFor ? deformer(mesh)(pinsFor(mesh.outline[0], mid, last), bendOpts) : null };
}

test('shapeMesh without holes and deformer without a falloff give what the release gave', opts, () => {
  // Spacings that do not divide the sides evenly, so the edge is resampled and not kept at its corners.
  const plain = (shapeMesh) => shapeMesh(SHAPE, 0.55);
  const fine = (shapeMesh) => shapeMesh(SHAPE, 0.34, {});
  compare([
    ['shapeMesh without holes', (load) => bent(load, plain)],
    ['shapeMesh with an empty options object, finer', (load) => bent(load, fine)],
    ['bend with no pin', (load) => bent(load, plain, () => [])],
    ['bend with one pin', (load) => bent(load, plain, (a) => [[a, [1, 2]]])],
    ['bend with two pins', (load) => bent(load, plain, (a, m) => [[a, [1, 1]], [m, [5, 2]]])],
    ['bend with two pins and 3 rounds', (load) => bent(load, plain, (a, m) => [[a, [1, 1]], [m, [5, 2]]], { rounds: 3 })],
    ['bend with three pins', (load) => bent(load, fine, (a, m, z) => [[a, [-1, 0.5]], [m, [4, 4]], [z, [2, 2]]])],
    ['bend with pins that carry extra entries', (load) => bent(load, plain, (a, m, z) => [[a, [1, 1], undefined, 'x'], [m, [5, 2], undefined, 'y'], [z, [2, 2], undefined]])],
    ['bend with a falloff', (load) => bent(load, plain, (a, m) => [[a, [1, 1]], [m, [5, 2]]], { falloff: 1.5 })],
    ['bend with a straight-line falloff', (load) => bent(load, plain, (a, m) => [[a, [1, 1]], [m, [5, 2]]], { falloff: 1.5, distance: 'euclidean' })],
    ['bend with a falloff on one pin', (load) => bent(load, plain, (a, m) => [[a, [1, 1], 1], [m, [5, 2]]])],
  ]);
});

// ---- maps ----

const STOPS = ['#2b2b2b', '#8a7f6a', '#d8d2c4'];

function image(load, ...rest) {
  const { noise, toImage, over } = load('maps.js');
  const { rng } = load('rand.js');
  const R = rng(5);
  const height = noise(R, 18, 12, { scale: 6, octaves: 2, name: 'h' });
  const mask = noise(R, 18, 12, { scale: 4, name: 'm' });
  const [what, opt] = rest;
  const base = toImage(height, STOPS);
  const given = opt === undefined ? undefined : typeof opt === 'function' ? opt(R) : opt;
  return what === 'toImage' ? toImage(height, STOPS, ...(given === undefined ? [] : [given])) : over(base, '#c0392b', mask, ...(given === undefined ? [] : [given]));
}

test('toImage and over without options, with dither 0 and with dither, give what the release gave', opts, () => {
  const cases = [];
  for (const what of ['toImage', 'over']) {
    cases.push(
      [`${what} without opt`, (load) => image(load, what)],
      [`${what} with dither 0 and no source`, (load) => image(load, what, { dither: 0 })],
      [`${what} with dither 0 and a source`, (load) => image(load, what, (R) => ({ R, dither: 0 }))],
      [`${what} dithered at half strength`, (load) => image(load, what, (R) => ({ R, dither: 0.5, name: 'released' }))],
      [`${what} dithered by default`, (load) => image(load, what, (R) => ({ R }))],
    );
  }
  compare(cases);
});

// ---- filled solids ----

/** One frame of solids that cross, with a texture, highlights, shadows and fog: its bytes and its depths. */
function solids(load, view, ropt, size) {
  const { box, tube, cylinder, camera } = load('solid.js'), { createTexture, solidToMesh, sphereMesh, createRenderer } = load('raster3d.js');
  const data = Uint8Array.from({ length: 15 * 9 * 3 }, (_, i) => (i * 73 + (i >> 3) * 41) & 255), texture = createTexture({ w: 15, h: 9, channels: 3, data });
  const meshes = [
    solidToMesh(box([12, 12, 0.2], [-6, -6, -1]), { texture }, { uvMode: 'planar', uvScale: 0.6, castShadow: false }),
    solidToMesh(box([2, 2, 0.7], [-1, -1, -0.35]), { color: '#d08040', specular: 0.6, shininess: 20 }),
    solidToMesh(tube([[-1.5, -1.2, -0.8], [1.4, 1, 1.3]], 0.45), { color: '#6fa8dc', specular: 0.9, metallic: 0.7, ambient: 0.8 }),
    solidToMesh(cylinder(0.5, 1.4), { texture, specular: 0.3 }, { uvMode: 'cylindrical', uvScale: 2, doubleSided: true, receiveShadow: false }),
    sphereMesh([1.6, -1.4, 0.2], 0.6, { texture, specular: 0.5 }),
  ];
  const r = createRenderer(160, 120, size), frame = [0, 0, 160, 120];
  r.render(meshes, camera({ target: [0, 0, 0], frame, ...view }), { frame, ...ropt });
  return { rgba: r.rgba, depth: r.depth };
}

test('filled solids with one sample a pixel are drawn as the release drew them', opts, () => {
  const near = { eye: [4, -5, 3], lens: 50 }, flat = { eye: [4, -5, 3], lens: Infinity, scale: 24 };
  compare([
    ['perspective', (load) => solids(load, near, {})],
    ['orthographic, with a background', (load) => solids(load, flat, { background: '#20262e' })],
    ['the eye among the solids, with fog', (load) => solids(load, { eye: [1.2, -2.2, 0.6], lens: 24 }, { fog: { color: '#8090a0', start: 1, end: 9 }, light: { dir: [-0.4, -0.6, 0.5], color: '#fff0d0', intensity: 1.4, sky: '#a0c0ff' } })],
    ['no shadow map', (load) => solids(load, near, {}, { shadowSize: 0 })],
  ]);
});

// ---- simulate ----

const BALLS = Array.from({ length: 9 }, (_, i) => ({ x: 1 + (i % 3) * 0.9, y: 0.5 + Math.floor(i / 3) * 0.9, vx: (i % 2) - 0.5, radius: 0.3, mass: 1 + (i % 3) }));
const FLOOR = { from: [-2, 7], to: [8, 7], restitution: 0.4, friction: 0.5 };
const WALLS = [FLOOR, { from: [-1.5, 0], to: [-1.5, 8] }, { from: [7, 0], to: [7, 8] }];
const BOXES = [
  { x: 2, y: 1, width: 1, height: 0.6, angle: 0.2, spin: 1 },
  { x: 2.3, y: 3, points: [[-0.5, -0.4], [0.5, -0.4], [0.6, 0.4], [-0.4, 0.5]], mass: 2 },
  { x: 4, y: 2, width: 0.8, height: 0.8, vx: -1 },
];

const sim = (spec) => (load) => load('sim.js').simulate({ frames: 36, hz: 24, gravity: [0, 9.8], walls: WALLS, ...spec });

test('simulate on particle, body and mixed specs gives what the release gave', opts, () => {
  const rope = Array.from({ length: 8 }, (_, i) => [i, i + 1]);
  compare([
    ['particles', sim({ particles: BALLS })],
    ['particles with links', sim({ particles: BALLS.slice(0, 9), links: rope })],
    ['particles with drag, quiet and a held particle', sim({ particles: [{ ...BALLS[0], vx: 0, hold: 0.5 }, ...BALLS.slice(1, 5)], drag: 0.3, quiet: 0.2 })],
    ['particles with events', sim({ particles: BALLS, events: true })],
    ['particles with events and options', sim({ particles: BALLS, events: { impulse: 0.05, cooldown: 0.1 } })],
    ['bodies', sim({ bodies: BOXES })],
    ['bodies with events', sim({ bodies: BOXES, events: true })],
    ['particles and bodies', sim({ particles: BALLS.slice(0, 4), bodies: BOXES.slice(0, 2), restitution: 0.5 })],
    ['particles and bodies with events', sim({ particles: BALLS.slice(0, 4), bodies: BOXES, events: true })],
    ['particles checked against every pair', (load) => load('sim.js').simulate({ frames: 24, hz: 24, gravity: [0, 9.8], walls: WALLS, particles: BALLS }, { everyPair: true })],
  ]);
});

// ---- sound ----

const RATE = 16000;
const LAYERED = { pitch: 220, partials: [[1, 1], [2.76, 0.5], [5.4, 0.25]], detune: 7, attack: 0.01, hold: 0.2, decay: 1.2,
  strike: { level: 0.4, length: 0.02, colour: 4000 }, tail: { level: 0.1, length: 1 }, level: 0.5, pan: -0.3 };

/** One call of a sound function on a recording audio context: what it returned, and every node it made. */
function sound(call, seed = 1, seconds = 4) {
  return (load) => {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * seconds, RATE);
    const out = call(ctx, load('rand.js').rng(seed), load);
    return { out, nodes: record.nodes };
  };
}

test('voice, shaker, pluck, ambience and old-style impact sound as the release did', opts, () => {
  compare([
    ['voice, layered and panned', sound((ctx, R, load) => load('sound.js').voice(ctx, R, 'a', 0.5, LAYERED))],
    ['voice, plain', sound((ctx, R, load) => load('sound.js').voice(ctx, R, 'b', 0, { pitch: 330, partials: [[1, 1], [3, 0.3]], decay: 0.5 }))],
    ['shaker with default modes', sound((ctx, R, load) => load('sound.js').shaker(ctx, R, 'rain', 0.2, { length: 0.6, rate: 900, level: 0.5 }))],
    ['shaker with rising rate and energy', sound((ctx, R, load) => load('sound.js').shaker(ctx, R, 'grit', 0, {
      length: 0.8, rate: [[0, 100], [0.8, 1500]], energy: [[0, 1], [0.8, 0.2]], ring: 0.02, modes: [[900, 0.01, 1], [2600, 0.006, 0.5]],
    }))],
    ['pluck', sound((ctx, R, load) => load('sound.js').pluck(ctx, R, 'string', 0.1, { pitch: 220, decay: 0.6 }))],
    ['pluck, high and quiet', sound((ctx, R, load) => load('sound.js').pluck(ctx, R, 'string', 0, { pitch: 1000, decay: 0.3, level: 0.4 }), 3)],
    ['ambience', sound((ctx, R, load) => load('sound.js').ambience(ctx, R, 'air', 0.3, { length: 3, fade: 0.5, colour: 1200, tint: 'pink' }))],
    ['ambience with grains', sound((ctx, R, load) => load('sound.js').ambience(ctx, R, 'drops', 0, {
      length: 3, fade: 0.5, colour: 1500, level: 0.02, grains: { rate: 14, level: 0.2, length: 0.03, chirp: 0.5 },
    }), 2)],
    ['ambience with noise grains at a rate that builds', sound((ctx, R, load) => load('sound.js').ambience(ctx, R, 'rain', 0, {
      length: 3, fade: 0.5, tint: 'brown', grains: { rate: [[0, 4], [2, 30]], level: 0.1, noise: true },
    }), 4)],
    ['impact on given modes', sound((ctx, R, load) => load('sound.js').impact(ctx, R, 'knock', 0.1, {
      modes: [[440, 0.3, 1], [1130, 0.15, 0.5], [2100, 0.08, 0.3]], contact: 0.003, level: 0.8,
    }))],
    ['impact on a pitch and a material', sound((ctx, R, load) => load('sound.js').impact(ctx, R, 'tap', 0, { pitch: 330, material: 'glass', velocity: 0.7 }), 5)],
    ['impact with weight and drive', sound((ctx, R, load) => load('sound.js').impact(ctx, R, 'thud', 0, { pitch: 120, material: 'wood', rough: 0.3, sub: 0.4, drive: 0.5 }), 6)],
  ]);
});

const KINDS = ['celesta', 'vibraphone', 'marimba', 'strings', 'flute', 'brush', 'cajon', 'cymbal', 'pluck', 'choir', 'bowed', 'reed'];
const note = (kind, opt) => sound((ctx, R, load) => load('instruments.js').play(ctx, R, 'n', 0.1, kind, { pitch: 262, length: 0.6, ...opt }), 7, 2);
const INSTRUMENT_CASES = [
  ['every recipe', (load) => KINDS.map((k) => load('instruments.js').recipe(k, { pitch: 220, length: 0.8, pan: 0.2 }))],
  ['a pluck panned right', note('pluck', { pan: 0.5 })],
  ['a pluck panned left', note('pluck', { pan: -0.4 })],
  ['a pluck, centred', note('pluck', {})],
  ['a choir panned', note('choir', { pan: 0.3 })],
  ['a bowed string panned', note('bowed', { pan: -0.3 })],
  ['a reed panned', note('reed', { pan: 0.6 })],
  ['a celesta panned', note('celesta', { pan: 0.4 })],
  ['a brush', note('brush', {})],
];

test('instruments play and recipe give what the release gave, a pluck staying centred', opts, () => {
  compare(INSTRUMENT_CASES);
});

test('compare fails on any voice whose samples, recipe or panner differ', () => {
  const soundMod = SETS.working('sound.js');
  const instMod = SETS.working('instruments.js');
  const withSound = (overSound = {}, overInst = {}) => {
    const s = { ...soundMod, ...overSound };
    const synth = { pluck: s.pluck, choir: s.formant, bowed: s.bowed, reed: s.reed };
    const play = (ctx, R, name, at, kind, opt = {}) => {
      const spec = (overInst.recipe || instMod.recipe)(kind, opt);
      if (!synth[kind]) return s.voice(ctx, R, name, at, spec);
      const src = synth[kind](ctx, R, name, at, spec);
      if (opt.pan && kind !== 'pluck') {
        const place = ctx.createStereoPanner();
        place.pan.value = opt.pan + (kind === 'bowed' ? overInst.panShift || 0 : 0);
        src.connect(place);
        return place;
      }
      return src;
    };
    const i = { ...instMod, play, ...overInst };
    return (name) => (name === 'sound.js' ? s : name === 'instruments.js' ? i : SETS.working(name));
  };
  const nudge = (fn) => (ctx, R, name, at, spec) => {
    const src = fn(ctx, R, name, at, spec);
    src.buffer.getChannelData(0)[1] += 0.25;
    return src;
  };
  assert.throws(() => compare(INSTRUMENT_CASES, { released: SETS.working, working: withSound({ bowed: nudge(soundMod.bowed), reed: nudge(soundMod.reed) }) }), /2 of 9 cases differ[\s\S]*a bowed string panned: \$\.nodes\[0\]\.buffer\.channel0\[1\][\s\S]*a reed panned: \$\.nodes\[0\]\.buffer\.channel0\[1\]/);
  assert.throws(() => compare(INSTRUMENT_CASES, { released: SETS.working, working: withSound({ formant: nudge(soundMod.formant) }) }), /1 of 9 cases differ[\s\S]*a choir panned: \$\.nodes\[0\]\.buffer\.channel0\[1\]/);
  assert.throws(() => compare(INSTRUMENT_CASES, { released: SETS.working, working: withSound({ pluck: nudge(soundMod.pluck) }) }), /3 of 9 cases differ[\s\S]*a pluck panned right: \$\.out\.buffer\.channel0\[1\]/);
  assert.throws(() => compare(INSTRUMENT_CASES, { released: SETS.working, working: withSound({ voice: (ctx, R, name, at, spec) => soundMod.voice(ctx, R, name, at, { ...spec, level: 0.9 }) }) }), /2 of 9 cases differ[\s\S]*a celesta panned: \$\./);
  assert.throws(() => compare(INSTRUMENT_CASES, { released: SETS.working, working: withSound({}, { recipe: (k, opt) => ({ ...instMod.recipe(k, opt), ...(k === 'bowed' ? { decay: 0.29 } : {}) }) }) }), /2 of 9 cases differ[\s\S]*every recipe: \$\[10\]\.decay[\s\S]*a bowed string panned: \$\.nodes\[0\]\.buffer\.length/);
  assert.throws(() => compare(INSTRUMENT_CASES, { released: SETS.working, working: withSound({}, { panShift: 0.01 }) }), /1 of 9 cases differ[\s\S]*a bowed string panned: \$\.out\.pan\.value/);
});
