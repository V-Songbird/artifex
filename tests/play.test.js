'use strict';

// Interactive pieces: the play field's validation, a session as a pure
// function of seed, parameters and an input log, the log's shape, a saved
// session run again, and the film a session makes.

const test = require('node:test');
const assert = require('node:assert/strict');
const { validate, solve, PieceError, VERSION } = require('../core/piece.js');
const { drawFrame, playheads } = require('../core/render.js');
const play = require('../core/play.js');
const FIXTURE = require('../tools/fixtures/play-piece.cjs');

/** A surface that writes down every call and assignment, so two drawings compare as text. */
function recorder() {
  const calls = [];
  const surface = new Proxy({}, {
    get: (_, key) => (key === 'canvas' ? undefined : (...args) => { calls.push([key, ...args]); }),
    set: (_, key, value) => { calls.push(['=' + String(key), value]); return true; },
  });
  return { surface, text: () => JSON.stringify(calls) };
}

/** The marks of `piece` drawn from `solved` at `t`. */
function marks(piece, solved, t) {
  const r = recorder();
  drawFrame(r.surface, piece, solved, t);
  return r.text();
}

// The same small game every test plays: two presses, a drag, arrow keys and Enter.
const INPUTS = {
  3: [{ kind: 'down', x: 30, y: 40 }],
  4: [{ kind: 'move', x: 31, y: 41 }, { kind: 'move', x: 50, y: 60 }, { kind: 'up', x: 50, y: 60 }],
  9: [{ kind: 'key', key: 'ArrowRight', down: true }, { kind: 'key', key: 'ArrowRight', down: false }],
  10: [{ kind: 'key', key: 'Enter', down: true }],
  14: [{ kind: 'down', x: 120, y: 90 }],
};

function playGame(piece = FIXTURE, seed = 5, params = {}, ticks = 20) {
  const s = play.session(piece, seed, params);
  const frames = [marks(s.piece, s.solved, 0)];
  for (let k = 1; k <= ticks; k++) {
    s.advance(INPUTS[k] || []);
    frames.push(marks(s.piece, s.solved, s.tick / s.piece.play.hz));
  }
  return { s, frames };
}

test('play is validated: 60 ticks a second and both inputs by default, each key checked by name', () => {
  const p = validate(FIXTURE);
  assert.equal(p.play.hz, 60);
  assert.deepEqual(p.play.inputs, ['pointer', 'key']);
  assert.equal(typeof p.play.step, 'function');
  // Validating twice changes nothing.
  assert.deepEqual(Object.keys(validate(p).play), Object.keys(p.play));
  assert.equal(validate(p).play.hz, 60);
  const bad = (play, pattern) => assert.throws(() => validate({ ...FIXTURE, play }), (e) => e instanceof PieceError && pattern.test(e.message));
  bad({ step() {}, hz: 0 }, /^play: play\.hz must be a whole number of ticks a second from 1 to 240/);
  bad({ step() {}, hz: 30.5 }, /play\.hz must be a whole number/);
  bad({ step() {}, inputs: ['pointer', 'gamepad'] }, /play\.inputs must list one or both of pointer, key, each once/);
  bad({ step() {}, inputs: [] }, /play\.inputs must list/);
  bad({}, /play\.step must be a function \(state, inputs, tick, R\)/);
  bad({ step() {}, describe: 'hello' }, /play\.describe must be a function/);
  bad({ step() {}, speed: 2 }, /unknown key\(s\) in play: speed/);
  assert.equal(validate({ ...FIXTURE, play: null }).play, null);
});

test('a piece with play takes no timeline, soundtrack or GPU preview, refused by name', () => {
  assert.throws(() => validate({ ...FIXTURE, time: { duration: 1, hz: 10 } }), /^PieceError: play: an interactive piece runs as long as its session, so it takes no time/);
  assert.throws(() => validate({ ...FIXTURE, sound() {} }), /^PieceError: sound: a piece with play has no fixed length for a soundtrack/);
  const preview = { kind: 'webgpu-pixels', wgsl: 'fn main() {}', uniforms: () => [] };
  assert.throws(() => validate({ ...FIXTURE, preview }), /^PieceError: preview: a piece with play draws live and in its exports with one draw/);
  assert.throws(() => validate({ ...FIXTURE, boxes: { w: [80, 160], h: [60, 120] } }), /^PieceError: boxes: a piece with play draws at its own size, so every session replays at the box it was played at; drop boxes$/);
});

test('a session is a pure function of seed, parameters and input log: the same game draws the same frames', () => {
  const a = playGame(), b = playGame();
  assert.equal(a.frames.length, 21);
  const differ = a.frames.findIndex((f, i) => f !== b.frames[i]);
  assert.equal(differ, -1, 'frame ' + differ + ' differs between two runs of one game');
  assert.deepEqual(a.s.state.marks, b.s.state.marks);
  assert.equal(a.s.state.marks.length, 3);
  assert.deepEqual(a.s.state.cursor, { x: 4, y: 2 });
  // The seed reaches step through R: another seed colours the same marks differently.
  const c = playGame(FIXTURE, 6);
  assert.notDeepEqual(c.s.state.marks.map((m) => m.hue), a.s.state.marks.map((m) => m.hue));
  assert.deepEqual(c.s.state.marks.map((m) => [m.x, m.y]), a.s.state.marks.map((m) => [m.x, m.y]));
  // A parameter reaches draw.
  const d = playGame(FIXTURE, 5, { reach: 18 });
  assert.notEqual(d.frames[20], a.frames[20]);
});

test('draw sees the session time: tick / hz, plus the part of a tick already passed', () => {
  const s = play.session(FIXTURE, 1);
  s.advance([]);
  const p = s.piece;
  assert.notEqual(marks(p, s.solved, 1 / 60), marks(p, s.solved, 1.5 / 60), 'idle motion between ticks is lost');
  const seen = [];
  const piece = { ...FIXTURE, draw: (g, st, t, clock) => seen.push([t, clock.tick, clock.hz]) };
  const q = play.session(piece, 1);
  drawFrame(recorder().surface, q.piece, q.solved, 2.5 / 60);
  assert.deepEqual(seen, [[2.5 / 60, 2, 60]]);
});

test('advance records each input in the log by tick, moves within a tick folded to the last, and refuses an input by shape', () => {
  const { s } = playGame();
  assert.deepEqual(s.log, [
    [3, 'down', 30, 40],
    [4, 'move', 50, 60], [4, 'up', 50, 60],
    [9, 'key', 'ArrowRight', true], [9, 'key', 'ArrowRight', false],
    [10, 'key', 'Enter', true],
    [14, 'down', 120, 90],
  ]);
  const fresh = () => play.session(FIXTURE, 1);
  assert.throws(() => fresh().advance([{ kind: 'tap', x: 1, y: 1 }]), /^PieceError: play: input 0 has kind "tap"; an input is down, move or up with x and y, or key with key and down/);
  assert.throws(() => fresh().advance([{ kind: 'down', x: Infinity, y: 1 }]), /play: input 0, a down, needs finite x and y in design units/);
  assert.throws(() => fresh().advance([{ kind: 'key', key: '', down: true }]), /play: input 0, a key, needs the key's name, 1 to 32 characters, and down true or false/);
  assert.throws(() => fresh().advance({}), /play: advance takes a list of inputs/);
  const keysOnly = play.session({ ...FIXTURE, play: { ...FIXTURE.play, inputs: ['key'] } }, 1);
  assert.throws(() => keysOnly.advance([{ kind: 'down', x: 1, y: 1 }]), /play: input 0 is a pointer input and play-piece listens only to key/);
  // A step that throws leaves the tick unplayed and its inputs out of the log.
  const failing = play.session({ ...FIXTURE, play: { ...FIXTURE.play, step() { throw new Error('no'); } } }, 1);
  assert.throws(() => failing.advance([{ kind: 'down', x: 1, y: 1 }]), /^Error: no$/);
  assert.deepEqual([failing.tick, failing.log], [0, []]);
  // step gets copies: changing them changes nothing in the log.
  const piece = { ...FIXTURE, play: { ...FIXTURE.play, step(st, inputs) { inputs[0].x = 999; } } };
  const t = play.session(piece, 1);
  t.advance([{ kind: 'down', x: 2, y: 3 }]);
  assert.deepEqual(t.log, [[1, 'down', 2, 3]]);
});

test('a saved session carries the manifest fields with hz, ticks and log, and runs again to the same state and frames', () => {
  const { s, frames } = playGame();
  const saved = JSON.parse(JSON.stringify(s.save()));
  assert.deepEqual(Object.keys(saved), ['art', 'piece', 'seed', 'size', 'outputs', 'params', 'hz', 'ticks', 'log']);
  assert.equal(saved.art, VERSION);
  assert.equal(saved.ticks, 20);
  assert.deepEqual(saved.params, { reach: 10 });
  const again = [];
  const r = play.rerun(FIXTURE, saved, (q) => again.push(marks(q.piece, q.solved, q.tick / 60)));
  assert.equal(r.tick, 20);
  assert.equal(again.length, 21);
  const differ = again.findIndex((f, i) => f !== frames[i]);
  assert.equal(differ, -1, 'frame ' + differ + ' differs on the re-run');
  assert.deepEqual(r.log, saved.log);
  assert.deepEqual(r.state.marks, s.state.marks);
});

test('a session file is checked by shape before anything runs, and never executed', () => {
  const saved = JSON.parse(JSON.stringify(playGame().s.save()));
  const bad = (change, pattern) => assert.throws(() => play.rerun(FIXTURE, { ...saved, ...change }), (e) => e instanceof PieceError && pattern.test(e.message), JSON.stringify(change));
  bad({ piece: 'other' }, /^session: the session is of piece "other", not play-piece/);
  bad({ art: '0.0.1' }, new RegExp('session: the session was made by A·R·T "0\\.0\\.1" and this is ' + VERSION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ';'));
  bad({ hz: 30 }, /session: the session ticks 30 times a second and play-piece ticks 60/);
  bad({ size: { w: 1, h: 1 } }, /session: the session was played at \{"w":1,"h":1\} and play-piece draws at \{"w":160,"h":120\}/);
  bad({ seed: -1 }, /session: seed must be an integer in \[0, 2\^32-1\]/);
  bad({ params: { reach: 99 } }, /session: params\.reach must be a finite number in \[4, 20\], got 99/);
  bad({ params: { width: 1 } }, /session: unknown param: width/);
  bad({ ticks: 2.5 }, /session: ticks must be a whole number from 0 to 216000/);
  bad({ ticks: 13 }, /session: log row 6 is at tick 14, after the session's 13 ticks/);
  bad({ log: 'down' }, /session: log must be a list of \[tick, kind, \.\.\.values\] rows/);
  bad({ log: [[0, 'down', 1, 1]] }, /session: log row 0 is at tick 0; ticks start at 1/);
  bad({ log: [[5, 'down', 1, 1], [4, 'up', 1, 1]] }, /session: log row 1 is at tick 4, before row 0's tick 5; rows are in tick order/);
  bad({ log: [[1, 'down', 1]] }, /session: log row 0: a down row is \[tick, 'down', x, y\]/);
  bad({ log: [[1, 'key', 'a']] }, /session: log row 0: a key row is \[tick, 'key', key, down\]/);
  bad({ log: [[1, 'eval', 'alert(1)']] }, /session: log row 0 has kind "eval"/);
  bad({ log: Array.from({ length: play.MAX_EVENTS + 1 }, () => [1, 'up', 0, 0]) }, /session: log holds 50001 rows, more than the 50000 a session may/);
  assert.throws(() => play.rerun(FIXTURE, null), /^PieceError: session: a session is a JSON object/);
  assert.throws(() => play.session({ ...FIXTURE, play: null }), /^PieceError: play: play-piece declares no play, so it has no session/);
});

test('a session whose build fails is refused with the stage that threw', () => {
  const piece = { ...FIXTURE, build: [['lay', () => { throw new Error('no table'); }]] };
  assert.throws(() => play.session(piece, 1), /^PieceError: play: build stage "lay" \(1 of 1\) threw: no table/);
});

test('the log digest names the log: any change to it changes the digest', () => {
  const log = playGame().s.save().log;
  assert.match(play.digest(log), /^fnv1a32:[0-9a-f]{8}$/);
  assert.equal(play.digest(log), play.digest(JSON.parse(JSON.stringify(log))));
  const moved = log.map((r) => r.slice());
  moved[0][2] = 31;
  assert.notEqual(play.digest(moved), play.digest(log));
});

test('a session keeps a copy of each sound cue its steps push, in order, and refuses a cue by shape', () => {
  const { s } = playGame();
  assert.deepEqual(s.sounds.map((c) => [c.tick, c.name]), [[3, 'mark 1'], [10, 'mark 2'], [14, 'mark 3']]);
  // A copy: the state's own row may change afterwards without changing what is heard.
  s.state.cues.sounds[0].impact.velocity = 0.1;
  assert.equal(s.sounds[0].impact.velocity, 0.8);
  const pushing = (row, build) => play.session({ ...FIXTURE, state: () => ({ cues: { sounds: build ? [row] : [] } }), play: { step: (st) => { if (!build) st.cues.sounds.push(row); } } }, 1);
  const bad = (row, pattern, build = false) => assert.throws(() => pushing(row, build).advance([]), (e) => e instanceof PieceError && pattern.test(e.message), JSON.stringify(row));
  const knock = { modes: [[440, 0.2, 1]] };
  bad({ tick: 0, name: 'a', impact: knock }, /^play: sound cue 0, pushed at tick 1: its tick must be a whole number from the tick it was pushed in, 1, to 216000, got 0$/);
  bad({ tick: 1, impact: knock }, /sound cue 0, pushed at tick 1: its name must be 1 to 64 characters/);
  bad({ tick: 1, name: 'a' }, /it must hold exactly one of voice, pluck, formant, bowed, reed, impact, shaker, friction, bubble, wind, chip, ambience, got none/);
  bad({ tick: 1, name: 'a', impact: knock, pluck: { pitch: 220 } }, /got pluck and impact/);
  bad({ tick: 1, name: 'a', impact: 'thud' }, /its impact must be the object impact\(\) takes/);
  bad({ tick: 1, name: 'a', impact: knock, wet: 2 }, /its wet must be from 0 to 1, got 2/);
  assert.throws(() => pushing({ tick: 0, name: 'a', impact: 'x' }, true), /^PieceError: play: sound cue 0, pushed at tick 0: its impact must be/);
  // A cue the build pushes at tick 0 is heard, and one for a later tick may wait for it; physical, wind and chip cues work too.
  assert.equal(pushing({ tick: 0, name: 'bed', impact: knock }, true).sounds.length, 1);
  const { fakeAudio } = require('./fake-media.js');
  const { rng } = require('../core/rand.js');
  for (const row of [
    { tick: 1, name: 'creak', friction: { length: 0.2, speed: 0.5 } },
    { tick: 1, name: 'coin', chip: { length: 0.15, wave: 'pulse', pitch: 660 } },
    { tick: 1, name: 'whoosh', wind: { length: 0.2, speed: 0.8 } },
    { tick: 1, name: 'sung', formant: { pitch: 220, hold: 0.1 } },
    { tick: 1, name: 'bow', bowed: { pitch: 220, hold: 0.1 } },
    { tick: 1, name: 'pipe', reed: { pitch: 220, hold: 0.1, breath: 0 } },
    { tick: 1, name: 'drip', bubble: { radius: 3 } },
  ]) {
    const heard = pushing(row).advance([]).sounds[0];
    assert.equal(heard.name, row.name);
    // The accepted cue renders sound, not only a row.
    const { Context } = fakeAudio();
    const node = play.cueNode(new Context(2, 48000 * 2, 48000), rng(1), heard, 1 / 60);
    let peak = 0;
    for (let c = 0; c < node.buffer.numberOfChannels; c++) for (const v of node.buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak > 0.01, `${row.name} cue renders non-silent samples, peak ${peak}`);
  }
  assert.equal(pushing({ tick: 9, name: 'later', impact: knock }).advance([]).sounds[0].tick, 9);
  const shrinking = play.session({ ...FIXTURE, state: () => ({ cues: { sounds: [{ tick: 0, name: 'a', impact: knock }] } }), play: { step: (st) => { st.cues.sounds.pop(); } } }, 1);
  assert.throws(() => shrinking.advance([]), /^PieceError: play: state\.cues\.sounds only grows, and tick 1 left 0 of its 1 cues$/);
  const notList = play.session({ ...FIXTURE, state: () => ({ cues: {} }), play: { step: (st) => { st.cues.sounds = 'knock'; } } }, 1);
  assert.throws(() => notList.advance([]), /play: state\.cues\.sounds must be a list of sound cues/);
});

test('a session film renders its cues offline, each at its tick, dry and through one room; a silent session makes a silent film', () => {
  const { fakeAudio } = require('./fake-media.js');
  const saved = JSON.parse(JSON.stringify(playGame().s.save()));
  const f = play.film(FIXTURE, saved);
  assert.equal(typeof f.sound, 'function');
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, 48000, 48000);
  f.sound(ctx, solve(f).state, f.time);
  const knocks = record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.deepEqual(knocks.map((n) => n.at), [3 / 60, 10 / 60, 14 / 60]);
  assert.equal(record.nodes.filter((n) => n.kind === 'convolver').length, 1, 'one room for every wet cue');
  // Every input takes at most two, so the render is the same every time.
  const inputs = new Map();
  for (const n of record.nodes) for (const t of n.to) inputs.set(t, (inputs.get(t) || 0) + 1);
  assert.equal(Math.max(...inputs.values()), 2);
  assert.equal(inputs.get(ctx.destination), 2);
  // The same cues render the same graph again.
  const again = fakeAudio();
  f.sound(new again.Context(2, 48000, 48000), solve(f).state, f.time);
  assert.equal(JSON.stringify(again.record.nodes.map((n) => [n.kind, n.at])), JSON.stringify(record.nodes.map((n) => [n.kind, n.at])));
  const quiet = play.session(FIXTURE, 1);
  quiet.advance([]);
  assert.equal(play.film(FIXTURE, JSON.parse(JSON.stringify(quiet.save()))).sound, null);
});

test('reduced motion is the player\'s: draw sees it in the clock, the saved session keeps it, and its film draws with it', () => {
  const seen = [];
  const piece = { ...FIXTURE, draw: (g, st, t, clock) => seen.push(clock.reducedMotion) };
  const s = play.session(piece, 1, {}, { reducedMotion: true });
  s.advance([]);
  drawFrame(recorder().surface, s.piece, s.solved, 1 / 60, { reducedMotion: s.reducedMotion });
  drawFrame(recorder().surface, s.piece, s.solved, 1 / 60);
  assert.deepEqual(seen, [true, false]);
  const saved = JSON.parse(JSON.stringify(s.save()));
  assert.equal(saved.reducedMotion, true);
  assert.equal('reducedMotion' in play.session(FIXTURE, 1).save(), false, 'a session played with full motion saves no flag');
  assert.equal(play.rerun(piece, saved).reducedMotion, true);
  const f = play.film(piece, saved);
  const solved = solve(f);
  assert.equal(solved.manifest.session.reducedMotion, true);
  seen.length = 0;
  drawFrame(recorder().surface, f, solved, 0);
  assert.deepEqual(seen, [true]);
  // The fixture's hand holds still: two ticks draw alike under reduced motion and differ without it.
  const still = play.session(FIXTURE, 1, {}, { reducedMotion: true });
  const at = (q, k) => { const r = recorder(); drawFrame(r.surface, q.piece, q.solved, k / 60, { reducedMotion: q.reducedMotion }); return r.text(); };
  assert.equal(at(still, 0), at(still, 1.5));
  const moving = play.session(FIXTURE, 1);
  assert.notEqual(at(moving, 0), at(moving, 1.5));
  assert.throws(() => play.rerun(FIXTURE, { ...saved, piece: 'play-piece', reducedMotion: false }), /^PieceError: session: reducedMotion is true when the session was played with reduced motion, and absent otherwise$/);
});

test('a session makes a film: one frame per tick, each the frame the game drew, in any order, with the log in its manifest', () => {
  const { s, frames } = playGame();
  const saved = JSON.parse(JSON.stringify(s.save()));
  const f = play.film(FIXTURE, saved, 'game.session.json');
  assert.equal(f.name, 'play-piece');
  assert.equal(f.play, null);
  assert.deepEqual(f.time, { duration: 21 / 60, hz: 60 });
  const heads = playheads(f);
  assert.equal(heads.length, 21);
  const solved = solve(f, saved.seed, saved.params);
  assert.deepEqual(solved.manifest.session, { hz: 60, ticks: 20, digest: play.digest(saved.log), file: 'game.session.json' });
  assert.equal(solved.manifest.seed, 5);
  assert.deepEqual(solved.manifest.params, { reach: 10 });
  // Forward, then backward, then a jump: each frame is the game's at that tick.
  for (const i of [...heads.keys(), 20, 3, 0, 17, 17]) {
    assert.equal(marks(f, solved, heads[i]), frames[i], 'film frame ' + i);
  }
  // The film's own seed and parameters are the session's, so a caller that passes none still draws the game.
  assert.equal(marks(f, solve(f), heads[20]), frames[20]);
  // A film without a file name records none.
  assert.equal('file' in solve(play.film(FIXTURE, saved)).manifest.session, false);
  // A film of a piece without play, or of another piece's session, is refused.
  assert.throws(() => play.film({ ...FIXTURE, play: null }, saved), /play-piece declares no play/);
});

test('play.targets validates shapes, resolves painter-order hits and moving targets, passes input.target to step, reports <24px targets, and synthesizes deterministic autoSession', () => {
  // Moving rect, overlapping circle (wins painter's order), concave L-polygon, and a tiny <24px button that reveals a secondary target.
  const concaveL = [[20, 90], [60, 90], [60, 102], [32, 102], [32, 130], [20, 130]];
  const piece = {
    name: 'targets-piece',
    size: { w: 200, h: 160 },
    state: () => ({ hits: [], revealed: false }),
    play: {
      hz: 20,
      targets(st, t) {
        const list = [
          { name: 'mover', label: 'Moving pad', x: 10 + t * 20, y: 10, w: 40, h: 30 },
          { name: 'top-disc', label: 'Top disc', cx: 45 + t * 20, cy: 25, r: 16 },
          { name: 'concave', label: 'L-shaped zone', points: concaveL },
          { name: 'tiny', label: 'Tiny pin', x: 150, y: 20, w: 16, h: 18 },
        ];
        if (st.revealed) list.push({ name: 'second', label: 'Revealed target', x: 120, y: 100, w: 36, h: 36 });
        return list;
      },
      step(st, inputs, tick) {
        for (const e of inputs) {
          if (e.kind === 'down') {
            st.hits.push({ tick, target: e.target });
            if (e.target === 'tiny') st.revealed = true;
          }
        }
      },
    },
    draw(g, st) { g.fillRect(0, 0, 10 + st.hits.length, 10); },
  };

  // Validation refusals for malformed target declarations.
  const badTargets = (fn, pattern) => assert.throws(
    () => play.targetsAt({ ...piece, play: { ...piece.play, targets: fn } }, {}, 0),
    (e) => e instanceof PieceError && pattern.test(e.message),
  );
  badTargets(() => 'nope', /must return an array/);
  badTargets(() => [null], /target 0 must be an object/);
  badTargets(() => [{ name: 'a', label: 'A', x: 0, y: 0, w: 10, h: 10, extra: 1 }], /unknown key\(s\): extra/);
  badTargets(() => [{ name: '', label: 'A', x: 0, y: 0, w: 10, h: 10 }], /target 0\.name must be a non-empty string/);
  badTargets(() => [{ name: 'a', label: 'A', x: 0, y: 0, w: 10, h: 10 }, { name: 'a', label: 'B', x: 20, y: 0, w: 10, h: 10 }], /duplicate target name "a"/);
  badTargets(() => [{ name: 'a', label: '  ', x: 0, y: 0, w: 10, h: 10 }], /label must be a non-empty string/);
  badTargets(() => [{ name: 'a', label: 'A', x: 0, y: 0, w: 10, h: 10, cx: 5, cy: 5, r: 5 }], /must declare exactly one shape/);
  badTargets(() => [{ name: 'a', label: 'A', x: 0, y: 0, w: 0, h: 10 }], /rect requires finite x, y and positive w, h/);
  badTargets(() => [{ name: 'a', label: 'A', cx: 0, cy: 0, r: -1 }], /circle requires finite cx, cy and positive r/);
  badTargets(() => [{ name: 'a', label: 'A', points: [[0, 0], [10, 0]] }], /polygon requires points as at least 3/);
  badTargets(() => Array.from({ length: play.MAX_TARGETS + 1 }, (_, i) => ({ name: 't' + i, label: 'T', x: 0, y: 0, w: 10, h: 10 })), /more than the 256 allowed/);

  // Hit testing: painter's order (circle overlaps rect right edge) and concave polygon interior center.
  const t0 = play.targetsAt(piece, { hits: [], revealed: false }, 0);
  assert.equal(play.hitTarget(t0, 20, 20), 'mover');
  assert.equal(play.hitTarget(t0, 45, 25), 'top-disc', 'later target wins painter order');
  assert.equal(play.hitTarget(t0, 5, 5), null);
  const concavePt = play.targetCenter(t0[2]);
  assert.equal(play.hitTarget(t0, concavePt.x, concavePt.y), 'concave', 'concave polygon center lies inside');

  // smallTargets reports < 24px target by name and dimensions without throwing.
  assert.deepEqual(play.smallTargets(t0), [{ name: 'tiny', label: 'Tiny pin', w: 16, h: 18 }]);
  assert.deepEqual(play.smallTargets(t0, 12), []);

  // Session passes input.target synchronized with moving target at tick / hz, without altering log rows or key inputs.
  const s = play.session(piece, 1);
  // At tick 10 (t = 0.5 s), mover is at x = 20..60, y = 10..40; x = 15 was inside at t=0 but missed at t=0.5.
  for (let k = 1; k <= 9; k++) s.advance([]);
  s.advance([{ kind: 'down', x: 15, y: 20 }, { kind: 'key', key: 'Enter', down: true }]);
  s.advance([{ kind: 'down', x: 25, y: 20 }]);
  assert.deepEqual(s.state.hits, [{ tick: 10, target: null }, { tick: 11, target: 'mover' }]);
  assert.deepEqual(s.log, [[10, 'down', 15, 20], [10, 'key', 'Enter', true], [11, 'down', 25, 20]]);

  // Piece without play.targets receives NO target property on pointer inputs.
  const seen = [];
  const plain = play.session({ ...FIXTURE, play: { step(_st, inputs) { seen.push(...inputs); } } }, 1);
  plain.advance([{ kind: 'down', x: 10, y: 10 }]);
  assert.equal('target' in seen[0], false);

  // autoSession presses every discovered target (including newly revealed 'second'), stays deterministic, and reports smallTargets.
  const a1 = play.autoSession(piece, { seed: 7 });
  const a2 = play.autoSession(piece, { seed: 7 });
  assert.deepEqual(a1, a2, 'autoSession is deterministic');
  assert.deepEqual(a1.presses.map((p) => p.name), ['mover', 'top-disc', 'concave', 'tiny', 'second']);
  assert.deepEqual(a1.unreachable, []);
  assert.deepEqual(a1.smallTargets, [{ name: 'tiny', label: 'Tiny pin', w: 16, h: 18 }]);
  const rerun = play.rerun(piece, a1.session);
  assert.deepEqual(rerun.state.hits.map((h) => h.target), ['mover', 'top-disc', 'concave', 'tiny', 'second']);

  // Fully occluded target is reported as unreachable (not falsely logged as pressed); hitPoint returns null for it.
  const coveredPiece = {
    name: 'covered-piece',
    size: { w: 100, h: 100 },
    state: () => ({ hits: [] }),
    play: {
      hz: 20,
      targets: () => [
        { name: 'under', label: 'Hidden under', x: 40, y: 40, w: 20, h: 20 },
        { name: 'over', label: 'Cover sheet', x: 0, y: 0, w: 100, h: 100 },
      ],
      step(st, inputs) { for (const e of inputs) if (e.kind === 'down') st.hits.push(e.target); },
    },
    draw() {},
  };
  const covTargets = play.targetsAt(coveredPiece, {}, 0);
  assert.equal(play.hitPoint(covTargets, 'under'), null);
  assert.deepEqual(play.hitPoint(covTargets, 'over'), { x: 50, y: 50 });
  const covAuto = play.autoSession(coveredPiece, { seed: 1 });
  assert.deepEqual(covAuto.presses.map((p) => p.name), ['over']);
  assert.deepEqual(covAuto.unreachable, [{ name: 'under', label: 'Hidden under', reason: 'occluded' }]);
  assert.deepEqual(play.rerun(coveredPiece, covAuto.session).state.hits, ['over']);

  // autoSession refuses pieces without play.targets or without pointer input.
  assert.throws(() => play.autoSession(FIXTURE), /declares no play\.targets/);
  assert.throws(() => play.autoSession({ ...piece, play: { ...piece.play, inputs: ['key'] } }), /listens only to key/);
});

test('sound cues validate pan in [-1, 1] and refuse unknown keys by name', () => {
  const { fakeAudio } = require('./fake-media.js');
  const { rng } = require('../core/rand.js');
  assert.equal(Object.isFrozen(play.CUE_KINDS), true, 'CUE_KINDS is frozen');
  assert.deepEqual(Object.keys(play.CUE_KINDS), [
    'voice', 'pluck', 'formant', 'bowed', 'reed', 'impact',
    'shaker', 'friction', 'bubble', 'wind', 'chip', 'ambience',
  ]);
  const knock = { modes: [[440, 0.2, 1]] };
  const pushing = (row) => play.session({
    ...FIXTURE,
    state: () => ({ cues: { sounds: [] } }),
    play: { step: (st) => { st.cues.sounds.push(row); } },
  }, 1);
  // Valid pan values across [-1, 1] and omitted pan are accepted and kept.
  for (const pan of [-1, -0.5, 0, 0.5, 1, undefined]) {
    const row = pan === undefined ? { tick: 1, name: 'ok', impact: knock } : { tick: 1, name: 'ok', impact: knock, pan };
    const s = pushing(row).advance([]);
    assert.equal(s.sounds[0].pan, pan);
  }
  const bad = (row, pattern) => assert.throws(
    () => pushing(row).advance([]),
    (e) => e instanceof PieceError && pattern.test(e.message),
    JSON.stringify(row),
  );
  for (const pan of [-1.01, 1.01, 2, NaN, Infinity, -Infinity, 'left', null]) {
    bad({ tick: 1, name: 'a', impact: knock, pan }, /^play: sound cue 0, pushed at tick 1: its pan must be from -1 to 1, got /);
  }
  bad({ tick: 1, name: 'a', impact: knock, pna: -0.5 }, /^play: sound cue 0, pushed at tick 1: unknown key\(s\): pna; known: tick, name, wet, pan, and one of voice, /);
  bad({ tick: 1, name: 'a', impact: knock, pna: undefined }, /^play: sound cue 0, pushed at tick 1: unknown key\(s\): pna; known: /);
  bad({ tick: 1, name: 'a', impact: knock, foo: 1, bar: 2 }, /^play: sound cue 0, pushed at tick 1: unknown key\(s\): foo, bar; known: /);
  // Direct cueNode calls also refuse out-of-range pan.
  const { Context } = fakeAudio();
  const ctx = new Context(2, 48000, 48000);
  for (const pan of [-2, 1.5, NaN]) {
    assert.throws(
      () => play.cueNode(ctx, rng(1), { tick: 1, name: 'direct', impact: knock, pan }, 0),
      (e) => e instanceof PieceError && /^play: cue direct: pan must be from -1 to 1, got /.test(e.message),
    );
  }
});

test('sound cues pan across stereo in renderCues, silence the opposite channel at -1 and 1, and leave unpanned sessions bit-identical', () => {
  const crypto = require('node:crypto');
  const { fakeAudio } = require('./fake-media.js');
  const { rng } = require('../core/rand.js');
  const SR = 48000;

  // Evaluate a recorded stereo Web Audio graph per the W3C StereoPannerNode equal-power law.
  function hearStereo(record, target, seconds) {
    const n = Math.round(seconds * SR);
    const from = new Map();
    for (const m of record.nodes) for (const t of m.to) from.set(t, [...(from.get(t) || []), m]);
    const cache = new Map();
    const sum = (node) => {
      const inputs = (from.get(node) || []).map(evalNode);
      const isMono = inputs.length > 0 && inputs.every((x) => x.channels === 1);
      if (isMono) {
        const mono = new Float64Array(n);
        for (const inp of inputs) for (let i = 0; i < n; i++) mono[i] += inp.l[i];
        return { channels: 1, l: mono, r: mono };
      }
      const l = new Float64Array(n), r = new Float64Array(n);
      for (const inp of inputs) for (let i = 0; i < n; i++) { l[i] += inp.l[i]; r[i] += inp.r[i]; }
      return { channels: 2, l, r };
    };
    const evalNode = (node) => {
      if (cache.has(node)) return cache.get(node);
      let out;
      if (node.kind === 'bufferSource') {
        const ch = node.buffer.numberOfChannels;
        const l = new Float64Array(n), r = ch > 1 ? new Float64Array(n) : l;
        const srcL = node.buffer.getChannelData(0), srcR = ch > 1 ? node.buffer.getChannelData(1) : null;
        for (let i = Math.ceil(node.at * SR), j = 0; i < n && j < srcL.length; i++, j++) {
          l[i] = srcL[j];
          if (srcR) r[i] = srcR[j];
        }
        out = { channels: ch, l, r };
      } else if (node.kind === 'oscillator') {
        const mono = new Float64Array(n);
        const f = node.frequency.value;
        let phase = 0;
        for (let i = Math.ceil(node.at * SR); i < n && (node.end === null || i < node.end * SR); i++) {
          mono[i] = Math.sin(phase);
          phase += (2 * Math.PI * f) / SR;
        }
        out = { channels: 1, l: mono, r: mono };
      } else if (node.kind === 'gain') {
        const inp = sum(node);
        const g = node.gain.value;
        const l = new Float64Array(n), r = inp.channels === 1 ? l : new Float64Array(n);
        const at = (i) => {
          let v = g, t0 = 0, t = i / SR;
          for (const [k, x, when] of node.gain.events) {
            if (when > t) {
              if (k === 'linearRampToValueAtTime') return v + ((x - v) * (t - t0)) / (when - t0);
              if (k === 'exponentialRampToValueAtTime') return v * (x / v) ** ((t - t0) / (when - t0));
              return v;
            }
            [v, t0] = [x, when];
          }
          return v;
        };
        const flat = node.gain.events.length === 0;
        for (let i = 0; i < n; i++) {
          const k = flat ? g : at(i);
          l[i] = inp.l[i] * k;
          if (inp.channels > 1) r[i] = inp.r[i] * k;
        }
        out = { channels: inp.channels, l, r };
      } else if (node.kind === 'stereoPanner') {
        const inp = sum(node);
        const p = Math.max(-1, Math.min(1, node.pan.value));
        const l = new Float64Array(n), r = new Float64Array(n);
        if (inp.channels === 1) {
          const x = (p + 1) * 0.5;
          const gl = Math.cos(x * Math.PI * 0.5), gr = Math.sin(x * Math.PI * 0.5);
          for (let i = 0; i < n; i++) { l[i] = inp.l[i] * gl; r[i] = inp.l[i] * gr; }
        } else if (p <= 0) {
          const x = p + 1;
          const gl = Math.cos(x * Math.PI * 0.5), gr = Math.sin(x * Math.PI * 0.5);
          for (let i = 0; i < n; i++) { l[i] = inp.l[i] + inp.r[i] * gl; r[i] = inp.r[i] * gr; }
        } else {
          const gl = Math.cos(p * Math.PI * 0.5), gr = Math.sin(p * Math.PI * 0.5);
          for (let i = 0; i < n; i++) { l[i] = inp.l[i] * gl; r[i] = inp.r[i] + inp.l[i] * gr; }
        }
        out = { channels: 2, l, r };
      } else if (node.kind === 'destination') {
        const inp = sum(node);
        out = { channels: 2, l: inp.l, r: inp.channels === 1 ? inp.l : inp.r };
      } else {
        throw new Error(`hearStereo does not handle ${node.kind}`);
      }
      cache.set(node, out);
      return out;
    };
    return evalNode(target);
  }
  const peakOf = (arr) => { let m = 0; for (let i = 0; i < arr.length; i++) m = Math.max(m, Math.abs(arr[i])); return m; };

  // Hard left (-1) silences the right channel and hard right (+1) silences the left channel across mono, stereo and voice cues.
  const cases = [
    ['impact', { tick: 0, name: 'hit', impact: { modes: [[440, 0.12, 1]] } }],
    ['ambience', { tick: 0, name: 'bed', ambience: { length: 0.25, fade: 0.08, level: 0.4 } }],
    ['voice', { tick: 0, name: 'tone', voice: { pitch: 440, attack: 0.01, decay: 0.15, level: 0.6, strike: { level: 0 }, tail: { level: 0 } } }],
  ];
  for (const [label, base] of cases) {
    for (const pan of [-1, 1]) {
      const { Context, record } = fakeAudio();
      const ctx = new Context(2, Math.round(0.3 * SR), SR);
      play.renderCues(ctx, rng(7), [{ ...base, pan }], 60, 0.3);
      const panners = record.nodes.filter((n) => n.kind === 'stereoPanner');
      assert.equal(panners.length, 1, `${label} pan=${pan} creates one StereoPannerNode`);
      assert.equal(panners[0].pan.value, pan);
      const out = hearStereo(record, ctx.destination, 0.3);
      const [pL, pR] = [peakOf(out.l), peakOf(out.r)];
      if (pan === -1) {
        assert.ok(pL > 0.05 && pR < 1e-12, `${label} pan=-1 silences right: L=${pL}, R=${pR}`);
      } else {
        assert.ok(pR > 0.05 && pL < 1e-12, `${label} pan=1 silences left: L=${pL}, R=${pR}`);
      }
    }
  }

  // Wet send taps the panned node (matching foley()) and keeps at most two inputs per node.
  const wet = fakeAudio();
  const wetCtx = new wet.Context(2, SR, SR);
  play.renderCues(wetCtx, rng(3), [{ tick: 6, name: 'ping', impact: { modes: [[660, 0.2, 1]] }, wet: 0.35, pan: -0.7 }], 60, 1);
  const wetPanners = wet.record.nodes.filter((n) => n.kind === 'stereoPanner');
  assert.equal(wetPanners.length, 1);
  assert.equal(wetPanners[0].pan.value, -0.7);
  const wetSrc = wet.record.nodes.find((n) => n.kind === 'bufferSource');
  assert.deepEqual(wetSrc.to, [wetPanners[0]], 'source feeds stereoPanner');
  const sendGain = wetPanners[0].to.find((n) => n.kind === 'gain' && n.gain.value === 0.35);
  assert.ok(sendGain, 'panner feeds wet send gain');
  const conv = wet.record.nodes.find((n) => n.kind === 'convolver');
  assert.deepEqual(sendGain.to, [conv], 'wet send feeds session room');
  const fanIn = new Map();
  for (const n of wet.record.nodes) for (const t of n.to) fanIn.set(t, (fanIn.get(t) || 0) + 1);
  assert.ok(Math.max(...fanIn.values()) <= 2);

  // A session without pan renders the exact same graph and sample bytes as on main (and pan: 0 matches it too).
  const digestRender = (cues) => {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, SR, SR);
    play.renderCues(ctx, rng(5), cues, 60, 21 / 60);
    const ids = new Map(record.nodes.map((n, i) => [n, i]));
    ids.set(ctx.destination, 'dest');
    const graph = record.nodes.map((n) => ({
      kind: n.kind,
      at: n.at ?? null,
      gain: n.gain ? n.gain.value : null,
      pan: n.pan ? n.pan.value : null,
      to: n.to.map((t) => ids.get(t)),
    }));
    const h = crypto.createHash('sha256');
    h.update(JSON.stringify(graph));
    for (const n of record.nodes) {
      if (n.buffer) {
        for (let c = 0; c < n.buffer.numberOfChannels; c++) {
          const ch = n.buffer.getChannelData(c);
          h.update(Buffer.from(ch.buffer, ch.byteOffset, ch.byteLength));
        }
      }
    }
    return { digest: h.digest('hex'), panners: record.nodes.filter((n) => n.kind === 'stereoPanner').length };
  };
  const saved = JSON.parse(JSON.stringify(playGame().s.save()));
  const unpannedCues = play.rerun(FIXTURE, saved).sounds;
  const baseline = digestRender(unpannedCues);
  // Pre-pan digest recorded on main (0f50670) so unpanned sessions never drift by a single byte.
  assert.equal(baseline.panners, 0, 'no StereoPannerNode created when pan is omitted');
  assert.equal(baseline.digest, 'c492346f469111517635fa4614c909aaf2c215fc4c86c64bf21bd3c2fc1ada8c');
  const zeroPan = digestRender(unpannedCues.map((c) => ({ ...c, pan: 0 })));
  assert.equal(zeroPan.panners, 0, 'no StereoPannerNode created when pan is 0');
  assert.equal(zeroPan.digest, baseline.digest, 'pan: 0 renders bit-identically to omitted pan');
});

test('a session film renders at any frame rate with sub-tick timing, applies finish including shutter across ticks, and keeps default fps === hz byte-identical', () => {
  const { fakeCanvas } = require('./fake-media.js');
  const { nullSurface } = require('../tools/bench.js');
  const seen = [];
  const moving = {
    name: 'smooth-play',
    size: { w: 40, h: 20 },
    state: () => ({ ticks: 0, presses: 0 }),
    finish: { grain: 0.25, shutter: { samples: 4, angle: 360, jitter: 0 } },
    play: {
      hz: 30,
      step(st, inputs, tick) {
        st.ticks = tick;
        for (const e of inputs) if (e.kind === 'down') st.presses++;
      },
    },
    draw(g, st, t, clock) {
      seen.push({ t, tick: clock.tick, frame: clock.frame, seconds: clock.seconds, hz: clock.hz, stateTick: st.ticks, presses: st.presses });
      // Linear sub-tick motion driven by elapsed time t, plus state from step.
      const x = Math.min(32, Math.floor(t * 30 * 4));
      g.fillStyle = st.presses ? '#ee8844' : '#ffffff';
      g.fillRect(x, 4, 6, 12);
    },
  };
  const validated = validate(moving);
  assert.deepEqual(validated.finish, moving.finish, 'play piece accepts declared finish');
  const s = play.session(moving, 7);
  s.advance([]);
  s.advance([{ kind: 'down', x: 10, y: 10 }]);
  s.advance([]);
  s.advance([]);
  const saved = JSON.parse(JSON.stringify(s.save()));

  // 60 fps film of a 30 hz session: 5 ticks (0..4) -> duration 5/30 s -> 10 frames at 60 fps.
  const f60 = play.film(moving, saved, 'smooth.session.json', { fps: 60 });
  assert.equal(f60.play, null);
  assert.deepEqual(f60.time, { duration: 5 / 30, hz: 60 });
  assert.deepEqual(f60.finish, moving.finish, 'session film forwards declared finish');
  const heads60 = playheads(f60);
  assert.equal(heads60.length, 10);
  const solved60 = solve(f60);
  assert.deepEqual(solved60.manifest.session, {
    hz: 30, ticks: 4, digest: play.digest(saved.log), file: 'smooth.session.json', fps: 60, subTick: true,
  });

  // Sub-tick timing: frame 0 is t=0 (tick 0), frame 1 is t=1/60 (tick 0, mid-tick), frame 2 is t=2/60 (tick 1).
  seen.length = 0;
  const m0 = marks(f60, solved60, heads60[0]);
  const m1 = marks(f60, solved60, heads60[1]);
  const m2 = marks(f60, solved60, heads60[2]);
  const m4 = marks(f60, solved60, heads60[4]);
  const m9 = marks(f60, solved60, heads60[9]);
  assert.notEqual(m0, m1, 'sub-tick frame 1 moves inside tick 0');
  assert.notEqual(m1, m2, 'frame 2 advances into tick 1');
  assert.equal(seen[0].tick, 0);
  assert.equal(seen[0].t, 0);
  assert.equal(seen[1].tick, 0);
  assert.ok(Math.abs(seen[1].t - 1 / 60) < 1e-12, `expected 1/60, got ${seen[1].t}`);
  assert.equal(seen[1].seconds, seen[1].t);
  assert.equal(seen[1].hz, 30);
  assert.equal(seen[1].stateTick, 0);
  assert.equal(seen[2].tick, 1);
  assert.equal(seen[2].stateTick, 1);
  assert.equal(seen[3].tick, 2);
  assert.equal(seen[3].presses, 1, 'input at tick 2 takes effect on tick 2');
  assert.equal(seen[4].tick, 4, 'last frame clamps to file.ticks');
  assert.ok(Math.abs(seen[4].t - 9 / 60) < 1e-12);
  assert.ok(m4 && m9);

  // Lower frame rate (15 fps on 30 hz) with 360-degree shutter sweeps across a tick boundary inside one frame.
  const f15 = play.film(moving, saved, 'smooth.session.json', { fps: 15 });
  assert.equal(f15.time.hz, 15);
  const solved15 = solve(f15);
  assert.equal(solved15.manifest.session.fps, 15);
  assert.equal(solved15.manifest.session.subTick, true, 'declared finish.shutter records subTick: true on manifest.session');
  const heads15 = playheads(f15);
  const doc = { createElement: () => fakeCanvas({ width: 40, height: 20, ownerDocument: doc }, nullSurface) };
  const createCanvas = (w, h) => fakeCanvas({ width: w, height: h, ownerDocument: doc }, nullSurface);
  const surf = createCanvas(40, 20).getContext('2d');
  const ops = [];
  const origFillRect = surf.fillRect.bind(surf);
  surf.fillRect = (...args) => { ops.push(surf.globalCompositeOperation); return origFillRect(...args); };
  seen.length = 0;
  drawFrame(surf, f15, solved15, heads15[0], { export: true, createCanvas });
  assert.equal(seen.length, 4, 'shutter evaluates all 4 sub-samples');
  assert.deepEqual(seen.map((x) => x.tick), [0, 0, 1, 1], 'shutter crosses tick 0 -> 1 cleanly inside a 15 fps frame');
  assert.deepEqual(seen.map((x) => x.stateTick), [0, 0, 1, 1], 'session cursor steps forward across the tick boundary during shutter');
  assert.ok(seen[0].t < seen[1].t && seen[1].t < seen[2].t && seen[2].t < seen[3].t, 'sub-sample seconds increase strictly');
  assert.equal(seen[3].presses, 0, 'tick 2 press has not occurred yet at tick 1');
  assert.ok(ops.includes('soft-light'), 'declared finish grain runs on session film');

  // Legacy subTick: false keeps frame-held t = tick / hz across shutter sub-samples (matching pre-1519 main),
  // whereas default subTick: true moves t across the shutter window.
  const fLegacyShutter = play.film(moving, saved, 'smooth.session.json', { subTick: false });
  const sLegacyShutter = solve(fLegacyShutter);
  assert.equal('subTick' in sLegacyShutter.manifest.session, false);
  const hLegacy = playheads(fLegacyShutter);
  seen.length = 0;
  drawFrame(surf, fLegacyShutter, sLegacyShutter, hLegacy[1], { export: true, shutter: 4, createCanvas });
  assert.equal(seen.length, 4);
  assert.deepEqual(seen.map((x) => x.t), [1 / 30, 1 / 30, 1 / 30, 1 / 30], 'subTick: false holds every shutter sample at tick / hz');

  // Default fps (omitted or equal to play.hz) omits fps and subTick from manifest.session and matches main's frame output byte-for-byte.
  const crypto = require('node:crypto');
  const plainSaved = JSON.parse(JSON.stringify(playGame().s.save()));
  const fDefault = play.film(FIXTURE, plainSaved, 'game.session.json');
  const fSame = play.film(FIXTURE, plainSaved, 'game.session.json', { fps: 60 });
  assert.equal('fps' in solve(fDefault).manifest.session, false);
  assert.equal('subTick' in solve(fDefault).manifest.session, false);
  assert.equal('fps' in solve(fSame).manifest.session, false);
  assert.deepEqual(solve(fSame).manifest, solve(fDefault).manifest);
  const { frames } = playGame();
  const hDef = playheads(fDefault), sDef = solve(fDefault), sSame = solve(fSame);
  for (let i = 0; i < hDef.length; i++) {
    assert.equal(marks(fDefault, sDef, hDef[i]), frames[i], 'default frame ' + i + ' matches live tick');
    assert.equal(marks(fSame, sSame, hDef[i]), frames[i], 'explicit fps === hz frame ' + i + ' matches live tick');
  }
  // Exact pre-change baseline digest recorded on main (cbf55d4) so default fps === hz without finish never drifts.
  // The manifest's version, and the name of its field, are held at that commit's, so a version bump alone leaves the digest.
  const baseSession = play.session(FIXTURE, 5);
  baseSession.advance([]);
  baseSession.advance([{ kind: 'down', x: 30, y: 40 }]);
  baseSession.advance([]);
  const baseFilm = play.film(FIXTURE, baseSession.save(), 'g.session.json');
  const baseSolved = solve(baseFilm);
  const baseOut = playheads(baseFilm).map((t) => JSON.parse(marks(baseFilm, baseSolved, t)));
  const baseDigest = crypto.createHash('sha256').update(JSON.stringify({ manifest: { ...baseSolved.manifest, art: '0.2.0' }, out: baseOut }).replace('"art":', '"artifex":')).digest('hex');
  assert.equal(baseDigest, 'd6caa1d80c3b10beb90e7d3191b03a14f203941fc7441288e9cba56b5c223e78');

  // Invalid fps, subTick or options are refused with PieceError.
  for (const bad of [0, -10, NaN, Infinity, '60', null]) {
    assert.throws(() => play.film(FIXTURE, plainSaved, null, { fps: bad }), (e) => e instanceof PieceError && /play: film: fps must be a positive finite number/.test(e.message), String(bad));
  }
  for (const bad of ['no', 1, null]) {
    assert.throws(() => play.film(FIXTURE, plainSaved, null, { subTick: bad }), (e) => e instanceof PieceError && /play: film: subTick must be a boolean/.test(e.message), String(bad));
  }
  assert.throws(() => play.film(FIXTURE, plainSaved, null, { hz: 60 }), (e) => e instanceof PieceError && /unknown option\(s\): hz/.test(e.message));
  assert.throws(() => play.film(FIXTURE, plainSaved, null, 60), (e) => e instanceof PieceError && /options must be an object/.test(e.message));
});

test('cueEstimate returns deterministic duration, level, and hold across all 12 CUE_KINDS and matches rendered buffer lengths', () => {
  const { fakeAudio } = require('./fake-media.js');
  const { rng } = require('../core/rand.js');
  assert.equal(play.MAX_LIVE_CUES, 24);
  const cases = [
    ['voice', { tick: 1, name: 'v', voice: { pitch: 440, attack: 0.01, hold: 0.1, decay: 0.4, level: 0.6, velocity: 0.5, tail: { level: 0.2, rise: 0.05, length: 0.7 } } }, 0.83, 0.3, 0.11],
    ['pluck', { tick: 1, name: 'p', pluck: { pitch: 220, decay: 1.2, level: 0.5 } }, 1.28, 0.5, 0],
    ['formant', { tick: 1, name: 'f', formant: { pitch: 200, attack: 0.05, hold: 0.3, decay: 0.2, level: 0.8, velocity: 0.5 } }, 0.63, 0.4, 0.35],
    ['bowed', { tick: 1, name: 'b', bowed: { pitch: 220, level: 0.7 } }, 0.94, 0.7, 0.58],
    ['reed', { tick: 1, name: 'r', reed: { pitch: 220, level: 0.6, velocity: 0.5 } }, 0.8, 0.3, 0.54],
    ['impact-modes', { tick: 1, name: 'im', impact: { modes: [[440, 0.25, 1], [880, 0.1, 0.5]], velocity: 0.8, level: 0.5 } }, 0.3324, 0.4, 0],
    ['impact-pitch', { tick: 1, name: 'ip', impact: { pitch: 440, material: 'wood', sub: 0.5, hardness: 0.8, level: 0.7 } }, 0.34, 0.7, 0],
    ['shaker', { tick: 1, name: 'sh', shaker: { length: 0.4, rate: 500, level: 0.25 } }, 0.4, 0.25, 0.4],
    ['friction', { tick: 1, name: 'fr', friction: { length: 0.35, speed: 0.5, level: 0.4 } }, 0.35, 0.4, 0.35],
    ['bubble-one', { tick: 1, name: 'bo', bubble: { radius: 2.5, level: 0.5 } }, 0.15, 0.5, 0],
    ['bubble-stream', { tick: 1, name: 'bs', bubble: { length: 0.6, rate: 20, level: 0.3 } }, 0.6, 0.3, 0.6],
    ['wind', { tick: 1, name: 'w', wind: { length: 0.5, speed: 0.7, level: 0.45 } }, 0.5, 0.45, 0.5],
    ['chip', { tick: 1, name: 'ch', chip: { length: 0.15, pitch: 660, level: 0.6 } }, 0.15, 0.6, 0.15],
    ['ambience', { tick: 1, name: 'am', ambience: { length: 2.5, level: 0.05, grains: { rate: 10, level: 0.12 } } }, 2.5, 0.12, 2.5],
  ];
  const { Context } = fakeAudio();
  const ctx = new Context(2, 48000 * 4, 48000);
  const R = rng(1);
  for (const [label, row, minDur, expLevel, expHold] of cases) {
    const est = play.cueEstimate(row);
    assert.ok(Number.isFinite(est.duration) && est.duration >= minDur - 0.02, `${label} duration ${est.duration} >= ${minDur}`);
    assert.ok(Math.abs(est.level - expLevel) < 1e-6, `${label} level ${est.level} === ${expLevel}`);
    assert.ok(Math.abs(est.hold - expHold) < 1e-6, `${label} hold ${est.hold} === ${expHold}`);
    const node = play.cueNode(ctx, R, row, 0);
    if (node.buffer) {
      assert.ok(est.duration >= node.buffer.duration - 0.005, `${label} estimate ${est.duration} covers rendered buffer ${node.buffer.duration}`);
    }
  }
  assert.throws(() => play.cueEstimate(null), PieceError);
  assert.throws(() => play.cueEstimate({ tick: 1, name: 'bad' }), PieceError);
});

test('rerun supports params overrides, merges over file.params, preserves reducedMotion, and enforces maxMs timeout', () => {
  const { s, frames } = playGame(FIXTURE, 5, { reach: 10 }, 20);
  const saved = JSON.parse(JSON.stringify(s.save()));
  // Moving reach (only read in draw) leaves tick, log and state unchanged, and updates saved params and drawn frame.
  const r = play.rerun(FIXTURE, saved, null, { params: { reach: 18 } });
  assert.equal(r.tick, 20);
  assert.deepEqual(r.log, saved.log);
  assert.deepEqual(r.state.marks, s.state.marks);
  assert.deepEqual(r.save().params, { reach: 18 });
  const expected = playGame(FIXTURE, 5, { reach: 18 }, 20);
  assert.equal(marks(r.piece, r.solved, 20 / 60), expected.frames[20]);
  assert.notEqual(marks(r.piece, r.solved, 20 / 60), frames[20]);

  // Merging over file.params preserves untouched parameters and reducedMotion.
  const multi = {
    name: 'multi-param',
    size: { w: 40, h: 40 },
    params: {
      a: { min: 0, max: 10, value: 1, meaning: 'a' },
      b: { min: 0, max: 10, value: 2, meaning: 'b' },
    },
    state: () => ({ sum: 0 }),
    play: { step(st) { st.sum += st.params.a + st.params.b; } },
    draw(g, st) { g.fillRect(0, 0, st.sum, 1); },
  };
  const ms = play.session(multi, 3, { a: 3, b: 4 }, { reducedMotion: true });
  ms.advance([]);
  ms.advance([]);
  const msSaved = JSON.parse(JSON.stringify(ms.save()));
  const mr = play.rerun(multi, msSaved, null, { params: { a: 7 } });
  assert.deepEqual(mr.save().params, { a: 7, b: 4 });
  assert.equal(mr.reducedMotion, true);
  assert.equal(mr.state.sum, (7 + 4) * 2);

  // maxMs is checked between ticks after solve: exceeding maxMs before file.ticks throws RERUN_TIMEOUT,
  // a slow build (> maxMs) with fast replay still succeeds, and finishing the final tick is kept.
  let t = 0;
  const stepping = {
    ...FIXTURE,
    play: { ...FIXTURE.play, step(st, inputs, tick, R) { t += 20; FIXTURE.play.step(st, inputs, tick, R); } },
  };
  assert.throws(
    () => play.rerun(stepping, saved, null, { maxMs: 50, now: () => t }),
    (e) => e instanceof PieceError && e.code === 'RERUN_TIMEOUT' && /rerun exceeded 50 ms at tick 3 of 20/.test(e.message),
  );
  // Crossing maxMs on the very last tick keeps the completed replay instead of throwing it away.
  let lastT = 0;
  const shortSaved = JSON.parse(JSON.stringify(playGame(FIXTURE, 5, { reach: 10 }, 3).s.save()));
  const lastCrossing = {
    ...FIXTURE,
    play: { ...FIXTURE.play, step(st, inputs, tick, R) { lastT += 20; FIXTURE.play.step(st, inputs, tick, R); } },
  };
  assert.equal(play.rerun(lastCrossing, shortSaved, null, { maxMs: 50, now: () => lastT }).tick, 3);
  // A slow build (> maxMs) does not trip the replay timeout when tick replay itself stays within maxMs.
  let buildT = 0;
  const slowBuild = {
    ...FIXTURE,
    build: [['slow', () => { buildT += 80; }]],
  };
  const slowReplayed = play.rerun(slowBuild, saved, null, { params: { reach: 18 }, maxMs: 50, now: () => buildT });
  assert.equal(slowReplayed.tick, 20);
  assert.deepEqual(slowReplayed.save().params, { reach: 18 });

  // Invalid rerun options are refused by name.
  assert.throws(() => play.rerun(FIXTURE, saved, null, 5), (e) => e instanceof PieceError && /options must be an object/.test(e.message));
  assert.throws(() => play.rerun(FIXTURE, saved, null, { nope: 1 }), (e) => e instanceof PieceError && /unknown option\(s\): nope/.test(e.message));
  assert.throws(() => play.rerun(FIXTURE, saved, null, { params: 5 }), (e) => e instanceof PieceError && /params must be an object/.test(e.message));
  for (const bad of [0, -10, NaN, Infinity, '50']) {
    assert.throws(() => play.rerun(FIXTURE, saved, null, { maxMs: bad }), (e) => e instanceof PieceError && /maxMs must be a positive finite number/.test(e.message));
  }
  assert.throws(() => play.rerun(FIXTURE, saved, null, { now: 123 }), (e) => e instanceof PieceError && /now must be a function/.test(e.message));
});

test('play.film preserves vector outputs and handles tick-0 sessions cleanly for live still/SVG/film export', () => {
  const { frameT } = require('../core/piece.js');
  const { renderVector } = require('../core/render.js');
  const vecPiece = { ...FIXTURE, outputs: ['raster', 'vector'] };
  const s0 = play.session(vecPiece, 7);
  const saved0 = JSON.parse(JSON.stringify(s0.save()));
  const f0 = play.film(vecPiece, saved0, 'play-piece-7.session.json');
  assert.deepEqual(f0.outputs, ['raster', 'vector'], 'play.film preserves vector output');
  assert.deepEqual(playheads(f0), [0], 'tick-0 session film has one frame at t = 0');
  assert.equal(frameT(f0, 1), 0, 't = 1 quantizes to 0 for a 1-frame tick-0 session');
  const vec0 = renderVector(f0, { seed: f0.seed, t: 1 });
  assert.equal(vec0.manifest.t, 0);
  assert.deepEqual(vec0.manifest.session, { hz: 60, ticks: 0, digest: play.digest([]), file: 'play-piece-7.session.json' });
  s0.advance([{ kind: 'down', x: 30, y: 40 }]);
  s0.advance([]);
  const saved2 = JSON.parse(JSON.stringify(s0.save()));
  const f2 = play.film(vecPiece, saved2, 'play-piece-7.session.json');
  assert.equal(playheads(f2).length, 3);
  assert.equal(frameT(f2, 1), 1);
  const vec2 = renderVector(f2, { seed: f2.seed, t: 1 });
  assert.equal(vec2.manifest.t, 1);
  assert.deepEqual(vec2.manifest.session, { hz: 60, ticks: 2, digest: play.digest(saved2.log), file: 'play-piece-7.session.json' });
  assert.notEqual(vec2.svg, vec0.svg);
});

test('play.panel validates cards, logs deterministic [tick, action, target, action] rows, and pointerParallax respects reducedMotion', () => {
  assert.throws(() => validate({
    name: 'orphan-panel', size: { w: 100, h: 80 },
    play: { step() {}, panel: () => ({ title: 'T' }) },
    draw() {},
  }), (e) => e instanceof PieceError && /play\.panel requires play\.targets/.test(e.message));
  assert.throws(() => validate({
    name: 'key-only-panel', size: { w: 100, h: 80 },
    play: { inputs: ['key'], step() {}, targets: () => [], panel: () => ({ title: 'T' }) },
    draw() {},
  }), (e) => e instanceof PieceError && /play\.panel requires 'pointer' in play\.inputs/.test(e.message));
  assert.throws(() => validate({
    name: 'bad-panel-fn', size: { w: 100, h: 80 },
    play: { step() {}, targets: () => [], panel: 'not-a-fn' },
    draw() {},
  }), (e) => e instanceof PieceError && /play\.panel must be a function/.test(e.message));

  const panelPiece = validate({
    name: 'panel-game',
    size: { w: 200, h: 120 },
    state: () => ({ level: 1, log: [] }),
    play: {
      hz: 30,
      targets: () => [{ name: 'valve', label: 'Main valve', cx: 60, cy: 50, r: 20 }],
      panel(st, target) {
        if (target === 'closed') return null;
        return {
          title: `Valve L${st.level}`,
          body: 'Pressure regulator',
          rows: [['Level', st.level], ['Mode', 'auto']],
          actions: [{ id: 'boost', label: 'Boost +1' }, { name: 'reset', label: 'Reset' }],
        };
      },
      step(st, inputs, tick) {
        for (const e of inputs) {
          if (e.kind === 'action') {
            st.log.push(`${tick}:${e.target}:${e.action}`);
            if (e.action === 'boost') st.level += 1;
            if (e.action === 'reset') st.level = 1;
          }
        }
      },
    },
    draw(g, st) { g.fillRect(0, 0, st.level * 10, 10); },
  });

  const s = play.session(panelPiece, 4);
  assert.deepEqual(play.targetBounds({ cx: 60, cy: 50, r: 20 }), { x: 40, y: 30, w: 40, h: 40 });
  assert.equal(s.panel('closed'), null);
  assert.deepEqual(s.panel('valve'), {
    title: 'Valve L1',
    body: 'Pressure regulator',
    rows: [['Level', '1'], ['Mode', 'auto']],
    actions: [{ name: 'boost', label: 'Boost +1' }, { name: 'reset', label: 'Reset' }],
  });
  s.advance([{ kind: 'action', target: 'valve', action: 'boost' }]);
  s.advance([{ kind: 'action', target: 'valve', action: 'boost' }]);
  assert.equal(s.state.level, 3);
  assert.equal(s.panel('valve').title, 'Valve L3');

  const saved = JSON.parse(JSON.stringify(s.save()));
  assert.deepEqual(saved.log, [
    [1, 'action', 'valve', 'boost'],
    [2, 'action', 'valve', 'boost'],
  ]);
  assert.doesNotThrow(() => play.checkSession(panelPiece, saved));
  const replayed = play.rerun(panelPiece, saved);
  assert.equal(replayed.state.level, 3);
  assert.deepEqual(replayed.state.log, ['1:valve:boost', '2:valve:boost']);
  assert.throws(() => play.checkSession(panelPiece, { ...saved, log: [[1, 'action', '', 'boost']] }), PieceError);

  // pointerParallax: centre, corners, depth scaling, deadzone, and reducedMotion: true zeroing.
  const mid = play.pointerParallax([100, 60], { w: 200, h: 120 }, { maxShift: [20, 12] });
  assert.deepEqual([mid.x, mid.y, mid.normX, mid.normY], [0, 0, 0, 0]);
  const corner = play.pointerParallax({ x: 200, y: 0 }, [200, 120], { maxShift: [20, 12] });
  assert.deepEqual([corner.x, corner.y, corner.normX, corner.normY], [20, -12, 1, -1]);
  assert.deepEqual(corner.at(0.5), [10, -6]);
  const quiet = play.pointerParallax({ x: 200, y: 0 }, { w: 200, h: 120 }, { maxOffset: 24, reducedMotion: true });
  assert.deepEqual([quiet.x, quiet.y, ...quiet.at(1)], [0, 0, 0, 0], 'reducedMotion holds 2.5D parallax still');
  const dz = play.pointerParallax([105, 62], { w: 200, h: 120 }, { maxOffset: 20, deadzone: 0.2 });
  assert.deepEqual([dz.x, dz.y], [0, 0], 'small jitter inside deadzone stays zero');
  const curved = play.pointerParallax([150, 60], { w: 200, h: 120 }, { curve: 2 });
  assert.equal(curved.x, 4, 'default maxShift=16 with curve=2 maps normX=0.5 to 0.25 * 16 = 4');
});

test('checkSession, film, rerun and sound cues reject prototype keys and inherited properties', () => {
  const p = validate(FIXTURE);
  const saved = JSON.parse(JSON.stringify(playGame().s.save()));
  for (const key of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', 'prototype']) {
    assert.throws(
      () => play.checkSession(p, { ...saved, params: { [key]: 1 } }),
      (e) => e instanceof PieceError && new RegExp(`^session: unknown param: ${key}\\.`).test(e.message),
      `checkSession refuses ${key} as unknown param`,
    );
    assert.throws(
      () => play.rerun(FIXTURE, saved, null, { params: { [key]: 1 } }),
      (e) => e instanceof PieceError && new RegExp(`^unknown param: ${key}\\.`).test(e.message),
      `rerun refuses ${key} as unknown param`,
    );
  }
  assert.throws(
    () => play.checkSession(p, { ...saved, params: JSON.parse('{"__proto__": 1}') }),
    (e) => e instanceof PieceError && /^session: unknown param: __proto__\./.test(e.message),
  );
  assert.throws(
    () => play.rerun(FIXTURE, saved, null, { params: JSON.parse('{"__proto__": 1}') }),
    (e) => e instanceof PieceError && /^unknown param: __proto__\./.test(e.message),
  );

  // Inherited keys on file.params are never read by play.film.
  const inheritedParams = Object.create({ reach: 19 });
  const f = play.film(FIXTURE, { ...saved, params: inheritedParams });
  assert.equal(f.params.reach.value, FIXTURE.params.reach.value);

  // Inherited cue kinds on a sound cue object are ignored rather than accepted.
  const inheritedCue = Object.assign(Object.create({ impact: { modes: [[440, 0.2, 1]] } }), { tick: 1, name: 'spoof' });
  assert.throws(() => play.cueEstimate(inheritedCue), PieceError);
  const s = play.session({
    ...FIXTURE,
    state: () => ({ cues: { sounds: [] } }),
    play: { step(st) { st.cues.sounds.push(inheritedCue); } },
  }, 1);
  assert.throws(
    () => s.advance([]),
    (e) => e instanceof PieceError && /got none/.test(e.message),
  );
});
