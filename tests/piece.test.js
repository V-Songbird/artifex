'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { validate, atBox, boxAt, frameT, frameCount, clockAt, solve, summarise, PieceError, SOURCE_DIGEST } = require('../core/piece.js');

/** assert.throws() returns undefined, so catch the error to read its text. */
function grab(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected a throw, and none happened');
}

const minimal = () => ({ name: 'thing', size: { w: 100, h: 50 }, draw() {} });

test('a minimal piece validates and gets defaults', () => {
  const p = validate(minimal());
  assert.equal(p.seed, 1);
  assert.equal(p.time, null, 'a piece has no timeline unless it asks for one');
  assert.deepEqual(p.outputs, ['raster']);
  assert.deepEqual(p.build, []);
  assert.deepEqual(p.params, {});
  assert.deepEqual(p.state(), {});
  assert.equal(p.preview, null, 'GPU preview is opt-in');
});

test('pixel preview requires an explicit bounded descriptor and a CPU draw', () => {
  const preview = { kind: 'webgpu-pixels', wgsl: 'fn artifexPixel(p: vec2f) -> vec3f { return vec3f(p, 0); }', uniforms: () => [] };
  assert.equal(validate({ ...minimal(), preview }).preview, preview);
  assert.throws(() => validate({ ...minimal(), preview, outputs: ['raster', 'vector'] }), /raster-only/);
  assert.throws(() => validate({ ...minimal(), preview, draw: undefined }), /draw.*function/);
  for (const value of [false, [], 1, { ...preview, kind: 'auto' }, { ...preview, wgsl: '' },
    { ...preview, wgsl: 'x'.repeat(65537) }, { ...preview, uniforms: [] }, { ...preview, shader: 'typo' }]) {
    assert.throws(() => validate({ ...minimal(), preview: value }), /preview/);
  }
});

test('an unknown key is refused and named', () => {
  // This is the check that would have caught a style block with the wrong keys
  // shipping for months in the engine this imports from.
  const e = grab(() => validate({ ...minimal(), pallete: {} }));
  assert.ok(e instanceof PieceError);
  assert.match(e.message, /unknown key\(s\): pallete/);
  assert.match(e.message, /Known keys:/);
  assert.match(e.message, /; spell a misspelled key as listed, and keep the piece's own values and helpers in state\(\), a build stage or the piece's module, outside the piece object$/);
});

test('required keys are named when missing', () => {
  for (const k of ['name', 'size', 'draw']) {
    const p = minimal();
    delete p[k];
    assert.throws(() => validate(p), new RegExp(`missing required key: ${k}`));
  }
});

test('a validate refusal carries what it read as data, and any other refusal carries null', () => {
  const { FIELDS } = require('../core/piece.js');
  const read = (piece) => grab(() => validate(piece)).diagnostic;
  assert.deepEqual(read([]), { code: 'not-object', path: '', expected: 'object', got: 'array' });
  assert.deepEqual(read(null), { code: 'not-object', path: '', expected: 'object', got: 'null' });
  const unknown = read({ ...minimal(), pallete: {}, sise: 1 });
  assert.deepEqual([unknown.code, unknown.path, unknown.got], ['unknown-key', '', ['pallete', 'sise']]);
  assert.deepEqual(unknown.expected, Object.keys(FIELDS));
  const p = minimal();
  delete p.draw;
  assert.deepEqual(read(p), { code: 'missing-key', path: 'draw', expected: FIELDS.draw.doc });
  assert.deepEqual(read({ ...minimal(), size: { w: 0, h: 10 } }), { code: 'invalid-field', path: 'size', expected: FIELDS.size.doc });
  const e = grab(() => validate({ ...minimal(), sound: () => [] }));
  assert.equal(e.message, 'sound: a soundtrack needs a timeline; declare time: { duration, hz }', 'the message is unchanged');
  assert.deepEqual(e.diagnostic, { code: 'conflict', path: 'sound' });
  assert.deepEqual(read({ ...minimal(), boxes: { w: [200, 400], h: [25, 200] } }), { code: 'conflict', path: 'boxes' });
  assert.equal(grab(() => atBox(validate(minimal()), { w: 50, h: 25 })).diagnostic, null);
  assert.equal(grab(() => solve(validate(minimal()), 1, { nope: 1 })).diagnostic, null);
});

test('size must be a positive finite box, and carries no other keys', () => {
  assert.throws(() => validate({ ...minimal(), size: { w: 0, h: 10 } }), /size\.w must be a positive/);
  assert.throws(() => validate({ ...minimal(), size: { w: 10, h: Infinity } }), /size\.h must be a positive/);
  assert.throws(() => validate({ ...minimal(), size: { w: 10, h: 10, dpr: 2 } }), /unknown key\(s\) in size: dpr/);
});

test('a time that is not an object names its fields with their units', () => {
  assert.throws(() => validate({ ...minimal(), time: 5 }), /duration \(seconds\), hz \(frames per second\)/);
});

test('boxes are opt-in ranges that hold the size, and carry no other keys', () => {
  assert.equal(validate(minimal()).boxes, null, 'a piece draws at one box unless it declares more');
  const boxes = { w: [50, 400], h: [25, 200] };
  assert.equal(validate({ ...minimal(), boxes }).boxes, boxes);
  assert.throws(() => validate({ ...minimal(), boxes: { w: [200, 400], h: [25, 200] } }), /boxes: size w 100 is outside the declared \[200, 400\]/);
  assert.throws(() => validate({ ...minimal(), boxes: { w: [50, 400], h: [60, 200] } }), /boxes: size h 50 is outside/);
  assert.throws(() => validate({ ...minimal(), boxes: { ...boxes, aspect: [1, 2] } }), /unknown key\(s\) in boxes: aspect/);
  assert.throws(() => validate({ ...minimal(), boxes: { w: [400, 50], h: [25, 200] } }), /boxes\.w: min must not exceed max/);
  for (const w of [[50], [0, 400], [50, Infinity], '50-400']) {
    assert.throws(() => validate({ ...minimal(), boxes: { w, h: [25, 200] } }), /boxes\.w must be \[min, max\]/);
  }
  assert.throws(() => validate({ ...minimal(), boxes: [] }), /boxes: must be null/);
});

test('atBox redraws a piece at a declared box and refuses any other, by name', () => {
  const p = validate({ ...minimal(), boxes: { w: [50, 400], h: [25, 200] } });
  const narrow = atBox(p, { w: 60, h: 200 });
  assert.deepEqual(narrow.size, { w: 60, h: 200 });
  assert.deepEqual(p.size, { w: 100, h: 50 }, 'the declared piece is not changed');
  assert.equal(atBox(p, { w: 100, h: 50 }), p, 'its own size is itself');
  assert.throws(() => atBox(p, { w: 401, h: 50 }), { message: 'atBox: thing cannot draw at 401 x 50: w 401 is outside the declared [50, 400]; it takes widths 50 to 400 and heights 25 to 200' });
  assert.throws(() => atBox(p, { w: 100, h: 24 }), /h 24 is outside/);
  assert.throws(() => atBox(p, { w: NaN, h: 50 }), /a box is \{ w, h \}/);
  const fixed = validate(minimal());
  assert.equal(atBox(fixed, { w: 100, h: 50 }), fixed, 'a fixed piece accepts its own size');
  assert.throws(() => atBox(fixed, { w: 60, h: 50 }), /thing declares no boxes, so it draws only at 100 x 50/);
});

test('a piece that declares boxes is solved for its box, and the recipe names it', () => {
  const seen = [];
  const p = validate({
    ...minimal(),
    boxes: { w: [50, 400], h: [25, 200] },
    build: [['read the box', (s) => { seen.push({ ...s.box }); }]],
  });
  const at = solve(atBox(p, { w: 300, h: 30 }));
  assert.deepEqual(seen, [{ w: 300, h: 30 }], 'the build stages read the box they are solved for');
  assert.deepEqual(at.state.box, { w: 300, h: 30 });
  assert.deepEqual(at.manifest.size, { w: 300, h: 30 });
  assert.deepEqual(solve(p).state.box, { w: 100, h: 50 }, 'with no box chosen, it is the size');
  assert.equal('box' in solve(validate(minimal())).state, false, 'a piece without boxes keeps the state it always had');
});

test('a box timeline is refused by name unless it moves, fits the boxes and keeps the largest as the frame', () => {
  const boxed = { ...minimal(), size: { w: 200, h: 100 }, boxes: { w: [50, 400], h: [25, 200] }, time: { duration: 2, hz: 10 } };
  const keys = [{ t: 0, w: 200, h: 50 }, { t: 1, w: 80, h: 100 }];
  assert.equal(validate(boxed).reframe, null, 'a piece plays one box unless it declares a timeline');
  assert.deepEqual(validate({ ...boxed, reframe: keys }).reframe, keys);
  const refused = [
    [[keys[0]], /reframe: must be null or \[\{ t, w, h \}, \.\.\.\] with two or more boxes/],
    [[keys[0], { ...keys[1], at: 1 }], /unknown key\(s\) in reframe\[1\]: at/],
    [[keys[0], { ...keys[1], t: 1.5 }], /reframe\[1\]\.t must be a playhead in \[0, 1\]/],
    [[keys[0], { ...keys[1], w: 0 }], /reframe\[1\]\.w must be a positive finite number/],
    [[keys[0], { ...keys[1], t: 0 }], /reframe\[1\]\.t must come after reframe\[0\]\.t: the box moves, it never cuts/],
    [[keys[0], { ...keys[1], h: 300 }], /reframe: box 1, 80 x 300: h 300 is outside the declared \[25, 200\]/],
    [[keys[0], { ...keys[1], h: 90 }], /reframe: size must be the largest box, 200 x 90, which stays the film's frame; got 200 x 100/],
  ];
  for (const [reframe, why] of refused) assert.throws(() => validate({ ...boxed, reframe }), why);
  assert.throws(() => validate({ ...boxed, boxes: null, reframe: keys }), /reframe: thing declares no boxes/);
  assert.throws(() => validate({ ...boxed, time: null, reframe: keys }), /reframe: a box timeline needs a timeline/);
});

test('a box timeline moves the box rest to rest, centred in its frame, and holds it at either end', () => {
  const p = validate({
    ...minimal(), size: { w: 200, h: 100 }, boxes: { w: [50, 400], h: [25, 200] }, time: { duration: 2, hz: 10.5 },
    reframe: [{ t: 0.25, w: 200, h: 50 }, { t: 0.75, w: 80, h: 100 }],
  });
  assert.equal('box' in clockAt(validate({ ...minimal(), time: { duration: 2, hz: 10 } }), 0.5), false, 'a clock without a timeline is unchanged');
  const at = (t) => clockAt(p, t).box;
  assert.deepEqual(at(0), { w: 200, h: 50, x: 0, y: 25, from: 0, to: 1, u: 0 }, 'held before the first box');
  assert.deepEqual(at(0.25), at(0), 'at rest at the first box');
  const mid = at(0.5);
  assert.ok(Math.abs(mid.w - 140) < 1e-9 && Math.abs(mid.h - 75) < 1e-9 && mid.u === 0.5, 'halfway between at the middle');
  assert.ok(Math.abs(mid.x - 30) < 1e-9 && Math.abs(mid.y - 12.5) < 1e-9, 'centred in the frame');
  assert.ok(200 - at(0.3).w < 6, 'it leaves from rest, slower than at a constant speed');
  assert.deepEqual(at(1), { w: 80, h: 100, x: 60, y: 0, from: 1, to: 1, u: 0 }, 'held after the last box');
  assert.deepEqual(at(0.52), at(0.5), 'read at the drawn frame the playhead falls on');
  const s = solve(p);
  assert.deepEqual(s.state.box, { w: 200, h: 100 }, 'the build is solved for the frame');
  assert.deepEqual(s.state.reframe, p.reframe, 'and told every box of the timeline');
  assert.deepEqual(s.manifest.reframe, p.reframe, 'the recipe names the timeline');
  assert.equal('reframe' in solve(validate(minimal())).state, false, 'a piece without one keeps the state it always had');
  assert.equal('reframe' in solve(validate(minimal())).manifest, false, 'and the recipe it always had');
  assert.deepEqual(boxAt(p, frameT(p, 0.5)), clockAt(p, 0.5).box, 'boxAt matches clock.box on the piece');
  assert.deepEqual(boxAt(s.state, frameT(p, 0.5)), clockAt(p, 0.5).box, 'boxAt reads solved state { box, reframe } in build stages');
  assert.deepEqual(boxAt(validate(minimal())), { w: 100, h: 50, x: 0, y: 0, from: 0, to: 0, u: 0 }, 'without reframe, boxAt fills the frame at the origin');
  assert.throws(() => boxAt(null), /boxAt: expected a piece or solved state/);
  assert.throws(() => boxAt({}), /boxAt: expected size or box/);
  assert.throws(() => boxAt(p, NaN), /boxAt: playhead t must be a finite number/);
});

test('atBox plays a box timeline, and one box replaces a timeline, even at the piece\'s own size', () => {
  const p = validate({ ...minimal(), boxes: { w: [50, 400], h: [25, 200] }, time: { duration: 2, hz: 10 } });
  const keys = [{ t: 0, w: 300, h: 40 }, { t: 1, w: 60, h: 180 }];
  const played = atBox(p, keys);
  assert.deepEqual(played.size, { w: 300, h: 180 }, 'the frame is the widest width by the tallest height');
  assert.deepEqual(played.reframe, keys);
  assert.deepEqual(solve(played).manifest.reframe, keys);
  const fixed = atBox(played, { w: 300, h: 180 });
  assert.equal(fixed.reframe, null);
  assert.equal('reframe' in solve(fixed).manifest, false);
  assert.equal(atBox(p, { w: 100, h: 50 }), p, 'a piece without a timeline at its own size is itself');
  assert.throws(() => atBox(p, [keys[0], { ...keys[1], w: 20 }]), /atBox: thing cannot play that box timeline: box 1, 20 x 180: w 20 is outside/);
  assert.throws(() => atBox(p, [keys[0]]), /cannot play that box timeline: must be null or/);
  assert.throws(() => atBox(validate({ ...minimal(), time: { duration: 2, hz: 10 } }), keys), /thing declares no boxes/);
});

test('A STILL IS A LEGAL PIECE, and a timeline is opt-in', () => {
  assert.doesNotThrow(() => validate({ ...minimal(), time: null }));
  assert.doesNotThrow(() => validate({ ...minimal(), time: { duration: 4, hz: 12 } }));
  assert.doesNotThrow(() => validate({ ...minimal(), time: { duration: 4, hz: 12, loop: true } }));
  // `hold` was accepted by the contract, asserted by this very test, and read
  // by nothing -- a declaration that could not fail, two commits after the same
  // disease was cured for `params`. It is gone, and it is refused by name.
  assert.throws(() => validate({ ...minimal(), time: { duration: 4, hz: 12, hold: 1 } }), /unknown key\(s\) in time: hold/);
  assert.throws(() => validate({ ...minimal(), time: { duration: 4, hz: 12, fps: 24 } }), /unknown key\(s\) in time: fps/);
  assert.throws(() => validate({ ...minimal(), time: { duration: 0, hz: 12 } }), /time\.duration must be a positive/);
});

test('a still quantises every playhead to one frame', () => {
  const p = validate(minimal());
  assert.equal(frameCount(p), 1);
  for (const t of [0, 0.3, 0.999, 1]) assert.equal(frameT(p, t), 0);
});

test('a timeline quantises to the drawn-frame grid, and clamps outside [0,1]', () => {
  const p = validate({ ...minimal(), time: { duration: 2, hz: 10 } }); // 20 frames
  assert.equal(frameCount(p), 20);
  assert.equal(frameT(p, 0), 0);
  assert.equal(frameT(p, 1), 1);
  // 20 frames span [0,1] inclusive, so they sit at i/19 and NOTHING lands on
  // 0.5. The old lattice put them at i/20 -- 21 positions for 20 frames -- and
  // that spare position is the frame every video export used to drop.
  assert.equal(frameT(p, 0.5), 10 / 19);
  // 0.47 * 20 = 9.4 -> frame 9 -> 0.45
  assert.ok(Math.abs(frameT(p, 0.47) - 9 / 19) < 1e-12);
  assert.equal(frameT(p, -3), 0);
  assert.equal(frameT(p, 7), 1);
});

test('outputs: vector is a claim that must be made, and raster is always true', () => {
  assert.deepEqual(validate({ ...minimal(), outputs: ['raster', 'vector'] }).outputs, ['raster', 'vector']);
  assert.throws(() => validate({ ...minimal(), outputs: ['vector'] }), /must include 'raster'/);
  assert.throws(() => validate({ ...minimal(), outputs: ['pdf'] }), /unknown output "pdf"/);
  assert.throws(() => validate({ ...minimal(), outputs: [] }), /non-empty array/);
});

const knob = (over) => ({ min: 0, max: 1, value: 0.5, meaning: 'how wide the gap is', ...over });

test('a declared parameter must have a value inside its own range', () => {
  assert.doesNotThrow(() => validate({ ...minimal(), params: { k: knob() } }));
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ min: 1, max: 0 }) } }), /min must be less than max/);
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ value: 2 }) } }), /value must lie in \[min, max\]/);
});

test('a declared parameter must SAY WHAT IT DOES, and the saying is not optional', () => {
  // Three numbers and a source comment is a knob only one kind of reader can
  // use. The page shows this string under the slider and the contact sheet
  // lists it, so a reader who cannot open the file still knows what moving it
  // will do -- which is the difference between sweeping a parameter and
  // guessing at one.
  const e = grab(() => validate({ ...minimal(), params: { k: { min: 0, max: 1, value: 0.5 } } }));
  assert.ok(e instanceof PieceError);
  assert.match(e.message, /params\.k\.meaning must be a non-empty string/);
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ meaning: '   ' }) } }), /meaning must be a non-empty string/);
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ meaning: 42 }) } }), /meaning must be a non-empty string/);
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ meaning: 'x'.repeat(121) }) } }), /at most 120 characters/);
});

test('a params entry carries no keys beyond the four, and a misspelling is named', () => {
  // The same guard `size` and `time` already have, and for the same reason: a
  // key the contract ignores is a declaration that cannot fail. `step` and
  // `label` are the two an author reaches for first.
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ step: 0.1 }) } }), /unknown key\(s\) in params\.k: step/);
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ label: 'gap' }) } }), /unknown key\(s\) in params\.k: label/);
  assert.throws(() => validate({ ...minimal(), params: { k: knob({ meanning: 'typo' }) } }), /unknown key\(s\) in params\.k: meanning/);
});

test('build stages must be named, because a stage that throws is reported by name', () => {
  assert.throws(() => validate({ ...minimal(), build: [[null, () => {}]] }), /build\[0\]\[0\] must be a non-empty name/);
  assert.throws(() => validate({ ...minimal(), build: [['a']] }), /build\[0\] must be \[name, fn\]/);
});

test('solve reports every DECLARED stage, not only the ones that finished', () => {
  const p = validate({
    ...minimal(),
    state: () => ({ log: [] }),
    build: [
      ['one', (s) => s.log.push(1)],
      ['two', () => { throw new Error('boom'); }],
      ['three', (s) => s.log.push(3)],
    ],
  });
  const r = solve(p, 7);
  assert.equal(r.seed, 7);
  assert.deepEqual(r.state.log, [1]);
  assert.equal(r.stages.of, 3, 'the DECLARED count, so a skipped stage cannot hide');
  assert.equal(r.stages.ms.length, 1);
  assert.equal(r.stages.error.stage, 'two');
  assert.equal(r.stages.error.at, 1);
  assert.match(r.stages.error.message, /boom/);
});

test('a state() that throws is reported as a failed stage called state(), and no stage runs', () => {
  let ran = 0;
  const p = validate({ ...minimal(), state: () => { throw new Error('state boom'); }, build: [['one', () => { ran++; }]] });
  const r = solve(p, 7);
  assert.deepEqual(r.stages, { ms: [], of: 1, error: { stage: 'state()', at: -1, of: 1, message: 'state boom' } });
  assert.deepEqual([ran, r.seed, r.state.seed], [0, 7, 7]);
  // A state() that forgets its return fails the same way, by name.
  const none = solve(validate({ ...minimal(), state: () => {} }), 7);
  assert.deepEqual([none.stages.error.stage, none.stages.error.message], ['state()', 'state() returned no object']);
});

test('a build can be stopped at a named stage, and an unknown name is refused', () => {
  const p = validate({
    ...minimal(),
    state: () => ({ log: [] }),
    build: [
      ['one', (s) => s.log.push(1)],
      ['two', (s) => s.log.push(2)],
      ['three', (s) => s.log.push(3)],
    ],
  });

  const half = solve(p, 7, {}, { until: 'two' });
  assert.deepEqual(half.state.log, [1, 2], 'the named stage RUNS, and nothing after it does');
  assert.equal(half.stages.ms.length, 2);
  assert.equal(half.stages.of, 3, 'and the declared count still says how many there were');
  assert.equal(half.stages.error, null);

  // The first stage and the last one both, because a `break` in the wrong place
  // is right in the middle and wrong at the ends.
  assert.deepEqual(solve(p, 7, {}, { until: 'one' }).state.log, [1]);
  assert.deepEqual(solve(p, 7, {}, { until: 'three' }).state.log, [1, 2, 3]);
  assert.deepEqual(solve(p, 7).state.log, [1, 2, 3], 'and no `until` runs everything');

  // AN UNKNOWN NAME IS REFUSED, NOT IGNORED. If it meant "run everything", the
  // finished state would come back looking exactly like a stage that produced
  // all of it -- so a typo in a stage name would answer a question about step 2
  // with the contents of step 7, and read as a correct answer.
  const e = grab(() => solve(p, 7, {}, { until: 'tow' }));
  assert.ok(e instanceof PieceError);
  assert.match(e.message, /no build stage called "tow"/);
  assert.match(e.message, /Declared: one, two, three/);
});

test('summarise describes a build state instead of copying it', () => {
  // Raw state is typed arrays and nested polylines: JSON.stringify of it is
  // either wrong (a Float64Array becomes an object of indices) or megabytes.
  // What a reader outside the build wants is the SHAPE, one level down.
  const got = summarise({
    seed: 7,
    name: 'thing',
    done: true,
    nothing: null,
    field: Float64Array.from([2, -1, 4]),
    counts: [3, 1, 2],
    empty: [],
    forms: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
    params: { relief: 1.15, wells: 4 },
  });

  assert.deepEqual(got.seed, 7, 'a number is itself');
  assert.deepEqual(got.name, 'thing');
  assert.deepEqual(got.done, true);
  assert.deepEqual(got.nothing, null);
  assert.deepEqual(got.field, { length: 3, kind: 'Float64Array', min: -1, max: 4 },
    'a typed array reports its kind and the range it spans, not its contents');
  assert.deepEqual(got.counts, { length: 3, kind: 'array', min: 1, max: 3 });
  assert.deepEqual(got.empty, { length: 0, kind: 'array' }, 'and an empty list claims no range');
  assert.deepEqual(got.forms, { length: 2, kind: 'array', of: { keys: ['x', 'y'] } },
    'a list of objects says what is IN it -- "2 things" answers nothing');
  assert.deepEqual(got.params, { keys: ['relief', 'wells'] },
    'and an object is named rather than descended into');

  // The whole point is that it survives the trip to a caller outside the page.
  assert.deepEqual(JSON.parse(JSON.stringify(got)), got);
});

test('summarise reaches the shape of a real piece part-way through its build', () => {
  // The unit test above builds a state by hand, so it cannot notice summarise
  // being wired to nothing. This drives a shipped piece through the stage seam
  // and asserts the two stages report DIFFERENT shapes -- which is the entire
  // reason to look at an intermediate step.
  const p = validate(require('../examples/contours.js'));
  const names = p.build.map(([n]) => n);
  assert.ok(names.length >= 2, `contours has ${names.length} build stages`);
  const first = summarise(solve(p, 2026, {}, { until: names[0] }).state);
  const last = summarise(solve(p, 2026).state);
  assert.equal(first.paths.length, 0, 'nothing is traced before the tracing stage');
  assert.ok(last.paths.length > 0, 'and something is traced after it');
  assert.ok(Number.isFinite(first.field.min) && first.field.kind === 'Float64Array',
    `the sampled field came back as ${JSON.stringify(first.field)}`);
});

test('seed zero is a seed', () => {
  const p = validate({ ...minimal(), seed: 0 });
  assert.equal(p.seed, 0);
  assert.equal(solve(p).seed, 0);
});

test('a soundtrack is a function or nothing, and a still cannot have one', () => {
  assert.equal(validate(minimal()).sound, null, 'no sound unless a piece declares it');
  const timed = { ...minimal(), time: { duration: 1, hz: 10 } };
  assert.equal(typeof validate({ ...timed, sound() {} }).sound, 'function');
  assert.match(grab(() => validate({ ...timed, sound: 'chime.wav' })).message, /^sound: must be null or a function/);
  const e = grab(() => validate({ ...minimal(), sound() {} }));
  assert.ok(e instanceof PieceError);
  assert.match(e.message, /sound: a soundtrack needs a timeline/);
});

test('sound preroll is opt-in and needs a loop with a soundtrack', () => {
  const time = { duration: 1, hz: 10, loop: true, soundPreroll: true };
  const piece = { ...minimal(), time, sound() {} };
  assert.equal(validate(piece).time.soundPreroll, true);
  assert.doesNotThrow(() => validate({ ...minimal(), time: { ...time, loop: false, soundPreroll: false } }));
  for (const soundPreroll of [1, 'true', null]) {
    assert.throws(() => validate({ ...piece, time: { ...time, soundPreroll } }), /time\.soundPreroll must be true or false/);
  }
  for (const loop of [false, undefined]) {
    assert.throws(() => validate({ ...piece, time: { ...time, loop } }), /time\.soundPreroll requires time\.loop/);
  }
  const silent = grab(() => validate({ ...minimal(), time }));
  assert.match(silent.message, /time\.soundPreroll requires a sound function/);
  assert.deepEqual(silent.diagnostic, { code: 'conflict', path: 'time' });
});

/** A declared image of `w` x `h` pixels with `channels` bytes each, byte i holding i * 7 mod 256. */
const declared = (w = 4, h = 3, channels = 3) => ({
  w, h, channels, source: 'made from code', rights: 'the tests\'',
  pixels: Buffer.from(Uint8Array.from({ length: w * h * channels }, (_, i) => (i * 7) % 256)).toString('base64'),
});

test('images are opt-in, and every malformed declaration is refused by name', () => {
  assert.equal(validate(minimal()).images, null, 'no images unless a piece declares them');
  const img = declared();
  assert.equal(validate({ ...minimal(), images: { photo: img } }).images.photo, img);
  const refused = (images) => grab(() => validate({ ...minimal(), images })).message;
  for (const name of ['__proto__', 'prototype', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(refused({ [name]: img }), `images: images.${name} is a reserved prototype key`);
  }
  const shape = 'images: must be null or { name: { w, h, channels, pixels, source, rights } }';
  for (const v of [[], 'photo.png', {}, 3]) assert.equal(refused(v), shape, JSON.stringify(v));
  assert.equal(refused({ Photo: img }), 'images: "Photo" must be a name of letters and digits that starts with a lowercase letter, such as photo or ground2');
  assert.equal(refused({ 'my-photo': img }), 'images: "my-photo" must be a name of letters and digits that starts with a lowercase letter, such as photo or ground2');
  assert.ok(validate({ ...minimal(), images: { groundTwo2: img } }), 'camelCase with digits is a name');
  assert.equal(refused({ photo: null }), 'images: images.photo must be { w, h, channels, pixels, source, rights }');
  assert.equal(refused({ photo: { ...img, url: 'x' } }), 'images: images.photo: unknown key(s): url; known: w, h, channels, pixels, source, rights, encoding, trim');
  assert.equal(refused({ photo: { ...img, w: 2.5 } }), 'images: images.photo.w must be a positive whole number of pixels');
  assert.equal(refused({ photo: { ...img, h: 0 } }), 'images: images.photo.h must be a positive whole number of pixels');
  assert.equal(refused({ photo: { ...img, w: 4097, h: 4096 } }), 'images: images.photo is 4097 x 4096 = 16781312 pixels, over the 16777216 one image may hold');
  assert.equal(refused({ photo: { ...img, channels: 2 } }), 'images: images.photo.channels must be 1 (grey), 3 (RGB) or 4 (RGBA)');
  for (const pixels of ['AAA', 'AA*A', 'AA==A===', 7]) assert.equal(refused({ photo: { ...img, pixels } }), 'images: images.photo.pixels is not base64 text; npm run image writes it', String(pixels));
  assert.equal(refused({ photo: { ...img, pixels: img.pixels.slice(0, -4) } }), 'images: images.photo.pixels must be base64 text of 4 x 3 x 3 = 36 bytes; it holds 33');
  assert.equal(refused({ photo: { ...img, channels: 4 } }), 'images: images.photo.pixels must be base64 text of 4 x 3 x 4 = 48 bytes; it holds 36');
  const short = { ...img, w: 5, h: 1, channels: 1, pixels: Buffer.from([1, 2, 3, 4, 5]).toString('base64') };
  assert.equal(validate({ ...minimal(), images: { photo: short } }).images.photo, short, 'padding counts: 5 bytes is 8 characters with one =');
  assert.equal(refused({ photo: { ...short, w: 6 } }), 'images: images.photo.pixels must be base64 text of 6 x 1 x 1 = 6 bytes; it holds 5');
  for (const source of [undefined, '', '  ', 'x'.repeat(201)]) {
    assert.equal(refused({ photo: { ...img, source } }), 'images: images.photo.source must name where the image came from, such as the user\'s own photo or a URL, in at most 200 characters');
  }
  assert.equal(refused({ photo: { ...img, rights: '' } }), 'images: images.photo.rights must say whose the image is and on what terms, as the user gave them, in at most 200 characters; the library grants none');
});

test('a solve hands every build a fresh copy of each image, and only a piece that declares images has them', () => {
  assert.equal('images' in solve(validate(minimal())).state, false);
  const img = declared();
  let seen = null;
  const p = validate({ ...minimal(), images: { photo: img }, build: [['spoil', (s) => { seen = s.images.photo; if (s.seed === 1) s.images.photo.data.fill(0); }]] });
  const first = solve(p, 1);
  assert.deepEqual(Object.keys(seen), ['w', 'h', 'channels', 'data', 'source', 'rights']);
  assert.ok(first.state.images.photo.data.every((v) => v === 0), 'the build wrote into its own copy');
  const second = solve(p, 2).state.images.photo.data;
  const want = Buffer.from(img.pixels, 'base64');
  let at = -1;
  for (let i = 0; i < want.length && at < 0; i++) if (second[i] !== want[i]) at = i;
  assert.equal(at, -1, 'the next solve reads the declared bytes, untouched by the last build');
  assert.equal(second.length, want.length);
});

test('the manifest names every image by size, digest, source and rights, never its pixels, and a changed byte changes the digest', () => {
  assert.equal('images' in solve(validate(minimal())).manifest, false, 'a recipe without images has no key');
  const img = declared();
  const { images } = solve(validate({ ...minimal(), images: { photo: img } })).manifest;
  assert.deepEqual(Object.keys(images.photo), ['w', 'h', 'channels', 'digest', 'source', 'rights']);
  assert.match(images.photo.digest, /^fnv1a32:[0-9a-f]{8}$/);
  assert.equal(images.photo.source, 'made from code');
  const bytes = Buffer.from(img.pixels, 'base64');
  bytes[17] ^= 1;
  const other = solve(validate({ ...minimal(), images: { photo: { ...img, pixels: bytes.toString('base64') } } })).manifest.images.photo;
  assert.notEqual(other.digest, images.photo.digest);
  // FNV-1a of the empty string and of "a", the algorithm's published values.
  const { digest } = require('../core/image.js');
  assert.equal(digest(new Uint8Array(0)), 'fnv1a32:811c9dc5');
  assert.equal(digest(Uint8Array.of(0x61)), 'fnv1a32:e40c292c');
});

// A state written out, bit for bit: typed arrays as their bytes, -0 and NaN told
// apart, and a reference met a second time as @n, so two states that differ in
// one number, one sign or one shared object read differently.
function digestOf(root) {
  const seen = new Map();
  const go = (v) => {
    if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
    if (typeof v === 'bigint') return `${v}n`;
    if (v === null || typeof v !== 'object') return `${typeof v}:${String(v)}`;
    if (seen.has(v)) return `@${seen.get(v)}`;
    seen.set(v, seen.size);
    if (ArrayBuffer.isView(v)) {
      const own = Object.keys(v).filter((k) => !/^\d+$/.test(k)).map((k) => `,${k}:${go(v[k])}`).join('');
      return `${v.constructor.name}:${Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('hex')}${own}`;
    }
    if (Array.isArray(v)) return `[${v.map(go).join(',')}]`;
    return `{${Object.keys(v).map((k) => `${k}:${go(v[k])}`).join(',')}}`;
  };
  return go(root);
}

/** Fails at the first character where two digests differ, never printing either whole. */
function sameAs(got, want, what) {
  if (got === want) return;
  let i = 0;
  while (got[i] === want[i]) i++;
  assert.fail(`${what}: the states first differ at character ${i} of ${want.length}: got ...${got.slice(Math.max(0, i - 24), i + 24)}, want ...${want.slice(Math.max(0, i - 24), i + 24)}`);
}

/**
 * A piece of three stages that declare what they read: `field` reads no param and
 * fills a typed array, a tree, -0, NaN and one object held twice; `tilt` reads a
 * and changes what `field` made; `shade` reads b and c. `runs` counts each run.
 * With `boom`, `shade` throws while c is over 0.8.
 */
const layered = (runs, boom = false) => validate({
  ...minimal(),
  boxes: { w: [50, 200], h: [25, 100] },
  params: { a: knob(), b: knob(), c: knob() },
  state: () => ({ log: [] }),
  build: [
    ['field', (s) => {
      runs[0]++;
      s.field = Float64Array.from({ length: 64 }, (_, i) => Math.sin(i * s.seed + s.box.w));
      s.field[5] = -0;
      s.field[6] = NaN;
      s.shared = { n: 1, tags: ['x'] };
      s.pair = [s.shared, s.shared];
      s.tree = { name: 'tree', kids: [{ at: [1, 2, 3] }, { at: [4, 5, 6] }], big: 10n, nothing: undefined, none: null };
    }, []],
    ['tilt', (s) => {
      runs[1]++;
      s.tilt = s.params.a * 3;
      s.tree.kids[0].at[0] = s.params.a;
      s.shared.n += s.field[1];
      s.shared.tags.push('t');
    }, ['a']],
    ['shade', (s) => {
      runs[2]++;
      if (boom && s.params.c > 0.8) throw new Error('too bright');
      s.out = Float64Array.from(s.field, (v) => v * s.params.b + s.params.c);
      s.total = s.out.reduce((x, y) => x + y, 0) + s.shared.n;
      s.shared.tags.push(`c${s.params.c}`);
    }, ['b', 'c']],
  ],
});
const LAYERS = [[], ['a'], ['b', 'c']];

test('a build stage may declare the params it reads, and the declaration is checked', () => {
  const stage = (...rest) => ({ ...minimal(), params: { k: knob() }, build: [['one', () => {}, ...rest]] });
  assert.doesNotThrow(() => validate(stage([])));
  assert.doesNotThrow(() => validate(stage(['k'])));
  assert.deepEqual(validate(stage(['k'])).build[0][2], ['k'], 'kept as written');
  assert.doesNotThrow(() => validate({ ...minimal(), build: [['one', () => {}, []], ['two', () => {}]] }), 'a build may mix both');
  for (const bad of ['k', 7, null, undefined, {}, ['k', 'k'], [''], [3], [null]]) {
    assert.match(grab(() => validate(stage(bad))).message, /^build: build\[0\]\[2\] (must be an array of the names|names a param twice)/, String(bad));
  }
  assert.match(grab(() => validate({ ...minimal(), build: [['one', () => {}, [], 'extra']] })).message, /^build: build\[0\] must be \[name, fn\] or \[name, fn, \[names/);
  assert.match(grab(() => validate({ ...minimal(), build: [['one']] })).message, /^build: build\[0\] must be \[name, fn\]/);
  // A name the piece does not declare is refused where params can be seen, by stage and name.
  const e = grab(() => validate({ ...minimal(), params: { k: knob() }, build: [['one', () => {}, ['k']], ['two', () => {}, ['k', 'zzz']]] }));
  assert.ok(e instanceof PieceError);
  assert.equal(e.message, 'build: build[1] (two) reads params.zzz, which the piece does not declare; declared: k');
  assert.deepEqual(e.diagnostic, { code: 'conflict', path: 'build' });
  assert.match(grab(() => validate({ ...minimal(), build: [['one', () => {}, ['k']]] })).message, /declared: \(none\)$/);
});

test('a stage that declares what it reads cannot read another param, in any solve', () => {
  const piece = (reads) => validate({ ...minimal(), params: { a: knob(), b: knob() }, build: [['one', (s) => { s.sum = s.params.a + s.params.b; }, reads]] });
  const bad = solve(piece(['a']), 1);
  assert.deepEqual([bad.stages.error.stage, bad.stages.error.at, bad.stages.error.of], ['one', 0, 1]);
  assert.equal(bad.stages.error.message, 'stage "one" read params.b, which it does not declare; declare it in the stage\'s reads');
  assert.equal('sum' in bad.state, false);
  assert.match(solve(piece([]), 1).stages.error.message, /read params\.a,/, 'declaring nothing reads nothing');
  assert.equal(solve(piece(['a', 'b']), 1).state.sum, 1);
  assert.equal(solve(piece(['b', 'a']), 1, { a: 0.25, b: 0.5 }).state.sum, 0.75);
  // A stage with no declaration, or a piece with none, reads everything from the real object.
  const kept = [];
  const plain = solve(validate({ ...minimal(), params: { a: knob(), b: knob() }, build: [['one', (s) => { kept.push(s.params); s.sum = s.params.a + s.params.b; }], ['two', (s) => { kept.push(s.params); }]] }), 1);
  assert.equal(plain.state.sum, 1);
  assert.ok(kept[0] === kept[1] && kept[0] === plain.state.params, 'one params object throughout');
  // The real params are back on the state after a stage that declares, whether it finished or threw.
  const seen = [];
  const both = solve(validate({ ...minimal(), params: { a: knob(), b: knob() }, build: [['one', (s) => { seen.push(s.params); }, ['a']], ['two', (s) => { seen.push(s.params); return s.params.b; }, ['a']]] }), 1);
  assert.notEqual(seen[0], both.state.params);
  assert.ok(Object.isFrozen(seen[0]) && !Object.isFrozen(both.state.params));
  assert.equal(both.stages.error.stage, 'two');
  assert.equal(both.state.params.b, 0.5, 'readable after the failure');
  assert.deepEqual(Object.keys(seen[0]), ['a', 'b'], 'the view lists every param, and only the declared ones can be read');
  assert.equal(Object.getOwnPropertyDescriptor(seen[0], 'a').value, 0.5);
});

test('a reused solve equals a full solve bit for bit for every parameter change', () => {
  const runs = [0, 0, 0], p = layered(runs), cache = {};
  const names = ['field', 'tilt', 'shade'];
  let was = null;
  /** One cached solve, against a plain one of the same arguments, and which stages it ran. */
  const step = (what, seed, params, at = p) => {
    runs.fill(0);
    const got = solve(at, seed, params, { cache });
    const ran = runs.slice();
    const want = solve(at, seed, params);
    sameAs(digestOf(got.state), digestOf(want.state), what);
    assert.equal(JSON.stringify(got.manifest), JSON.stringify(want.manifest), `${what}: the recipe`);
    assert.deepEqual(got.stages.ms.map(([n]) => n), names, `${what}: every declared stage is reported`);
    assert.equal(got.stages.error, null);
    assert.ok(got.state.pair[0] === got.state.shared && got.state.pair[1] === got.state.shared, `${what}: one object is still one object`);
    // The first stage that reads a param that moved, or all of them when nothing but params can have moved.
    const next = { a: 0.5, b: 0.5, c: 0.5, ...params };
    const moved = was && was.seed === seed && was.at === at ? Object.keys(next).filter((k) => !Object.is(next[k], was.params[k])) : null;
    const reader = moved === null ? 0 : LAYERS.findIndex((reads) => reads.some((k) => moved.includes(k)));
    // With nothing moved, the last stage that reads a param runs again.
    const from = reader < 0 ? LAYERS.length - 1 : reader;
    assert.equal(got.stages.reused, from, `${what}: stages reused`);
    assert.deepEqual(ran, names.map((_, i) => (i < from ? 0 : 1)), `${what}: stages run`);
    was = { seed, at, params: next };
    return got;
  };
  step('the first solve', 1, {});
  step('nothing changed', 1, {});
  step('a alone', 1, { a: 0.9 });
  step('b alone', 1, { a: 0.9, b: 0.1 });
  step('c alone', 1, { a: 0.9, b: 0.1, c: 0.8 });
  step('b and c', 1, { a: 0.9, b: 0.6, c: 0.2 });
  step('a and c', 1, { a: 0.1, b: 0.6, c: 0.7 });
  step('back to an earlier value', 1, { a: 0.9, b: 0.6, c: 0.7 });
  step('the same again', 1, { a: 0.9, b: 0.6, c: 0.7 });
  // Each param at its three pins, one at a time.
  for (const k of ['a', 'b', 'c']) for (const v of [0, 1, 0.5]) step(`${k} at ${v}`, 1, { [k]: v });
  step('one more nudge of a', 1, { a: 0.5000001 });
  step('another seed', 2, {});
  step('and a change under it', 2, { b: 0.75 });
  step('the first seed again', 1, { b: 0.75 });
  const wide = atBox(p, { w: 160, h: 80 });
  step('another box', 1, {}, wide);
  step('and a change under it', 1, { a: 0.25 }, wide);
  step('back to the first box', 1, { a: 0.25 });
  assert.equal(JSON.stringify(solve(wide, 1).state.box), '{"w":160,"h":80}');
});

test('a reused solve never shares memory with the cache or with an earlier solve', () => {
  const runs = [0, 0, 0], p = layered(runs), cache = {};
  const first = solve(p, 1, {}, { cache });
  // Spoil everything the first solve handed out: neither the cache nor the next solve may see it.
  first.state.field.fill(7);
  first.state.out.fill(5);
  first.state.shared.n = 99;
  first.state.tree.kids.length = 0;
  first.state.pair.length = 0;
  const second = solve(p, 1, { c: 0.9 }, { cache });
  assert.equal(second.stages.reused, 2);
  sameAs(digestOf(second.state), digestOf(solve(p, 1, { c: 0.9 }).state), 'after the first state was spoiled');
  second.state.out.fill(3);
  second.state.field[0] = 1e9;
  second.state.shared.n = -1;
  second.state.tree.name = 'spoiled';
  const third = solve(p, 1, { c: 0.9 }, { cache });
  assert.equal(third.stages.reused, 2, 'nothing changed: only the last stage that reads a param runs again');
  sameAs(digestOf(third.state), digestOf(solve(p, 1, { c: 0.9 }).state), 'after the second state was spoiled');
  assert.ok(third.state !== second.state && third.state.field.buffer !== second.state.field.buffer && third.state.out.buffer !== second.state.out.buffer);
  third.state.tree.kids[1].at.push(0);
  // A move of c starts from what the cache kept before shade, not from the state the second solve handed out and spoiled.
  sameAs(digestOf(solve(p, 1, { c: 0.4 }, { cache }).state), digestOf(solve(p, 1, { c: 0.4 }).state), 'a second move of c');
  sameAs(digestOf(solve(p, 1, { a: 0.1, c: 0.9 }, { cache }).state), digestOf(solve(p, 1, { a: 0.1, c: 0.9 }).state), 'the next move starts from what the cache kept');
});

test('state that cannot be copied falls back to a full solve', () => {
  const cases = {
    'a function': [(s) => { s.f = () => 1; }, []],
    'a class instance': [(s) => { s.o = new (class Thing {})(); }, []],
    'a symbol key': [(s) => { s[Symbol('k')] = 1; }, []],
    'a Map': [(s) => { s.m = new Map([[1, 2]]); }, []],
    'a sparse array': [(s) => { s.a = [1, , 3]; }, []],
    'an array with a property of its own': [(s) => { s.a = [1, 2]; s.a.name = 'x'; }, []],
    'a typed array with a property of its own': [(s) => { s.g = new Float32Array(4); s.g.cols = 2; }, []],
    'an array with a symbol key': [(s) => { s.g = [1, 2]; s.g[Symbol.for('cols')] = 2; }, []],
    'a typed array with a symbol key': [(s) => { s.g = new Float32Array(4); s.g[Symbol.for('cols')] = 2; }, []],
    'an accessor': [(s) => { Object.defineProperty(s, 'g', { get: () => 1, enumerable: true }); }, []],
    'a Buffer': [(s) => { s.b = Buffer.from([1, 2, 3]); }, []],
    'two views of one buffer': [(s) => { const b = new ArrayBuffer(8); s.x = new Uint8Array(b); s.y = new Uint32Array(b); }, []],
    'half of a buffer': [(s) => { s.x = new Float64Array(8).subarray(2, 6); }, []],
    'a frozen object': [(s) => { s.o = Object.freeze({ a: 1 }); }, []],
    'a stage that keeps its view of the params': [(s) => { s.keep = s.params; }, ['a']],
  };
  for (const [what, [make, reads]] of Object.entries(cases)) {
    const runs = [0, 0];
    const p = validate({
      ...minimal(),
      params: { a: knob(), b: knob() },
      build: [['make', (s) => { runs[0]++; make(s); }, reads], ['use', (s) => { runs[1]++; s.used = s.params.a * 10 * (s.g ? (s.g.cols || s.g[Symbol.for('cols')]) : 1); }, ['a']]],
    });
    const cache = {};
    for (const params of [{}, { a: 0.9 }, { a: 0.9 }, { a: 0.2, b: 0.3 }]) {
      runs.fill(0);
      const got = solve(p, 1, params, { cache });
      assert.deepEqual(runs, [1, 1], `${what}: every stage runs again`);
      assert.equal(got.stages.reused, 0, what);
      assert.equal(got.stages.error, null, what);
      const want = solve(p, 1, params);
      assert.equal(got.state.used, want.state.used, what);
      assert.equal(digestOf(got.state.params), digestOf(want.state.params), what);
    }
  }
});

test('a failing build clears the cache', () => {
  const runs = [0, 0, 0], p = layered(runs, true), cache = {};
  solve(p, 1, {}, { cache });
  runs.fill(0);
  const bad = solve(p, 1, { c: 0.9 }, { cache });
  assert.deepEqual([bad.stages.error.stage, bad.stages.error.at, bad.stages.error.of, bad.stages.error.message], ['shade', 2, 3, 'too bright']);
  assert.deepEqual(runs, [0, 0, 1], 'it started from the stage that reads c');
  assert.equal(Object.isFrozen(bad.state.params), false, 'the real params are on the partial state');
  assert.equal(bad.state.params.c, 0.9);
  runs.fill(0);
  const good = solve(p, 1, { c: 0.3 }, { cache });
  assert.deepEqual(runs, [1, 1, 1], 'the next solve is a full one');
  assert.equal(good.stages.reused, 0);
  sameAs(digestOf(good.state), digestOf(solve(p, 1, { c: 0.3 }).state), 'after a failed solve');
  // A failure in a cold solve leaves nothing behind either.
  const fresh = {};
  assert.equal(solve(p, 1, { c: 0.95 }, { cache: fresh }).stages.error.stage, 'shade');
  runs.fill(0);
  assert.equal(solve(p, 1, { c: 0.1 }, { cache: fresh }).stages.reused, 0);
  assert.deepEqual(runs, [1, 1, 1]);
});

test('a piece that declares nothing solves exactly as before', () => {
  const runs = [0, 0];
  const plain = validate({ ...minimal(), params: { a: knob() }, build: [['one', (s) => { runs[0]++; s.x = s.params.a; }], ['two', (s) => { runs[1]++; s.y = s.x * 2; }]] });
  assert.equal('reused' in solve(plain, 1).stages, false, 'no key without a cache');
  const cache = {};
  for (const a of [0.1, 0.1, 0.9]) {
    runs.fill(0);
    const got = solve(plain, 1, { a }, { cache });
    assert.equal(got.state.y, a * 2);
    assert.deepEqual(runs, [1, 1], 'every stage runs, as it always did');
    assert.equal('reused' in got.stages, false, 'and a cache changes nothing it was not asked to');
  }
  assert.deepEqual(cache, {}, 'a build that declares nothing leaves nothing in a cache');
  // A piece that declares gets no key either without a cache.
  assert.equal('reused' in solve(layered([0, 0, 0]), 1).stages, false);
  // `until` is a look at part of a build: it neither reads nor writes the cache.
  const lruns = [0, 0, 0], p = layered(lruns), kept = {};
  solve(p, 1, {}, { cache: kept });
  lruns.fill(0);
  const half = solve(p, 1, { b: 0.9 }, { cache: kept, until: 'tilt' });
  assert.deepEqual(lruns, [1, 1, 0], 'the look runs from the start');
  assert.equal('reused' in half.stages, false);
  assert.equal('out' in half.state, false);
  lruns.fill(0);
  const full = solve(p, 1, { b: 0.9 }, { cache: kept });
  assert.deepEqual([full.stages.reused, ...lruns], [2, 0, 0, 1], 'and the cache is as the last full solve left it');
  sameAs(digestOf(full.state), digestOf(solve(p, 1, { b: 0.9 }).state), 'after a look');
  assert.match(grab(() => solve(p, 1, {}, { cache: true })).message, /^solve: options\.cache must be an object/);
});

test('play.targets is validated and clock.focus is exposed only when play.targets is declared', () => {
  const { clockAt } = require('../core/piece.js');
  const plain = validate({ ...minimal(), play: { step() {} } });
  assert.equal(plain.play.targets, null);
  assert.equal('focus' in clockAt(plain, 0, { focus: 'a' }), false, 'clock omits focus when play.targets is absent');

  const withTargets = validate({ ...minimal(), play: { step() {}, targets: () => [] } });
  assert.equal(typeof withTargets.play.targets, 'function');
  assert.equal(clockAt(withTargets, 0).focus, null);
  assert.equal(clockAt(withTargets, 0, { focus: 'btn' }).focus, 'btn');
  assert.equal(clockAt(withTargets, 0, { focus: 42 }).focus, null);

  assert.match(
    grab(() => validate({ ...minimal(), play: { step() {}, targets: [] } })).message,
    /^play: play\.targets must be a function \(state, t\) returning named target regions$/,
  );
});

test('FIELDS.play.doc names every cue kind in core/play.js CUE_KINDS', () => {
  const { FIELDS } = require('../core/piece.js');
  const { CUE_KINDS } = require('../core/play.js');
  const kinds = Object.keys(CUE_KINDS);
  assert.equal(Object.isFrozen(CUE_KINDS), true);
  assert.equal(kinds.length, 12);
  const doc = FIELDS.play.doc;
  assert.match(doc, /\bpan\b/, 'FIELDS.play.doc mentions pan');
  const match = /with one of ([a-z, ]+?) or ([a-z]+)/.exec(doc);
  assert.ok(match, 'FIELDS.play.doc lists cue kinds');
  const documented = [...match[1].split(', ').map((s) => s.trim()), match[2].trim()];
  assert.deepEqual(documented, kinds, 'FIELDS.play.doc cue kinds match CUE_KINDS exactly');
});

test('finish validates alongside play while stills still refuse finish', () => {
  const fin = { grain: 0.3, weave: 1, vignette: 0.25, shutter: 4 };
  const interactive = validate({ ...minimal(), play: { step() {} }, finish: fin });
  assert.deepEqual(interactive.finish, fin);
  assert.equal(interactive.time, null);
  const stillErr = grab(() => validate({ ...minimal(), finish: fin }));
  assert.ok(stillErr instanceof PieceError);
  assert.match(stillErr.message, /finish: a film finish needs a timeline/);
  assert.deepEqual(stillErr.diagnostic, { code: 'conflict', path: 'finish' });
});

test('Object.prototype keys cannot bypass unknown-key validation or unknown-param checks', () => {
  for (const key of ['toString', 'valueOf', 'constructor', 'hasOwnProperty']) {
    const e = grab(() => validate({ ...minimal(), [key]: 'bad' }));
    assert.ok(e instanceof PieceError, `validate refuses ${key}`);
    assert.match(e.message, new RegExp(`unknown key\\(s\\): ${key}`));
    assert.deepEqual(e.diagnostic.code, 'unknown-key');
    assert.deepEqual(e.diagnostic.got, [key]);
  }
  const protoPiece = { ...JSON.parse('{"__proto__": 1}'), ...minimal() };
  const protoErr = grab(() => validate(protoPiece));
  assert.ok(protoErr instanceof PieceError);
  assert.match(protoErr.message, /unknown key\(s\): __proto__/);
  assert.deepEqual(protoErr.diagnostic.got, ['__proto__']);

  const bare = validate(minimal());
  const withParam = validate({ ...minimal(), params: { k: knob() } });
  for (const piece of [bare, withParam]) {
    for (const key of ['toString', 'valueOf', 'constructor', 'hasOwnProperty']) {
      const e = grab(() => solve(piece, 1, { [key]: 1 }));
      assert.ok(e instanceof PieceError, `solve refuses ${key}`);
      assert.match(e.message, new RegExp(`^unknown param: ${key}\\.`));
    }
    const eProto = grab(() => solve(piece, 1, JSON.parse('{"__proto__": 1}')));
    assert.ok(eProto instanceof PieceError);
    assert.match(eProto.message, /^unknown param: __proto__\./);
  }
});

test('declared params reject reserved prototype keys and summarise keeps own __proto__ safely', () => {
  for (const key of ['constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
    const e = grab(() => validate({ ...minimal(), params: { [key]: knob() } }));
    assert.ok(e instanceof PieceError, `validate refuses param ${key}`);
    assert.match(e.message, new RegExp(`params\\.${key} is a reserved prototype key`));
    assert.deepEqual([e.diagnostic.code, e.diagnostic.path], ['invalid-field', 'params']);
  }
  const protoParams = JSON.parse('{"__proto__": {"min": 0, "max": 1, "value": 0.5, "meaning": "bad"}}');
  const protoErr = grab(() => validate({ ...minimal(), params: protoParams }));
  assert.ok(protoErr instanceof PieceError);
  assert.match(protoErr.message, /params\.__proto__ is a reserved prototype key/);
  assert.deepEqual([protoErr.diagnostic.code, protoErr.diagnostic.path], ['invalid-field', 'params']);

  // Even an unvalidated piece with a prototype key in params cannot accept it in solve.
  const unvalidated = { ...validate(minimal()), params: protoParams };
  const solveErr = grab(() => solve(unvalidated, 1, JSON.parse('{"__proto__": 0.5}')));
  assert.ok(solveErr instanceof PieceError);
  assert.match(solveErr.message, /^unknown param: __proto__\./);

  const summary = summarise(JSON.parse('{"__proto__": {"x": 1}, "ok": 2}'));
  assert.equal(Object.getPrototypeOf(summary), Object.prototype);
  assert.equal(Object.hasOwn(summary, '__proto__'), true);
  assert.deepEqual(summary.ok, 2);
});

test('validate enforces own 64-hex SOURCE_DIGEST and rejects invalid or inherited values', () => {
  const validHex = '0123456789abcdef'.repeat(4);
  const valid = validate({ ...minimal(), [SOURCE_DIGEST]: validHex });
  assert.equal(valid[SOURCE_DIGEST], validHex);
  assert.equal(solve(valid, 1).manifest.sourceDigest, validHex);

  const unset = validate({ ...minimal(), [SOURCE_DIGEST]: undefined });
  assert.equal(Object.hasOwn(unset, SOURCE_DIGEST), false);
  assert.equal(solve(unset, 1).manifest.sourceDigest, undefined);

  for (const bad of ['', 'abc', 'A'.repeat(64), '0'.repeat(63), '0'.repeat(65), 'g'.repeat(64), null, 123, false, {}]) {
    const e = grab(() => validate({ ...minimal(), [SOURCE_DIGEST]: bad }));
    assert.ok(e instanceof PieceError, `refuses invalid SOURCE_DIGEST ${JSON.stringify(bad)}`);
    assert.deepEqual([e.diagnostic.code, e.diagnostic.path], ['invalid-field', 'sourceDigest']);
  }

  let getterCalled = false;
  const withGetter = minimal();
  Object.defineProperty(withGetter, SOURCE_DIGEST, {
    enumerable: true,
    get() { getterCalled = true; return validHex; },
  });
  const getterErr = grab(() => validate(withGetter));
  assert.ok(getterErr instanceof PieceError);
  assert.equal(getterCalled, false);
  assert.deepEqual([getterErr.diagnostic.code, getterErr.diagnostic.path], ['invalid-field', 'sourceDigest']);

  const inherited = Object.assign(Object.create({ [SOURCE_DIGEST]: validHex }), minimal());
  const inheritedErr = grab(() => validate(inherited));
  assert.ok(inheritedErr instanceof PieceError);
  assert.match(inheritedErr.message, /not inherited/);
  assert.deepEqual([inheritedErr.diagnostic.code, inheritedErr.diagnostic.path], ['invalid-field', 'sourceDigest']);
});

test('summarise handles self-cyclic and mutually cyclic arrays without overflowing while preserving DAGs', () => {
  const self = [];
  self.push(self);
  const a = [];
  const b = [a];
  a.push(b);
  const shared = [1, 2, 3];

  const summary = summarise({ self, mutual: a, pair: [shared, shared], again: shared });
  assert.deepEqual(summary.self, { length: 1, kind: 'array', of: { length: 1, kind: 'array', cycle: true } });
  assert.deepEqual(summary.mutual, {
    length: 1,
    kind: 'array',
    of: { length: 1, kind: 'array', of: { length: 1, kind: 'array', cycle: true } },
  });
  assert.deepEqual(summary.pair, { length: 2, kind: 'array', of: { length: 3, kind: 'array', min: 1, max: 3 } });
  assert.deepEqual(summary.again, { length: 3, kind: 'array', min: 1, max: 3 });
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary);
});

test('getter or non-writable array slots disable solve cache reuse', () => {
  const makeGetterArray = (counter) => {
    const arr = [];
    Object.defineProperty(arr, 0, {
      enumerable: true,
      configurable: true,
      get() { counter.reads++; return counter.reads * 10; },
    });
    return arr;
  };
  const makeSlotArray = (desc) => {
    const arr = [1];
    Object.defineProperty(arr, 0, desc);
    return arr;
  };
  const makeFixedLengthArray = () => {
    const arr = [1];
    Object.defineProperty(arr, 'length', { writable: false });
    return arr;
  };

  for (const [label, setup] of [
    ['getter slot', (counter) => makeGetterArray(counter)],
    ['non-writable slot', () => makeSlotArray({ value: 5, writable: false, enumerable: true, configurable: true })],
    ['non-configurable slot', () => makeSlotArray({ value: 5, writable: true, enumerable: true, configurable: false })],
    ['non-enumerable slot', () => makeSlotArray({ value: 5, writable: true, enumerable: false, configurable: true })],
    ['non-writable length', () => makeFixedLengthArray()],
  ]) {
    const runs = [0, 0];
    const counter = { reads: 0 };
    const p = validate({
      ...minimal(),
      params: { a: knob() },
      build: [
        ['make', (s) => { runs[0]++; s.arr = setup(counter); }, []],
        ['use', (s) => { runs[1]++; s.used = s.arr[0] + s.params.a; }, ['a']],
      ],
    });
    const cache = {};
    for (const a of [0.1, 0.2, 0.2]) {
      runs.fill(0);
      const got = solve(p, 1, { a }, { cache });
      assert.deepEqual(runs, [1, 1], `${label}: cache reuse disabled`);
      assert.equal(got.stages.reused, 0, label);
      assert.equal(got.stages.error, null, label);
    }
    if (label === 'getter slot') {
      assert.equal(counter.reads, 3, 'getter runs freshly on every solve without snapshotting stale value');
    }
  }
});
