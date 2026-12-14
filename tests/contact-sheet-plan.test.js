'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {
  page, parseArgs, styleStats, styleGap, styleText, planSheet, planStrip, frameDetail, sheetPlans, sheetStem, USAGE, viewPlan, planText, planPage, cutPlan, cutOverlay, strayEdge, massShare, CUT_RULES, joinCut, JOIN_RULES, SENSITIVITY, sweepAxes, sweepSensitivity, sensitivityText, contourStats, measureStyleReference, silhouetteCollisions, summarizeCollisions, SLIP_RULES, plantedSlip, figureBaseSlip, slipText, onionSummary, measureLoopSeam,
} = require('../tools/contact-sheet.js');
const { loadExternal } = require('../tools/piece-input.js');
const { validate, solve } = require('../core/piece.js');
const EXAMPLES = require('../examples/index.js');
const { greyImage, pngBytes, greys, runStrip } = require('./contact-sheet-helpers.js');

const planFile = (t, views, name = 'plan-film', extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-plan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, `${name}.cjs`);
  const cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: 'b', start: 10, end: 20 }],
    beats: [{ frame: 2, intensity: 0.3, element: 'e', changes: 'a < b' }, { frame: 7, intensity: 1, element: 'e', changes: 'turns' }], views, ...extra };
  fs.writeFileSync(file, `module.exports = { name: '${name}', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },`
    + ` build: [['plan', (s) => { s.cues = ${JSON.stringify(cues)}; }]], draw(g) { g.fillRect(0, 0, 100, 50); } };\n`);
  return file;
};
const planFilm = (t, views, name, extra) => validate(loadExternal(planFile(t, views, name, extra)).piece);
// Holds at (50, 25) on frames 0 to 4, pans 10 a frame to (100, 25) by frame 9, cuts to (0, 25) on frame 10 and holds.
const PAN = Array.from({ length: 20 }, (_, f) => (f < 5 ? { x: 50, y: 25, zoom: 1 } : f < 10 ? { x: 10 * f + 10, y: 25, zoom: 1 } : { x: 0, y: 25, zoom: 1, ...(f === 10 && { cut: true }) }));

const scaffoldFilm = (t, camera, beats, shots = "[['first', 4]]", slots = {}) => {
  let src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'artifex', 'film-scaffold.cjs'), 'utf8');
  for (const [slot, value] of [['SHOTS', shots], ['ELEMENTS', "[{ name: 'a', enter: 0, exit: DUR }]"], ['CAMERA', camera], ['BEATS', beats], ...Object.entries(slots)]) {
    const re = new RegExp(`^const ${slot} = .*;$`, 'm');
    assert.match(src, re, `the scaffold lost its ${slot} slot`);
    src = src.replace(re, `const ${slot} = ${value};`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-plan-scaffold-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'film.cjs'), src);
  return validate(loadExternal('./film.cjs', dir).piece);
};

const CUT_SHOTS = [{ name: 'a', start: 0, end: 10 }, { name: 'b', start: 10, end: 20 }, { name: 'c', start: 20, end: 30 }];
// Holds at (50, 25), pans 1 a frame through shot b, holds at (59, 25) through shot c.
const CUT_PAN = Array.from({ length: 30 }, (_, f) => ({ x: f < 10 ? 50 : f < 20 ? 50 + (f - 10) : 59, y: 25, zoom: 1 }));
const CUT_FOCUS = [{ shot: 'a', in: [20, 25], out: [30, 25] }, { shot: 'b', in: [35, 25], out: [70, 25], jolt: true }, { shot: 'c', out: [80, 25], carry: 'in' }];
const cutFile = (t, { focus = CUT_FOCUS, views = CUT_PAN, shots = CUT_SHOTS } = {}, name = 'cut-film') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-cuts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, `${name}.cjs`);
  fs.writeFileSync(file, `module.exports = { name: '${name}', size: { w: 100, h: 50 }, seed: 1, time: { duration: 3, hz: 10 },`
    + ` build: [['cuts', (s) => { s.cues = ${JSON.stringify({ shots, ...(views !== null && { views }), ...(focus !== null && { focus }) })}; }]],`
    + ' draw(g) { g.fillStyle = "#eee"; g.fillRect(0, 0, 100, 50); g.fillStyle = "#222"; g.beginPath(); g.arc(30, 25, 10, 0, 2 * Math.PI); g.fill(); } };\n');
  return file;
};
const cutFilm = (t, opts, name) => validate(loadExternal(cutFile(t, opts, name)).piece);

function shapesFrame(shapes, { dx = 0, k = 1, deg = 0 } = {}) {
  const W = 320, H = 180, data = new Uint8ClampedArray(W * H * 4), t = (deg * Math.PI) / 180;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5 - W / 2) / W - dx, v = (y + 0.5 - H / 2) / W;
      const cu = (Math.cos(t) * u + Math.sin(t) * v) / k, cv = (Math.cos(t) * v - Math.sin(t) * u) / k;
      const disc = shapes.find(([sx, sy, r]) => (cu - sx) ** 2 + (cv - sy) ** 2 < r * r);
      data.set([...(disc ? disc[3] : [60, 70, 110 - 50 * cv]), 255], (y * W + x) * 4);
    }
  }
  return { data, width: W, height: H };
}

/** `n` discs placed by `seed`, as shapesFrame takes them. */
function someShapes(seed, n = 14) {
  const r = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  return Array.from({ length: n }, () => [r() * 1.2 - 0.6, r() * 0.7 - 0.35, 0.03 + r() * 0.08, [r() * 255, r() * 255, r() * 255].map(Math.round)]);
}

describe('contact sheet: plan, cuts and motion', { concurrency: true }, () => {
test("contact sheet: --plan draws a film's view on every frame over the place, with its beats and each beat's speed against its move's peak", (t) => {
  const plan = viewPlan(planFilm(t, PAN));
  assert.deepEqual(plan.moves, [{ from: 4, to: 9, peak: 1 }], 'each step is 10/100 frame widths at 10 Hz; the cut at frame 10 is in no move');
  assert.deepEqual([plan.beats[0].speed, plan.beats[0].move, plan.beats[0].share], [0, null, null]);
  assert.deepEqual([plan.beats[1].speed, plan.beats[1].move, plan.beats[1].share], [1, 0, 1]);
  assert.equal(plan.peak, 1);
  assert.deepEqual(plan.box, { x0: -50, y0: 0, x1: 150, y1: 50 });
  assert.deepEqual(planText(plan), [
    'beat 1 at 0.20 s (e: a < b): at rest',
    'beat 2 at 0.70 s (e: turns): 1.00 frame widths/s, 100% of the peak of move 1',
    'move 1: frames 4 to 9 (0.40 to 0.90 s), peak 1.00 frame widths/s',
  ]);
  const html = planPage(plan);
  assert.match(html, /<svg[^>]+role="img"/);
  assert.equal(html.match(/<circle/g).length, 20 + 2, 'a dot per frame and a ring per beat');
  assert.match(html, /cut to b/);
  assert.match(html, /a &lt; b/);
  assert.doesNotMatch(html, /<script/);
  // A zoom at a fixed centre moves the corners, so it is a move too.
  const zoom = viewPlan(planFilm(t, Array.from({ length: 20 }, (_, f) => ({ x: 50, y: 25, zoom: f < 5 ? 1 : f < 10 ? 1 + (f - 4) / 5 : 2 })), 'zoom-film'));
  assert.deepEqual(zoom.moves.map((m) => [m.from, m.to]), [[4, 9]]);
  assert.ok(zoom.moves[0].peak > 0);
  assert.deepEqual(planText(viewPlan(planFilm(t, Array(20).fill({ x: 50, y: 25, zoom: 1 }), 'held-film'))).slice(-1), ['no move: the view holds']);
});

test('contact sheet: --plan counts a dolly as the subject plane scale, so a dolly-only push-in is a move and is boxed', (t) => {
  const dolly = Array.from({ length: 20 }, (_, f) => ({ x: 50, y: 25, zoom: 1, dolly: f < 5 ? 1 : f < 10 ? 1 + (f - 4) / 5 : 2 }));
  const plan = viewPlan(planFilm(t, dolly, 'dolly-film'));
  assert.deepEqual(plan.moves.map((m) => [m.from, m.to]), [[4, 9]]);
  assert.ok(plan.moves[0].peak > 0);
  assert.notEqual(planText(plan).slice(-1)[0], 'no move: the view holds');
  assert.equal(plan.views[19].zoom, 2, 'the view is the depth-1 scale, zoom * dolly');
  assert.match(planPage(plan), /<rect x="18.75" y="9.375" width="62.5" height="31.25"/, 'the beat on frame 7 is boxed at zoom * dolly 1.6');
  const same = viewPlan(planFilm(t, dolly.map((v) => ({ x: v.x, y: v.y, zoom: v.dolly })), 'zoom-same-film'));
  assert.deepEqual(plan.moves, same.moves, 'a dolly paces like the same zoom');
  const bad = dolly.map((v, f) => (f === 2 ? { ...v, dolly: 0 } : v));
  assert.match(((fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; })(() => viewPlan(planFilm(t, bad, 'bad-dolly-film'))), /entry \[2\] takes a dolly that is a finite number above 0 or no dolly, got dolly: 0/);
});

test('contact sheet: --plan refuses a still, a film with no view per frame and a view that is not finite, and takes one piece, --seed and --json', (t) => {
  const cause = (fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; };
  assert.equal(cause(() => viewPlan(validate(EXAMPLES.drift))), `seeds: --plan reads drift's view on every frame from state.cues.views, one { x, y, zoom } per frame, and drift keeps none there\n${USAGE}`);
  assert.equal(cause(() => viewPlan(validate(EXAMPLES.specimen))), `seeds: --plan draws a film's view across its frames, and specimen is a still\n${USAGE}`);
  assert.equal(cause(() => viewPlan(planFilm(t, PAN.slice(1), 'short-film'))), `seeds: --plan reads one view per frame from state.cues.views, and short-film keeps 19 for its 20 frames\n${USAGE}`);
  const bad = PAN.map((v, f) => (f === 3 ? { ...v, zoom: 0 } : v));
  assert.equal(cause(() => viewPlan(planFilm(t, bad, 'flat-film'))), `seeds: --plan: state.cues.views entry [3] is not { x, y, zoom } with finite numbers and a zoom above 0\n${USAGE}`);
  assert.equal(cause(() => viewPlan(planFilm(t, PAN.map((v, f) => (f === 4 ? { ...v, cut: false } : v)), 'uncut-film'))), `seeds: --plan: state.cues.views entry [4] takes cut: true or no cut, got cut: false\n${USAGE}`);
  assert.equal(cause(() => viewPlan(planFilm(t, PAN.map((v, f) => (f === 6 ? { ...v, key: 1 } : v)), 'one-key-film'))), `seeds: --plan: state.cues.views entry [6] takes key: true or no key, got key: 1\n${USAGE}`);
  assert.deepEqual(parseArgs(['x.cjs', '--plan']), { plan: true, names: ['x.cjs'], json: false });
  assert.deepEqual(parseArgs(['x.cjs', '--plan', '--seed', '7', '--json']), { plan: true, names: ['x.cjs'], json: true, seed: 7 });
  for (const [args, why] of [
    [['--plan'], 'name one piece for --plan'],
    [['a', 'b', '--plan'], '--plan takes one piece, got "a" and "b"'],
    [['a', '--plan', '--frames', '3'], '--plan takes one piece, --seed and --json, got --frames'],
    [['a', '--plan', '--png'], '--plan takes one piece, --seed and --json, got --png'],
    [['a', '--plan', '--plan'], 'use --plan only once'],
    [['a', '--plan', '--seed', 'x'], '--seed takes a whole number from 0 to 4294967295, got x'],
  ]) assert.equal(cause(() => parseArgs(args)), `seeds: ${why}\n${USAGE}`, args.join(' '));
});

test("contact sheet: --plan reads the film scaffold's views, so a camera move runs key to key and a beat on its landing sits in its ease", (t) => {
  const plan = viewPlan(scaffoldFilm(t, '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 900, y: 300, zoom: 1.5 }]',
    "[{ at: 0.5, intensity: 0.3, element: 'a', changes: 'shown' }, { at: 2, intensity: 1, element: 'a', changes: 'lands' }]"));
  assert.deepEqual(plan.moves.map((m) => [m.from, m.to]), [[24, 48]], 'one move, from key to key');
  assert.equal(plan.beats[0].move, null);
  assert.equal(plan.beats[1].move, 0);
  assert.ok(plan.beats[1].share < 0.1, `the beat on the landing key is in the ease: ${plan.beats[1].share}`);
});

test('contact sheet: --plan splits chained scaffold camera keys into one move each, so a beat is measured against its own move', (t) => {
  // A short move to 700 then a long one to 1600: the beat midway through the short one is that move's peak, not a small share of the long one's.
  const chain = viewPlan(scaffoldFilm(t, '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 700, y: 360, zoom: 1 }, { at: 3, x: 1600, y: 360, zoom: 1 }]',
    "[{ at: 1.5, intensity: 0.5, element: 'a', changes: 'midway' }]"));
  assert.ok(chain.beats[0].share > 0.9, `the beat midway is near its own move's peak: ${chain.beats[0].share}`);
  assert.equal(chain.beats[0].move, 0);
  assert.deepEqual(chain.moves.map((m) => [m.from, m.to]), [[24, 48], [48, 72]], 'a move per pair of keys');
  // A beat on the key between a short move and a long one sits in both eases: the step in counts against the
  // move that ends there and the step out against the one that starts there, so neither divides by the wrong peak.
  const key = viewPlan(scaffoldFilm(t, '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 660, y: 360, zoom: 1 }, { at: 3, x: 5000, y: 360, zoom: 1 }]',
    "[{ at: 2, intensity: 1, element: 'a', changes: 'on the key' }]"));
  assert.deepEqual(key.moves.map((m) => [m.from, m.to]), [[24, 48], [48, 72]]);
  assert.ok(key.beats[0].move !== null && key.beats[0].share < 1 / 3, `the beat on the shared key is in the eases: ${key.beats[0].share} of move ${key.beats[0].move}`);
});

test('contact sheet: seeds --plan --seed --json writes <piece>-plan-seed<n>.html beside the piece, its lines to stderr and the plan to stdout', (t) => {
  const file = planFile(t, PAN, 'cli-film'), dir = path.dirname(file);
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), file, '--plan', '--seed', '3', '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const written = path.join(dir, 'cli-film-plan-seed3.html');
  assert.ok(fs.existsSync(written), `wrote ${written}`);
  assert.match(fs.readFileSync(written, 'utf8'), /<svg[^>]+role="img"/);
  const plan = JSON.parse(run.stdout);
  assert.equal(plan.ok, true);
  assert.equal(plan.tool, 'seeds');
  assert.deepEqual([plan.seed, plan.views, plan.moves], [3, undefined, [{ from: 4, to: 9, peak: 1 }]]);
  assert.match(run.stderr, /cli-film-plan-seed3\.html {2}[\d.]+ kB/);
  assert.match(run.stderr, /^beat 2 at 0\.70 s \(e: turns\): 1\.00 frame widths\/s, 100% of the peak of move 1$/m);
  assert.match(run.stderr, /^move 1: frames 4 to 9 /m);
});

test('contact sheet: --plan lists an out-and-back on scaffold camera keys as two moves, and splits unmarked views where the step slows to a minimum', (t) => {
  // Out and back lists two moves, so the return shows in the plan's lines.
  const back = viewPlan(scaffoldFilm(t, '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 900, y: 360, zoom: 1 }, { at: 3, x: 640, y: 360, zoom: 1 }]', '[]'));
  assert.deepEqual(back.moves.map((m) => [m.from, m.to]), [[24, 48], [48, 72]]);
  // A film that marks no key splits where the step slows to a local minimum between two eases.
  const ease = (u) => (1 - Math.cos(Math.PI * u)) / 2;
  const views = Array.from({ length: 20 }, (_, f) => ({ x: f < 2 ? 0 : f < 10 ? 10 * ease((f - 2) / 8) : f < 18 ? 10 + 50 * ease((f - 10) / 8) : 60, y: 25, zoom: 1 }));
  assert.deepEqual(viewPlan(planFilm(t, views, 'eased-film')).moves.map((m) => [m.from, m.to]), [[2, 10], [10, 18]]);
  // A slowdown into a steady drift has no second speed-up, so it is one move, and a beat in the drift reads against its peak.
  const drift = [0, 30, 50, ...Array.from({ length: 17 }, (_, k) => 60 + 10 * k)].map((x) => ({ x, y: 25, zoom: 1 }));
  const slow = viewPlan(planFilm(t, drift, 'drift-film'));
  assert.deepEqual(slow.moves.map((m) => [m.from, m.to]), [[0, 19]]);
  assert.deepEqual([slow.beats[1].move, slow.beats[1].share], [0, 1 / 3]);
});

test('contact sheet: --plan keeps a camera move whole across a cut between shots, and still ends a move on a cut of the framing', (t) => {
  // Keys at 1 s and 3 s with a shot cut at 2 s: one move whose peak counts the step across the cut, and a beat at 1.8 s reads against it.
  const plan = viewPlan(scaffoldFilm(t, '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 3, x: 1600, y: 360, zoom: 1 }]',
    "[{ at: 1.8, intensity: 1, element: 'a', changes: 'midway' }]", "[['first', 2], ['second', 2]]"));
  assert.equal(plan.views[48].cut, undefined, 'a shot cut is no cut of the framing');
  assert.deepEqual(plan.moves.map((m) => [m.from, m.to]), [[24, 72]], 'one move, from key to key across the shot cut');
  const fastest = Math.max(...plan.views.slice(1).map((v, f) => Math.abs(v.x - plan.views[f].x))) * plan.hz / plan.size.w;
  assert.ok(Math.abs(plan.moves[0].peak - fastest) < 1e-9, `the peak ${plan.moves[0].peak} is the fastest step, ${fastest}`);
  assert.deepEqual([plan.beats[0].move, plan.beats[0].share === plan.beats[0].speed / fastest], [0, true]);
  // A fast pan and a fast zoom, each one second from key to key with the shot cut at its middle, stay whole too.
  for (const camera of ['[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 1600, y: 360, zoom: 1 }]', '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 640, y: 360, zoom: 2 }]']) {
    const fast = viewPlan(scaffoldFilm(t, camera, '[]', "[['first', 1.5], ['second', 1.5]]"));
    assert.deepEqual(fast.moves.map((m) => [m.from, m.to]), [[24, 48]], `one move across the shot cut for ${camera}`);
  }
  // An even pan of 5 a frame: a frame marked cut: true ends the move, whether the framing jumps there or the path runs on; unmarked, the move is whole.
  const pan = (jump, cut = true) => Array.from({ length: 20 }, (_, f) => ({ x: 5 * f + (f >= 10 ? jump : 0), y: 25, zoom: 1, ...(cut && f === 10 && { cut: true }) }));
  assert.deepEqual(viewPlan(planFilm(t, pan(0, false), 'whole-film')).moves.map((m) => [m.from, m.to]), [[0, 19]]);
  assert.deepEqual(viewPlan(planFilm(t, pan(0), 'kept-film')).moves.map((m) => [m.from, m.to]), [[0, 9], [10, 19]]);
  const jumped = viewPlan(planFilm(t, pan(200), 'jump-film'));
  assert.deepEqual(jumped.moves.map((m) => [m.from, m.to]), [[0, 9], [10, 19]]);
  assert.ok(jumped.moves.every((m) => Math.abs(m.peak - 5 * jumped.hz / jumped.size.w) < 1e-9), 'the jump of 200 counts in neither move');
  // The scaffold cuts the framing with two CAMERA keys on one second: the moves split there, and the jump from 900 to 2000 is in no peak.
  const framing = viewPlan(scaffoldFilm(t, '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 900, y: 360, zoom: 1 }, { at: 2, x: 2000, y: 360, zoom: 1 }, { at: 3, x: 2200, y: 360, zoom: 1 }]', '[]'));
  assert.equal(framing.views[48].cut, true);
  assert.deepEqual(framing.moves.map((m) => [m.from, m.to]), [[24, 47], [48, 72]]);
  const widest = (a, b) => Math.max(...framing.views.slice(a + 1, b + 1).map((v, k) => Math.abs(v.x - framing.views[a + k].x))) * framing.hz / framing.size.w;
  assert.ok(Math.abs(framing.moves[1].peak - widest(48, 72)) < 1e-9 && framing.moves[1].peak < 1, `the move after the cut peaks at its own fastest step, ${framing.moves[1].peak}`);
});

test("contact sheet: --plan draws each shot's subject marks and line of attention, and flags a view on the wrong side unless the crossing is named", (t) => {
  const rows = (b) => ({ blocking: [{ shot: 'a', marks: { p: [20, 25], q: [80, 25] }, line: ['p', 'q'] }, { shot: 'b', line: ['p', 'q'], ...b }] });
  const plan = viewPlan(planFilm(t, PAN, 'line-film', rows({ marks: { p: [80, 25], q: [20, 25] } })));
  assert.deepEqual(plan.blocking.map((r) => [r.shot, r.left, r.wrong]), [['a', 'p', false], ['b', 'q', true]]);
  assert.equal(plan.blocking[1].after, 'a');
  assert.ok(planText(plan).includes('shot b: q on the left of the line p to q, on the wrong side of the line after a: name the crossing with cross: true, or put p back on the left'), planText(plan).join('\n'));
  const html = planPage(plan);
  assert.match(html, /<line [^>]*stroke="#e8705a"/, 'the wrong-side line is red');
  assert.match(html, />p \(a\), q \(b\)</, 'swapped marks on one point share one label');
  assert.match(html, />q \(a\), p \(b\)</);
  assert.equal(html.match(/<text [^>]*>[pq] \(/g).length, 2, 'two mark points, one label each');
  assert.equal(html.match(/<circle/g).length, 20 + 2, 'marks are squares, not dots or rings');
  const named = viewPlan(planFilm(t, PAN, 'cross-film', rows({ marks: { p: [80, 25], q: [20, 25] }, cross: true })));
  assert.equal(named.blocking[1].wrong, false);
  assert.ok(planText(named).includes('shot b: q on the left of the line p to q, a named crossing'));
  const head = viewPlan(planFilm(t, PAN, 'head-on-film', rows({ marks: { p: [50, 25], q: [52, 25] } })));
  assert.deepEqual([head.blocking[1].left, head.blocking[1].wrong], [null, false]);
  assert.ok(planText(head).includes('shot b: head-on to the line p to q'));
  assert.deepEqual(viewPlan(planFilm(t, PAN, 'bad-line-film', rows({ marks: { p: [80, 25], q: [20, 25] }, line: ['p', 'z'] }))).blocking, [], 'a malformed blocking is left out, not refused');
});

test('contact sheet: --plan keeps every blocking mark inside the box and says when it leaves hand-built rows out', (t) => {
  const row = (extra) => ({ blocking: [{ shot: 'a', marks: { p: [300, -40], q: [-90, 25] }, line: ['p', 'q'], ...extra }] });
  const plan = viewPlan(planFilm(t, PAN, 'far-marks-film', row({})));
  assert.deepEqual(plan.box, { x0: -90, y0: -40, x1: 300, y1: 50 }, 'marks outside the views and the design box widen the box');
  assert.equal(plan.blockingLeftOut, null);
  const bad = viewPlan(planFilm(t, PAN, 'left-out-film', { blocking: [row({}).blocking[0], { shot: 'b', marks: { p: [1, 2] }, line: ['p', 'z'] }] }));
  assert.deepEqual([bad.blocking, bad.box], [[], { x0: -50, y0: 0, x1: 150, y1: 50 }], 'no row is drawn and no mark widens the box');
  assert.ok(planText(bad).includes('state.cues.blocking left out (row 2 of 2): every row needs its own shot of the film, marks as { name: [x, y] } with finite numbers, and a line of two different names of its marks'), planText(bad).join('\n'));
  const twice = viewPlan(planFilm(t, PAN, 'twice-film', { blocking: [row({}).blocking[0], row({}).blocking[0]] }));
  assert.deepEqual([twice.blocking.length, twice.blockingLeftOut], [0, 'row 2 of 2'], 'a shot named by two rows leaves both out');
  assert.ok(!planText(plan).some((l) => l.includes('left out')), 'usable rows print no such line');
  assert.ok(!planText(viewPlan(planFilm(t, PAN, 'no-rows-film'))).some((l) => l.includes('left out')), 'no rows print no such line');
});

test("contact sheet: --plan reads the film scaffold's BLOCKING and flags a shot on the wrong side of the line", (t) => {
  const blocking = (cross) => `[{ shot: 'first', marks: { a: [400, 500], b: [900, 500] }, line: ['a', 'b'] }, { shot: 'second', marks: { a: [900, 500], b: [400, 500] }, line: ['a', 'b']${cross} }]`;
  const plan = viewPlan(scaffoldFilm(t, '[]', '[]', "[['first', 2], ['second', 2]]", { BLOCKING: blocking('') }));
  assert.deepEqual([plan.blocking[1].wrong, plan.blocking[1].frame, plan.blocking[1].after], [true, 48, 'first']);
  assert.equal(viewPlan(scaffoldFilm(t, '[]', '[]', "[['first', 2], ['second', 2]]", { BLOCKING: blocking(', cross: true') })).blocking[1].wrong, false);
});

test('contact sheet: --cuts needs --shots, keeps its own file, and leaves a plain --shots parse unchanged', () => {
  assert.equal(parseArgs(['x.cjs', '--shots', '--cuts']).strip.cuts, true);
  assert.equal('cuts' in parseArgs(['x.cjs', '--shots']).strip, false, 'a plain shot strip has no cuts key');
  const cause = (fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; };
  for (const args of [['x.cjs', '--frames', '3', '--cuts'], ['x.cjs', '--cuts']]) {
    assert.equal(cause(() => parseArgs(args)), `seeds: --cuts blends the frames either side of each cut on a shot strip; add --shots\n${USAGE}`, args.join(' '));
  }
  assert.equal(path.basename(sheetStem(['cues'], [], null, null, { shots: true, cuts: true })), 'cues-shots-cuts');
  assert.match(USAGE, /--shots \[--cuts\]/);
});

test('contact sheet: cutPlan carries each focus row through the views into each cut\'s jump and each shot\'s eye track', (t) => {
  const plan = cutPlan(cutFilm(t), CUT_SHOTS);
  assert.equal(plan.focus, true);
  assert.deepEqual(plan.cuts, [
    // Frame 9 views (50, 25), frame 10 too: out (30, 25), in (35, 25), 5 apart in a frame 100 wide.
    { cut: 1, from: 'a', to: 'b', frame: 10, out: [30, 25], in: [35, 25], jump: 0.05, jolt: true, carried: false },
    // Frame 19 views (59, 25), so b's out (70, 25) is at 61 on screen; c carries in, so the cut goes unchecked.
    { cut: 2, from: 'b', to: 'c', frame: 20, out: [61, 25], in: null, jump: null, jolt: false, carried: true },
  ]);
  assert.deepEqual(plan.tracks.map((tr) => [tr.shot, tr.points.length, tr.points[0], tr.points[tr.points.length - 1]]), [
    ['a', 10, [20, 25], [30, 25]], ['b', 10, [35, 25], [61, 25]], ['c', 10, [71, 25], [71, 25]]], 'c keeps only its out, seen from (59, 25)');
  // Without a view per frame, the design box.
  assert.deepEqual(cutPlan(cutFilm(t, { views: null }, 'boxed-film'), CUT_SHOTS).cuts[1].out, [70, 25]);
  const none = cutPlan(cutFilm(t, { focus: null }, 'plain-film'), CUT_SHOTS);
  assert.deepEqual([none.focus, none.tracks, none.cuts.map((c) => c.jump)], [false, [], [null, null]]);
});

test('contact sheet: cutPlan carries focus points through zoom * dolly, and refuses a dolly --plan refuses', (t) => {
  // The views differ across the cut at frame 10 only in dolly: the depth-1 plane scales 1 to 2 about (50, 25).
  const views = Array.from({ length: 30 }, (_, f) => ({ x: 50, y: 25, zoom: 1, ...(f >= 10 && { dolly: 2 }) }));
  const focus = [{ shot: 'a', in: [20, 25], out: [30, 25] }, { shot: 'b', in: [30, 25], out: [30, 25] }];
  const plan = cutPlan(cutFilm(t, { views, focus }, 'dolly-cut-film'), CUT_SHOTS);
  // Out on frame 9 at zoom 1: 30; in on frame 10 at zoom * dolly 2: 50 + 2 * (30 - 50) = 10; 20 apart in 100.
  assert.deepEqual([plan.cuts[0].out, plan.cuts[0].in, plan.cuts[0].jump], [[30, 25], [10, 25], 0.2]);
  const cause = (fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; };
  for (const dolly of [0, -1, null, 'x', Infinity]) {
    const bad = views.map((v, f) => (f === 2 ? { ...v, dolly } : v));
    assert.match(cause(() => cutPlan(cutFilm(t, { views: bad, focus }, 'bad-dolly-cut-film'), CUT_SHOTS)), /--cuts: state\.cues\.views entry \[2\] takes a dolly that is a finite number above 0 or no dolly, got dolly: /, String(dolly));
  }
  // Without focus rows the views are never read, so a bad dolly refuses nothing.
  const bad = views.map((v, f) => (f === 2 ? { ...v, dolly: 0 } : v));
  assert.equal(cutPlan(cutFilm(t, { views: bad, focus: null }, 'no-focus-bad-dolly-film'), CUT_SHOTS).focus, false);
});

test('contact sheet: cutPlan refuses a malformed focus row by index, and --cuts refuses a film of one shot', (t) => {
  const cause = (fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; };
  for (const [focus, why, name] of [
    [{ shot: 'a' }, 'state.cues.focus is not a list of { shot, in, out } rows', 'object-film'],
    [[{ in: [1, 1], out: [1, 1] }], 'state.cues.focus entry [0] names no shot of no-shot-film', 'no-shot-film'],
    [[CUT_FOCUS[0], { shot: 'z', in: [1, 1], out: [1, 1] }], 'state.cues.focus entry [1] names no shot of unknown-film', 'unknown-film'],
    [[CUT_FOCUS[0], CUT_FOCUS[0]], 'state.cues.focus entry [1] is a second row for shot a', 'twice-film'],
    [[{ shot: 'b', in: 'here' }], 'state.cues.focus entry [0] has neither an in nor an out [x, y]', 'pointless-film'],
    // As the film scaffold: only a carry drops a point, and it drops the one its cut would use.
    [[{ shot: 'b', out: [70, 25] }], 'state.cues.focus entry [0] has no in [x, y]; a row without a carry needs an in and an out', 'no-in-film'],
    [[CUT_FOCUS[0], { shot: 'b', in: [35, 25] }], 'state.cues.focus entry [1] has no out [x, y]; a row without a carry needs an in and an out', 'no-out-film'],
    [[{ shot: 'b', in: [35, 25], carry: 'in' }], 'state.cues.focus entry [0] has no out [x, y]; a row that carries in keeps its out', 'carry-in-film'],
    [[{ shot: 'b', out: [70, 25], carry: 'out' }], 'state.cues.focus entry [0] has no in [x, y]; a row that carries out keeps its in', 'carry-out-film'],
  ]) assert.equal(cause(() => cutPlan(cutFilm(t, { focus }, name), CUT_SHOTS)), `seeds: --cuts: ${why}\n${USAGE}`, name);
  const one = cutFilm(t, { shots: [{ name: 'only', start: 0, end: 30 }], focus: [] }, 'one-film');
  assert.equal(cause(() => planStrip(one, { shots: true, cuts: true })), `seeds: --cuts blends the frames either side of each cut, and one-film has one shot\n${USAGE}`);
});

test('contact sheet: cutPlan refuses the carry rows the film scaffold refuses, in its words', async (t) => {
  const cause = (fn) => { try { fn(); } catch (e) { return e.message; } return 'no refusal'; };
  const refuses = (focus, why, name) => assert.equal(cause(() => cutPlan(cutFilm(t, { focus }, name), CUT_SHOTS)), `seeds: --cuts: ${why}\n${USAGE}`);
  await t.test('a carry other than in or out', () => refuses([CUT_FOCUS[0], { shot: 'b', in: [35, 25], out: [70, 25], carry: 'both' }],
    "state.cues.focus entry [1]: the focus for b carries both: carry 'in' or 'out'", 'carry-both-film'));
  await t.test('a carry with a jolt', () => refuses([{ shot: 'b', out: [70, 25], carry: 'in', jolt: true }],
    'state.cues.focus entry [0]: the focus for b is a jolt and carries in: both are about the cut into b, and a carry leaves it unchecked, so keep one of them', 'carry-jolt-film'));
  await t.test("carry 'in' on the first shot", () => refuses([{ shot: 'a', out: [30, 25], carry: 'in' }],
    'state.cues.focus entry [0]: the focus for a carries in, but a is the first shot and has no cut into it: drop the carry', 'first-in-film'));
  await t.test("carry 'out' on the last shot", () => refuses([CUT_FOCUS[0], { shot: 'c', in: [42, 25], carry: 'out' }],
    'state.cues.focus entry [1]: the focus for c carries out, but c is the last shot and has no cut out of it: drop the carry', 'last-out-film'));
});

test('contact sheet: --plan builds the piece once per seed', (t) => {
  const base = planFilm(t, PAN, 'once-film');
  let builds = 0;
  const plan = viewPlan({ ...base, build: [...base.build, ['count', () => { builds++; }]] }, 3);
  assert.deepEqual([builds, plan.shots.length], [1, 2]);
});

test('contact sheet: cutOverlay draws each eye track and each unchecked jump on one frame, with no script', (t) => {
  const layout = planStrip(cutFilm(t), { shots: true, cuts: true });
  const svg = cutOverlay(layout);
  assert.match(svg, /<svg[^>]+role="img"/);
  assert.equal(svg.match(/<polyline/g).length, 3, 'one track per shot with a row');
  assert.equal(svg.match(/<line class="jump/g).length, 1, 'the carried cut draws no jump');
  assert.doesNotMatch(svg, /class="jump long"/, 'a short jump is not amber');
  assert.doesNotMatch(svg, /<script/);
  const long = { ...layout.cuts, tracks: [{ shot: 'a<b', points: [[0, 0]] }], cuts: [{ cut: 1, out: [0, 25], in: [50, 25], jump: 0.5, jolt: false }, { cut: 2, out: [0, 25], in: [50, 25], jump: 0.5, jolt: true }] };
  const marked = cutOverlay({ cuts: long });
  assert.equal(marked.match(/class="jump long"/g).length, 1, 'a jump over a third is amber unless it is a jolt');
  assert.match(marked, /a&lt;b/);
  assert.equal(cutOverlay({ cuts: { ...layout.cuts, focus: false } }), '', 'no focus rows, no overlay');
});

test('contact sheet: strayEdge finds a strong outgoing edge in the ring around the incoming focus, outside the outgoing one, and massShare reads the side of the mass', () => {
  const edge = frameDetail(greyImage(640, 320, (x) => (x < 320 ? 0 : 255)));
  const hit = strayEdge(edge, [330, 160], null, 40);
  assert.ok(hit.step >= CUT_RULES.edge && Math.abs(hit.x - 316) < 9, `the edge at 320 is found: ${JSON.stringify(hit)}`);
  assert.ok(strayEdge(edge, [500, 160], null, 40).step < CUT_RULES.edge, 'an edge outside the ring does not count');
  assert.ok(strayEdge(edge, [330, 160], [320, 160], 40).step < CUT_RULES.edge, 'blocks around the outgoing focus do not count');
  assert.equal(strayEdge(edge, [330, 160], [330, 160], 40), null, 'a ring inside the outgoing one holds no block');
  assert.equal(strayEdge(frameDetail(greyImage(640, 320, () => 128)), [320, 160], null, 40).step, 0, 'a flat frame has no edge');
  const block = (left) => frameDetail(greyImage(640, 320, (x, y) => ((left ? x < 200 : x >= 440) && y > 80 && y < 240 ? 20 : 230)));
  assert.ok(massShare(block(true)) > 0.55);
  assert.ok(massShare(block(false)) < 0.45);
  assert.equal(massShare(frameDetail(greyImage(160, 80, () => 90))), null);
});

test('contact sheet: joinCut reads a join\'s planted 5% shift as a jump, another picture as a new shot and the same frame as no cut', () => {
  const a = someShapes(1), before = shapesFrame(a);
  // The same frame again: no cut.
  const same = joinCut(before, shapesFrame(a));
  assert.equal(same.cut, 'none');
  assert.equal(same.change, 0);
  assert.equal(same.jump, null);
  // The picture moved 5% of the frame's width to the right: a jump of 0.05 frame widths.
  const moved = joinCut(before, shapesFrame(a, { dx: 0.05 }));
  assert.equal(moved.cut, 'jump', JSON.stringify(moved));
  assert.ok(Math.abs(moved.jump - 0.05) <= 0.005 && Math.abs(moved.shift.x - 0.05) <= 0.005 && Math.abs(moved.shift.y) <= 0.005, JSON.stringify(moved));
  assert.ok(Math.abs(moved.scale - 1) <= 0.01 && Math.abs(moved.tilt) <= 0.5, JSON.stringify(moved));
  assert.ok(moved.off < JOIN_RULES.off);
  // Scaled 1.2 times and turned 5 degrees about the middle: a jump that stays put.
  const turned = joinCut(before, shapesFrame(a, { k: 1.2, deg: 5 }));
  assert.equal(turned.cut, 'jump', JSON.stringify(turned));
  assert.ok(Math.abs(turned.scale - 1.2) <= 0.02 && Math.abs(turned.tilt - 5) <= 0.5 && turned.jump <= 0.005, JSON.stringify(turned));
  // Past 1.5 times the scale is a new framing, and other discs on the same ground a new shot:
  // seeds 9, 22 and 5 fit only at a bound, while 7 and 15 fit inside the bounds and leave half their edges off.
  assert.equal(joinCut(before, shapesFrame(a, { k: 1.6 })).cut, 'new shot');
  for (const seed of [9, 22, 5, 7, 15]) {
    const other = joinCut(before, shapesFrame(someShapes(seed)));
    assert.equal(other.cut, 'new shot', `seed ${seed}: ${JSON.stringify(other)}`);
    assert.ok(other.off >= JOIN_RULES.off && other.jump === null && other.shift === null);
  }
  // Two flat frames have no edge to compare.
  assert.deepEqual(joinCut(greyImage(320, 180, () => 40), greyImage(320, 180, () => 200)).off, null);
  assert.equal(joinCut(greyImage(320, 180, () => 40), greyImage(320, 180, () => 200)).cut, 'new shot');
  // The mass is the cut pair's: a dark block left, then right, is flipped.
  const block = (left) => greyImage(320, 180, (x, y) => ((left ? x < 100 : x >= 220) && y > 40 && y < 140 ? 20 : 230));
  const flipped = joinCut(block(true), block(false));
  assert.ok(flipped.mass.out > 0.55 && flipped.mass.in < 0.45 && flipped.flipped, JSON.stringify(flipped));
});

test('contact sheet: a --shots --cuts page blends each cut\'s last frame under the next first frame and reports each cut in window.__sheet.cuts', (t) => {
  const external = loadExternal(cutFile(t));
  // Every read is a dark left third on white.
  const paint = (w, h) => { const d = new Uint8ClampedArray(w * h * 4).fill(255); for (let i = 0; i < w * h; i++) if (i % w < w / 3) d.fill(20, 4 * i, 4 * i + 3); return d; };
  const { window, draws, elements } = runStrip({ shots: true, cuts: true }, {}, 'cut-film', [], 0, external, null, null, null, paint);
  // Made in the page's realm, so compared as JSON.
  const cuts = JSON.parse(JSON.stringify(window.__sheet.cuts));
  assert.deepEqual(cuts.map((c) => [c.cut, c.from, c.to, c.jump, c.flipped]), [[1, 'a', 'b', 0.05, false], [2, 'b', 'c', null, false]]);
  assert.ok(cuts.every((c) => c.mass.out > 0.55 && c.mass.in > 0.55), JSON.stringify(cuts.map((c) => c.mass)));
  assert.ok(cuts[0].stray && cuts[1].stray === null, 'a cut with no incoming point rings nothing');
  const blends = draws.filter((d) => d.args.length === 3);
  assert.equal(blends.length, 4, 'two draws per cut');
  const source = page(['cut-film'], 0, 1, [], external, null, { shots: true, cuts: true });
  assert.ok(/x\.frame === cell\.frame/.test(source) && /x\.frame === c\.frame/.test(source) && !/x\.to === cell\.shot/.test(source),
    'each cut finds its blend and its pair by its frame, not by a shot name');
  const figures = elements.filter((el) => el.tag === 'figure');
  for (let k = 0; k < 4; k += 2) {
    const fig = figures.find((f) => f.children.includes(blends[k].canvas)), i = figures.indexOf(fig);
    assert.equal(blends[k + 1].canvas, blends[k].canvas);
    assert.equal(blends[k].args[0], figures[i - 1].children[0], 'first the outgoing shot\'s last frame');
    assert.equal(blends[k + 1].args[0], fig.children[0], 'then this first frame over it');
  }
  assert.match(page(['cut-film'], 0, 1, [], external, null, { shots: true, cuts: true }), /bg\.globalAlpha = 0\.5;\s*bg\.drawImage\(c, 0, 0\)/);
  // b carries out onto c, whose in point sits on the painted edge: the carrying shape is not a stray.
  const carryFocus = [CUT_FOCUS[0], { shot: 'b', in: [35, 25], carry: 'out' }, { shot: 'c', in: [42, 25], out: [80, 25] }];
  const carry = runStrip({ shots: true, cuts: true }, {}, 'carry-film', [], 0, loadExternal(cutFile(t, { focus: carryFocus }, 'carry-film')), null, null, null, paint);
  const carried = JSON.parse(JSON.stringify(carry.window.__sheet.cuts))[1];
  assert.deepEqual([carried.stray, carried.strong], [null, false], JSON.stringify(carried));
  const plain = runStrip({ shots: true }, {}, 'cut-film', [], 0, external, null, null, null, paint);
  assert.equal('cuts' in plain.window.__sheet, false);
  assert.equal(plain.draws.filter((d) => d.args.length === 3).length, 0, 'a plain shot strip blends nothing');
});

test('contact sheet: a --shots --cuts page flags a stray outgoing edge on the incoming focus and a flip of the mass, and leaves a carried cut unflagged', (t) => {
  // The cells are a first, middle and last frame per shot. Each first frame is dark on its right 40%, every other
  // frame dark on its left 40%: the outgoing frame's edge at 40 of 100 lies in the ring around b's in (35, 25),
  // beyond the ring around a's out (30, 25), and the mass changes sides across each cut.
  const seen = [];
  const paint = (w, h, canvas) => {
    if (w < 2) return new Uint8ClampedArray(w * h * 4);
    if (!seen.includes(canvas)) seen.push(canvas);
    const first = seen.indexOf(canvas) % 3 === 0, d = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let i = 0; i < w * h; i++) if (first ? i % w >= 0.6 * w : i % w < 0.4 * w) d.fill(20, 4 * i, 4 * i + 3);
    return d;
  };
  const { window, elements } = runStrip({ shots: true, cuts: true }, {}, 'cut-film', [], 0, loadExternal(cutFile(t)), null, null, null, paint);
  assert.equal(seen.length, 9, 'one painted read per cell');
  const cuts = JSON.parse(JSON.stringify(window.__sheet.cuts));
  assert.deepEqual(cuts.map((c) => [c.cut, c.flipped]), [[1, true], [2, true]]);
  assert.equal(cuts[0].strong, true, JSON.stringify(cuts[0]));
  assert.ok(cuts[0].stray.step >= CUT_RULES.edge && Math.abs(cuts[0].stray.x - 40) < 6, JSON.stringify(cuts[0].stray));
  assert.deepEqual([cuts[1].stray, cuts[1].strong], [null, false], 'c carries in: its cut is unchecked');
  const flags = elements.filter((el) => el.className === 'flag').map((el) => el.textContent);
  assert.deepEqual(flags, [`stray: an outgoing edge of ${cuts[0].stray.step} lies on the incoming focus`]);
});

test('contact sheet: --motion measures every frame against the one before and reports still stretches and jumps that are no cut', () => {
  const { motionSummary, MOTION } = require('../tools/contact-sheet.js');
  // 96 frames at 24 a second: steady motion, a jump at 30, a cut at 48, then still from 60.
  const changes = Array.from({ length: 96 }, (_, f) => (f === 0 || f >= 60 ? 0 : f === 30 ? 9 : f === 48 ? 40 : 1 + 0.2 * (f % 3)));
  const sum = motionSummary(changes, 24, [48], MOTION);
  assert.equal(sum.step, 1);
  assert.ok(sum.median >= 1 && sum.median <= 1.4, 'the median of the drawings, ' + sum.median);
  assert.deepEqual(sum.jumps.map((j) => j.frame), [30], 'the cut at 48 is no jump');
  assert.equal(sum.jumps[0].seconds, 1.25);
  assert.ok(Math.abs(sum.jumps[0].times - 9 / sum.median) < 0.06);
  assert.deepEqual(sum.still, [{ from: 2.5, to: 4 }], 'still from frame 60 to the end');
  assert.equal(sum.energy.length, 96);
  // On twos every other frame repeats: the trace holds each change over its repeat, so nothing reads as still.
  const twos = Array.from({ length: 96 }, (_, f) => (f && f % 2 === 0 ? 1.5 : 0));
  const held = motionSummary(twos, 24, [], MOTION);
  assert.equal(held.step, 2);
  assert.deepEqual(held.still, []);
  assert.ok(held.energy.slice(2).every((v) => v === 1.5));
  // A stretch under a second is not reported, and a film that never moves is one stretch.
  const brief = motionSummary(Array.from({ length: 96 }, (_, f) => (f && (f < 40 || f >= 60) ? 1 : 0)), 24, [], MOTION);
  assert.deepEqual(brief.still, []);
  const frozen = motionSummary(new Array(48).fill(0), 24, [], MOTION);
  assert.deepEqual([frozen.median, frozen.jumps, frozen.still], [0, [], [{ from: 0.042, to: 2 }]]);

  const args = parseArgs(['readout', '--frames', '9', '--motion', '--png']);
  assert.equal(args.strip.motion, true);
  assert.equal(sheetStem(['readout'], [], null, null, args.strip), path.join(__dirname, '..', 'out', 'readout-frames-motion'));
  const p = validate(EXAMPLES.readout), strip = planStrip(p, args.strip);
  assert.equal(strip.motion.heads.length, 168, 'every frame is drawn');
  assert.deepEqual([strip.motion.w, strip.motion.h], [160, 107]);
  assert.deepEqual(strip.motion.cuts, solve(p, p.seed).state.cues.shots.slice(1).map((s) => s.start), 'a shot start is a cut');
  assert.equal(planStrip(p, { frames: 9 }).motion, undefined);
  assert.throws(() => parseArgs(['readout', '--motion']), /--motion belongs to a time strip/);
  assert.doesNotMatch(page(['readout'], 3, 1, [], null, null, { frames: 3 }), /motionSummary/, 'the plain strip page is unchanged');
  assert.match(page(['readout'], 3, 1, [], null, null, { frames: 3, motion: true }), /function motionSummary\(/);
});

test('contact sheet: --motion reports a frame that stands out in luminance for one frame, and not a cut, a ramp, a finish flicker or a drawing held two frames', () => {
  const { motionSummary, MOTION } = require('../tools/contact-sheet.js');
  const series = (n, edits = {}) => Array.from({ length: n }, (_, f) => edits[f] ?? 100);
  const pops = (means, cuts = []) => motionSummary(new Array(means.length).fill(0), 24, cuts, MOTION, means).pops;
  assert.equal(MOTION.pop, 8, 'a threshold a finish flicker (about 6.4 levels) stays under');
  // A frame brighter than both neighbours, and one darker; the rise is signed.
  assert.deepEqual(pops(series(48, { 20: 130, 30: 70 })), [{ frame: 20, seconds: 0.833, rise: 30 }, { frame: 30, seconds: 1.25, rise: -30 }]);
  // The smaller side is the rise, and the neighbours may differ a little.
  assert.deepEqual(pops(series(48, { 19: 100, 20: 130, 21: 104 })).map((q) => [q.frame, q.rise]), [[20, 26]]);
  assert.deepEqual(pops(series(48, { 20: 130, 21: 109 })).map((q) => [q.frame, q.rise]), [[20, 21]], 'neighbours 9 apart, under half of 21');
  assert.deepEqual(pops(series(48, { 20: 130, 21: 111 })), [], 'neighbours 11 apart, over half of 19: a step, not a pop');
  // The threshold: 8 levels pops, 7.5 does not.
  assert.deepEqual(pops(series(48, { 20: 108 })).map((q) => q.rise), [8]);
  assert.deepEqual(pops(series(48, { 20: 107.5 })), []);
  assert.deepEqual(pops(series(48, { 20: 106.4 })), [], 'a finish flicker of about 2.5 percent');
  // A cut at the frame or at the one after it is no pop; a cut one frame further out leaves it.
  const spike = series(48, { 20: 130 });
  assert.deepEqual([[20], [21], [19], [22]].map((cuts) => pops(spike, cuts).length), [0, 0, 1, 1]);
  // A hold of two frames, a step, a ramp, and the first and last frames.
  assert.deepEqual(pops(series(48, { 20: 130, 21: 130 })), []);
  assert.deepEqual(pops(Array.from({ length: 48 }, (_, f) => (f < 20 ? 100 : 130))), []);
  assert.deepEqual(pops(Array.from({ length: 48 }, (_, f) => 100 + 10 * f)), []);
  assert.deepEqual(pops(series(48, { 0: 150, 47: 150 })), []);
  // On twos: every drawing held two frames, alternating 100 and 130.
  assert.deepEqual(pops(Array.from({ length: 48 }, (_, f) => (f >> 1) % 2 ? 130 : 100)), []);
  // Without means there are no pops and no means; with them the means come back to three digits.
  const plain = motionSummary(new Array(48).fill(0), 24, [], MOTION);
  assert.deepEqual([plain.pops, plain.means], [[], []]);
  assert.deepEqual(motionSummary([0, 0, 0], 24, [], MOTION, [100.12345, 100, 100]).means, [100.123, 100, 100]);
});

test('contact sheet: --motion detects local 1-frame pops in a 12x12 tile grid that whole-frame mean luma misses', () => {
  const { motionSummary, MOTION } = require('../tools/contact-sheet.js');
  assert.deepEqual([MOTION.grid, MOTION.tilePop, MOTION.tileNeighbor], [12, 16, 0.35]);
  const makeGrid = (n, edits = []) => {
    const tiles = Array.from({ length: n }, () => new Float32Array(144).fill(100));
    for (const [f, col, row, val] of edits) tiles[f][row * 12 + col] = val;
    const means = tiles.map((t) => {
      let s = 0, c = 0;
      for (let i = 0; i < t.length; i++) if (Number.isFinite(t[i])) { s += t[i]; c++; }
      return c ? s / c : 0;
    });
    return { tiles, means };
  };
  const run = (n, edits, cuts = []) => {
    const { tiles, means } = makeGrid(n, edits);
    return motionSummary(new Array(n).fill(0), 24, cuts, MOTION, means, tiles);
  };
  // Local 1-tile bright pop (~0.7% area) and 2-tile dark pop (~1.4% area): both missed by whole-frame pops, caught by tilePops.
  const local = run(48, [[20, 3, 4, 220], [30, 7, 9, 20], [30, 1, 2, 40]]);
  assert.deepEqual(local.pops, [], 'local <3% area pops shift whole-frame mean by under 2 levels');
  assert.deepEqual(local.tilePops, [
    { frame: 20, seconds: 0.833, rise: 120, count: 1, col: 3, row: 4 },
    { frame: 30, seconds: 1.25, rise: -80, count: 2, col: 7, row: 9 },
  ]);
  // Exact thresholds: dPrev >= 16, dNext >= 16, dSpan <= 0.35 * 16 = 5.6.
  assert.deepEqual(run(12, [[5, 0, 0, 116]]).tilePops.map((q) => q.rise), [16]);
  assert.deepEqual(run(12, [[5, 0, 0, 115.9]]).tilePops, []);
  assert.deepEqual(run(12, [[5, 2, 3, 121.6], [6, 2, 3, 105.6]]).tilePops.map((q) => [q.frame, q.rise]), [[5, 16]]);
  assert.deepEqual(run(12, [[5, 2, 3, 130], [6, 2, 3, 106]]).tilePops, [], 'neighbours 6 apart exceed 0.35 * 16 = 5.6');
  // NaN tiles (empty tiles when a frame is smaller than 12 px) are ignored.
  assert.deepEqual(run(12, [[5, 0, 0, NaN]]).tilePops, []);
  // Cuts at f or f + 1 suppress tilePops; cuts one frame further out keep it.
  assert.deepEqual([[20], [21], [19], [22]].map((cuts) => run(48, [[20, 3, 4, 220]], cuts).tilePops.length), [0, 0, 1, 1]);
  // 2-frame hold, twos cadence, step, ramp and endpoints are not tilePops.
  assert.deepEqual(run(24, [[10, 1, 1, 220], [11, 1, 1, 220]]).tilePops, []);
  assert.deepEqual(run(24, Array.from({ length: 24 }, (_, f) => ((f >> 1) % 2 ? [f, 1, 1, 220] : null)).filter(Boolean)).tilePops, []);
  assert.deepEqual(run(24, Array.from({ length: 14 }, (_, i) => [10 + i, 1, 1, 220])).tilePops, []);
  assert.deepEqual(run(24, Array.from({ length: 24 }, (_, f) => [f, 1, 1, 20 + 8 * f])).tilePops, []);
  assert.deepEqual(run(12, [[0, 1, 1, 220], [11, 1, 1, 220]]).tilePops, []);
  // Omitting tiles keeps backward compatibility with empty tilePops.
  assert.deepEqual(motionSummary(new Array(12).fill(0), 24, [], MOTION).tilePops, []);
  assert.deepEqual(motionSummary(new Array(12).fill(0), 24, [], MOTION, new Array(12).fill(100)).tilePops, []);
});

test('contact sheet: sweepAxes lists the cells that differ in one parameter alone', () => {
  const p = validate(EXAMPLES.drift);
  assert.deepEqual(sweepAxes(4, ['strokes'], 1), [{ key: 'strokes', lines: [[0, 1, 2, 3]] }]);
  for (const [names, seeds, rows] of [[['strokes', 'reach'], null, 3], [['reach'], [4, 5, 6], 3], [['turn'], null, 1]]) {
    const cells = planSheet(p, 3, names, seeds), axes = sweepAxes(3, names, rows);
    assert.equal(cells.length, 3 * rows);
    assert.deepEqual(axes.map((a) => a.key), names);
    for (const axis of axes) {
      const others = names.filter((k) => k !== axis.key);
      assert.equal(axis.lines.flat().length, cells.length, 'every cell is on one line of each key');
      for (const line of axis.lines) {
        assert.equal(line.length, 3);
        const values = line.map((i) => cells[i].params[axis.key]), { min, max } = p.params[axis.key];
        assert.ok(values[0] === min && values[2] === max && values[0] < values[1] && values[1] < values[2], `${axis.key} runs from its min to its max along a line: ${values}`);
        for (const k of others) assert.equal(new Set(line.map((i) => cells[i].params[k])).size, 1, `${k} stays put along ${axis.key}`);
        assert.equal(new Set(line.map((i) => cells[i].seed)).size, 1, 'one seed to a line');
      }
    }
  }
  assert.deepEqual(sweepAxes(3, ['strokes', 'reach'], 3).map((a) => a.lines), [[[0, 1, 2], [3, 4, 5], [6, 7, 8]], [[0, 3, 6], [1, 4, 7], [2, 5, 8]]]);
});

test('contact sheet: sweepSensitivity tells a dead, a saturated and a live parameter apart', () => {
  const rules = SENSITIVITY, line = [[0, 1, 2, 3, 4]];
  const flat = (...levels) => levels.map((v) => [v, v, v]);
  const on = (levels) => sweepSensitivity([{ key: 'k', lines: line }], levels, rules)[0];
  const live = on(flat(10, 40, 70, 100, 130));
  assert.deepEqual(live, { key: 'k', samples: 5, lines: 1, steps: [30, 30, 30, 30], peak: 30, state: 'live', flatLow: 0, flatHigh: 0 });
  assert.equal(on(flat(50, 50, 50, 50, 50)).state, 'dead');
  assert.equal(on(flat(50, 50, 50, 50, 50)).peak, 0);
  assert.equal(on(flat(50, 50.2, 50, 50.3, 50)).state, 'dead', 'steps under half a level are noise');
  assert.equal(on(flat(50, 50.6, 50, 50.3, 50)).state, 'live', 'a step over half a level is not');
  const top = on(flat(10, 40, 70, 100, 100)), bottom = on(flat(10, 10, 40, 70, 100)), both = on(flat(10, 10, 60, 110, 110));
  assert.deepEqual([top.state, top.flatLow, top.flatHigh], ['saturated', 0, 1]);
  assert.deepEqual([bottom.state, bottom.flatLow, bottom.flatHigh], ['saturated', 1, 0]);
  assert.deepEqual([both.state, both.flatLow, both.flatHigh], ['saturated', 1, 1]);
  assert.equal(on(flat(10, 40, 70, 100, 100.5)).state, 'saturated', 'a last step of 0.5 is under a tenth of 30');
  assert.equal(on(flat(10, 40, 70, 100, 104)).state, 'live', 'a last step of 4 is over a tenth of 30');
  // A step in the middle alone is live: the flat ends are what saturate, not a flat middle.
  assert.equal(on(flat(10, 50, 50, 50, 90)).state, 'live');
  // One block moving is enough: the largest step of any block counts.
  assert.equal(on([[0, 0, 0], [0, 0, 0], [0, 9, 0], [0, 0, 0], [0, 0, 0]]).peak, 9);
  // A cell that did not draw, or a grid of another size, leaves that step unmeasured.
  const missing = on([[10], [10], null, [10], [10]]);
  assert.deepEqual([missing.state, missing.steps, missing.peak], ['unmeasured', [0, null, null, 0], 0]);
  assert.equal(on([[10], [10, 10], [10], [10], [10]]).state, 'unmeasured');
  // Two lines: the largest step over both, and a line that does not move at all does not hide the one that does.
  const two = sweepSensitivity([{ key: 'k', lines: [[0, 1, 2], [3, 4, 5]] }], flat(0, 0, 40, 0, 0, 0), rules)[0];
  assert.deepEqual([two.lines, two.steps, two.state], [2, [0, 40], 'saturated']);
  // Samples of 2: one step, never saturated; a key per axis, each judged on its own lines.
  const pair = sweepSensitivity([{ key: 'a', lines: [[0, 1], [2, 3]] }, { key: 'b', lines: [[0, 2], [1, 3]] }], flat(10, 10, 60, 60), rules);
  assert.deepEqual(pair.map((a) => [a.key, a.samples, a.steps, a.state]), [['a', 2, [0], 'dead'], ['b', 2, [50], 'live']]);
  // Reading the result back.
  assert.equal(sensitivityText(live), 'sensitivity: k live, peak step 30');
  assert.equal(sensitivityText(on(flat(50, 50, 50, 50, 50))), 'sensitivity: k dead, no block moved by 0.5 or more');
  assert.equal(sensitivityText(both), 'sensitivity: k saturated, peak step 50, flat over 1 step at the low end and 1 step at the high end');
  assert.equal(sensitivityText(on(flat(10, 10, 10, 70, 130))), 'sensitivity: k saturated, peak step 60, flat over 2 steps at the low end');
  assert.equal(sensitivityText(missing), 'sensitivity: k unmeasured, a cell did not draw');
});

test('contact sheet: only a --param sheet page carries the sensitivity code and the cell lines', () => {
  const sweep = page(['drift'], 3, 1, ['strokes', 'reach']), seeded = page(['drift'], 3, 1, ['strokes'], null, null, null, null, [4, 5]);
  // Compared as the one statement, never matched against the page: a failed match prints the whole page, megabytes of it.
  const said = (html, name) => (html.match(new RegExp(`var ${name} = (.*?);`)) || [])[1];
  assert.ok(sweep.includes('function sweepSensitivity('), 'the sweep page carries sweepSensitivity');
  assert.equal(said(sweep, 'SWEEP'), '[{"key":"strokes","lines":[[0,1,2],[3,4,5],[6,7,8]]},{"key":"reach","lines":[[0,3,6],[1,4,7],[2,5,8]]}]');
  assert.equal(said(sweep, 'SENS_RULES'), '{"dead":0.5,"flat":0.1}');
  assert.equal(said(seeded, 'SWEEP'), '[{"key":"strokes","lines":[[0,1,2],[3,4,5]]}]', 'the seeds are the rows');
  for (const plain of [page(['drift'], 3, 1), page(['readout'], 3, 1, [], null, null, { frames: 3 })]) {
    assert.doesNotMatch(plain, /sweepSensitivity|var SWEEP|SENS_RULES/);
  }
});

test('contact sheet: a --param sheet page measures each key from the cells it drew, the first key across and the second down', () => {
  const run = (names, count, levels) => JSON.parse(JSON.stringify(runStrip(null, {}, names.length > 1 ? 'drift' : 'readout', names, count, null, null, null, null, greys(levels)).window.__sheet.sensitivity));
  const state = (r) => r.map((a) => [a.key, a.samples, a.lines, a.steps, a.peak, a.state, a.flatLow, a.flatHigh]);
  assert.deepEqual(state(run(['lead'], 5, (i) => [10, 10, 60, 110, 110][i])), [['lead', 5, 1, [0, 50, 50, 0], 50, 'saturated', 1, 1]]);
  assert.equal(run(['lead'], 5, (i) => 10 + 30 * i)[0].state, 'live');
  assert.equal(run(['lead'], 5, () => 77)[0].state, 'dead');
  // Nine cells, key across: the first key moves with the column and the second is dead down the rows.
  const grid = run(['strokes', 'reach'], 3, (i) => 40 * (i % 3));
  assert.deepEqual(state(grid), [['strokes', 3, 3, [40, 40], 40, 'live', 0, 0], ['reach', 3, 3, [0, 0], 0, 'dead', 0, 0]]);
  // And the other way round: the second key moves with the row.
  const down = run(['strokes', 'reach'], 3, (i) => 40 * Math.floor(i / 3));
  assert.deepEqual(state(down).map((r) => r[5]), ['dead', 'live']);
  const again = run(['strokes', 'reach'], 3, (i) => 40 * (i % 3));
  assert.equal(JSON.stringify(again), JSON.stringify(grid), 'two runs agree');
});

test('contact sheet: a --motion strip page lists the frames that pop and the mean luma of every frame, the same on every run', () => {
  const baseline = 120, level = (f) => (f === 30 ? 160 : f === 100 ? 80 : baseline);
  const run = () => {
    let frame = 0;
    // The motion pass reads each of the 168 frames at 160 pixels wide, in order.
    const paint = (w, h) => {
      const d = new Uint8ClampedArray(w * h * 4), v = w === 160 ? level(frame++) : baseline;
      for (let i = 0; i < w * h; i++) d.fill(v, 4 * i, 4 * i + 3), d[4 * i + 3] = 255;
      return d;
    };
    return runStrip({ frames: 9, motion: true }, {}, 'readout', [], 0, null, null, null, null, paint);
  };
  const first = run(), motion = JSON.parse(JSON.stringify(first.window.__sheet.motion));
  assert.equal(motion.error, null);
  assert.equal(motion.means.length, 168);
  assert.deepEqual([motion.means[29], motion.means[30], motion.means[31], motion.means[100]], [120, 160, 120, 80]);
  assert.deepEqual(motion.pops, [{ frame: 30, seconds: 1.25, rise: 40 }, { frame: 100, seconds: 4.167, rise: -40 }]);
  const notes = first.elements.filter((el) => el.className === 'note flag').map((el) => el.textContent);
  assert.ok(notes.includes('frame 30 (1.25 s) is one frame 40.0 levels brighter than both neighbours: a term that lasts one frame.'), notes.join(' | '));
  assert.ok(notes.some((text) => /^frame 100 \(4\.17 s\) is one frame 40\.0 levels darker than both neighbours/.test(text)));
  assert.equal(JSON.stringify(run().window.__sheet.motion), JSON.stringify(motion), 'two runs agree');
});

test('contact sheet: a --motion strip page catches a local <3% area one-frame patch pop in tilePops and notes it without duplicating whole-frame pops', () => {
  const baseline = 120;
  const run = () => {
    let frame = 0;
    const paint = (w, h) => {
      const d = new Uint8ClampedArray(w * h * 4);
      const f = w === 160 ? frame++ : -1;
      const v = f === 100 ? 160 : baseline;
      for (let i = 0; i < w * h; i++) d.fill(v, 4 * i, 4 * i + 3), d[4 * i + 3] = 255;
      // On frame 30, paint one small 14x10 patch (~0.8% of 160x107) at +120 luma (col 3, row 4).
      if (f === 30) {
        for (let y = 36; y < 46; y++) {
          for (let x = 40; x < 54; x++) {
            const idx = (y * w + x) * 4;
            d[idx] = 240; d[idx + 1] = 240; d[idx + 2] = 240;
          }
        }
      }
      return d;
    };
    return runStrip({ frames: 9, motion: true }, {}, 'readout', [], 0, null, null, null, null, paint);
  };
  const first = run(), motion = JSON.parse(JSON.stringify(first.window.__sheet.motion));
  assert.equal(motion.error, null);
  assert.deepEqual(motion.pops, [{ frame: 100, seconds: 4.167, rise: 40 }], 'whole-frame pops miss the <3% local patch on frame 30');
  assert.equal(motion.tilePops.length, 2);
  assert.equal(motion.tilePops[0].frame, 30);
  assert.equal(motion.tilePops[0].seconds, 1.25);
  assert.ok(motion.tilePops[0].rise >= 100 && motion.tilePops[0].count >= 1, JSON.stringify(motion.tilePops[0]));
  assert.deepEqual(motion.tilePops[1], { frame: 100, seconds: 4.167, rise: 40, count: 144, col: 0, row: 0 });
  const notes = first.elements.filter((el) => el.className === 'note flag').map((el) => el.textContent);
  assert.ok(notes.some((text) => /^frame 30 \(1\.25 s\) pops locally in /.test(text)), notes.join(' | '));
  assert.ok(notes.some((text) => /^frame 100 \(4\.17 s\) is one frame 40\.0 levels brighter than both neighbours/.test(text)), notes.join(' | '));
  assert.ok(!notes.some((text) => /^frame 100 .* pops locally/.test(text)), 'whole-frame pops are not duplicated as local pop notes');
  assert.equal(JSON.stringify(run().window.__sheet.motion), JSON.stringify(motion), 'two runs agree');
});

test('contact sheet: interactive piece declaring play.targets runs a headless time strip without --session and reports <24px targets', () => {
  const { loadExternal } = require('../tools/piece-input.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-targets-strip-'));
  try {
    const file = path.join(dir, 'targets-strip.cjs');
    fs.writeFileSync(file, [
      'module.exports = {',
      '  name: "targets-strip", size: { w: 120, h: 80 },',
      '  state: () => ({ hits: [] }),',
      '  play: {',
      '    hz: 20,',
      '    targets: (_s, t) => [',
      '      { name: "pad", label: "Pad", x: 10 + t * 10, y: 10, w: 30, h: 30 },',
      '      { name: "pin", label: "Small pin", x: 80, y: 20, w: 14, h: 14 },',
      '    ],',
      '    step(s, inputs) { for (const e of inputs) if (e.kind === "down" && e.target) s.hits.push(e.target); },',
      '  },',
      '  draw(g, s) { g.fillStyle = "#222"; g.fillRect(0, 0, 20 + s.hits.length * 10, 20); },',
      '};',
    ].join('\n'));
    const ext = loadExternal(file, dir);
    const args = parseArgs([file, '--frames', '6']);
    const [cells] = sheetPlans(ext.names, 6, [], ext, null, args.strip);
    assert.equal(cells.length, 6);
    const html = page(ext.names, 6, 1, [], ext, null, args.strip);
    assert.match(html, /var SESSION = \{"file":\{"artifex"/);
    assert.match(html, /"smallTargets":\[\{"name":"pin","label":"Small pin","w":14,"h":14\}\]/);
    assert.match(html, /"presses":\[\{"name":"pad"/);
    const layout = planStrip(ext.piece, { frames: 6 });
    assert.equal(layout.cells.length, 6);
    assert.deepEqual(layout.smallTargets, [{ name: 'pin', label: 'Small pin', w: 14, h: 14 }]);
    assert.deepEqual(layout.presses.map((p) => p.name), ['pad', 'pin']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('contact sheet: --style-reference and contourStats are translation/mirror invariant and distinguish variable-width and coloured contours', async (t) => {
  const W = 96, H = 72;
  const paintLines = (ox, mirror, varWidth, rgb) => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      data[i * 4] = 248; data[i * 4 + 1] = 246; data[i * 4 + 2] = 240; data[i * 4 + 3] = 255;
    }
    for (let y = 14; y < 58; y++) {
      const half = varWidth ? 0.8 + 2.8 * ((y - 14) / 44) : 1.5;
      const cxRaw = 28 + ox + 8 * Math.sin((y - 14) * 0.14);
      const cx = mirror ? W - 1 - cxRaw : cxRaw;
      for (let x = 4; x < W - 4; x++) {
        if (Math.abs(x - cx) <= half) {
          const o = (y * W + x) * 4;
          data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2];
        }
      }
    }
    return { width: W, height: H, data };
  };

  const base = paintLines(0, false, false, [30, 30, 34]);
  const shifted = paintLines(22, false, false, [30, 30, 34]);
  const mirrored = paintLines(0, true, false, [30, 30, 34]);
  const tapered = paintLines(0, false, true, [30, 30, 34]);
  const coloured = paintLines(0, false, false, [195, 38, 46]);

  const sBase = styleStats(base, { contour: true, overWhite: true });
  const sShift = styleStats(shifted, { contour: true, overWhite: true });
  const sMirror = styleStats(mirrored, { contour: true, overWhite: true });
  const sTaper = styleStats(tapered, { contour: true, overWhite: true });
  const sCol = styleStats(coloured, { contour: true, overWhite: true });

  assert.equal(styleGap(sBase, sShift).colour, 0, 'translation leaves full-frame style colour gap at 0');
  assert.equal(styleGap(sBase, sShift).contour.widthMean.ratio, 1, 'translation preserves contour widthMean');
  assert.equal(styleGap(sBase, sMirror).contour.widthMean.ratio, 1, 'mirroring preserves contour widthMean');
  assert.ok(sTaper.contour.widthVariance > sBase.contour.widthVariance * 3,
    `tapered contour variance (${sTaper.contour.widthVariance}) >> uniform (${sBase.contour.widthVariance})`);
  assert.ok(sCol.contour.chroma > sBase.contour.chroma + 0.08,
    `coloured contour chroma (${sCol.contour.chroma}) > neutral ink (${sBase.contour.chroma})`);
  assert.match(styleText(styleGap(sBase, sTaper)), /contour width/);
  assert.equal(contourStats({ width: 2, height: 2, data: new Uint8ClampedArray(16) }).share, 0);

  // measureStyleReference reuses decode() (.png in Node, .jpg/.webp via Edge callback) and parseArgs validates --style-reference.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-styleref-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const chunk = (type, d) => {
    const out = Buffer.alloc(12 + d.length);
    out.writeUInt32BE(d.length, 0); out.write(type, 4, 'latin1'); d.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + d.length)), 8 + d.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 6;
  const rows = Buffer.concat(Array.from({ length: H }, (_, y) => Buffer.concat([Buffer.of(0), Buffer.from(base.data.subarray(y * W * 4, (y + 1) * W * 4))])));
  const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  const pngFile = path.join(dir, 'ref.png');
  fs.writeFileSync(pngFile, pngBytes);
  const measured = await measureStyleReference(pngFile, { timeoutMs: 5000 }, async () => { throw new Error('plain PNG must not launch Edge'); });
  assert.equal(measured.width, W);
  assert.equal(measured.height, H);
  assert.ok(measured.stats.contour.share > 0);

  assert.equal(parseArgs(['drift', '4', '--style-reference', 'ref.webp']).styleReference, 'ref.webp');
  assert.throws(() => parseArgs(['readout', '--at', '1', '--loupe', '--reference', 'a.png', '--style-reference', 'b.png']),
    /give --reference \(100% crop\) or --style-reference \(full frame\), not both/);
  assert.throws(() => parseArgs(['drift', '--style-reference', 'bad.gif']), /--style-reference needs an image: a \.webp, \.png or \.jpg/);
});

test('contact sheet: inter-part silhouette collisions, --slip, --onion spacing jitter and --loop seam pop/duplicate work across strips', () => {
  // 1. Inter-part silhouette collisions: disjoint -> overlap -> disjoint flags transient intrusion.
  const boxMask = (w, h, x0, y0, x1, y1) => {
    const d = new Uint8ClampedArray(w * h * 4);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d[(y * w + x) * 4 + 3] = 255;
    return d;
  };
  const mLeft = { name: 'hull', width: 40, height: 30, data: boxMask(40, 30, 4, 6, 20, 22) };
  const mClear = { name: 'arm', width: 40, height: 30, data: boxMask(40, 30, 24, 6, 34, 22) };
  const mHit = { name: 'arm', width: 40, height: 30, data: boxMask(40, 30, 14, 10, 28, 22) };
  assert.deepEqual(silhouetteCollisions([mLeft, mClear], 1), []);
  const hit = silhouetteCollisions([mLeft, mHit], 1);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].pair, 'hull/arm');
  assert.equal(hit[0].pixels, 6 * 12);
  const summary = summarizeCollisions([
    { frame: 0, error: null, collisions: [] },
    { frame: 1, error: null, collisions: hit },
    { frame: 2, error: null, collisions: [] },
  ]);
  assert.equal(summary.frames, 1);
  assert.equal(summary.pairs[0].transientFrames, 1);
  assert.equal(summary.events[0].transient, true);

  // 2. Planted contact slip (Node cues + figure support-base slip).
  const slipPiece = validate({
    name: 'slip-probe', size: { w: 200, h: 120 }, time: { duration: 0.5, hz: 10 },
    build: [['cues', (s) => {
      s.cues = {
        planted: [
          [{ name: 'footL', x: 50, y: 100, planted: true }],
          [{ name: 'footL', x: 50.2, y: 100, planted: true }],
          [{ name: 'footL', x: 54.0, y: 100, planted: true }], // slides 4.0 > 0.5
          [{ name: 'footL', x: 70.0, y: 80, planted: false }], // lifted swing: not flagged
          [{ name: 'footL', x: 80.0, y: 100, planted: true }], // fresh touchdown: not flagged
        ],
      };
    }]],
    draw(g) { g.fillRect(0, 0, 200, 120); },
  });
  const slipFaults = plantedSlip(slipPiece, solve(slipPiece).state, [], SLIP_RULES);
  assert.ok(slipFaults.some((f) => f.frame === 2 && f.name === 'footL' && f.kind === 'planted'));
  assert.equal(slipFaults.some((f) => f.frame === 3 || f.frame === 4), false, 'lifted swing and fresh touchdown do not trigger slip');
  assert.ok(slipText({ faults: slipFaults }, 5, 10).some((l) => /footL/.test(l)));

  const baseFaults = figureBaseSlip([
    { frame: 0, error: null, figures: [{ name: 'walker', area: 400, box: [20, 40, 40, 100], widthStep: 0.02, plumb: { x: 30, from: 22, to: 38, over: true } }] },
    { frame: 1, error: null, figures: [{ name: 'walker', area: 400, box: [26, 40, 46, 100], widthStep: 0.02, plumb: { x: 36, from: 28, to: 44, over: true } }] },
  ], SLIP_RULES);
  assert.equal(baseFaults.length, 1);
  assert.equal(baseFaults[0].name, 'walker');

  // 3. Onion-skin spacing summary catches jitter spikes across continuous runs.
  const onion = onionSummary(
    [0, 1, 2, 3, 4].map((f) => ({ frame: f, seconds: f * 0.1, error: null })),
    [[10, 50], [20, 50], [30, 50], [75, 50], [85, 50]],
  );
  assert.equal(onion.points.length, 5);
  assert.ok(onion.jitter.some((j) => j.frame === 2 || j.frame === 3), `jitter spike detected: ${JSON.stringify(onion.jitter)}`);

  // 4. Loop seam distinguishes smooth loop, seam pop and duplicate endpoint.
  const makeFrame = (cx) => {
    const w = 48, h = 32, d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const on = Math.hypot(x - cx, y - 16) <= 7;
        d[o] = on ? 25 : 240; d[o + 1] = on ? 30 : 240; d[o + 2] = on ? 40 : 240; d[o + 3] = 255;
      }
    }
    const img = { width: w, height: h, data: d };
    return { img, detail: frameDetail(img) };
  };
  const smoothFrames = [14, 22, 30, 22].map(makeFrame);
  const smoothLoop = measureLoopSeam(
    smoothFrames[0].img, smoothFrames[2].img, smoothFrames[3].img,
    smoothFrames[0].detail, smoothFrames[2].detail, smoothFrames[3].detail, 4,
  );
  assert.equal(smoothLoop.pop, false);
  assert.equal(smoothLoop.duplicate, false);

  const f0Pop = makeFrame(10), fPrevPop = makeFrame(36), fLastPop = makeFrame(38);
  const popLoop = measureLoopSeam(f0Pop.img, fPrevPop.img, fLastPop.img, f0Pop.detail, fPrevPop.detail, fLastPop.detail, 4);
  assert.equal(popLoop.pop, true, 'large jump from frame N-1 to frame 0 flags pop');

  const f0Dup = makeFrame(14), fPrevDup = makeFrame(26), fLastDup = makeFrame(14);
  const dupLoop = measureLoopSeam(f0Dup.img, fPrevDup.img, fLastDup.img, f0Dup.detail, fPrevDup.detail, fLastDup.detail, 4);
  assert.equal(dupLoop.duplicate, true, 'identical frame N-1 and frame 0 on a moving loop flags duplicate endpoint');

  // CLI parsing & stem suffixes for --slip, --onion and --loop.
  const parsed = parseArgs(['readout', '--frames', '4', '--slip', '--onion', '--loop']);
  assert.equal(parsed.strip.slip, true);
  assert.equal(parsed.strip.onion, true);
  assert.equal(parsed.strip.loop, true);
  assert.match(sheetStem(['readout'], [], null, null, parsed.strip), /readout-frames\+slip\+onion\+loop$/);
  for (const flag of ['--slip', '--onion', '--loop']) {
    assert.throws(() => parseArgs(['drift', flag]), new RegExp(`${flag} .*time strip`));
    assert.throws(() => parseArgs(['readout', '--frames', '3', flag, flag]), new RegExp(`use ${flag} only once`));
  }
  assert.throws(() => planStrip(validate(EXAMPLES.specimen), { at: [0], loop: true }), /--loop measures the seam from a film's last frame back to frame 0/);
});
});
