'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  page, parseArgs, soundProfile, soundStems, shotGaps, silentSpans, SOUND_HELPERS, planSheet, sweepLabels, planStrip, pixelBounds, measureFrame, frameDetail, gridChange, stripFlags, STRIP_RULES, main, sheetPlans, sheetStem, sheetWidth, drawsInPage, refuseSheet, soundPicture, soundSummary, shotList, USAGE, HELP_ALL, litArea, applyInspectDefaults, buildInspect, locateSilent,
} = require('../tools/contact-sheet.js');
const { styleCause } = require('../tools/styles.js');
const { loadExternal, inLibrary } = require('../tools/piece-input.js');
const { validate, solve, atBox } = require('../core/piece.js');
const EXAMPLES = require('../examples/index.js');
const { nullSurface } = require('../tools/bench.js');
const { fakeCanvas, fakeAudio } = require('./fake-media.js');
const { PRINT_FILE, greyImage, near, runStrip, touchingExternal } = require('./contact-sheet-helpers.js');
const { same } = require('./same.js');

const stateDigest = (state) => createHash('sha256').update(JSON.stringify(state)).digest('hex');

function strictStyleContext() {
  const gradient = { kind: 'gradient' }, styles = { fillStyle: '#000000', strokeStyle: '#000000' }, calls = [];
  const parse = (v) => (v === gradient ? v : typeof v !== 'string' ? null : /^#[0-9a-f]{6}$/.test(v) ? v : v === 'red' || v === '#f00' ? '#ff0000' : null);
  const ctx = {
    canvas: { width: 2, height: 2 }, gradient, calls,
    getImageData: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16) }),
  };
  for (const name of ['beginPath', 'moveTo', 'lineTo', 'arc', 'fill', 'stroke', 'fillRect', 'save', 'restore']) ctx[name] = (...args) => { calls.push(name); };
  for (const key of Object.keys(styles)) {
    Object.defineProperty(ctx, key, { get: () => styles[key], set: (v) => { const s = parse(v); if (s !== null) styles[key] = s; } });
  }
  return ctx;
}

const stillArgs = () => parseArgs(['specimen', '--at', '0', '--loupe']);

const workerGlobals = ({ crash = false, failSeed = null, slow = true, debug = () => {} } = {}) => {
  const made = [], blobs = new Map();
  class FakeBlob { constructor(parts) { this.text = parts.join(''); } }
  const FakeURL = {
    createObjectURL: (blob) => { const url = 'blob:' + blobs.size; blobs.set(url, blob.text); return url; },
    revokeObjectURL() {},
  };
  // Runs the page's real worker source in its own context, with real structured clones.
  class FakeWorker {
    constructor(url) {
      made.push(this);
      this.jobs = [];
      this.terminated = false;
      this.scope = { performance, console, postMessage: (message) => { const copy = structuredClone(message); setImmediate(() => this.onmessage({ data: copy })); } };
      this.scope.self = this.scope;
      vm.runInNewContext(blobs.get(url), this.scope);
      if (failSeed !== null) {
        const P = this.scope.__require('')('core/piece.js'), real = P.solve;
        P.solve = (p, seed, ...rest) => {
          const solved = real(p, seed, ...rest);
          // A failed build leaves a state no draw can use, so a cell that kept it shows an error.
          // Made in the worker's own context, as a real failed build's objects are.
          if (seed === failSeed) {
            solved.stages.error = vm.runInContext('({ stage: "fake", message: "failed in the worker" })', this.scope);
            solved.state = vm.runInContext('({})', this.scope);
          }
          return solved;
        };
      }
    }
    postMessage(job) {
      this.jobs.push(job);
      setImmediate(() => { if (crash) this.onerror({ preventDefault() {} }); else this.scope.onmessage({ data: structuredClone(job) }); });
    }
    terminate() { this.terminated = true; }
  }
  // Each reading a second later, so the first build always looks worth sharing.
  let clock = 0;
  const globals = {
    Worker: FakeWorker, Blob: FakeBlob, URL: FakeURL, navigator: { hardwareConcurrency: 4 }, MessageChannel,
    console: { debug },
    ...(slow && { performance: { now: () => (clock += 1000) } }),
  };
  return { made, globals };
};
const finished = async (run) => {
  for (let wait = 0; !run.window.__sheet && wait < 2000; wait++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(run.window.__sheet, 'the sheet finished');
  return [...run.window.__sheet.cells];
};
const cellFacts = (cells) => JSON.stringify(cells.map((cell) => [cell.seed, cell.error, cell.markCount, cell.params]));
// One more job for a worker the sheet already used, answered directly.
const askWorker = (worker, job) => new Promise((resolve) => {
  const scope = worker.scope, post = scope.postMessage;
  scope.postMessage = (message) => { scope.postMessage = post; resolve(structuredClone(message)); };
  scope.onmessage({ data: job });
});

test('contact sheet: seed-only arguments and seeds retain their existing meaning', () => {
  assert.deepEqual(parseArgs(['drift', '16', '0.5']), {
    names: ['drift'], count: 16, at: 0.5, paramNames: [], png: false, json: false, box: null,
  });
  assert.equal(parseArgs([]).count, 9);
  assert.equal(parseArgs([]).names.length, Object.keys(EXAMPLES).length);
  assert.deepEqual(planSheet(validate(EXAMPLES.drift), 3), [
    { seed: 1, params: {} }, { seed: 2, params: {} }, { seed: 3, params: {} },
  ]);
});

test('contact sheet: parameter arguments support strips and grids without consuming positional inputs', () => {
  assert.deepEqual(parseArgs(['drift', '--param', 'reach,turn']), {
    names: ['drift'], count: 3, at: 1, paramNames: ['reach', 'turn'], png: false, json: false, box: null,
  });
  assert.deepEqual(parseArgs(['--param=reach', 'drift', '5', '0.5']), {
    names: ['drift'], count: 5, at: 0.5, paramNames: ['reach'], png: false, json: false, box: null,
  });
  for (const args of [
    ['--param', 'reach'], ['drift', '--param'], ['drift', '--param='],
    ['drift', '--param', 'reach,'], ['drift', '--param', 'reach,reach'],
    ['drift', '--param', 'a,b,c'], ['drift', '--param', 'reach', '--param', 'turn'],
    ['drift', '1', '--param', 'reach'], ['drift', '2.5'], ['drift', '0'],
    ['drift', '2', 'NaN'], ['drift', '--other'], ['drift', '2', '1', 'extra'],
  ]) assert.throws(() => parseArgs(args), /seeds|usage/, args.join(' '));
});

test('contact sheet: --param with --seeds draws one row per seed, and a malformed list is refused', async (t) => {
  const args = parseArgs(['drift', '4', '--param', 'reach', '--seeds', '1,2,3']);
  assert.deepEqual(args.seeds, [1, 2, 3]);
  assert.deepEqual(parseArgs(['drift', '--param', 'reach', '--seeds', '0,4294967295']).seeds, [0, 4294967295]);
  assert.equal('seeds' in parseArgs(['drift', '--param', 'reach']), false, 'without --seeds the args are unchanged');
  const p = validate(EXAMPLES.drift);
  const cells = planSheet(p, 4, ['reach'], args.seeds);
  assert.equal(cells.length, 12, 'three rows of four');
  assert.deepEqual(cells.map((cell) => cell.seed), [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
  assert.deepEqual(cells.map((cell) => cell.params.reach), [80, 240, 400, 560, 80, 240, 400, 560, 80, 240, 400, 560]);
  assert.deepEqual(planSheet(p, 4, ['reach']).map((cell) => cell.seed), [p.seed, p.seed, p.seed, p.seed], 'without seeds a sweep holds the piece\'s own seed');
  const html = page(['drift'], 4, 1, ['reach'], null, null, null, null, args.seeds);
  const labels = JSON.parse(/var LABELS = (.*);/.exec(html)[1])[0];
  assert.equal(labels.length, 12);
  assert.equal(labels[0], 'seed 1 · reach=80');
  assert.equal(labels[7], 'seed 2 · reach=560');
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  assert.notEqual(sheetStem(['drift'], ['reach'], null, null, null, [1, 2, 3]), sheetStem(['drift'], ['reach']), 'a sweep at seeds keeps its own file');
  assert.notEqual(sheetStem(['drift'], ['reach'], null, null, null, [1, 2, 3]), sheetStem(['drift'], ['reach'], null, null, null, [1, 2]));
  const refusals = [
    [['drift', '--param', 'reach', '--seeds'], /--seeds needs distinct whole numbers .* got nothing/],
    [['drift', '--param', 'reach', '--seeds', '1,,2'], /--seeds needs distinct whole numbers .* got 1,,2/],
    [['drift', '--param', 'reach', '--seeds', '1,x'], /--seeds needs distinct whole numbers/],
    [['drift', '--param', 'reach', '--seeds', '-1,2'], /--seeds needs distinct whole numbers/],
    [['drift', '--param', 'reach', '--seeds', '1.5'], /--seeds needs distinct whole numbers/],
    [['drift', '--param', 'reach', '--seeds', '4294967296'], /--seeds needs distinct whole numbers/],
    [['drift', '--param', 'reach', '--seeds', '1,2,1'], /--seeds needs distinct whole numbers/],
    [['drift', '--param', 'reach', '--seeds', '1,2', '--seeds', '3'], /use --seeds only once/],
    [['drift', '--seeds', '1,2'], /--seeds draws one row per seed of a parameter sweep; give --param one name/],
    [['drift', '--param', 'reach,turn', '--seeds', '1,2'], /give --param one name/],
    [['drift', '--frames', '3', '--seeds', '1,2'], /a time strip draws at one seed, set with --seed; drop --seeds/],
    [['drift', '--param', 'reach', '--seeds', '1,2', '--seed', '3'], /a sweep takes --seed or --seeds, not both/],
    [['drift', '--param', 'reach,turn', '--seed', '3'], /a sweep of two names holds the piece's own seed, so drop --seed or give --param one name/],
    [['drift', '--seed', '3'], /a contact sheet already sweeps seeds 1 to its count/],
    [['drift', '--param', 'reach', '--seed', '1.5'], /--seed takes a whole number from 0 to 4294967295, got 1.5/],
    [['drift', '--param', 'reach', '--seed', '1', '--seed', '2'], /use --seed only once/],
    [['drift', '--param', 'reach', '--seeds', Array.from({ length: 17 }, (_, i) => i).join(',')], /--seeds draws one row per seed, up to 16, got 17/],
  ];
  assert.deepEqual(parseArgs(['drift', '--param', 'reach', '--seed', '7']).seeds, [7], 'one --seed is a one-row sweep');
  assert.equal(parseArgs(['drift', '--param', 'reach', '--seeds', Array.from({ length: 16 }, (_, i) => i).join(',')]).seeds.length, 16);
  for (const [bad, message] of refusals) {
    await t.test(bad.join(' '), () => assert.throws(() => parseArgs(bad), (e) => message.test(e.message) && e.message.startsWith('seeds: ') && e.message.endsWith(USAGE)));
  }
  let fromCommandLine, fromPlan;
  try { parseArgs(['drift', '--param', 'reach,turn', '--seeds', '1,2']); } catch (e) { fromCommandLine = e.message; }
  try { planSheet(p, 4, ['reach', 'turn'], [1, 2]); } catch (e) { fromPlan = e.message; }
  assert.ok(fromCommandLine && fromCommandLine.includes('--seeds draws one row per seed'), 'the command line refuses');
  assert.equal(fromPlan, fromCommandLine, 'planSheet refuses --seeds with two names in the same words as the command line');
});

test('contact sheet: a strip includes exact endpoints and holds the piece seed and other parameters fixed', () => {
  const p = validate(EXAMPLES.drift);
  const cells = planSheet(p, 5, ['reach']);
  assert.deepEqual(cells.map((cell) => cell.params.reach), [80, 200, 320, 440, 560]);
  for (const cell of cells) {
    assert.equal(cell.seed, p.seed);
    const first = solve(p, cell.seed, cell.params);
    const second = solve(p, cell.seed, cell.params);
    assert.equal(first.stages.error, null);
    assert.equal(first.state.params.reach, cell.params.reach);
    assert.equal(stateDigest(first.state), stateDigest(second.state), 'identical inputs must reproduce build content');
    assert.equal(first.state.params.turn, p.params.turn.value);
    assert.equal(first.state.params.strokes, p.params.strokes.value);
  }
  assert.notEqual(stateDigest(solve(p, p.seed, cells[0].params).state), stateDigest(solve(p, p.seed, cells[4].params).state));
});

test('contact sheet: a whole-number span samples exact whole values, so a piece that floors a knob draws each once', () => {
  const sweep = (min, max, count) => planSheet({ seed: 1, params: { k: { min, max } } }, count, ['k']).map((cell) => cell.params.k);
  assert.equal(sweep(0, 22, 23)[15], 15);
  assert.equal(sweep(2, 8, 4)[2], 6);
  assert.equal(sweep(1, 6, 6)[2], 3);
  // (max - min) * (count - 1) is 8.97e15, just under 2^53, where the lerp gives 231199979298364.97.
  assert.equal(sweep(-17999999999995, 1477199875790165, 7)[1], 231199979298365, 'a large span inside the 2^53 bound samples whole values');
  assert.deepEqual(sweep(-1e308, 1e308, 3), [-1e308, 0, 1e308], 'a span past Number.MAX_VALUE stays finite');
  for (const [min, max, count] of [[-8e307, 8e307, 5], [0, 1.7e308, 4]]) {
    const out = sweep(min, max, count).filter((v) => !(Number.isFinite(v) && v >= min && v <= max));
    assert.deepEqual(out, [], `a span whose product with the index passes Number.MAX_VALUE stays finite and in range: ${min}..${max} at ${count}`);
  }
  let checked = 0, wrong = 0, first = null;
  for (let min = -20; min <= 20; min++) {
    for (let max = min + 1; max <= min + 60; max++) {
      for (let count = 2; count <= 32; count++) {
        sweep(min, max, count).forEach((v, i) => {
          if (((max - min) * i) % (count - 1) !== 0) return;
          checked++;
          const want = min + ((max - min) * i) / (count - 1);
          if (v !== want) { wrong++; first ??= `${min}..${max} at ${count}, index ${i}: ${v}`; }
        });
      }
    }
  }
  assert.equal(wrong, 0, `${wrong} of ${checked} whole samples are off, first ${first}`);
});

test('contact sheet: a grid covers the Cartesian product with the first parameter in columns', (t) => {
  // An empty ARTIFEX_HOME, so an installed pack cannot change the unknown-name hint below.
  const fs = require('node:fs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-seeds-home-'));
  const saved = process.env.ARTIFEX_HOME;
  process.env.ARTIFEX_HOME = home;
  t.after(() => {
    if (saved === undefined) delete process.env.ARTIFEX_HOME; else process.env.ARTIFEX_HOME = saved;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const p = validate(EXAMPLES.drift);
  const cells = planSheet(p, 3, ['reach', 'turn']);
  assert.equal(cells.length, 9);
  assert.deepEqual(cells.map(({ params }) => [params.reach, params.turn]), [
    [80, 0.02], [320, 0.02], [560, 0.02],
    [80, 0.26], [320, 0.26], [560, 0.26],
    [80, 0.5], [320, 0.5], [560, 0.5],
  ]);
  assert.deepEqual(planSheet(p, 3, ['reach', 'turn']), cells);
  for (const params of [['missing'], ['toString'], ['reach', 'reach'], ['reach', 'turn', 'strokes']]) {
    assert.throws(() => planSheet(p, 3, params), /parameter/);
  }
  // An unknown name says how to pass a piece of one's own; an unknown parameter, what --param does.
  const known = Object.keys(require('../examples/index.js')).join(', ');
  assert.throws(() => page(['constructor'], 3, 1), { message: `seeds: no example called "constructor". Known: ${known}. For your own piece, pass its path, such as ./constructor.cjs\n${USAGE}` });
  assert.throws(() => page(['drift'], 3, 1, ['missing']), { message: `seeds: unknown parameter "missing" for drift. Declared: strokes, reach, turn. --param names one or two of them to sweep from their min to their max\n${USAGE}` });
});

test('contact sheet: coverage measures the final pixel bounding rectangle, not occupied pixel count', () => {
  const pixels = { width: 10, height: 8, data: new Uint8ClampedArray(10 * 8 * 4) };
  assert.deepEqual(pixelBounds(pixels), { bbox: null, coverage: 0 });
  pixels.data[(2 * 10 + 3) * 4 + 3] = 1;
  pixels.data[(5 * 10 + 6) * 4 + 3] = 255;
  assert.deepEqual(pixelBounds(pixels), { bbox: { x: 3, y: 2, width: 4, height: 4 }, coverage: 0.2 });
  pixels.data[3] = 255;
  pixels.data[pixels.data.length - 1] = 255;
  assert.deepEqual(pixelBounds(pixels), { bbox: { x: 0, y: 0, width: 10, height: 8 }, coverage: 1 });
});

test('contact sheet: metrics forward native state and methods and count only successful paint calls', () => {
  const ctx = fakeCanvas({ width: 2, height: 2 }, nullSurface).getContext('2d');
  ctx.fillStyle = 'white';
  // Every call must reach the canvas's own context, as a native method requires.
  const operations = [];
  for (const [name, record] of [['beginPath', () => 'path'], ['fill', () => ctx.fillStyle], ['fillRect', () => ctx.fillStyle], ['clearRect', () => 'clear']]) {
    const native = ctx[name];
    ctx[name] = function (...args) { assert.equal(this, ctx); operations.push(record()); return native.apply(this, args); };
  }
  const read = ctx.getImageData;
  ctx.getImageData = function (x, y, w, h) {
    assert.equal(this, ctx);
    assert.deepEqual([x, y, w, h], [0, 0, 2, 2]);
    return read.call(this, x, y, w, h);
  };
  const metrics = measureFrame(ctx, (surface) => {
    surface.fillStyle = 'black';
    // The path fill paints no pixels here; the rectangle paints all four, and
    // clearing one leaves the bounding rectangle whole.
    surface.beginPath(); surface.fill(); surface.fillRect(0, 0, 2, 2); surface.clearRect(0, 0, 1, 1);
    assert.equal(surface.canvas, ctx.canvas);
  });
  assert.deepEqual(operations, ['path', 'black', 'black', 'clear']);
  assert.equal(metrics.markCount, 2);
  assert.equal(metrics.coverage, 1);
  assert.throws(() => measureFrame(ctx, () => { throw new Error('draw failed'); }), /draw failed/);
});

test('contact sheet: measureFrame counts marks after reset() or a restore() past the cell\'s save, clears a reset that restore() undoes, and reads the transform only at transform calls', () => {
  // The draw opens and closes the cell as core/render.js drawFrame does.
  const cell = (piece) => {
    const g = nullSurface({ w: 4, h: 4 }), get = g.getTransform;
    let reads = 0;
    Object.assign(g, {
      canvas: { width: 4, height: 4 },
      getImageData: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64) }),
      getTransform: () => { reads++; return get(); },
    });
    const m = measureFrame(g, (s) => { s.save(); s.scale(0.5, 0.5); try { piece(s); } finally { s.restore(); } }, null, 0.5);
    return { unscaled: m.unscaled, reads };
  };
  assert.equal(cell((s) => { s.reset(); s.fillRect(0, 0, 1, 1); s.fillRect(1, 1, 1, 1); }).unscaled, 2, 'reset()');
  assert.equal(cell((s) => { s.restore(); s.fillRect(0, 0, 1, 1); }).unscaled, 1, "a restore() that pops the cell's save");
  assert.equal(cell((s) => { s.save(); s.setTransform(1, 0, 0, 1, 0, 0); s.fillRect(0, 0, 1, 1); s.restore(); s.scale(2, 2); s.fillRect(0, 0, 1, 1); }).unscaled, 1, 'a restore() undoes the reset made after its save');
  const many = cell((s) => { s.setTransform(1, 0, 0, 1, 0, 0); for (let i = 0; i < 50; i++) s.fillRect(0, 0, 1, 1); });
  assert.equal(many.unscaled, 50);
  assert.ok(many.reads <= 2, `read the transform ${many.reads} times for 50 marks`);
  assert.equal(cell((s) => s.fillRect(0, 0, 1, 1)).unscaled, 0, 'a kept scale');
  // Once the closing restore() ends the count, a finish's transform calls read nothing.
  const done = nullSurface({ w: 4, h: 4 }), doneGet = done.getTransform;
  let doneReads = 0, atClose = -1;
  Object.assign(done, {
    canvas: { width: 4, height: 4 },
    getImageData: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64) }),
    getTransform: () => { doneReads++; return doneGet(); },
  });
  measureFrame(done, (s) => {
    s.save(); s.scale(0.5, 0.5); s.setTransform(1, 0, 0, 1, 0, 0); s.fillRect(0, 0, 1, 1); s.restore();
    atClose = doneReads; s.restore();
    s.save(); s.scale(2, 2); s.translate(1, 1); s.setTransform(1, 0, 0, 1, 0, 0); s.reset(); s.restore();
  }, null, 0.5);
  assert.ok(atClose > 0, 'the count read the transform before it ended');
  assert.equal(doneReads, atClose, 'getTransform reads after the count ended');
  const g = Object.assign(nullSurface({ w: 4, h: 4 }), { canvas: { width: 4, height: 4 }, getImageData: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64) }) });
  // A finish paints after drawFrame's closing restore(), at its own transform.
  const finish = measureFrame(g, (s) => {
    s.save(); s.scale(0.5, 0.5); s.fillRect(0, 0, 1, 1); s.restore();
    s.save(); s.scale(2, 2); s.scale(0.5, 0.5); s.fillRect(0, 0, 1, 1); s.restore();
  }, null, 0.5);
  assert.equal(finish.unscaled, 0, "marks after the cell's closing restore()");
  assert.equal('unscaled' in measureFrame(g, (s) => s.fillRect(0, 0, 1, 1)), false, 'no scale, no unscaled count');
});

test('contact sheet: measureFrame counts calls Canvas2D ignores for a NaN or infinite argument and style values it rejects, with the first of each', () => {
  const ctx = strictStyleContext();
  const m = measureFrame(ctx, (s) => {
    s.beginPath(); s.moveTo(0, 0); s.lineTo(NaN, 1); s.lineTo(1, Infinity); s.arc(1, 1, NaN, 0, NaN); s.fill();
    s.fillRect(0, 0, -Infinity, 1);
    s.fillStyle = '#ff0000';
    s.fillStyle = '#f00';
    s.fillStyle = 'red';
    s.fillStyle = [255, 0, 0];
    assert.equal(s.fillStyle, '#ff0000', 'a rejected style leaves the one before it');
    s.strokeStyle = 'rgb 1 2 3';
    s.strokeStyle = ctx.gradient;
    assert.equal(s.strokeStyle, ctx.gradient);
  });
  assert.equal(m.nonFinite.count, 4, 'each call counts once, however many of its arguments are not finite');
  assert.deepEqual([m.nonFinite.first.op, m.nonFinite.first.got], ['lineTo', 'NaN']);
  assert.equal(typeof m.nonFinite.first.stack, 'string');
  assert.equal(m.invalidStyles.count, 2, 'a colour given again in another spelling is not rejected');
  assert.deepEqual([m.invalidStyles.first.op, m.invalidStyles.first.got], ['fillStyle', '[255,0,0]']);
  assert.equal(m.markCount, 2, 'the ignored calls still reach the context');
  assert.deepEqual(ctx.calls.filter((c) => c === 'fillRect' || c === 'lineTo').length, 3);
  const clean = measureFrame(strictStyleContext(), (s) => { s.fillStyle = 'red'; s.fillStyle = 'red'; s.fillRect(0, 0, 1, 1); });
  assert.deepEqual([clean.nonFinite, clean.invalidStyles], [{ count: 0, first: null }, { count: 0, first: null }]);
  const infinite = measureFrame(strictStyleContext(), (s) => s.fillRect(0, 0, 1, -Infinity));
  assert.equal(infinite.nonFinite.first.got, '-Infinity', 'got is a string, since JSON turns NaN and Infinity into null');
});

test('contact sheet: locateSilent names the first silent call of each kind by file and line and totals them in flags, the stacks dropped', () => {
  const DRAW = path.join(__dirname, 'fixtures', 'runtime-errors', 'throw-draw.cjs');
  loadExternal(DRAW);
  const at = (line) => 'Error\n    at measure (http://127.0.0.1:4000/:9:9)\n    at Object.draw (' + DRAW + ':' + line + ':27)';
  const sheet = {
    flags: null,
    cells: [
      { error: null, nonFinite: { count: 0, first: null }, invalidStyles: { count: 1, first: { op: 'fillStyle', got: '[1,2,3]', stack: 'Error\n    at elsewhere (core/x.js:1:1)' } } },
      { error: 'boom' },
      { error: null, nonFinite: { count: 3, first: { op: 'lineTo', got: 'NaN', stack: at(13) } }, invalidStyles: { count: 2, first: { op: 'strokeStyle', got: 'blue-ish', stack: at(12) } } },
    ],
  };
  assert.equal(locateSilent(sheet, ''), sheet);
  assert.deepEqual(sheet.cells[2].nonFinite, { count: 3, first: { op: 'lineTo', got: 'NaN', file: DRAW, line: 13 } });
  assert.deepEqual(sheet.cells[0].invalidStyles.first, { op: 'fillStyle', got: '[1,2,3]', file: null, line: null }, 'no frame in a loaded module, no place');
  assert.deepEqual(sheet.flags, {
    nonFinite: { count: 3, first: { op: 'lineTo', got: 'NaN', file: DRAW, line: 13 } },
    invalidStyles: { count: 3, first: { op: 'fillStyle', got: '[1,2,3]', file: null, line: null } },
  });
  const kept = locateSilent({ flags: { empty: [] }, cells: [{ error: null }] }, '');
  assert.deepEqual(kept.flags, { empty: [], nonFinite: { count: 0, first: null }, invalidStyles: { count: 0, first: null } }, 'a strip keeps its other flags');
});

test('contact sheet: bundled pages parse in all three modes and preserve the inspection interface', () => {
  for (const params of [[], ['reach'], ['reach', 'turn']]) {
    const html = page(['drift'], 3, 0.5, params);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    assert.doesNotThrow(() => new vm.Script(scripts[0][1]));
    assert.match(html, /window\.__sheet =/);
    assert.match(html, /cells: results/);
    assert.match(html, /including backgrounds/);
  }
});

test('contact sheet: --png names the image beside the sheet, sizes it and counts the cells it waits for', () => {
  assert.equal(parseArgs(['drift', '9', '0.5', '--png']).png, true);
  assert.equal(parseArgs(['--png', 'drift', '3', '--param', 'reach,turn']).png, true, 'the option goes anywhere');
  assert.deepEqual({ ...parseArgs(['drift', '--png', '--param', 'reach']), png: undefined },
    { ...parseArgs(['drift', '--param', 'reach']), png: undefined }, 'it changes nothing else');
  const out = path.join(__dirname, '..', 'out');
  assert.equal(sheetStem(['drift'], []), path.join(out, 'drift-seeds'));
  assert.equal(sheetStem(['drift'], ['reach', 'turn']), path.join(out, 'drift-param-reach-turn'));
  assert.equal(sheetStem(Object.keys(EXAMPLES), []), path.join(out, 'seeds'));
  // A piece may declare keys that differ only in case; their sweeps write files
  // whose names differ in more than case, so neither replaces the other on Windows.
  const swept = [['reach'], ['Reach'], ['REACH'], ['reach', 'Turn'], ['reach', 'turn']].map((keys) => path.basename(sheetStem(['drift'], keys)).toLowerCase());
  assert.equal(new Set(swept).size, 5, `case-folded stems collide: ${swept.join(', ')}`);
  // A key holding "-" never names the sheet of the keys on either side of it.
  assert.notEqual(sheetStem(['drift'], ['a-b']), sheetStem(['drift'], ['a', 'b']), 'the key a-b and the keys a, b name different sheets');
  assert.equal(sheetStem(['drift'], ['a-b']), path.join(out, 'drift-param-a%2Db'));
  const external = { directory: path.join(path.sep, 'work', 'piece'), stem: 'my-piece' };
  assert.equal(sheetStem(['mine'], ['width'], external), path.join(path.sep, 'work', 'piece', 'my-piece-param-width'), 'an external piece writes beside itself');
  const fixtures = path.join(__dirname, 'fixtures');
  const fixture = { directory: fixtures, stem: 'gradient-film' };
  assert.equal(sheetStem(['gradient-film'], [], fixture, null, { frames: 3 }), path.join(out, 'pieces', 'tests', 'fixtures', 'gradient-film-frames'),
    'a piece inside the library writes under out/, never into its tracked folder');
  assert.notEqual(sheetStem(['drift'], [], { directory: fixtures, stem: 'drift' }), sheetStem(['drift'], []),
    'a fixture named like a registered example keeps that example\'s sheet');
  // A piece already in an untracked folder writes beside itself, not under a doubled out/pieces/out/ path.
  // Git decides what it ignores: the mutation suite's copy has no Git, so there only out/ is untracked.
  const git = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: path.join(__dirname, '..'), stdio: 'ignore' }).status === 0;
  for (const directory of [path.join(out, 'scratch'), ...(git ? [path.join(__dirname, '..', '.private', 'pieces')] : [])]) {
    assert.equal(sheetStem(['p'], [], { directory, stem: 'p' }), path.join(directory, 'p-seeds'), 'a piece in an untracked folder writes beside itself');
  }
  // A piece at the top of out/ named like a registered example keeps that example's sheet.
  assert.equal(sheetStem(['drift'], [], { directory: out, stem: 'drift' }), path.join(out, 'pieces', 'drift-seeds'),
    'a piece at the top of out/ writes under out/pieces/');
  const root = path.join(__dirname, '..');
  assert.equal(inLibrary(path.join(fixtures, 'a.png')), path.join('tests', 'fixtures', 'a.png'), 'a path inside the library is shown from its root');
  assert.equal(inLibrary(path.join(root, '..cache', 'a.png')), path.join('..cache', 'a.png'), 'a folder whose name starts with two dots is still inside');
  assert.equal(inLibrary(root), '');
  for (const outside of [path.join(root, '..', 'other', 'a.png'), path.join(path.sep, 'work', 'piece')]) assert.equal(inLibrary(outside), null, outside);
  assert.equal(sheetWidth(9, []), 1280, 'seed sheets are 1280 CSS pixels wide');
  assert.equal(sheetWidth(3, ['reach']), 1280);
  assert.equal(sheetWidth(9, ['reach']), 48 + 9 * 220 + 8 * 14, 'a wide sweep keeps every column in the image');
  assert.deepEqual(sheetPlans(['drift'], 3, ['reach', 'turn']).map((plan) => plan.length), [9]);
  assert.deepEqual(sheetPlans(['drift', 'readout'], 4).map((plan) => plan.length), [4, 4]);
});

test('contact sheet: --box draws one piece at a box it declares, names the sheet after it, and refuses any other', () => {
  assert.deepEqual(parseArgs(['refit', '9', '1', '--box', '405x720']).box, { w: 405, h: 720 });
  assert.deepEqual({ ...parseArgs(['refit', '--box', '405x720']), box: null }, parseArgs(['refit']), 'it changes nothing else');
  for (const args of [['--box', '405x720'], ['refit', '--box'], ['refit', '--box', '405'], ['refit', '--box', '405x-7'],
    ['refit', '--box', '405x720', '--box', '720x720']]) {
    assert.throws(() => parseArgs(args), /seeds/, args.join(' '));
  }
  const out = path.join(__dirname, '..', 'out');
  assert.equal(sheetStem(['refit'], [], null, { w: 405, h: 720 }), path.join(out, 'refit-seeds-405x720'));
  assert.equal(sheetStem(['refit'], ['grain'], null, { w: 405, h: 720 }), path.join(out, 'refit-param-grain-405x720'));
  assert.throws(() => sheetPlans(['refit'], 3, [], null, { w: 100, h: 100 }),
    { message: `seeds: refit cannot draw at 100 x 100: w 100 is outside the declared [240, 1920]; it takes widths 240 to 1920 and heights 240 to 1920\n${USAGE}` });
  assert.throws(() => sheetPlans(['drift'], 3, [], null, { w: 405, h: 720 }), /drift declares no boxes/);
  const html = page(['refit'], 2, 1, [], null, { w: 405, h: 720 });
  assert.match(html, /var BOX = \{"w":405,"h":720\};/);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
});

test('contact sheet: --reframe plays one piece along a box timeline written t:WxH,... and atBox refuses one it cannot play by name', () => {
  const keys = [{ t: 0, w: 1280, h: 720 }, { t: 1, w: 405, h: 720 }];
  assert.deepEqual(parseArgs(['refit', '--frames', '3', '--reframe', '0:1280x720,1:405x720']).box, keys);
  assert.deepEqual({ ...parseArgs(['refit', '--reframe', '0:1280x720,1:405x720']), box: null }, parseArgs(['refit']), 'it changes nothing else');
  for (const [args, why] of [
    [['--reframe', '0:1280x720,1:405x720'], /name one piece when using --reframe/],
    [['refit', '--reframe'], /--reframe needs a box timeline/],
    [['refit', '--reframe', '0:1280x720,405x720'], /--reframe: box 1, "405x720", must be t:WIDTHxHEIGHT/],
    [['refit', '--box', '405x720', '--reframe', '0:1280x720,1:405x720'], /--box or --reframe only once/],
  ]) assert.throws(() => parseArgs(args), why, args.join(' '));
  const out = path.join(__dirname, '..', 'out');
  assert.equal(sheetStem(['refit'], [], null, keys, { frames: 3 }), path.join(out, 'refit-frames-reframe'));
  const strip = sheetPlans(['refit'], 3, [], null, keys, { frames: 3 })[0];
  assert.equal(strip.length, 3);
  // The rules are atBox's, so a timeline refit cannot play is refused by name before a page is written.
  assert.throws(() => sheetPlans(['refit'], 3, [], null, [{ t: 0.5, w: 1280, h: 720 }, { t: 0.5, w: 405, h: 720 }]),
    /refit cannot play that box timeline: reframe\[1\]\.t must come after reframe\[0\]\.t/);
  assert.throws(() => sheetPlans(['refit'], 3, [], null, [{ t: 0, w: 1280, h: 720 }, { t: 1, w: 100, h: 720 }]),
    /refit cannot play that box timeline: box 1, 100 x 720/);
  assert.throws(() => sheetPlans(['drift'], 3, [], null, keys), /drift cannot play that box timeline: drift declares no boxes/);
  const html = page(['refit'], 3, 1, [], null, keys, { frames: 3 });
  assert.match(html, /var BOX = \[\{"t":0,"w":1280,"h":720\},\{"t":1,"w":405,"h":720\}\];/);
});

test('contact sheet: every mode refuses --style and --style=<name> with the style\'s guide and module paths', async (t) => {
  const modes = [['sheet', ['drift', '9']], ['strip', ['drift', '--frames', '3']], ['--compare', ['--compare', 'a.png', 'b.png']], ['--plan', ['x.cjs', '--plan']]];
  for (const [mode, base] of modes) {
    for (const [form, extra] of [['--style <name>', ['--style', 'nosuch']], ['--style=<name>', ['--style=nosuch']]]) {
      await t.test(`${mode} ${form}`, () => {
        assert.throws(() => parseArgs([...base, ...extra]), (e) => e.message === `seeds: ${styleCause('nosuch')}\n${USAGE}`
          && /--style draws nothing/.test(e.message) && /no style named "nosuch"/.test(e.message) && !/takes only|takes one piece|unknown option/.test(e.message));
      });
    }
  }
});

test('contact sheet: every mode refuses a missing or flag-like --style name as a missing name', async (t) => {
  const modes = [['sheet', ['drift']], ['--compare', ['--compare', 'a.png', 'b.png']], ['--plan', ['x.cjs', '--plan']]];
  for (const [mode, base] of modes) {
    for (const [form, extra] of [['--style', ['--style']], ['--style --json', ['--style', '--json']], ['--style=', ['--style=']]]) {
      await t.test(`${mode} ${form}`, () => {
        assert.throws(() => parseArgs([...base, ...extra]), (e) => /--style needs a style name; artifex styles lists them/.test(e.message) && !/no style named/.test(e.message));
      });
    }
  }
});

test('contact sheet: --frames spreads a time strip from the first frame to the last at the piece seed, 640 px wide', () => {
  const args = parseArgs(['readout', '--frames', '9', '--png']);
  assert.deepEqual(args.strip, { frames: 9, at: null, scale: null, loupe: null, shots: false, sound: false });
  assert.deepEqual([args.names, args.count, args.png], [['readout'], 9, true]);
  const p = validate(EXAMPLES.readout);
  const strip = planStrip(p, args.strip);
  assert.deepEqual(strip.cells.map((cell) => cell.frame), [0, 21, 42, 63, 84, 104, 125, 146, 167]);
  assert.ok(strip.cells.every((cell) => cell.seed === p.seed && cell.t === cell.frame / 167 && cell.seconds === cell.frame / 24));
  assert.deepEqual([strip.frames, strip.hz, strip.width, strip.height, strip.columns, strip.loupe], [168, 24, 640, 427, 3, null]);
  assert.equal(planStrip(p, { frames: 3, scale: 0.25 }).width, 240, '--scale replaces the 640 px default');
  assert.equal(planStrip(p, { frames: 9, scale: 2 }).columns, 1, 'a wide cell takes a row of its own');
  assert.equal(sheetWidth(9, [], strip), 48 + 3 * 642 + 2 * 14, 'the image holds every column at one pixel per canvas pixel');
  assert.equal(sheetStem(['readout'], [], null, null, args.strip), path.join(__dirname, '..', 'out', 'readout-frames'));
  assert.deepEqual(sheetPlans(['readout'], 9, [], null, null, args.strip), [strip.cells]);
  assert.throws(() => planStrip(p, { frames: 169 }), /--frames 169 asks for more than readout's 168 frames/);
  assert.throws(() => planStrip(validate(EXAMPLES.specimen), { frames: 3 }), /specimen is a still/);
});

test('contact sheet: --session draws a saved session as a time strip at its own seed, named after the file, and refuses what a session fixes', () => {
  const { readSession } = require('../tools/contact-sheet.js');
  const play = require('../core/play.js');
  const s = play.session(EXAMPLES.noughts, 9);
  for (let k = 1; k <= 90; k++) s.advance(k === 5 ? [{ kind: 'down', x: 130, y: 120 }] : []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-session-'));
  try {
    fs.writeFileSync(path.join(dir, 'game.session.json'), JSON.stringify(s.save()));
    const args = parseArgs(['noughts', '--frames', '6', '--session', 'game.session.json']);
    assert.deepEqual(args.strip.session, { path: 'game.session.json' });
    const session = readSession(args.strip, 'noughts', null, dir);
    assert.equal(session.name, 'game.session.json');
    assert.deepEqual(Object.keys(session), ['path', 'file', 'name'], 'the film stays out of the strip\'s JSON');
    const strip = { ...args.strip, session };
    const [cells] = sheetPlans(['noughts'], 6, [], null, null, strip);
    // 90 ticks make 91 frames, tick 0 to tick 90.
  assert.deepEqual(cells.map((cell) => cell.frame), [0, 18, 36, 54, 72, 90]);
    assert.ok(cells.every((cell) => cell.seed === 9), 'the session\'s seed');
    assert.equal(path.basename(sheetStem(['noughts'], [], null, null, strip)), 'noughts-frames-game');
    const html = page(['noughts'], 6, 1, [], null, null, strip);
    assert.match(html, /var SESSION = \{"file":\{"artifex"/);
    assert.match(html, /req\('core\/play\.js'\)\.film\(EX\[NAMES\[0\]\], SESSION\.file, SESSION\.name\)/);
    // What a session fixes is refused beside it, and a strip of a piece with play needs one.
    assert.throws(() => parseArgs(['noughts', '--session', 'game.session.json']), /--session draws a saved session as a time strip; add --frames/);
    assert.throws(() => parseArgs(['noughts', '--frames', '6', '--session', 'g.json', '--seed', '3']), /give --seed or --session, not both/);
    assert.throws(() => parseArgs(['noughts', '--frames', '6', '--session', 'g.json', '--box', '720x480']), /a session plays at the box it was played at; drop --box/);
    assert.throws(() => parseArgs(['noughts', '--frames', '6', '--session']), /--session needs the session file/);
    assert.throws(() => planStrip(validate(EXAMPLES.noughts), { frames: 6 }), /^Error: seeds: noughts is interactive, so its frames come from a session somebody played; save one in the page and add --session <file>/);
    assert.throws(() => readSession({ session: { path: 'none.json' } }, 'noughts', null, dir), /--session: no session file at .*none\.json/);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{');
    assert.throws(() => readSession({ session: { path: 'bad.json' } }, 'noughts', null, dir), /--session: .*bad\.json is not JSON/);
    assert.throws(() => readSession({ session: { path: 'game.session.json' } }, 'readout', null, dir), /--session: play: readout declares no play/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('contact sheet: an --at strip survives a later --loupe strip of the same piece', async () => {
  const { writePieces } = require('../tools/check-browser.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-1239-'));
  try {
    const external = { stem: 'mine', directory: dir };
    const stem = (argv) => { const a = parseArgs(argv); return sheetStem(a.names, a.paramNames, external, a.box, a.strip, a.seeds, a.views); };
    const plain = stem(['readout', '--at', '1,2']) + '.png', loupe = stem(['readout', '--at', '1,2', '--loupe']) + '.png';
    assert.notEqual(plain, loupe, 'the names differ');
    assert.match(path.basename(loupe), /^mine-at-loupe\.png$/);
    await writePieces(plain, [{ file: plain, png: Buffer.from('at strip') }]);
    await writePieces(loupe, [{ file: loupe, png: Buffer.from('loupe strip') }]);
    assert.equal(fs.readFileSync(plain, 'utf8'), 'at strip', 'the earlier --at strip is still there');
    assert.equal(fs.readFileSync(loupe, 'utf8'), 'loupe strip');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('contact sheet: --at shows the frame each second falls in and refuses a second outside the film', () => {
  const p = validate(EXAMPLES.readout);
  assert.deepEqual(parseArgs(['readout', '--at', '0,0.5,6.99']).strip.at, [0, 0.5, 6.99]);
  assert.deepEqual(planStrip(p, { at: [0, 0.5, 1.99, 6.99] }).cells.map((cell) => cell.frame), [0, 12, 47, 167]);
  assert.deepEqual(planStrip({ ...validate(EXAMPLES.readout), time: { ...p.time, hz: 100 } }, { at: [0.29] }).cells.map((cell) => cell.frame), [29],
    'a second a hair under a whole frame in floating point stays in that frame');
  for (const at of [[7], [-0.01]]) assert.throws(() => planStrip(p, { at }), /is outside readout's 7 s/, String(at));
});

test('contact sheet: --at seconds a frame apart that fall in one frame are named in a warning, with the frame centres to ask for', () => {
  const drift = validate(EXAMPLES.drift);
  const same = planStrip(drift, { at: [5.9, 5.933, 6] });
  assert.deepEqual(same.cells.map((cell) => cell.frame), [177, 177, 180]);
  assert.deepEqual(same.repeats, [{ frame: 177, at: [5.9, 5.933] }]);
  assert.equal(planStrip(drift, { at: [5.917, 5.95] }).repeats, undefined, 'frame centres land on consecutive frames');
  assert.deepEqual(planStrip(drift, { at: [5.917, 5.95] }).cells.map((cell) => cell.frame), [177, 178]);
  assert.equal(planStrip(drift, { at: [2, 2] }).repeats, undefined, 'a second named twice is asked for twice');
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), 'drift', '--at', '5.9,5.933'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /warning: --at 5\.9 and 5\.933 fall in frame 177, from 5\.9 to 5\.933 s at 30 fps, so their cells are the same picture; for consecutive frames give each frame's centre, \(frame \+ 0\.5\) \/ 30 s, such as 5\.917,5\.95/);
  const last = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), 'drift', '--at', '7.97,7.99'], { encoding: 'utf8' });
  assert.equal(last.status, 0, last.stderr);
  assert.match(last.stderr, /fall in frame 239, .* such as 7\.95,7\.983$/m, 'the film\'s last frame is paired with the frame before it');
  assert.deepEqual(planStrip(drift, { at: [7.95, 7.983] }).cells.map((cell) => cell.frame), [238, 239], 'the suggested centres are inside the film');
  const dir = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'artifex-one-frame-'));
  try {
    const piece = path.join(dir, 'one-frame.cjs');
    require('node:fs').writeFileSync(piece, "module.exports = { name: 'one-frame', size: { w: 64, h: 36 }, seed: 1, time: { hz: 30, duration: 1 / 30 },"
      + " draw(g) { g.fillStyle = '#888'; g.fillRect(0, 0, 64, 36); } };\n");
    const one = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), piece, '--at', '0,0.01'], { encoding: 'utf8' });
    assert.equal(one.status, 0, one.stderr);
    assert.match(one.stderr, /warning: --at 0 and 0\.01 fall in frame 0, .* so their cells are the same picture$/m, 'a film of one frame has no consecutive frames to suggest');
    // At 1000 fps three decimals would round the centres onto frame edges; the suggestion keeps enough to stay in the film.
    const khz = path.join(dir, 'khz.cjs');
    require('node:fs').writeFileSync(khz, "module.exports = { name: 'khz', size: { w: 64, h: 36 }, seed: 1, time: { hz: 1000, duration: 0.004 },"
      + " draw(g) { g.fillStyle = '#888'; g.fillRect(0, 0, 64, 36); } };\n");
    const fast = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), khz, '--at', '0.0031,0.0032'], { encoding: 'utf8' });
    assert.equal(fast.status, 0, fast.stderr);
    const suggested = /such as ([\d.]+,[\d.]+)$/m.exec(fast.stderr);
    assert.equal(suggested && suggested[1], '0.0025,0.0035');
    const again = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), khz, '--at', suggested[1]], { encoding: 'utf8' });
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stderr, /warning/, 'the suggested centres fall in two frames inside the film');
  } finally {
    require('node:fs').rmSync(dir, { recursive: true, force: true });
  }
});

test('contact sheet: an --at strip and a --frames strip of one piece keep separate names, whatever the strip adds', () => {
  const stem = (strip, box = null) => path.basename(sheetStem(['refit'], [], null, box, strip));
  assert.equal(stem({ frames: 9, at: null }), 'refit-frames');
  assert.equal(stem({ frames: null, at: [0, 1] }), 'refit-at');
  assert.equal(stem({ frames: null, at: [0], sound: true }), 'refit-at-sound');
  assert.equal(stem({ frames: null, at: [0, 1] }, { w: 405, h: 720 }), 'refit-at-405x720');
  assert.equal(stem({ frames: null, at: null, shots: true }), 'refit-shots');
});

test('contact sheet: an --at strip written after a --frames strip of the same piece leaves the --frames strip in place', () => {
  const fs = require('node:fs');
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), ...args], { encoding: 'utf8' });
  const paths = (result) => [...result.stdout.matchAll(/^(.+\.html)  \d/gm)].map((m) => path.resolve(__dirname, '..', m[1]));
  const frames = run('readout', '--frames', '3');
  assert.equal(frames.status, 0, frames.stderr);
  const [framesFile] = paths(frames);
  const before = fs.readFileSync(framesFile, 'utf8');
  const at = run('readout', '--at', '0,1');
  assert.equal(at.status, 0, at.stderr);
  const [atFile] = paths(at);
  assert.notEqual(atFile, framesFile, 'the two strips are written to different files');
  assert.ok(fs.existsSync(framesFile) && fs.existsSync(atFile), 'both strips exist afterwards');
  same(fs.readFileSync(framesFile, 'utf8'), before, 'the --frames strip is unchanged');
});

test('contact sheet: a still takes --at 0, and with it --scale and --loupe, as a strip of its one frame', () => {
  const p = validate(EXAMPLES.specimen);
  const args = parseArgs(['specimen', '--at', '0', '--scale', '1', '--loupe', '--png']);
  const strip = planStrip(p, args.strip);
  assert.deepEqual(strip.cells.map((cell) => [cell.frame, cell.t, cell.seconds]), [[0, 0, 0]]);
  assert.deepEqual([strip.frames, strip.hz, strip.width, strip.columns], [1, null, p.size.w, 1]);
  assert.equal(strip.loupe.w, Math.min(p.size.w, strip.loupe.W), 'the loupe crops the still at its 100% scale');
  for (const bad of [{ at: [0.5] }, { at: [0, 1] }, { frames: 2 }, { shots: true }]) {
    assert.throws(() => planStrip(p, bad), /specimen is a still; a time strip needs a timeline, and --at 0 shows the still itself/, JSON.stringify(bad));
  }
  const html = page(['specimen'], 1, 1, [], null, null, args.strip);
  assert.match(html, /STRIP\.hz \? STRIP\.frames/, 'the note names a still instead of its frames per second');
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
});

test('contact sheet: the line seeds prints for a still says a still, not "1 of 1 frames"', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), ...args], { encoding: 'utf8' });
  const still = run('specimen', '--at', '0', '--loupe');
  assert.equal(still.status, 0, still.stderr);
  assert.match(still.stdout, /^1 piece\(s\) x a still at seed \d+, \d+ px wide, with a 100% crop\./m);
  const film = run('readout', '--at', '0');
  assert.match(film.stdout, /^1 piece\(s\) x 1 of 168 frames at seed /m, 'a timeline piece keeps its frames');
});

test('contact sheet: a still strip is titled a still, and a timeline piece with one frame keeps its frames', () => {
  assert.match(page(['specimen'], 1, 1, [], null, null, stillArgs().strip), /<title>Artifex — a still<\/title>/);
  assert.match(page(['readout'], 1, 1, [], null, null, { at: [0] }), /<title>Artifex — 1 frames<\/title>/);
});

test('contact sheet: a still strip captions and reports the still, with no frame or hold sentence', () => {
  const { elements } = runStrip(stillArgs().strip, {}, 'specimen');
  const text = elements.map((el) => el.textContent).filter(Boolean);
  assert.ok(text.includes('the still'), 'the caption');
  const report = text.find((t) => /^The still is (not )?nearly empty\. Detail is/.test(t));
  assert.ok(report && !/frame|hold/.test(report), 'the report');
});

test('contact sheet: --timeout-ms sets the --png browser limit and refuses a missing or wrong value by name', () => {
  assert.equal(parseArgs(['readout', '--frames', '3', '--loupe', '--png', '--timeout-ms', '240000']).timeoutMs, 240000);
  assert.equal(parseArgs(['drift', '--png', '--timeout-ms', '100']).timeoutMs, 100, 'a seed sheet takes it too');
  assert.equal('timeoutMs' in parseArgs(['drift', '--png']), false, 'without it the browser keeps its default');
  for (const bad of [['--png', '--timeout-ms'], ['--png', '--timeout-ms', '--frames', '3']]) {
    assert.throws(() => parseArgs(['readout', ...bad]), /^Error: seeds: --timeout-ms needs a number of milliseconds\nusage: artifex seeds /, bad.join(' '));
  }
  for (const ms of ['99', '3600001', '1.5', 'soon']) {
    assert.throws(() => parseArgs(['readout', '--png', '--timeout-ms', ms]), new RegExp(`^Error: seeds: --timeout-ms takes an integer from 100 to 3600000 milliseconds \\(default 60000\\), got ${ms.replace('.', '\\.')}\\nusage: artifex seeds `), ms);
  }
  assert.throws(() => parseArgs(['readout', '--timeout-ms', '1000']), /--timeout-ms limits the browser that --png or --json starts; add one/);
  assert.throws(() => parseArgs(['readout', '--png', '--timeout-ms', '1000', '--timeout-ms', '2000']), /use --timeout-ms only once/);
});

test('contact sheet: --json asks for the sheet\'s data, alone or with --png, on a seed sheet or a strip', () => {
  assert.equal(parseArgs(['drift', '4', '0.5', '--json']).json, true);
  assert.equal(parseArgs(['--json', 'readout', '--frames', '5', '--png']).json, true, 'the option goes anywhere, and goes with --png');
  assert.equal(parseArgs(['drift', '--png']).json, false, 'without it nothing is printed');
  assert.deepEqual({ ...parseArgs(['drift', '--json', '--param', 'reach']), json: undefined },
    { ...parseArgs(['drift', '--param', 'reach']), json: undefined }, 'it changes nothing else');
  assert.equal(parseArgs(['drift', '--json', '--timeout-ms', '5000']).timeoutMs, 5000, 'it starts the browser --timeout-ms limits');
});

test('contact sheet: --json waits for window.__sheet, sound and all, and reads it as plain data with its failures counted', () => {
  const { sheetReady, sheetData } = require('../tools/check-browser.js');
  const saved = { window: globalThis.window };
  try {
    // A --sound strip holds window.__sheet back until its soundtrack has drawn.
    globalThis.window = {};
    assert.equal(sheetReady(2), false, 'no sheet yet');
    const cells = [{ markCount: 4, detail: 12.5, drawMs: 1.2, frame: 0 }, { error: 'draw: boom' }];
    globalThis.window.__sheet = { names: ['readout'], cells: cells.slice(0, 1), strip: { frames: 2 }, flags: { empty: [], holds: [] }, failures: () => 1 };
    assert.equal(sheetReady(2), false, 'a cell still drawing');
    globalThis.window.__sheet.cells = cells;
    globalThis.window.__sheet.sound = { error: null, seconds: 7 };
    assert.equal(sheetReady(2), true);
    globalThis.window.document = { images: [{ complete: false }] };
    assert.equal(sheetReady(2), false, 'a --reference photo still loading');
    globalThis.window.document.images[0].complete = true;
    assert.equal(sheetReady(2), true);
    delete globalThis.window.document;
    const data = sheetData();
    assert.deepEqual(JSON.parse(JSON.stringify(data)), {
      names: ['readout'], cells, strip: { frames: 2 }, flags: { empty: [], holds: [] }, sound: { error: null, seconds: 7 }, failures: 1,
    }, 'every field survives JSON, and failures is a count');
  } finally {
    if (saved.window === undefined) delete globalThis.window; else globalThis.window = saved.window;
  }
});

test('contact sheet: --json alone reads window.__sheet and never takes a screenshot', async () => {
  const { captureSheet } = require('../tools/check-browser.js');
  const sheet = { names: ['drift'], cells: [{ markCount: 4 }], failures: 0 };
  // A stand-in page: every expression runs in it as Edge would run it, so the
  // test holds whatever wording the helpers use, and a capture reaches the
  // screenshot, which throws instead of writing a file.
  const heading = { textContent: 'drift', getBoundingClientRect: () => ({ top: 0 }) };
  const page = vm.createContext({
    window: { __sheet: { ...sheet, failures: () => 0 }, scrollY: 0 },
    document: { querySelectorAll: () => [heading] },
  });
  const methods = [];
  const client = {
    async send(method, params) {
      methods.push(method);
      if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width: 1280, height: 600 } };
      if (method === 'Page.captureScreenshot') throw new Error('stand-in: screenshot taken');
      if (method !== 'Runtime.evaluate') return {};
      return { result: { value: await vm.runInContext(params.expression, page) } };
    },
  };
  const edge = (html, options, work) => work(client, { errors: [], phase: null });
  const result = await captureSheet('<html></html>', 'unused', { cells: 1, images: false }, edge).catch((error) => error);
  assert.equal(methods.filter((m) => m === 'Page.captureScreenshot').length, 0, 'no screenshot under images:false');
  assert.deepEqual(result, { shots: [], cells: 1, failures: 0, sheet });
  assert.ok(methods.includes('Runtime.evaluate'), 'the stand-in client was used');
});

test('contact sheet: --png writes no image of a sheet that carries a refusal', async () => {
  const { captureSheet } = require('../tools/check-browser.js');
  const sheet = { names: ['twice'], cells: [{ error: 'refused' }], failures: 1, refusal: 'refused' };
  const page = vm.createContext({ window: { __sheet: { ...sheet, failures: () => 1 }, scrollY: 0 }, document: { querySelectorAll: () => [] } });
  const methods = [];
  const client = {
    async send(method, params) {
      methods.push(method);
      if (method === 'Page.getLayoutMetrics') return { cssContentSize: { width: 1280, height: 600 } };
      if (method === 'Page.captureScreenshot') throw new Error('stand-in: screenshot taken');
      if (method !== 'Runtime.evaluate') return {};
      return { result: { value: await vm.runInContext(params.expression, page) } };
    },
  };
  const edge = (html, options, work) => work(client, { errors: [], phase: null });
  const result = await captureSheet('<html></html>', 'unused', { cells: 1, images: true }, edge).catch((error) => error);
  assert.deepEqual(methods.filter((m) => m.startsWith('Page.')), [], 'no measuring or screenshot of a refused sheet');
  assert.deepEqual(result, { shots: [], cells: 1, failures: 1, sheet });
});

test('contact sheet: --shots shows each shot of state.cues.shots at its first, middle and last frame, one row a shot', () => {
  const args = parseArgs(['cues', '--shots', '--png']);
  assert.deepEqual(args.strip, { frames: null, at: null, scale: null, loupe: null, shots: true, sound: false });
  const p = validate(EXAMPLES.cues);
  const film = solve(p, p.seed).state.cues.shots;
  const strip = planStrip(p, args.strip);
  assert.deepEqual(strip.cells.map((cell) => [cell.shot, cell.mark, cell.frame]), film.flatMap((s) => [
    [s.name, 'first', s.start], [s.name, 'middle', Math.floor((s.start + s.end - 1) / 2)], [s.name, 'last', s.end - 1]]));
  assert.deepEqual(strip.cells.slice(0, 3).map((cell) => cell.frame), [0, 23, 47], 'cues opens on a 2 s shot of 48 frames at 24 Hz');
  assert.equal(strip.columns, 3, 'each shot takes one row');
  assert.equal(planStrip(p, { shots: true, scale: 0.1 }).columns, 3, 'a narrow cell still keeps one shot to a row');
  assert.equal(sheetStem(['cues'], [], null, null, args.strip), path.join(__dirname, '..', 'out', 'cues-shots'));
  assert.deepEqual(planStrip(validate(EXAMPLES.readout), { shots: true }).cells.map((cell) => cell.frame), [0, 71, 143, 144, 155, 167]);
  assert.throws(() => planStrip(validate(EXAMPLES.drift), { shots: true }),
    /--shots reads drift's shot list from state\.cues\.shots, the list shots\(\) returns, and drift keeps none there/);
  for (const bad of [['cues', '--shots', '--frames', '3'], ['cues', '--shots', '--at', '1'], ['--shots'], ['cues', '3', '--shots']]) {
    assert.throws(() => parseArgs(bad), /seeds/, bad.join(' '));
  }
  const html = page(['cues'], 0, 1, [], null, null, args.strip);
  assert.match(html, /cell\.shot \+ ', ' \+ cell\.mark/);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
});

test('contact sheet: --loupe crops a cell of the film at 100% of its default export scale', () => {
  const p = validate(EXAMPLES.readout);
  assert.equal(parseArgs(['readout', '--frames', '3', '--loupe']).strip.loupe, true);
  assert.deepEqual(parseArgs(['readout', '--frames', '3', '--loupe', '100,50.5']).strip.loupe, { x: 100, y: 50.5 });
  assert.deepEqual(planStrip(p, { frames: 3, loupe: true }).loupe, { x: 480, y: 320, scale: 2, W: 1920, H: 1280, w: 640, h: 427, sx: 640, sy: 427 });
  assert.deepEqual(planStrip(p, { frames: 3, loupe: { x: 960, y: 640 } }).loupe, { x: 960, y: 640, scale: 2, W: 1920, H: 1280, w: 640, h: 427, sx: 1280, sy: 853 },
    'a crop at the edge stays inside the frame');
  assert.throws(() => planStrip(p, { frames: 3, loupe: { x: 961, y: 0 } }), /--loupe 961,0 is outside readout's 960 x 640 box/);
  const html = page(['readout'], 3, 1, [], null, null, { frames: 3, loupe: true });
  assert.match(html, /var STRIP = \{"frames":168,"hz":24,"scale":0\.6666666666666666,"width":640,"height":427,"columns":3,"loupe":\{/);
  assert.match(html, /result\.drawMs = /);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
});

test('contact sheet: a time strip takes one piece and --frames or --at, and --scale and --loupe need one', () => {
  for (const args of [
    ['readout', '--frames', '1'], ['readout', '--frames', '2.5'], ['readout', '--frames', '3', '--frames', '4'],
    ['readout', '--frames', '9', '--at', '1'], ['--frames', '9'], ['readout', '9', '--frames', '3'],
    ['readout', '--frames', '3', '--param', 'lead'], ['readout', '--at', '1,,2'], ['readout', '--at'],
    ['readout', '--scale', '2'], ['readout', '--loupe'], ['readout', '--frames', '3', '--scale', '0'],
  ]) assert.throws(() => parseArgs(args), /seeds/, args.join(' '));
  assert.equal(parseArgs(['drift', '9']).strip, undefined, 'a seed sheet is unchanged');
});

test('contact sheet: a strip frame\'s detail is measured in blocks 1/80 of the cell wide, so fine hatching with no subject reads as flat', () => {
  assert.equal(frameDetail(greyImage(640, 320, () => 128)).detail, 0, 'a flat ground has no detail');
  // Lines two pixels apart change at every pixel, and every 8-pixel block holds the same share of them.
  const hatch = greyImage(640, 320, (x, y) => ((x + y) % 2 ? 20 : 235));
  assert.equal(frameDetail(hatch).detail, 0, 'bare hatching averages to one tone');
  const halves = frameDetail(greyImage(640, 320, (x) => (x < 320 ? 0 : 255)));
  assert.equal(halves.grid.length, 80 * 40);
  // One step of 255 in each of 40 rows, among 79 * 40 horizontal and 80 * 39 vertical steps.
  const expected = (255 * 40) / (79 * 40 + 80 * 39);
  assert.ok(Math.abs(halves.detail - expected) < 1e-9, String(halves.detail));
  assert.deepEqual(frameDetail(greyImage(160, 80, () => 0, 0)).grid.slice(0, 2), [255, 255], 'a transparent frame is the sheet\'s white');
});

test('contact sheet: a strip frame\'s detail and block grid are the same at any --scale, so the flags hold', () => {
  // A disc on a ground, the same design at a 480, 640 and 1920 pixel cell.
  const disc = (width) => greyImage(width, width / 2, (x, y) => (Math.hypot(x / width - 0.3, y / width - 0.25) < 0.12 ? 30 : 200));
  const at = [480, 640, 1920].map((width) => frameDetail(disc(width)));
  for (const d of at) {
    assert.equal(d.grid.length, 80 * 40, 'one 80 by 40 grid at every size');
    assert.ok(Math.abs(d.detail - at[1].detail) < 0.05 * at[1].detail, `detail ${d.detail} against ${at[1].detail} at 640`);
  }
  assert.ok(Math.abs(frameDetail(greyImage(1920, 960, (x) => (x < 960 ? 0 : 255))).detail - (255 * 40) / (79 * 40 + 80 * 39)) < 1e-9,
    'two halves step once a row at 1920 as at 640');
  assert.equal(gridChange([0, 10, 20], [0, 10, 23]), 1);
});

test('contact sheet: a strip flags a frame nearly empty under the floor or far under the most detailed frame on each side', () => {
  const R = STRIP_RULES;
  const cells = (details) => details.map((detail, i) => ({ frame: i * 10, seconds: i, t: i / 10, detail, error: null }));
  const lumas = (n) => Array.from({ length: n }, (_, i) => frameDetail(greyImage(16, 8, () => i * 10)).luma);
  const empty = (details) => stripFlags(cells(details), lumas(details.length), R).empty.map((e) => [e.frame, e.why]);
  assert.deepEqual(empty([5, 6, 5, 7]), [], 'steady detail reports nothing');
  assert.deepEqual(empty([5, 6, 0.5, 0.5, 7]), [[20, 'dip'], [30, 'dip']], 'a blank shown twice is still under both sides');
  assert.deepEqual(empty([5, 6, R.dip * 6, 7]), [], 'the share itself is not under it');
  assert.deepEqual(empty([0.05, 0.3, 1, 4, 5]), [], 'a film that opens from nothing and builds has no richer frame before it');
  assert.deepEqual(empty([5, 4, 0.3]), [], 'nor does one that fades out at its end');
  assert.deepEqual(empty([R.floor / 2, 5]), [[0, 'floor']], 'a flat frame is under the floor anywhere');
  const failed = cells([5, 0.5, 5]);
  failed[0].error = 'draw failed';
  assert.deepEqual(stripFlags(failed, lumas(3), R).empty, [], 'a failed cell is no side');
  assert.deepEqual(Object.keys(stripFlags(cells([5, 0.5, 5]), lumas(3), R).empty[0]), ['cell', 'frame', 'seconds', 't', 'detail', 'why'],
    'each names its cell, frame and playhead');
});

test('contact sheet: a strip reports frames held against the first of them for holdSeconds or more', () => {
  const R = STRIP_RULES;
  const run = (values, step = 1) => [values.map((_, i) => ({ frame: i, seconds: i * step, t: i, detail: 5, error: null })),
    values.map((v) => frameDetail(greyImage(160, 80, () => v)).luma)];
  const holds = (values, step) => stripFlags(...run(values, step), R).holds.map((h) => [h.from.frame, h.to.frame, h.seconds]);
  const still = [0, 50, 50, 50, 50, 50, 50, 50, 90];
  assert.deepEqual(holds(still), [[1, 7, 6]]);
  assert.deepEqual(holds(still.slice(0, 7)), [], 'five seconds held is not six');
  assert.deepEqual(holds([0, 1, 2, 3, 4, 5, 6, 7]), [], 'small steps that add up are not a hold');
  assert.deepEqual(holds([50, 50, 50, 50], 3), [[0, 3, 9]], 'judged by seconds, not by frames shown');
  const [cells, lumas] = run(still);
  stripFlags(cells, lumas, R);
  const hold = cells.map((cell) => cell.hold);
  assert.equal(hold[0], null, 'the first cell is not judged');
  assert.ok(hold[1] >= R.still && hold[8] >= R.still, `the cells that end a run hold ${hold[1]} and ${hold[8]}`);
  assert.deepEqual(hold.slice(2, 8), [0, 0, 0, 0, 0, 0], 'each held cell reports its change from the first of its run');
  cells[4].error = 'draw failed';
  assert.deepEqual(stripFlags(cells, lumas, R).holds, [], 'a failed cell breaks the run');
  assert.deepEqual([cells[4].hold, cells[5].hold], [null, null], 'a failed cell and the cell after it are not judged');
  const [shot, shotLumas] = run([50, 50, 50, 50], 6);
  ['a', 'a', 'b', 'b'].forEach((name, i) => { shot[i].shot = name; });
  assert.deepEqual(stripFlags(shot, shotLumas, R).holds.map((h) => [h.from.frame, h.to.frame, h.seconds]), [[0, 1, 6], [2, 3, 6]], 'a hold never spans a cut');
  assert.deepEqual(shot.map((cell) => cell.hold), [null, 0, null, 0], 'a cell that opens a shot is not judged');
});

test('contact sheet: a hold that breathes in one small region is not held, and a frozen one is, under grain, weave and flicker too', () => {
  const R = STRIP_RULES;
  const cells = Array.from({ length: 9 }, (_, i) => ({ frame: i * 12, seconds: i, t: i / 8, detail: 5, error: null }));
  const holds = (frames) => stripFlags(cells, frames.map((f) => f.luma), R).holds.map((h) => [h.from.frame, h.to.frame, h.seconds]);
  // The largest mean block change over regions of 8 by 8 blocks, with no shift allowed.
  const regionChange = (a, b) => {
    let most = 0;
    for (let ry = 0; ry < 40; ry += 8) {
      for (let rx = 0; rx < 80; rx += 8) {
        let total = 0;
        for (let y = ry; y < ry + 8; y++) for (let x = rx; x < rx + 8; x++) total += Math.abs(a.grid[y * 80 + x] - b.grid[y * 80 + x]);
        most = Math.max(most, total / 64);
      }
    }
    return most;
  };
  // A figure in a held pose: a disc on a still ground whose radius swells and
  // settles by two pixels a frame, so only the blocks on its edge change.
  const radii = [30, 32, 34, 32, 30, 32, 34, 32, 30];
  const breathing = radii.map((r) => frameDetail(greyImage(640, 320, (x, y) => (Math.hypot(x - 320, y - 160) < r ? 40 : 200))));
  assert.ok(gridChange(breathing[0].grid, breathing[2].grid) < R.still, 'over the whole frame the breath averages under the hold\'s threshold');
  assert.deepEqual(holds(breathing), [], 'a breathing hold is not held');
  assert.deepEqual(holds(radii.map(() => breathing[0])), [[0, 96, 8]], 'a frozen hold is');
  // Grain: every pixel moves by up to 10 a frame, seeded, so single blocks
  // differ by more than the threshold.
  let seed = 7;
  const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648) * 20 - 10; };
  const grainy = radii.map(() => frameDetail(greyImage(640, 320, (x, y) => (Math.hypot(x - 320, y - 160) < 30 ? 40 : 200) + noise())));
  assert.ok(grainy.slice(1).some((f) => f.grid.some((v, j) => Math.abs(v - grainy[0].grid[j]) >= R.still)), 'some block passes the threshold');
  assert.deepEqual(holds(grainy), [[0, 96, 8]], 'a frozen hold under grain is held');
  // Flicker: the whole frame darkened by up to the deepest flicker, 2.5%,
  // which moves a paper ground by about 6.
  const dips = [0, 0.025, 0.01, 0.02, 0, 0.025, 0.015, 0.005, 0.02];
  const lit = (r, dip) => frameDetail(greyImage(640, 320, (x, y) => (Math.hypot(x - 320, y - 160) < r ? 40 : 233) * (1 - dip)));
  const flickered = dips.map((dip) => lit(30, dip));
  assert.ok(Math.max(...flickered.map((f) => regionChange(flickered[0], f))) >= 2 * R.still, 'a flickered frame changes some region by twice the threshold');
  assert.deepEqual(holds(flickered), [[0, 96, 8]], 'a frozen hold under flicker is held');
  assert.deepEqual(holds(dips.map((dip, i) => lit(radii[i], dip))), [], 'a breathing hold under flicker is not held');
  // Weave: a black disc and a grid of lines on white, drawn with its edges
  // smoothed and moved as a whole by under a pixel each frame, which changes
  // every block holding an edge.
  const offsets = [[0, 0], [0.8, 0.4], [-0.8, -0.4], [0.5, -0.3], [-0.6, 0.4], [0.8, -0.4], [-0.3, 0.2], [0.7, 0.4], [-0.8, 0.1]];
  const ink = (x, y, r) => Math.hypot(x - 160, y - 160) < r
    || (x > 380 && x < 530 && y > 80 && y < 240 && ((x - 380) % 24 < 3 || (y - 80) % 24 < 3));
  const drawn = (dx, dy, r = 60) => frameDetail(greyImage(640, 320, (x, y) => {
    let n = 0;
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) n += ink(x + (i + 0.5) / 2 - dx, y + (j + 0.5) / 2 - dy, r);
    return 255 - (n * 255) / 4;
  }));
  const woven = offsets.map(([dx, dy]) => drawn(dx, dy));
  assert.ok(Math.max(...woven.map((f) => regionChange(woven[0], f))) >= 2 * R.still, 'a woven frame changes some region by twice the threshold');
  assert.deepEqual(holds(woven), [[0, 96, 8]], 'a frozen hold under weave is held');
  assert.deepEqual(holds(offsets.map(([dx, dy], i) => drawn(dx, dy, 60 + radii[i] - 30))), [], 'a breathing hold under weave is not held');
  // The same grid off whole pixels, by 0.37 in design units, in exact area
  // coverage as Edge fills a rectangle, at 640 and 960 pixels: its smoothed
  // edges no longer match the bilinear shift, unless both frames are blurred.
  const cover = (lo, hi, a, b) => Math.max(0, Math.min(hi, b) - Math.max(lo, a));
  const lines = (lo, hi, a, b) => { let c = 0; for (let v = lo; v < hi; v += 24) c += cover(v, v + 3, a, b); return c; };
  const offGrid = (width, dx, dy, r = 60) => {
    const k = width / 640, o = 0.37;
    return frameDetail(greyImage(width, width / 2, (x, y) => {
      const a = x / k - dx, b = (x + 1) / k - dx, c = y / k - dy, d = (y + 1) / k - dy;
      const vx = lines(380 + o, 530 + o, a, b) * k, bx = cover(380 + o, 530 + o, a, b) * k;
      const hy = lines(80 + o, 240 + o, c, d) * k, by = cover(80 + o, 240 + o, c, d) * k;
      let n = 0;
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) n += Math.hypot((x + (i + 0.5) / 2) / k - dx - 160, (y + (j + 0.5) / 2) / k - dy - 160) < r;
      return 255 - 255 * (vx * by + bx * hy - vx * hy + n / 4);
    }));
  };
  for (const width of [640, 960]) {
    assert.deepEqual(holds(offsets.map(([dx, dy]) => offGrid(width, dx, dy))), [[0, 96, 8]], `a frozen grid off whole pixels under weave is held at ${width} pixels`);
  }
  assert.deepEqual(holds(offsets.map(([dx, dy], i) => offGrid(640, dx, dy, 60 + radii[i] - 30))), [], 'a breathing hold beside the grid off whole pixels is not held');
});

test('contact sheet: a strip moves each frame it compares a bounded number of times, with the holds and flags it gave before', () => {
  // A disc and still lines on a grey ground, the disc off by under a pixel and
  // the frame dimmed by a flicker each frame, then moved and swollen in frame 7.
  const offsets = [[0, 0], [0.3, 0], [-0.3, 0.2], [0, -0.3], [0.2, 0.2], [0, 0], [-0.3, 0], [3, -1], [0, 1]];
  const dips = [0, 0.025, 0.01, 0.02, 0, 0.025, 0.015, 0.005, 0.02];
  const frames = offsets.map(([dx, dy], i) => frameDetail(greyImage(640, 320, (x, y) =>
    (Math.hypot(x - 160 - dx, y - 160 - dy) < 60 + (i > 6 ? 8 : 0) || (x % 24 < 3 && x > 380 && x < 530) ? 40 : 220) * (1 - dips[i]))));
  const cells = frames.map((f, i) => ({ frame: i, seconds: i, t: i / 8, detail: f.detail, error: null }));
  // Each bilinear sample of a moved frame floors its coordinates, so the
  // floors count the samples: about 42 a luma square per comparison when each
  // Lucas-Kanade step, gain fit and block sum sampled the frame again, and 6
  // when the first step sampled it unmoved and a step that left the shift
  // where it was sampled it again.
  const floor = Math.floor, F64 = Float64Array;
  let floors = 0, buffers = 0;
  Math.floor = (v) => { floors++; return floor(v); };
  // Each Float64Array made: 9 a frame for its blur and 2 a comparison when
  // every blur pass and comparison made its own.
  globalThis.Float64Array = class extends F64 { constructor(...args) { super(...args); buffers++; } };
  let flags;
  try { flags = stripFlags(cells, frames.map((f) => f.luma), STRIP_RULES); } finally { Math.floor = floor; globalThis.Float64Array = F64; }
  const { w, h } = frames[0].luma, perSquare = floors / (w * h) / (cells.length - 1);
  assert.ok(perSquare < 5.5, `${perSquare.toFixed(2)} floors a luma square per comparison`);
  assert.ok(buffers <= cells.length + 2, `${buffers} buffers for ${cells.length} frames`);
  assert.deepEqual(flags.holds.map((x) => [x.from.frame, x.to.frame, x.seconds]), [[0, 6, 6]]);
  assert.deepEqual(flags.empty, []);
  // Each cell's change from the first of its run, as the measure gave it before.
  const before = [null, 1.0643196781644495, 1.148111821509679, 0.4709375357787953, 0.9039745245818278, 0.09036551800744519, 1.2456093365059386, 32.00361159823028, 7.982402350756433];
  cells.forEach((cell, i) => assert.ok(before[i] === null ? cell.hold === null : Math.abs(cell.hold - before[i]) < 1e-9, `cell ${i} holds ${cell.hold}, not ${before[i]}`));
});

test('contact sheet: litArea follows a dim light moving across a dark ground and holds still under drift, flicker, weave and grain, where the whole-frame change cannot tell them apart', () => {
  let seed = 11;
  const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648) * 12 - 6; };
  const glow = (x, y, cx, cy) => 40 * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * 50 * 50));
  const moves = (lit) => lit.slice(1).map((a, i) => Math.hypot(a.x - lit[i].x, a.y - lit[i].y));
  const changes = (frames) => frames.slice(1).map((f, i) => gridChange(frames[i].grid, f.grid));
  // A soft glow on a dark grainy ground, its centre moving 60 pixels a frame.
  const centres = [200, 260, 320, 380, 440];
  const moving = centres.map((cx) => frameDetail(greyImage(640, 320, (x, y) => 20 + glow(x, y, cx, 160) + noise())));
  const movingLit = moving.map(litArea);
  movingLit.forEach((a, i) => assert.ok(Math.hypot(a.x - centres[i], a.y - 160) <= 8, `frame ${i} centre ${a.x.toFixed(1)}, ${a.y.toFixed(1)} is within a block of ${centres[i]}, 160`));
  for (const m of moves(movingLit)) assert.ok(Math.abs(m - 60) <= 8, `a moving light moves ${m.toFixed(2)}, about 60`);
  // The same glow held still while the ground brightens 3 a frame, a flicker
  // dims the frame by up to 2.5%, a weave offsets it by under a pixel and the
  // grain changes every frame.
  const dips = [0, 0.025, 0.01, 0.02, 0];
  const offsets = [[0, 0], [0.8, 0.4], [-0.8, -0.4], [0.5, -0.3], [-0.6, 0.4]];
  const drift = dips.map((dip, i) => frameDetail(greyImage(640, 320, (x, y) => (20 + 3 * i + glow(x, y, 320 + offsets[i][0], 160 + offsets[i][1]) + noise()) * (1 - dip))));
  const driftLit = drift.map(litArea);
  driftLit.forEach((a, i) => assert.ok(Math.hypot(a.x - driftLit[0].x, a.y - driftLit[0].y) <= 2, `drift frame ${i} centre stays within 2 pixels of the first`));
  const driftMove = Math.max(...moves(driftLit));
  assert.ok(driftMove < 2, `drift moves the centre ${driftMove.toFixed(2)}`);
  // The whole-frame change of the drift reaches the moving light's, while the centre's move separates them.
  assert.ok(Math.max(...changes(drift)) >= Math.min(...changes(moving)), 'the whole-frame change cannot tell drift from a moving light');
  assert.ok(Math.min(...moves(movingLit)) > 10 * driftMove, 'the lit area\'s move tells them apart');
  // A lamp switched off: the level falls by more than 5 times.
  const off = litArea(frameDetail(greyImage(640, 320, () => 20 + noise())));
  assert.ok(movingLit[0].level > 5 * off.level, `level ${movingLit[0].level.toFixed(2)} then ${off.level.toFixed(2)}`);
  assert.equal(litArea(frameDetail(greyImage(160, 80, () => 90))), null, 'a flat frame has no lit area');
  assert.equal(litArea(frameDetail(greyImage(160, 80, () => 0, 0))), null, 'a white frame has none');
});

test('contact sheet: litArea mixes a static lit area into one centre and level, so a lamp switching off beside a brighter static area keeps most of the level', () => {
  // 8-pixel blocks, 80 x 40 of them on a ground of 10. A static area of 16 x 10
  // blocks at 210 (rise 200) at the top left, centre (64, 40); a lamp of 16 x 10
  // blocks at 50 (rise 40) lower right, centre (544, 240). Each is 5% of the blocks.
  const inBlocks = (x, y, bx, by) => x >= bx * 8 && x < (bx + 16) * 8 && y >= by * 8 && y < (by + 10) * 8;
  const frame = (still, lamp) => litArea(frameDetail(greyImage(640, 320, (x, y) => (still && inBlocks(x, y, 0, 0) ? 210 : lamp && inBlocks(x, y, 60, 25) ? 50 : 10))));
  const on = frame(true, true), off = frame(true, false);
  // Level (160 * 200 + 160 * 40) / 3200 = 12 with the lamp on, 160 * 200 / 3200 = 10 off.
  near(on.level, 12, 'level with the lamp on', 1e-6);
  near(off.level, 10, 'level with the lamp off', 1e-6);
  assert.ok(off.level / on.level > 0.75, `the switch keeps ${(off.level / on.level).toFixed(3)} of the level, above the 3/4 check`);
  // The lamp alone switching off leaves a flat frame: no lit area, a level of 0.
  assert.ok(frame(false, true).level > 0);
  assert.equal(frame(false, false), null, 'the lamp alone is caught');
  // The centre with the lamp on sits 40 / 240 of the way from the static area to the lamp.
  const reach = Math.hypot(544 - 64, 240 - 40);
  near(Math.hypot(on.x - 64, on.y - 40), reach / 6, 'the centre is pulled toward the static area', 1e-6);
  near(Math.hypot(off.x - 64, off.y - 40), 0, 'with the lamp off, the centre is the static area', 1e-6);
});

test('contact sheet: a strip\'s light flag judges each run of one shot by its lowest and highest level and largest move, broken at a shot\'s first cell and a failed cell', () => {
  const R = STRIP_RULES;
  // Cells and lumas of 640 x 320 frames, each cell's light measured as the
  // strip page measures it, at scale 1.
  const strip = (frames, { first = [], failed = [] } = {}) => {
    const ds = frames.map((f) => frameDetail(f));
    const cells = ds.map((d, i) => ({ frame: i, seconds: i, t: i, detail: d.detail, error: failed.includes(i) ? 'draw failed' : null, mark: first.includes(i) ? 'first' : undefined }));
    cells.forEach((cell, i) => {
      const lit = litArea(ds[i]), last = cells[i - 1], before = last && !last.error && cell.mark !== 'first' && last.light;
      cell.light = lit && { x: lit.x, y: lit.y, level: lit.level, move: before ? Math.hypot(lit.x - before.x, lit.y - before.y) : null, step: before ? lit.level - before.level : null };
    });
    return [cells, ds.map((d) => d.luma)];
  };
  const judge = (frames, options) => stripFlags(...strip(frames, options), R, 640).lights;
  const on = greyImage(640, 320, (x, y) => (Math.hypot(x - 320, y - 160) < 40 ? 230 : 10));
  const off = greyImage(640, 320, () => 10);
  const back = judge([on, off, on]);
  assert.deepEqual(back.map((l) => [l.from.frame, l.to.frame, l.low, l.held]), [[0, 2, 0, false]], 'on, off, on: a null light counts as 0, though first and last match');
  assert.deepEqual(judge([on]), [], 'a run of one cell is not judged');
  assert.deepEqual(judge([on, on, on, on, on], { failed: [2] }).map((l) => [l.from.frame, l.to.frame, l.held]), [[0, 1, true], [3, 4, true]], 'a failed cell splits the runs');
  assert.deepEqual(judge([on, on, off, on], { first: [2] }).map((l) => [l.from.frame, l.to.frame, l.held]), [[0, 1, true], [2, 3, false]], 'a cell marked first opens a run');
  const [bare, flat] = strip([off, off, off]);
  bare.forEach((cell) => delete cell.light);
  assert.deepEqual(stripFlags(bare, flat, R, 640).lights.map((l) => [l.move, l.high, l.dim, l.held]), [[null, 0, null, true]], 'cells with no light key on a flat ground hold');
  // The thresholds themselves, on hand-set lights over a flat ground.
  const hand = (lights) => stripFlags(lights.map((light, i) => ({ frame: i, seconds: i, t: i, detail: 5, error: null, light })), flat, R, 640).lights[0].held;
  assert.equal(hand([{ x: 0, y: 0, level: 4 }, { x: R.lightMove * 640, y: 0, level: 4 }, { x: 0, y: 0, level: 4 }]), false, 'a move of the share itself counts');
  assert.equal(hand([{ x: 0, y: 0, level: 4 }, { x: R.lightMove * 640 - 0.01, y: 0, level: 4 }, { x: 0, y: 0, level: 4 }]), true);
  assert.equal(hand([{ x: 0, y: 0, level: 4 }, { x: 0, y: 0, level: 4 * R.lightLevel }, { x: 0, y: 0, level: 4 }]), false, 'a lowest level at the share itself counts');
  assert.equal(hand([{ x: 0, y: 0, level: 4 }, { x: 0, y: 0, level: 4 * R.lightLevel + 0.01 }, { x: 0, y: 0, level: 4 }]), true);
  // The frames of the litArea test: a soft glow held while the ground drifts
  // under flicker, weave and grain holds its light, region by region too.
  let seed = 11;
  const noise = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648) * 12 - 6; };
  const glow = (x, y, cx, cy) => 40 * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * 50 * 50));
  const dips = [0, 0.025, 0.01, 0.02, 0];
  const offsets = [[0, 0], [0.8, 0.4], [-0.8, -0.4], [0.5, -0.3], [-0.6, 0.4]];
  const drift = dips.map((dip, i) => greyImage(640, 320, (x, y) => (20 + 3 * i + glow(x, y, 320 + offsets[i][0], 160 + offsets[i][1]) + noise()) * (1 - dip)));
  const [held] = judge(drift);
  assert.ok(held.held, `drift, flicker, weave and grain hold: ${JSON.stringify(held)}`);
  assert.ok(held.dim === null || held.dim > R.lightLevel, `no region dims: ${held.dim}`);
});

test('F1 guard: each cell built in a worker shows its own seed and params', async () => {
  const { made, globals } = workerGlobals();
  const cells = await finished(runStrip(null, globals, 'drift', ['strokes'], 4));
  assert.ok(made.length > 0, 'workers built the cells');
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, 'drift', ['strokes'], 4).window.__sheet.cells));
  assert.ok(new Set(cells.map((cell) => cell.markCount)).size > 1, 'the sweep draws different marks per value');
});

test('F2 guard: a state with functions is built on the page instead', async () => {
  const { made, globals } = workerGlobals();
  const cells = await finished(runStrip(null, globals, 'cover', [], 3));
  assert.ok(made.length > 0, 'workers were tried');
  assert.ok(cells.every((cell) => cell.error === null), 'every cell draws');
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, 'cover', [], 3).window.__sheet.cells));
});

test('F3 guard: cells of a failed worker are built on the page', async () => {
  const { made, globals } = workerGlobals({ crash: true });
  const cells = await finished(runStrip(null, globals, 'drift', [], 3));
  assert.ok(made.length > 0, 'workers were tried');
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, 'drift', [], 3).window.__sheet.cells));
});

test('F4 guard: without Worker the sheet draws every cell', async () => {
  const { Worker: _absent, ...globals } = workerGlobals().globals;
  const cells = await finished(runStrip(null, globals, 'drift', [], 3));
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, 'drift', [], 3).window.__sheet.cells));
});

test('F5 guard: a build that fails in a worker is built again on the page', async () => {
  const { made, globals } = workerGlobals({ failSeed: 2 });
  const cells = await finished(runStrip(null, globals, 'drift', [], 3));
  assert.ok(made.some((worker) => worker.jobs.some((job) => job.seed === 2)), 'the worker had the failing seed');
  assert.ok(cells.every((cell) => cell.error === null), 'the page build replaced the failed one');
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, 'drift', [], 3).window.__sheet.cells), 'the cell was drawn from a real build');
});

test('F6 guard: a cheap piece starts no worker', async () => {
  const { made, globals } = workerGlobals({ slow: false });
  await finished(runStrip(null, globals, 'specimen', [], 3));
  assert.equal(made.length, 0);
});

test('F7 guard: a time strip starts no worker', async () => {
  const logged = [];
  const { made, globals } = workerGlobals({ debug: (text) => logged.push(text) });
  await finished(runStrip({ frames: 3 }, globals));
  assert.equal(made.length, 0);
  assert.ok(!logged.some((text) => text.includes('cells at once')), 'a strip has no parallel build stage');
});

test('F8 guard: every worker is stopped after the builds', async () => {
  const { made, globals } = workerGlobals();
  await finished(runStrip(null, globals, 'drift', [], 4));
  assert.ok(made.length > 0);
  assert.ok(made.every((worker) => worker.terminated), 'no worker keeps running');
});

test('F9 guard: clonesWhole refuses what structured clone would change', () => {
  const { clonesWhole } = require('../tools/contact-sheet.js');
  class Shape {}
  const cycle = { a: 1 };
  cycle.self = cycle;
  for (const good of [{ a: [1, { b: 'x' }], f: new Float32Array(3) }, cycle, { m: new Map([[1, { x: 2 }]]), s: new Set([1]), d: new Date(0) }, null]) {
    assert.equal(clonesWhole(good), true);
  }
  const accessor = Object.defineProperty({}, 'x', { get: () => 1, enumerable: true });
  const hidden = Object.defineProperty({}, 'x', { value: 1, enumerable: false });
  for (const bad of [{ f() {} }, { deep: [{ shape: new Shape() }] }, { [Symbol('k')]: 1 }, accessor, hidden, Object.create(null), { m: new Map([[1, () => {}]]) }, { s: new Set([new Shape()]) }]) {
    assert.equal(clonesWhole(bad), false);
  }
});

test('F11 guard: an external piece built in workers draws as it does on the page', async () => {
  const fixture = loadExternal(path.join(__dirname, 'fixtures', 'light-film.cjs'));
  const name = fixture.piece.name;
  const { made, globals } = workerGlobals();
  const cells = await finished(runStrip(null, globals, name, [], 3, fixture));
  assert.ok(made.some((worker) => worker.jobs.length > 0), 'workers built its cells');
  assert.ok(cells.every((cell) => cell.error === null));
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, name, [], 3, fixture).window.__sheet.cells));
  // Marks alone cannot tell two builds apart, so the worker's state is compared with a build here.
  const reply = await askWorker(made[0], { key: 'k', name, box: null, seed: 2 });
  assert.equal(JSON.stringify(reply.solved.state), JSON.stringify(solve(validate(fixture.piece), 2).state), 'the worker built the same state');
});

test('F12 guard: a worker builds the piece at the sheet\'s --box', async () => {
  const box = { w: 405, h: 720 };
  const { made, globals } = workerGlobals();
  const run = runStrip(null, globals, 'refit', [], 2, null, null, box);
  const cells = await finished(run);
  assert.ok(made.some((worker) => worker.jobs.some((job) => job.box && job.box.w === 405)), 'the job carries the box');
  assert.equal(cellFacts(cells), cellFacts(runStrip(null, {}, 'refit', [], 2, null, null, box).window.__sheet.cells));
  const reply = await askWorker(made[0], { key: 'k', name: 'refit', box, seed: 2 });
  assert.deepEqual({ ...reply.solved.state.box }, box, 'the worker solved at the box');
});

test('F10 guard: the parallel builds are reported as a piece build', async () => {
  const { SHEET_PROGRESS } = require('../tools/check-browser.js');
  const logged = [];
  const { globals } = workerGlobals({ debug: (text) => logged.push(text) });
  await finished(runStrip(null, globals, 'drift', [], 3));
  assert.ok(logged.includes(SHEET_PROGRESS + 'piece build of drift cells at once'), logged.join('\n'));
});

test('contact sheet: a --param cell label shows the value rounded, while the piece gets the sampled value', () => {
  const p = validate(EXAMPLES.drift);
  const sampled = planSheet(p, 4, ['strokes']).map((cell) => cell.params.strokes);
  assert.equal(sampled[2], 180, 'a whole-number span samples whole values');
  const { elements } = runStrip(null, {}, 'drift', ['strokes'], 4);
  const labels = elements.filter((el) => el.className === 'values').map((el) => el.textContent);
  assert.deepEqual(labels, ['strokes=20', 'strokes=100', 'strokes=180', 'strokes=260']);
});

test('contact sheet: --box draws a piece that declares reframe at that box, not along its own timeline', () => {
  const box = { w: 405, h: 720 };
  assert.ok(EXAMPLES.refit.reframe, 'refit declares a box timeline');
  const p = atBox(validate(EXAMPLES.refit), box);
  assert.deepEqual([p.size, p.reframe], [box, null]);
  assert.deepEqual(solve(p, 1).state.box, box, 'the piece is built for the box');
  const { elements, cells } = runStrip(null, {}, 'refit', [], 2, null, null, box);
  const note = elements.find((el) => el.className === 'note');
  assert.match(note.textContent, /^405 × 720 · /, 'the sheet header names the box');
  // The first canvas is the page's one-pixel memory canvas; the cells follow.
  assert.deepEqual(cells.slice(1, 3).map((c) => [c.width, c.height]), [[480, 853], [480, 853]], 'each cell is drawn at the box');
});

test('contact sheet: sweepLabels names each sampled value, keeps samples apart and shows no residue', () => {
  const sweep = (min, max, count) => sweepLabels(
    planSheet({ seed: 1, params: { k: { min, max } } }, count, ['k']).map((cell) => cell.params.k), count);
  const cases = [
    [1, 6, 6, ['1', '2', '3', '4', '5', '6']],
    [0, 1, 4, ['0', '0.3333', '0.6667', '1']],
    [10000, 12345, 2, ['10000', '12345']],
    [10000, 50000, 5, ['10000', '20000', '30000', '40000', '50000']],
    [1000, 1001, 5, ['1000', '1000.25', '1000.5', '1000.75', '1001']],
    [-3, 7, 11, ['-3', '-2', '-1', '0', '1', '2', '3', '4', '5', '6', '7']],
    [-0.2, 0.1, 4, ['-0.2', '-0.1', '0', '0.1']],
    [0.125, 0.875, 3, ['0.125', '0.5', '0.875']],
    [1e-9, 2e-9, 3, ['1e-9', '1.5e-9', '2e-9']],
    [5, 5, 3, ['5', '5', '5']],
  ];
  for (const [min, max, count, want] of cases) {
    const got = sweep(min, max, count);
    assert.deepEqual(got, want, `${min}..${max} at ${count}`);
    if (min !== max) assert.equal(new Set(got).size, count, `${min}..${max} at ${count} keeps distinct labels`);
  }
});

test('contact sheet: --param labels trim float noise only, keeping every real digit', () => {
  const knob = EXAMPLES.drift.params.strokes, was = { ...knob };
  const labelsFor = (min, max, count) => {
    Object.assign(knob, { min, max, value: min });
    try {
      return runStrip(null, {}, 'drift', ['strokes'], count).elements
        .filter((el) => el.className === 'values').map((el) => el.textContent);
    } finally { Object.assign(knob, was); }
  };
  assert.deepEqual(labelsFor(1, 6, 6), ['strokes=1', 'strokes=2', 'strokes=3', 'strokes=4', 'strokes=5', 'strokes=6']);
  assert.deepEqual(labelsFor(10000, 12345, 2), ['strokes=10000', 'strokes=12345']);
  assert.deepEqual(labelsFor(1000, 1001, 5), ['strokes=1000', 'strokes=1000.25', 'strokes=1000.5', 'strokes=1000.75', 'strokes=1001']);
  assert.deepEqual(labelsFor(-0.2, 0.1, 4), ['strokes=-0.2', 'strokes=-0.1', 'strokes=0', 'strokes=0.1']);
});

test('contact sheet: --seed draws a time strip or a still at that seed, names it after the seed, and is refused where it means nothing', () => {
  const frames = parseArgs(['readout', '--frames', '3', '--seed', '7']).strip;
  assert.equal(frames.seed, 7);
  assert.equal(parseArgs(['specimen', '--at', '0', '--seed', '0']).strip.seed, 0, 'a still takes seed 0');
  assert.equal(parseArgs(['readout', '--frames', '3']).strip.seed, undefined, 'without --seed the strip is unchanged');
  const p = validate(EXAMPLES.readout);
  assert.notEqual(p.seed, 7, 'the test needs a seed other than the piece\'s own');
  const layout = planStrip(p, frames);
  assert.ok(layout.cells.every((cell) => cell.seed === 7) && layout.seed === 7);
  assert.ok(planStrip(p, { frames: 3 }).cells.every((cell) => cell.seed === p.seed), 'without --seed the piece\'s own seed');
  const stem = (strip) => path.basename(sheetStem(['readout'], [], null, null, strip));
  assert.equal(stem(frames), 'readout-frames-seed7');
  assert.equal(stem({ at: [0], seed: 0, sound: true }), 'readout-at-seed0-sound');
  assert.equal(stem({ shots: true, seed: 18 }), 'readout-shots-seed18');
  assert.notEqual(stem({ frames: 3, seed: 9 }), stem(frames), 'strips at two seeds keep separate files');
  const { window, elements } = runStrip(frames);
  assert.ok(window.__sheet.cells.every((cell) => cell.seed === 7), 'each cell is drawn at the seed');
  assert.ok(elements.some((el) => / at seed 7, /.test(el.textContent || '')), 'the note names the seed drawn');
  assert.throws(() => parseArgs(['readout', '9', '--seed', '7']), /--seed picks the seed of a time strip, a still or a one-name parameter sweep; a contact sheet already sweeps seeds 1 to its count, so add --frames, --at, --shots or --contacts, or drop --seed/);
  assert.deepEqual(parseArgs(['readout', '3', '--param', 'reach', '--seed', '7']).seeds, [7]);
  for (const bad of ['-1', '1.5', 'x', '4294967296']) {
    assert.throws(() => parseArgs(['readout', '--frames', '3', '--seed', bad]), /--seed takes a whole number from 0 to 4294967295/, bad);
  }
  assert.throws(() => parseArgs(['readout', '--frames', '3', '--seed']), /--seed takes a whole number .*got nothing/);
  assert.throws(() => parseArgs(['readout', '--frames', '3', '--seed', '1', '--seed', '2']), /use --seed only once/);
});

test('contact sheet: a strip times each draw without reading its cell, which would move a GPU canvas to the CPU', () => {
  const { window, reads, cells } = runStrip({ frames: 3 });
  assert.equal(window.__sheet.cells.length, 3);
  assert.ok(window.__sheet.cells.every((cell) => cell.error === null && cell.drawMs >= 0), 'every cell is drawn and timed');
  const frames = new Set(cells.filter((c) => c.width === 640));
  assert.equal(frames.size, 3, 'three 640 px cells');
  for (const cell of frames) {
    // Only the metrics read the cell, once, after the frame it shows is drawn:
    // its bounds and its detail share that read, each about 3.5 ms in Edge.
    assert.equal(reads.filter((r) => r.canvas === cell).length, 1, 'a cell is read once, for its metrics');
  }
  assert.ok(reads.filter((r) => !frames.has(r.canvas)).every((r) => r.options && r.options.willReadFrequently),
    'the timed draws are forced through a memory canvas');
  assert.equal(reads.filter((r) => !frames.has(r.canvas)).length, 9, 'three timed draws per cell, each forced');
});

test('contact sheet: in a browser the page logs the piece modules\' load, the piece\'s setup, each cell\'s build and draw, the strip\'s flags and the results, then runs each in a task of its own', async () => {
  const { SHEET_PROGRESS } = require('../tools/check-browser.js');
  const logged = [];
  const { window, context } = runStrip({ frames: 3 }, { MessageChannel, console: { debug: (text) => logged.push(text) } });
  // The first script ends before the piece modules even load, so Node hears of each stage before it can stall.
  assert.equal(window.__sheet, undefined, 'no stage runs in the first script');
  assert.equal(context.__cache['examples/index.js'], undefined, 'the piece modules load in a stage, not in the first script');
  assert.deepEqual(logged, [SHEET_PROGRESS + 'piece module load']);
  for (let wait = 0; !window.__sheet && wait < 200; wait++) await new Promise((resolve) => setTimeout(resolve, 5));
  // The third cell opens the rest shot, and its label says so.
  const plan = [...window.__sheet.cells].map((cell, i) => 'readout cell ' + (i + 1) + ' of 3 (' + (i === 2 ? 'rest, shot start · ' : '') + 'frame ' + cell.frame + ' · ' + cell.seconds.toFixed(3) + ' s)');
  // The cells share one seed, so only the first builds the piece.
  assert.deepEqual(logged, ['piece module load', 'piece setup of readout', 'piece build of ' + plan[0], ...plan.map((where) => 'frame draw of ' + where),
    'strip flags of readout', 'sheet results'].map((stage) => SHEET_PROGRESS + stage));
  const sync = runStrip({ frames: 3 }).window.__sheet;
  const fields = (sheet) => JSON.stringify({ cells: sheet.cells.map((cell) => [cell.error, cell.markCount, cell.detail, cell.change]), flags: sheet.flags });
  assert.equal(fields(window.__sheet), fields(sync), 'the cells and flags match those drawn in one script');
});

test('contact sheet: cells at one seed and params share one build, timed once, so a piece whose build is its film is solved once a strip', async () => {
  const builds = async (...args) => {
    const { window, context } = runStrip(...args);
    // The first script yields before any build, so each solve after it is counted.
    const P = context.__cache['core/piece.js'].exports, solve = P.solve;
    let count = 0;
    P.solve = (...a) => { count++; return solve(...a); };
    for (let wait = 0; !window.__sheet && wait < 400; wait++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(window.__sheet, 'the sheet finished');
    return { count, cells: [...window.__sheet.cells], sound: window.__sheet.sound };
  };
  const strip = await builds({ frames: 4, seed: 7 }, { MessageChannel });
  assert.equal(strip.cells.length, 4);
  assert.ok(strip.cells.every((cell) => cell.error === null), 'every cell is drawn');
  assert.equal(strip.count, 1, `a strip of 4 cells at one seed solves its piece ${strip.count} times`);
  assert.deepEqual(strip.cells.map((cell) => typeof cell.buildMs), ['number', 'object', 'object', 'object'], 'the build time is reported once, on the cell that built it');
  // A --sound strip renders its soundtrack from the strip's build, not a second solve.
  const { Context } = fakeAudio();
  const sound = await builds({ frames: 4, seed: 7, sound: true }, { MessageChannel, OfflineAudioContext: Context, Promise, Float32Array, Float64Array, Math });
  assert.equal(sound.sound.error, null, 'the soundtrack is drawn');
  assert.equal(sound.count, 1, `a --sound strip of 4 cells at one seed solves its piece ${sound.count} times`);
  assert.deepEqual(sound.cells.map((cell) => typeof cell.buildMs), ['number', 'object', 'object', 'object'], 'the build time is still reported once');
  const sweep = await builds(null, { MessageChannel }, 'drift', ['strokes'], 3);
  assert.equal(sweep.count, 3, 'a sweep builds each value');
  assert.ok(sweep.cells.every((cell) => cell.buildMs >= 0));
});

test('contact sheet: in a browser the page yields after every stage it logs, and runs that stage only in the next task', () => {
  // A stand-in channel delivers each message only when the test turns it, one task at a time.
  let pending = null, clock = 0;
  function MessageChannel() {
    const port1 = { onmessage: null, close() {} };
    this.port1 = port1;
    this.port2 = { postMessage: () => { pending = port1.onmessage; } };
  }
  const logged = [], snapshots = [];
  let strip = null; // the first script logs before runStrip returns, when nothing has run
  // What the stages have done so far: loaded the piece modules, timed, read, made elements, finished the sheet.
  const work = () => strip
    ? { modules: !!strip.context.__cache['examples/index.js'], now: clock, reads: strip.reads.length, elements: strip.elements.length, done: !!strip.window.__sheet }
    : { modules: false, now: clock, reads: 0, elements: 0, done: false };
  const debug = (text) => { logged.push(text); snapshots.push(work()); };
  const performance = { now: () => clock++ };
  strip = runStrip({ frames: 3 }, { MessageChannel, performance, console: { debug } });
  const { window } = strip;
  assert.equal(logged.length, 1, 'the first script logs one stage and yields');
  assert.equal(work().modules, false, 'the first script loads no piece module');
  // The piece modules' load, the piece's setup, one build and three draws, the strip's flags and the results.
  const stages = 8;
  for (let turn = 1; turn <= stages; turn++) {
    assert.ok(pending, 'turn ' + turn + ' has a task waiting');
    const run = pending;
    pending = null;
    run();
    const before = snapshots[turn - 1];
    if (turn === stages) {
      assert.equal(logged.length, stages, 'the last turn logs nothing more');
      assert.ok(!before.done && work().done, 'the results are written in the last turn');
      break;
    }
    assert.equal(logged.length, turn + 1, 'turn ' + turn + ' logs exactly one more stage');
    assert.notDeepEqual(snapshots[turn], before, 'turn ' + turn + ' runs the stage logged before it');
    assert.deepEqual(work(), snapshots[turn], 'turn ' + turn + ' yields right after logging, before the stage it logged runs');
  }
  assert.ok(window.__sheet, 'the sheet finished');
  assert.equal(pending, null, 'nothing waits after the sheet');
});

test('contact sheet: in a browser a seed sheet names each cell by its seed, and a --param sweep by its value', async () => {
  const { SHEET_PROGRESS } = require('../tools/check-browser.js');
  const logs = async (paramNames, count) => {
    const logged = [];
    const { window } = runStrip(null, { MessageChannel, console: { debug: (text) => logged.push(text) } }, 'drift', paramNames, count);
    for (let wait = 0; !window.__sheet && wait < 400; wait++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(window.__sheet, 'the sheet finished');
    return { logged, cells: window.__sheet.cells };
  };
  const stages = (labels) => ['piece module load', 'piece setup of drift', ...[...labels].flatMap((label, i) => ['piece build of ', 'frame draw of ']
    .map((stage) => stage + 'drift cell ' + (i + 1) + ' of ' + labels.length + ' (' + label + ')')), 'sheet results'].map((stage) => SHEET_PROGRESS + stage);
  const seeds = await logs([], 2);
  assert.equal(new Set(seeds.cells.map((cell) => cell.seed)).size, 2, 'two seeds');
  assert.deepEqual(seeds.logged, stages(seeds.cells.map((cell) => 'seed ' + cell.seed)));
  const sweep = await logs(['strokes'], 4);
  assert.deepEqual(sweep.logged, stages(['strokes=20', 'strokes=100', 'strokes=180', 'strokes=260']));
  // A sheet of two pieces sets up each just before its own cells.
  const logged = [];
  const { window } = runStrip(null, { MessageChannel, console: { debug: (text) => logged.push(text) } }, ['drift', 'readout'], [], 1);
  for (let wait = 0; !window.__sheet && wait < 400; wait++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(logged.map((text) => text.slice(SHEET_PROGRESS.length).replace(/ cell 1 of 1 \(.*\)$/, '')), [
    'piece module load', 'piece setup of drift', 'piece build of drift', 'frame draw of drift',
    'piece setup of readout', 'piece build of readout', 'frame draw of readout', 'sheet results',
  ]);
});

test('contact sheet: a strip writes each flag under its own cell, even when two cells show one frame', () => {
  // Transparent read-backs are the sheet's white, so every cell is under the floor.
  const { window, elements } = runStrip({ at: [2, 2, 4] });
  assert.deepEqual(Array.from(window.__sheet.flags.empty, (e) => [e.cell, e.frame, e.why]), [[0, 48, 'floor'], [1, 48, 'floor'], [2, 96, 'floor']]);
  const captions = elements.filter((el) => el.tag === 'figcaption');
  assert.equal(captions.length, 3);
  assert.deepEqual(captions.map((cap) => cap.children.filter((child) => child.className === 'flag').length), [1, 1, 1]);
  assert.deepEqual(Array.from(window.__sheet.cells, (cell) => cell.hold), [null, 0, 0], 'each cell reports its hold measure beside its change');
  // Each caption's stats line shows the change and hold it reports, and the first cell, measured against no frame, neither.
  const stats = captions.map((cap) => cap.children[1].textContent);
  assert.ok(!/change|hold/.test(stats[0]), stats[0]);
  for (const line of stats.slice(1)) assert.match(line, / · detail 0\.00 · change 0\.00 · hold 0\.00$/);
  assert.deepEqual(Array.from(window.__sheet.cells, (cell) => cell.light), [null, null, null], 'a white frame has no lit area');
});

test('contact sheet: a strip reports each cell\'s lit area in design units, and how far it moved since the previous cell', () => {
  // Each cell's full-size reads are a near-black ground with a bright disc, 0.3 of the cell's width further right each cell.
  const order = new Map();
  const paint = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    if (!order.has(canvas)) order.set(canvas, order.size);
    const cx = (0.15 + 0.3 * order.get(canvas)) * w, cy = h / 2, r = 0.06 * w;
    for (let i = 0; i < w * h; i++) {
      const v = Math.hypot(i % w - cx, Math.floor(i / w) - cy) < r ? 230 : 10;
      d.fill(v, 4 * i, 4 * i + 3);
      d[4 * i + 3] = 255;
    }
    return d;
  };
  const { window } = runStrip({ frames: 3 }, {}, 'readout', [], 3, null, null, null, null, paint);
  const lights = JSON.parse(JSON.stringify(window.__sheet.cells)).map((cell) => cell.light);
  const { w } = validate(EXAMPLES.readout).size;
  for (const light of lights) for (const key of ['x', 'y', 'level']) assert.equal(typeof light[key], 'number', `${key} of ${JSON.stringify(light)}`);
  assert.deepEqual([lights[0].move, lights[0].step], [null, null], 'the first cell has no previous light');
  assert.ok(Math.abs(lights[1].move - 0.3 * w) <= w / 40, `the light moved ${lights[1].move}, about ${0.3 * w}`);
  assert.ok(Math.abs(lights[1].step) < 1, `its level held: ${lights[1].step}`);
});

test('contact sheet: a --shots strip does not compare the light of a cell that opens a shot with the shot before it', () => {
  // Two shots whose lights hold still, the first's at the left, the second's at the right.
  const order = new Map();
  const paint = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    if (!order.has(canvas)) order.set(canvas, order.size);
    const cx = (order.get(canvas) < 3 ? 0.2 : 0.8) * w, cy = h / 2, r = 0.06 * w;
    for (let i = 0; i < w * h; i++) {
      const v = Math.hypot(i % w - cx, Math.floor(i / w) - cy) < r ? 230 : 10;
      d.fill(v, 4 * i, 4 * i + 3);
      d[4 * i + 3] = 255;
    }
    return d;
  };
  const { window } = runStrip({ shots: true }, {}, 'readout', [], 3, null, null, null, null, paint);
  const cells = JSON.parse(JSON.stringify(window.__sheet.cells));
  assert.deepEqual(cells.map((cell) => cell.mark), ['first', 'middle', 'last', 'first', 'middle', 'last']);
  const { w } = validate(EXAMPLES.readout).size;
  cells.forEach((cell, i) => {
    if (cell.mark === 'first') assert.deepEqual([cell.light.move, cell.light.step], [null, null], `cell ${i} opens a shot`);
    else assert.ok(cell.light.move < 0.01 * w, `cell ${i}'s light held still: ${cell.light.move}`);
  });
});

test('contact sheet: on fixtures/light-film.cjs a --shots strip reports the light held only in its drift shot, counting a null light as 0 and catching a small lamp beside a brighter static area by its region', () => {
  const fixture = loadExternal(path.join(__dirname, 'fixtures', 'light-film.cjs'));
  const p = validate(fixture.piece), plan = planStrip(p, { shots: true }), { state } = solve(p, p.seed);
  assert.equal(plan.scale, 1, 'a 640-wide cell paints the fixture pixel for pixel');
  // Each cell canvas, numbered by its first read, gets the fixture's frame
  // painted from its whole-pixel grey rectangles.
  const order = new Map();
  const paint = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    if (!order.has(canvas)) order.set(canvas, order.size);
    const cell = plan.cells[order.get(canvas)];
    const g = {
      fillStyle: '#000',
      fillRect(x, y, rw, rh) {
        const v = Number(/^rgb\((\d+), \1, \1\)$/.exec(this.fillStyle)[1]);
        for (let yy = Math.max(0, y); yy < Math.min(h, y + rh); yy++) {
          for (let xx = Math.max(0, x); xx < Math.min(w, x + rw); xx++) d.set([v, v, v, 255], (yy * w + xx) * 4);
        }
      },
    };
    fixture.piece.draw(g, state, cell.t, { frame: cell.frame, seconds: cell.seconds });
    return d;
  };
  const { window, elements } = runStrip({ shots: true }, {}, 'light-film', [], 0, fixture, null, null, null, paint);
  const sheet = JSON.parse(JSON.stringify(window.__sheet)), lights = sheet.flags.lights;
  const captions = elements.filter((el) => el.tag === 'figcaption');
  assert.deepEqual(captions.flatMap((cap, i) => cap.children.filter((child) => child.className === 'light-held').map((child) => [i, child.textContent])),
    [[5, 'light held in drift: no move of 6.4 design units or more, and no level or lit region falling to 75% of its highest']], 'the sheet writes the held light under the run\'s last cell');
  assert.match(elements.find((el) => el.tag === 'p' && /among the frames shown/.test(el.textContent)).textContent, /light held in 1 of 7 runs/);
  // Steady light is a shot's normal state: on a strip with no empty frame and
  // no hold, a lamp held still in each shot leaves the report unflagged.
  const still = (w, h) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    for (let i = 0; i < w * h; i++) {
      const v = Math.hypot(i % w - w / 2, Math.floor(i / w) - h / 2) < 0.06 * w ? 230 : 10;
      d.fill(v, 4 * i, 4 * i + 3);
      d[4 * i + 3] = 255;
    }
    return d;
  };
  const steady = runStrip({ frames: 3 }, {}, 'readout', [], 3, null, null, null, null, still);
  const flags = JSON.parse(JSON.stringify(steady.window.__sheet.flags));
  assert.deepEqual([flags.empty.length, flags.holds.length, flags.lights.map((l) => l.held)], [0, 0, [true]]);
  const report = steady.elements.find((el) => el.tag === 'p' && /among the frames shown/.test(el.textContent));
  assert.equal(report.className, 'note', report.textContent);
  assert.deepEqual(lights.map((l) => [l.shot, l.held]), [['sweep', false], ['drift', true], ['rise', false], ['switch', false], ['pan', false], ['dilute', false], ['creep', false]]);
  const by = Object.fromEntries(lights.map((l) => [l.shot, l]));
  // The slow drift: each step between its cells stays under the share, first to last reaches it, and its level holds.
  const { creep } = by, share = STRIP_RULES.lightMove * 640;
  assert.ok(creep.move >= share && creep.low > STRIP_RULES.lightLevel * creep.high && (creep.dim === null || creep.dim > STRIP_RULES.lightLevel),
    `the slow drift is judged by its move alone: ${JSON.stringify(creep)}`);
  assert.deepEqual([19, 20].map((i) => sheet.cells[i].light.move < share), [true, true], `each step: ${sheet.cells[19].light.move}, ${sheet.cells[20].light.move}`);
  assert.equal(sheet.cells[10].light, null, 'the switch shot\'s middle cell has no light');
  assert.equal(by.switch.low, 0, 'and counts at level 0');
  const { dilute, pan } = by;
  assert.ok(dilute.low > STRIP_RULES.lightLevel * dilute.high && dilute.move < STRIP_RULES.lightMove * 640,
    `the small lamp keeps the frame's level (${dilute.low} of ${dilute.high}) and barely moves the centre (${dilute.move})`);
  assert.ok(dilute.dim !== null && dilute.dim <= STRIP_RULES.lightLevel, `its region dims: ${dilute.dim}`);
  assert.ok(Math.abs(pan.move - 8 * 35) <= 1, `a pan of 8 units a frame, frames 144 to 179, reads as a moving light: ${pan.move}`);
});

test('contact sheet: on fixtures/key-lift.cjs --param key,lift at count 9 draws the documented grid, key 0.25 lights the right side, key 0 is brighter than key 0.5, key 0.125 is brighter than key 0.375 and lift 0.25 lights the top', () => {
  const fixture = loadExternal(path.join(__dirname, 'fixtures', 'key-lift.cjs'));
  const p = validate(fixture.piece);
  const cells = planSheet(p, 9, ['key', 'lift']);
  assert.equal(cells.length, 81);
  const columns = cells.slice(0, 9).map((cell) => cell.params.key * 360);
  const rows = cells.filter((_, i) => i % 9 === 0).map((cell) => cell.params.lift * 360);
  assert.deepEqual(columns, [0, 45, 90, 135, 180, 225, 270, 315, 360], 'key columns 45 degrees apart, the first and last one angle');
  assert.deepEqual(rows, [-90, -67.5, -45, -22.5, 0, 22.5, 45, 67.5, 90], 'lift rows 22.5 degrees apart, level and 45 degrees above and below included');
  assert.ok(cells.every((cell, i) => cell.params.key === cells[i % 9].params.key && cell.params.lift === cells[i - (i % 9)].params.lift), 'key across, lift down');
  const { elements } = runStrip(null, {}, 'key-lift', ['key', 'lift'], 9, fixture);
  assert.equal(elements.filter((el) => el.className === 'values').length, 81, 'the page draws every cell');
  // Paint the fixture's grey blocks and compare the mean of each half of the frame.
  const halves = (params) => {
    const { w, h } = p.size, d = new Float64Array(w * h);
    const g = {
      fillStyle: '#000',
      fillRect(x, y, rw, rh) {
        const v = Number(/^rgb\((\d+), \1, \1\)$/.exec(this.fillStyle)[1]);
        for (let yy = y; yy < y + rh; yy++) d.fill(v, yy * w + x, yy * w + x + rw);
      },
    };
    fixture.piece.draw(g, solve(p, p.seed, { ...params }).state, 0, { frame: 0, seconds: 0 });
    let left = 0, right = 0, top = 0, bottom = 0;
    d.forEach((v, i) => {
      if (i % w < w / 2) left += v; else right += v;
      if (i < w * h / 2) top += v; else bottom += v;
    });
    return { left, right, top, bottom };
  };
  const right = halves({ key: 0.25, lift: 0 }), left = halves({ key: 0.75, lift: 0 }), front = halves({ key: 0, lift: 0 });
  assert.ok(right.right > 1.5 * right.left, `key 0.25 lights the right: left ${right.left}, right ${right.right}`);
  assert.ok(left.left > 1.5 * left.right, `key 0.75 lights the left: left ${left.left}, right ${left.right}`);
  assert.ok(Math.abs(front.left - front.right) < 0.05 * front.left, `key 0 lights both halves alike: left ${front.left}, right ${front.right}`);
  // Direction, not only symmetry: key 0 is at the camera, so it lights the sphere
  // far more than key 0.5 behind it, and lift 0.25 lights the top half more than the bottom.
  const sum = (m) => m.left + m.right;
  const behind = halves({ key: 0.5, lift: 0 }), up = halves({ key: 0, lift: 0.25 });
  assert.ok(sum(front) > 2 * sum(behind), `key 0 lights the sphere more than key 0.5: ${sum(front)} against ${sum(behind)}`);
  const near = halves({ key: 0.125, lift: 0 }), far = halves({ key: 0.375, lift: 0 });
  assert.ok(sum(near) > sum(far), `key 0.125 lights the sphere more than key 0.375: ${sum(near)} against ${sum(far)}`);
  assert.ok(up.top > 1.5 * up.bottom, `lift 0.25 lights the top half more than the bottom: top ${up.top}, bottom ${up.bottom}`);
});

test('contact sheet: a strip\'s light flag judges a run\'s move by the largest distance between two of its lights, so a slow drift sampled densely and a swing about its first light are not held', () => {
  const R = STRIP_RULES;
  // Cells and lumas of 640 x 320 frames, each cell's light measured as the strip page measures it, at scale 1.
  const judge = (frames) => {
    const ds = frames.map((f) => frameDetail(f));
    const cells = ds.map((d, i) => ({ frame: i, seconds: i, t: i, detail: d.detail, error: null }));
    cells.forEach((cell, i) => {
      const lit = litArea(ds[i]), before = cells[i - 1] && cells[i - 1].light;
      cell.light = lit && { x: lit.x, y: lit.y, level: lit.level, move: before ? Math.hypot(lit.x - before.x, lit.y - before.y) : null, step: before ? lit.level - before.level : null };
    });
    return stripFlags(cells, ds.map((d) => d.luma), R, 640).lights;
  };
  // A soft pool of light, its rise 12 out to 30 units and falling evenly to 0
  // at 150, so moving it 15 units dims no region to 3/4 of its brightest.
  const disc = (cx) => greyImage(640, 320, (x, y) => 10 + Math.round(12 * Math.max(0, Math.min(1, (150 - Math.hypot(x - cx, y - 160)) / 120))));
  // A lamp drifting 1 unit a frame: 15 units over 16 cells, no step between two of them reaching 6.4.
  const dense = judge(Array.from({ length: 16 }, (_, i) => disc(320 + i)));
  assert.equal(dense.length, 1);
  assert.equal(dense[0].held, false, `a slow drift over 16 cells moves ${dense[0].move}`);
  assert.ok(dense[0].move >= R.lightMove * 640, `move ${dense[0].move}`);
  assert.equal(judge([disc(320), disc(335)])[0].held, false, 'the same drift over 2 cells');
  // Out and back: the farthest cell from the first counts, though first and last match.
  const flat = frameDetail(greyImage(640, 320, () => 10)).luma;
  const hand = (xs) => stripFlags(xs.map((x, i) => ({ frame: i, seconds: i, t: i, detail: 5, error: null, light: { x, y: 0, level: 4 } })),
    xs.map(() => flat), R, 640).lights;
  assert.equal(hand([0, 3.3, 6.6, 3.3, 0])[0].held, false);
  // A swing about the first light: no light lies 6.4 from it, but the two ends lie 6.6 apart.
  const swing = hand([0, 3.3, 0, -3.3, 0])[0];
  assert.deepEqual([swing.move, swing.held], [6.6, false], 'a swing reads its full width');
  assert.equal(hand([0, 0.1 + 0.2])[0].move, 0.3, 'the move is rounded to 2 decimals');
});

test('contact sheet: a --contacts strip breaks change and hold at each contact\'s row, and its light at a cut inside a row', (t) => {
  // Rows of contacts on frames 0, 10 and 23: frames 0 to 3, 8 to 13 and 21 to 23.
  const ends = runStrip({ contacts: 'ends', scale: 0.1 }, {}, 'touching', [], 0, touchingExternal());
  const cells = JSON.parse(JSON.stringify(ends.window.__sheet.cells));
  assert.deepEqual(cells.map((cell) => cell.frame), [0, 1, 2, 3, 8, 9, 10, 11, 12, 13, 21, 22, 23]);
  const opens = [0, 4, 10];
  cells.forEach((cell, i) => {
    if (opens.includes(i)) assert.deepEqual([cell.change, cell.hold], [null, null], `cell ${i} opens a contact's row`);
    else assert.ok(typeof cell.change === 'number' && typeof cell.hold === 'number', `cell ${i}: ${cell.change}, ${cell.hold}`);
  });
  // stripFlags by itself: two rows of flat frames 6 s long each are two holds.
  const flat = frameDetail(greyImage(640, 320, () => 10)).luma;
  const rows = [1, 1, 2, 2].map((contact, i) => ({ frame: i, seconds: i * 6, t: i, detail: 5, error: null, contact }));
  const flags = stripFlags(rows, rows.map(() => flat), STRIP_RULES, 640);
  assert.deepEqual(flags.holds.map((h) => [h.from.cell, h.to.cell, h.seconds]), [[0, 1, 6], [2, 3, 6]]);
  assert.deepEqual(rows.map((cell) => cell.hold), [null, 0, null, 0]);
  // A contact whose row crosses a cut: its light is judged in each shot apart.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-light-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'light-contact.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'light-contact', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " build: [['shots', (s) => { s.cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: 'b', start: 10, end: 20 }] }; s.touch = [{ frame: 10 }]; }]],"
    + ' draw(g) { g.fillRect(0, 0, 100, 50); } };\n');
  const order = new Map();
  const paint = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    if (!order.has(canvas)) order.set(canvas, order.size);
    const cx = (order.get(canvas) < 2 ? 0.2 : 0.8) * w, cy = h / 2, r = 0.06 * w;
    for (let i = 0; i < w * h; i++) {
      const v = Math.hypot(i % w - cx, Math.floor(i / w) - cy) < r ? 230 : 10;
      d.fill(v, 4 * i, 4 * i + 3);
      d[4 * i + 3] = 255;
    }
    return d;
  };
  const { window, elements } = runStrip({ contacts: 'touch' }, {}, 'light-contact', [], 0, loadExternal(file), null, null, null, paint);
  const cut = JSON.parse(JSON.stringify(window.__sheet));
  assert.deepEqual(cut.cells.map((cell) => [cell.frame, cell.shot]), [[8, 'a'], [9, 'a'], [10, 'b'], [11, 'b'], [12, 'b'], [13, 'b']]);
  assert.deepEqual([cut.cells[2].change, cut.cells[2].light.move], [null, null], 'the cell after the cut is not compared across it');
  assert.deepEqual(cut.flags.lights.map((l) => [l.from.frame, l.to.frame, l.shot, l.held]), [[8, 9, 'a', true], [10, 13, 'b', true]]);
  // The cell that opens shot b inside contact 1's row says why it shows no change.
  const labels = elements.filter((el) => el.className === 'values').map((el) => el.textContent);
  assert.match(labels[2], /^contact 1 · b, shot start · frame 10 · 1\.000 s$/);
  assert.deepEqual(labels.map((l) => l.includes('shot start')), [false, false, true, false, false, false]);
  const rowLabels = ends.elements.filter((el) => el.className === 'values').map((el) => el.textContent);
  assert.deepEqual(opens.map((i) => rowLabels[i].includes('shot start')), [false, false, false], 'a cell that opens a contact\'s row is no shot start');
});

test('contact sheet: a --frames or --at cell that opens a shot is captioned as a shot start', () => {
  const labels = (strip) => runStrip(strip, {}, 'readout').elements.filter((el) => el.className === 'values').map((el) => el.textContent);
  const at = labels({ at: [5.5, 5.9, 6, 6.5] });
  assert.match(at[2], /^rest, shot start · frame 144 · 6\.000 s$/);
  assert.deepEqual(at.map((l) => l.includes('shot start')), [false, false, true, false]);
  const frames = labels({ frames: 3 });
  assert.match(frames[2], /^rest, shot start · frame 167 · /);
  assert.ok(!frames[0].includes('shot start'), 'the first cell opens no shot after another');
});

test('contact sheet: a strip does not compare the light of a cell that follows a failed cell, or that opens a shot whose name the shot before shares', (t) => {
  // Two shots, the first's light at the left, the second's at the right; two shots
  // named alike are refused. The loupe draw of frame 14, on the film canvas wider
  // than the 640-pixel cell, throws.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-light-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (second) => {
    const file = path.join(dir, `light-fail-${second}.cjs`);
    fs.writeFileSync(file, "module.exports = { name: 'light-fail', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
      + ` build: [['shots', (s) => { s.cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: '${second}', start: 10, end: 20 }] }; }]],`
      + " draw(g, state, t, clock) { if (g.canvas && g.canvas.width > 640 && clock.frame === 14) throw new Error('loupe draw failed'); g.fillRect(0, 0, 100, 50); } };\n");
    return file;
  };
  assert.throws(() => planStrip(validate(loadExternal(write('a')).piece), { shots: true, loupe: true }),
    { message: `seeds: state.cues.shots entry [1] is a second shot named a in light-fail; give each shot its own name, as shots() does\n${USAGE}` });
  const file = write('b');
  const plan = planStrip(validate(loadExternal(file).piece), { shots: true, loupe: true });
  assert.ok(plan.width === 640 && plan.loupe.W > 640, 'only the loupe draws wider than the cell');
  const order = new Map();
  const paint = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    if (!order.has(canvas)) order.set(canvas, order.size);
    const cx = (order.get(canvas) < 3 ? 0.2 : 0.8) * w, cy = h / 2, r = 0.06 * w;
    for (let i = 0; i < w * h; i++) {
      const v = Math.hypot(i % w - cx, Math.floor(i / w) - cy) < r ? 230 : 10;
      d.fill(v, 4 * i, 4 * i + 3);
      d[4 * i + 3] = 255;
    }
    return d;
  };
  const { window } = runStrip({ shots: true, loupe: true }, {}, 'light-fail', [], 0, loadExternal(file), null, null, null, paint);
  const cells = JSON.parse(JSON.stringify(window.__sheet.cells));
  assert.deepEqual(cells.map((cell) => [cell.frame, cell.mark]), [[0, 'first'], [4, 'middle'], [9, 'last'], [10, 'first'], [14, 'middle'], [19, 'last']]);
  assert.match(String(cells[4].error), /loupe draw failed/);
  assert.equal(typeof cells[4].light.x, 'number', 'the failed cell measured its light before the loupe threw');
  assert.deepEqual([cells[3].light.move, cells[3].light.step, cells[3].change], [null, null, null], 'a cell marked first opens a shot');
  assert.deepEqual([cells[4].change, cells[4].light.move, cells[4].light.step], [null, null, null], 'a failed cell is not judged');
  assert.deepEqual([cells[5].light.move, cells[5].light.step, cells[5].change], [null, null, null], 'a cell after a failed cell is not compared with it');
  for (const i of [1, 2]) assert.ok(cells[i].light.move < 1, `cell ${i}'s light held still: ${cells[i].light.move}`);
});

test('contact sheet: a strip cell whose draw throws before its frame is measured carries the stack of its error and a null change', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-early-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'early-fail.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'early-fail', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " draw(g, state, t, clock) { if (clock.frame === 10) throw new Error('draw failed'); g.fillRect(0, 0, 100, 50); } };\n");
  const { window } = runStrip({ frames: 3 }, {}, 'early-fail', [], 0, loadExternal(file));
  const cells = JSON.parse(JSON.stringify(window.__sheet.cells));
  assert.deepEqual(cells.map((cell) => cell.frame), [0, 10, 19]);
  assert.match(String(cells[1].error), /draw failed/);
  assert.match(cells[1].stack, /^Error: draw failed\n\s+at /, 'the stack that names the piece\'s file and line');
  assert.deepEqual([cells[1].change, cells[2].change], [null, null], 'the failed cell and the cell after it');
});

test('contact sheet: a strip cell that fails after its frame is drawn counts no change in any beat, nor does the cell after it', (t) => {
  // Frames 0, 4, 8, 11, 15 and 19; the loupe draw of frame 8, wider than the 640-pixel cell, throws.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-late-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'late-fail.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'late-fail', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " build: [['plan', (s) => { s.cues = { beats: [{ frame: 0, intensity: 0.2 }, { frame: 10, intensity: 1 }] }; }]],"
    + " draw(g, state, t, clock) { if (g.canvas && g.canvas.width > 640 && clock.frame === 8) throw new Error('loupe draw failed'); g.fillRect(0, 0, 100, 50); } };\n");
  const order = new Map();
  // A bright disc that moves right on each canvas the page reads.
  const paint = (w, h, canvas) => {
    const d = new Uint8ClampedArray(w * h * 4);
    if (w * h === 1) return d;
    if (!order.has(canvas)) order.set(canvas, order.size);
    const cx = (0.1 + 0.1 * (order.get(canvas) % 8)) * w, cy = h / 2, r = 0.06 * w;
    for (let i = 0; i < w * h; i++) {
      d.fill(Math.hypot(i % w - cx, Math.floor(i / w) - cy) < r ? 230 : 10, 4 * i, 4 * i + 3);
      d[4 * i + 3] = 255;
    }
    return d;
  };
  const { window } = runStrip({ frames: 6, loupe: true }, {}, 'late-fail', [], 0, loadExternal(file), null, null, null, paint);
  const sheet = JSON.parse(JSON.stringify(window.__sheet)), cells = sheet.cells;
  assert.deepEqual(cells.map((cell) => cell.frame), [0, 4, 8, 11, 15, 19]);
  assert.match(String(cells[2].error), /loupe draw failed/);
  assert.equal(typeof cells[2].detail, 'number', 'the failed cell measured its frame before the loupe threw');
  assert.deepEqual([cells[2].change, cells[3].change, cells[3].hold], [null, null, null], 'the failed cell and the cell after it');
  // Beat 0 keeps the change at 4; beat 1 those at 15 and 19.
  assert.deepEqual(sheet.beats.map((b) => b.cells), [1, 2]);
});

test('contact sheet: strip cells carry the shot their frame falls in whenever the piece keeps a shot list', () => {
  const readout = validate(EXAMPLES.readout);
  const tag = (strip) => planStrip(readout, strip).cells.map((c) => [c.frame, c.shot]);
  assert.deepEqual(tag({ frames: 3 }), [[0, 'read'], [84, 'read'], [167, 'rest']]);
  assert.deepEqual(tag({ at: [5.9, 6] }), [[141, 'read'], [144, 'rest']], 'a cut between two --at cells');
  assert.deepEqual(tag({ shots: true }).map(([, shot]) => shot), ['read', 'read', 'read', 'rest', 'rest', 'rest']);
  assert.ok(planStrip(validate(EXAMPLES.cascade), { frames: 3 }).cells.every((c) => !('shot' in c)), 'a piece with no shot list tags nothing');
});

test('contact sheet: a --frames or --at strip Edge draws skips the Node build, and its page tags the same shots, labels, stages and results', async () => {
  const readout = validate(EXAMPLES.readout);
  let built = 0;
  const counted = { ...readout, build: [...readout.build, ['count', () => { built++; }]] };
  const inPage = planStrip(counted, { frames: 3 }, true);
  assert.equal(built, 0, 'no Node build for a page that tags its own shots');
  assert.ok(inPage.pageShots && inPage.cells.every((c) => !('shot' in c)));
  for (const strip of [{ shots: true }, { frames: 3, sound: true }]) {
    assert.equal(planStrip(readout, strip, true).pageShots, undefined, JSON.stringify(strip));
  }
  assert.equal(planStrip(readout, { frames: 3 }).pageShots, undefined, 'a strip no page draws keeps its build');
  // seeds main passes drawsInPage(args): --png and --json draw the page in Edge, a plain run only writes it.
  const drawn = (...flags) => drawsInPage(parseArgs(['readout', '--frames', '3', ...flags]));
  assert.deepEqual([drawn('--png'), drawn('--json'), drawn('--png', '--json'), drawn()], [true, true, true, false]);
  // Each run's sheet as JSON with its timings reduced to their type, its labels and its logged stages.
  const run = async (name, strip, planned) => {
    const logged = [];
    const { window, elements } = runStrip(strip, { MessageChannel, console: { debug: (text) => logged.push(text) } }, name, [], 3, null, null, null, null, null, null, planned);
    for (let wait = 0; !window.__sheet && wait < 400; wait++) await new Promise((resolve) => setTimeout(resolve, 5));
    const sheet = JSON.parse(JSON.stringify(window.__sheet));
    sheet.cells = sheet.cells.map(({ buildMs, drawMs, viewMs, ...cell }) => ({ ...cell, timed: [buildMs, drawMs, viewMs].map((ms) => (ms === null ? null : typeof ms)) }));
    return { sheet, logged, labels: elements.filter((el) => el.className === 'values').map((el) => el.textContent) };
  };
  for (const [name, strip] of [['readout', { frames: 9 }], ['readout', { at: [5.9, 6, 6.5] }], ['cascade', { frames: 3 }]]) {
    const node = await run(name, strip, null), page = await run(name, strip, planStrip(validate(EXAMPLES[name]), strip, true));
    assert.deepEqual(page, node, `${name} ${JSON.stringify(strip)}`);
  }
  const cut = await run('readout', { at: [5.9, 6] }, planStrip(readout, { at: [5.9, 6] }, true));
  assert.deepEqual(cut.sheet.cells.map((c) => c.shot), ['read', 'rest']);
  assert.match(cut.labels[1], /^rest, shot start · /, 'the page breaks the run at the cut it tagged');
});

test('contact sheet: a --frames strip of a piece whose state() throws plans its cells and writes its page, so the page draws them failed', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-state-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state-fail.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'state-fail', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " state() { throw new Error('state boom'); }, draw(g) { g.fillRect(0, 0, 100, 50); } };\n");
  const external = loadExternal(file);
  assert.deepEqual(planStrip(validate(external.piece), { frames: 3 }).cells.map((c) => [c.frame, 'shot' in c]), [[0, false], [10, false], [19, false]]);
  const cells = JSON.parse(JSON.stringify(runStrip({ frames: 3 }, {}, 'state-fail', [], 0, external).window.__sheet.cells));
  assert.deepEqual(cells.map((c) => [c.frame, /state boom/.test(String(c.error))]), [[0, true], [10, true], [19, true]]);
  // A strip that needs the built state refuses by the piece's name, as for a failed stage.
  for (const strip of [{ shots: true }, { frames: 3, sound: true }, { contacts: 'cues.hits' }]) {
    const piece = validate({ ...external.piece, sound() {} });
    assert.throws(() => planStrip(piece, strip), /^Error: seeds: state-fail fails to build at state\(\): state boom$/, JSON.stringify(strip));
  }
});

test('contact sheet: a seeds run builds the piece once for a --frames, --contacts or --shots strip and its page', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-build-once-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'build-once.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'build-once', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " build: [['count', (s) => { process.stderr.write('BUILT\\n'); s.cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: 'b', start: 10, end: 20 }], hits: [{ frame: 5 }] }; }]],"
    + ' draw(g) { g.fillRect(0, 0, 100, 50); } };\n');
  for (const args of [['--frames', '3'], ['--contacts', 'cues.hits'], ['--shots']]) {
    const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), file, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr.split('BUILT').length - 1, 1, args.join(' '));
  }
});

test('contact sheet: shotList refuses a shot list that names two shots alike, by index and name', () => {
  const base = validate(EXAMPLES.readout);
  const p = { ...base, build: [...base.build, ['twice', (s) => { s.cues = { ...s.cues, shots: s.cues.shots.map((x) => ({ ...x, name: 'read' })) }; }]] };
  const message = `seeds: state.cues.shots entry [1] is a second shot named read in readout; give each shot its own name, as shots() does\n${USAGE}`;
  assert.throws(() => shotList(p), { message });
  for (const strip of [{ shots: true }, { frames: 3 }, { frames: 3, sound: true }]) assert.throws(() => planStrip(p, strip), { message }, JSON.stringify(strip));
});

test('contact sheet: a page that tags its own shots refuses a shot list that names two shots alike with planStrip\'s message, and fails every cell with it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-twice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'twice.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'twice', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " build: [['cues', (s) => { s.cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: 'a', start: 10, end: 20 }] }; }]],"
    + ' draw(g) { g.fillRect(0, 0, 100, 50); } };\n');
  const external = loadExternal(file), p = validate(external.piece);
  const message = `seeds: state.cues.shots entry [1] is a second shot named a in twice; give each shot its own name, as shots() does\n${USAGE}`;
  assert.throws(() => planStrip(p, { frames: 3 }), { message });
  const { window } = runStrip({ frames: 3 }, {}, 'twice', [], 0, external, null, null, null, null, null, planStrip(p, { frames: 3 }, true));
  assert.ok(window.__sheet, 'the page finishes its sheet');
  const sheet = JSON.parse(JSON.stringify(window.__sheet));
  assert.throws(() => refuseSheet(sheet), { message }, 'the tool refuses with planStrip\'s message');
  assert.doesNotThrow(() => refuseSheet({ ...sheet, refusal: undefined }), 'a sheet the page did not refuse passes');
  assert.deepEqual(sheet.cells.map((c) => [c.frame, c.error === message.split('\n')[0], 'shot' in c]), [[0, true, false], [10, true, false], [19, true, false]]);
});

test('contact sheet: seeds main hands a --json strip to the page to tag, refuses the sheet the page refused, and a plain run captures nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-twice-main-'));
  const argv = process.argv, error = console.error, log = console.log;
  t.after(() => {
    process.argv = argv; console.error = error; console.log = log;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'twice.cjs');
  fs.writeFileSync(file, "module.exports = { name: 'twice', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " build: [['cues', (s) => { s.cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: 'a', start: 10, end: 20 }] }; }]],"
    + ' draw(g) { g.fillRect(0, 0, 100, 50); } };\n');
  const refusal = 'seeds: state.cues.shots entry [1] is a second shot named a in twice; give each shot its own name, as shots() does';
  // A stand-in capture: Edge would draw the page and read back a sheet the page refused.
  const captured = [];
  const capture = async (html, stem, options) => {
    captured.push(options);
    return { shots: [], cells: options.cells, failures: 3, sheet: { cells: [], refusal } };
  };
  console.error = console.log = () => {};
  const once = path.join(dir, 'once.cjs');
  fs.writeFileSync(once, fs.readFileSync(file, 'utf8').replace("name: 'twice'", "name: 'once'").replace("name: 'a', start: 10", "name: 'b', start: 10"));
  const run = (piece, ...flags) => {
    process.argv = [process.execPath, 'contact-sheet.js', piece, '--frames', '3', ...flags];
    return main(capture).then(() => null, (e) => e.message);
  };
  assert.equal(await run(file, '--json'), `${refusal}\n${USAGE}`, 'the page tags the shots, and main refuses with its refusal');
  assert.deepEqual(captured.map((o) => [o.cells, o.images]), [[3, false]], 'the page was drawn: Node left the shots to it');
  assert.equal(await run(file), `${refusal}\n${USAGE}`, 'a plain run builds in Node and refuses there');
  assert.equal(await run(once), null, 'a plain run writes the page');
  assert.equal(captured.length, 1, 'a plain run captures nothing');
});

test('contact sheet: a refused --png strip leaves no earlier image under its name', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-refused-png-'));
  const argv = process.argv, error = console.error, log = console.log;
  t.after(() => {
    process.argv = argv; console.error = error; console.log = log;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const twice = path.join(dir, 'twice.cjs'), still = path.join(dir, 'still.cjs');
  fs.writeFileSync(twice, "module.exports = { name: 'twice', size: { w: 100, h: 50 }, seed: 1, time: { duration: 2, hz: 10 },"
    + " build: [['cues', (s) => { s.cues = { shots: [{ name: 'a', start: 0, end: 10 }, { name: 'a', start: 10, end: 20 }] }; }]],"
    + ' draw(g) { g.fillRect(0, 0, 100, 50); } };\n');
  // No time: a --frames strip of it is refused in Node, before any page is drawn.
  fs.writeFileSync(still, "module.exports = { name: 'still', size: { w: 100, h: 50 }, seed: 1, draw(g) { g.fillRect(0, 0, 100, 50); } };\n");
  const earlier = ['twice-frames.png', 'twice-frames-1-of-2.png', 'twice-frames-2-of-2.png', 'still-frames.png'];
  const other = 'twice-frames-seed3.png';
  for (const name of [...earlier, other]) fs.writeFileSync(path.join(dir, name), 'earlier run');
  // A stand-in capture: Edge would draw the page and read back a sheet the page refused.
  const capture = async (html, stem, options) => ({ shots: [], cells: options.cells, failures: 3, sheet: { cells: [], refusal: 'seeds: refused' } });
  console.error = console.log = () => {};
  const run = (piece, ...flags) => {
    process.argv = [process.execPath, 'contact-sheet.js', piece, '--frames', '3', ...flags];
    return main(capture).then(() => null, (e) => e.message);
  };
  assert.equal(await run(twice, '--json'), `seeds: refused\n${USAGE}`, 'the page refuses the strip');
  assert.ok(fs.existsSync(path.join(dir, earlier[0])), 'a run that asks for no images keeps the earlier ones');
  assert.equal(await run(twice, '--png'), `seeds: refused\n${USAGE}`, 'the page refuses the strip');
  assert.match(await run(still, '--png'), /^seeds: still is a still; a time strip needs a timeline/, 'Node refuses a time strip of a still');
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.png')), [other], 'only another sheet\'s image stays');
});

test('contact sheet: a refused --png sheet of several pieces leaves no earlier section under its name', async (t) => {
  // Examples write to out/; every view gives the sheet a name no other run uses. Every file in that folder
  // whose name starts with the stem's basename is backed up first and put back after, whatever its name.
  const views = ['--values', '--grey', '--colour-vision', '--gamut', PRINT_FILE];
  const stem = sheetStem(['drift', 'specimen'], [], null, null, null, null, { values: true, grey: true, colourVision: true, gamut: true });
  const earlier = ['', '-drift', '-drift-1-of-2', '-specimen', '-gone'].map((name) => `${stem}${name}.png`);
  const folder = path.dirname(stem), prefix = path.basename(stem);
  const present = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((name) => name.startsWith(prefix)).map((name) => path.join(folder, name));
  const kept = present().map((file) => [file, fs.readFileSync(file)]);
  const argv = process.argv, error = console.error, log = console.log;
  t.after(() => {
    process.argv = argv; console.error = error; console.log = log;
    for (const file of present()) fs.rmSync(file, { force: true });
    for (const [file, bytes] of kept) fs.writeFileSync(file, bytes);
  });
  fs.mkdirSync(path.dirname(stem), { recursive: true });
  for (const file of earlier) fs.writeFileSync(file, 'earlier run');
  console.error = console.log = () => {};
  // No piece named: a sheet of every example, one section each, which the stand-in capture says the page refused.
  process.argv = [process.execPath, 'contact-sheet.js', '--png', ...views];
  const capture = async (html, at, options) => ({ shots: [], cells: options.cells, failures: 0, sheet: { cells: [], refusal: 'seeds: refused' } });
  const refusal = await main(capture).then(() => null, (e) => e.message);
  assert.equal(refusal, `seeds: refused\n${USAGE}`, 'the page refuses the sheet');
  assert.deepEqual(earlier.filter((file) => fs.existsSync(file)), [], 'no earlier section or sheet image stays');
});

test('contact sheet: a strip measures no change, hold or light across a cut, on --at and --shots strips alike', () => {
  // Each canvas, numbered by its first read, gets a bright disc 0.2 of the cell's width further right.
  const disc = (place) => {
    const order = new Map();
    return (w, h, canvas) => {
      const d = new Uint8ClampedArray(w * h * 4);
      if (w * h === 1) return d;
      if (!order.has(canvas)) order.set(canvas, order.size);
      const cx = place(order.get(canvas)) * w, cy = h / 2, r = 0.06 * w;
      for (let i = 0; i < w * h; i++) {
        const v = Math.hypot(i % w - cx, Math.floor(i / w) - cy) < r ? 230 : 10;
        d.fill(v, 4 * i, 4 * i + 3);
        d[4 * i + 3] = 255;
      }
      return d;
    };
  };
  const at = JSON.parse(JSON.stringify(runStrip({ at: [5.5, 5.9, 6, 6.5] }, {}, 'readout', [], 3, null, null, null, null, disc((k) => 0.1 + 0.2 * k)).window.__sheet.cells));
  assert.deepEqual(at.map((c) => [c.frame, c.shot]), [[132, 'read'], [141, 'read'], [144, 'rest'], [156, 'rest']]);
  assert.deepEqual([at[2].change, at[2].hold, at[2].light.move, at[2].light.step], [null, null, null, null], 'the cell that opens a shot');
  for (const i of [1, 3]) assert.equal(typeof at[i].change, 'number', `cell ${i} change`);
  assert.equal(typeof at[3].light.move, 'number', 'cell 3 light move');
  const shots = JSON.parse(JSON.stringify(runStrip({ shots: true }, {}, 'readout', [], 3, null, null, null, null, disc((k) => (k < 3 ? 0.2 : 0.8))).window.__sheet.cells));
  assert.deepEqual([shots[3].mark, shots[3].change, shots[3].hold], ['first', null, null], 'a --shots cell marked first');
  assert.equal(typeof shots[4].change, 'number', 'cell 4 change');
});

test('contact sheet: a strip flags a cell unscaled on its own line when its draw resets the cell\'s scale, but not a device-pixel copy or a cell at scale 1', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-reset-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const load = (name, draw) => {
    const file = path.join(dir, name + '.cjs');
    fs.writeFileSync(file, `module.exports = { name: '${name}', size: { w: 1920, h: 1080 }, seed: 1, time: { duration: 2, hz: 12 }, draw(g) { ${draw} } };\n`);
    return loadExternal(file);
  };
  const ground = "g.fillStyle = '#888'; g.fillRect(0, 0, 1920, 1080);";
  // A left-to-right ramp on every read, so each cell has one detail above the floor and none dips.
  const paint = (w, h) => {
    const d = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) d.fill(Math.round(255 * (i % w) / w), 4 * i, 4 * i + 3), d[4 * i + 3] = 255;
    return d;
  };
  const strip = (name, draw, options = { frames: 3 }) => {
    const { window, elements } = runStrip(options, {}, name, [], 0, load(name, draw), null, null, null, paint);
    return { sheet: JSON.parse(JSON.stringify(window.__sheet)), elements };
  };
  const reset = ground + " g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#222'; g.fillRect(1200, 600, 200, 200);";
  const { sheet, elements } = strip('reset-film', reset);
  assert.deepEqual(sheet.flags.empty, []);
  assert.deepEqual(sheet.flags.unscaled.map((u) => [u.cell, u.marks]), [[0, 1], [1, 1], [2, 1]]);
  assert.deepEqual(sheet.cells.map((cell) => cell.unscaled), [1, 1, 1]);
  const flag = elements.filter((el) => el.tag === 'figcaption')[0].children.find((child) => child.className === 'flag');
  assert.match(flag.textContent, /^unscaled: 1 mark painted at 1 pixel per design unit after setTransform, resetTransform, reset\(\) or a restore\(\) past the draw's own saves dropped the cell's scale of 0\.3333/);
  assert.match(elements.find((el) => el.className === 'note flag').textContent, / 3 cells painted marks unscaled\.$/);
  const kept = strip('kept-film', ground + " g.fillStyle = '#222'; g.fillRect(1200, 600, 200, 200);").sheet;
  const copy = strip('copy-film', ground + ' g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage({ width: 1, height: 1 }, 0, 0); g.restore(); g.fillRect(1200, 600, 200, 200);').sheet;
  for (const [what, s] of [['kept-film', kept], ['copy-film', copy]]) {
    assert.deepEqual([s.flags.empty, s.flags.unscaled], [[], []], what);
    assert.deepEqual(s.cells.map((cell) => cell.unscaled), [0, 0, 0], what);
  }
  const flat = strip('reset-film', reset, { frames: 3, scale: 1 }).sheet;
  assert.deepEqual([flat.flags.empty, flat.flags.unscaled], [[], []], 'a cell drawn at scale 1 is drawn as the film is');
});

test('contact sheet: a strip page draws its flags into window.__sheet and onto the sheet', () => {
  const html = page(['readout'], 3, 1, [], null, null, { frames: 3 });
  assert.match(html, new RegExp('var RULES = ' + JSON.stringify(STRIP_RULES).replace(/[.{}]/g, '\$&') + ';'));
  assert.match(html, /flags = stripFlags\(results, lumas, RULES, p\.size\.w, STRIP\.twoValues\);/);
  // A test, not assert.match, so a miss does not print the whole page.
  assert.ok(/flags: flags, failures:/.test(html), 'window.__sheet carries the strip\'s flags');
  assert.match(html, /nearly empty: detail under/);
  assert.doesNotThrow(() => new vm.Script([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1]));
  const fixture = loadExternal(path.join(__dirname, 'fixtures', 'empty-film.cjs'));
  const p = validate(fixture.piece);
  assert.equal(solve(p, p.seed).stages.error, null, 'the calibration fixture builds');
  assert.deepEqual(planStrip(p, { frames: 11 }).cells.map((cell) => +cell.seconds.toFixed(2)),
    [0, 2, 4, 6, 8, 10, 11.92, 13.92, 15.92, 17.92, 19.92], 'its --frames 11 strip shows its blank at 4 s, its hatching at 8 s and its hold from 11.92 s');
});

test('contact sheet: --inspect parses one piece, implies --png and --json, uses -inspect stem, and refuses bad combinations', () => {
  const parsed = parseArgs(['rig-probe', '--inspect']);
  assert.equal(parsed.inspect, true);
  assert.equal(parsed.png, true);
  assert.equal(parsed.json, true);
  assert.deepEqual(parsed.names, ['rig-probe']);
  assert.equal(parsed.strip.inspect, true);
  assert.equal(drawsInPage(parsed), true);

  assert.match(sheetStem(['rig-probe'], [], null, null, parsed.strip), /rig-probe-inspect$/);
  const seeded = parseArgs(['rig-probe', '--inspect', '--seed', '7']);
  assert.match(sheetStem(['rig-probe'], [], null, null, seeded.strip), /rig-probe-inspect-seed7$/);
  const withAuto = { ...parsed.strip, session: { path: null, auto: true } };
  assert.match(sheetStem(['lattice-probe'], [], null, null, withAuto), /lattice-probe-inspect$/);

  for (const [bad, pattern] of [
    [['--inspect'], /name one piece for --inspect/],
    [['drift', '--inspect', '--inspect'], /use --inspect only once/],
    [['drift', '--inspect', '--param', 'reach'], /--inspect holds the seed and parameters; drop --param/],
    [['drift', '--inspect', '--seeds', '1,2'], /--inspect draws at one seed, set with --seed; drop --seeds/],
    [['drift', '3', '--inspect'], /--inspect inspects one piece with its own strip defaults, not a count or playhead/],
    [['drift', '3', '0.5', '--inspect'], /--inspect inspects one piece with its own strip defaults, not a count or playhead/],
  ]) {
    assert.throws(() => parseArgs(bad), (e) => pattern.test(e.message) && e.message.startsWith('seeds: ') && e.message.endsWith(USAGE), bad.join(' '));
  }
});

test('contact sheet: applyInspectDefaults and buildInspect report coreModules, bounds, contrast, targets, audio, and png without 1523 hints', () => {
  const baseStrip = parseArgs(['specimen', '--inspect']).strip;
  const stillDefaults = applyInspectDefaults(validate(EXAMPLES.specimen), baseStrip);
  assert.deepEqual(stillDefaults.at, [0]);
  assert.equal(stillDefaults.sound, false);

  const root = path.join(__dirname, '..');
  const rigExt = loadExternal(path.join(root, 'tools', 'fixtures', 'rig-probe.cjs'), root);
  const latExt = loadExternal(path.join(root, 'tools', 'fixtures', 'lattice-probe.cjs'), root);

  const rigDefaults = applyInspectDefaults(rigExt.piece, baseStrip);
  assert.equal(rigDefaults.frames, 3);
  assert.equal(rigDefaults.sound, true);

  const driftDefaults = applyInspectDefaults(validate(EXAMPLES.drift), baseStrip);
  assert.equal(driftDefaults.frames, 3);
  assert.equal(driftDefaults.sound, false);

  const rigSheet = {
    cells: [
      { frame: 0, seconds: 0, seed: 3, bbox: { x: 0, y: 0, width: 480, height: 300 }, coverage: 1, rasterSize: { w: 480, h: 300 }, lightness: { mean: 0.35, min: 0.1, max: 0.9, range: 0.8, p5: 0.12, p95: 0.86 }, error: null },
      { frame: 11, seconds: 11 / 12, seed: 3, bbox: { x: 0, y: 0, width: 480, height: 300 }, coverage: 0.95, rasterSize: { w: 480, h: 300 }, lightness: { mean: 0.4, min: 0.15, max: 0.85, range: 0.7, p5: 0.18, p95: 0.8 }, error: null },
    ],
    sound: { peakDb: -2.0, rmsDb: { min: -28.5, max: -12.1 }, level: { gain: 24.77, measured: { lufs: -32.4, dbtp: -14.8 } }, error: null },
  };
  const rigInspect = buildInspect(rigExt.piece, rigExt, rigSheet, [{ file: path.join(root, 'out', 'rig-probe-inspect.png'), width: 480, height: 600 }]);
  assert.deepEqual(Object.keys(rigInspect).sort(), ['audio', 'bounds', 'contrast', 'coreModules', 'invalidStyles', 'nonFinite', 'png', 'targets']);
  assert.deepEqual([rigInspect.nonFinite, rigInspect.invalidStyles], [{ count: 0, first: null }, { count: 0, first: null }], 'cells without counts count none');
  const silentCells = [{ ...rigSheet.cells[0], nonFinite: { count: 0, first: null } }, { ...rigSheet.cells[1], nonFinite: { count: 5, first: { op: 'arc', got: 'Infinity', file: 'p.cjs', line: 4 } } }];
  assert.deepEqual(buildInspect(rigExt.piece, rigExt, { cells: silentCells }, []).nonFinite, { count: 5, first: { op: 'arc', got: 'Infinity', file: 'p.cjs', line: 4 } });
  for (const mod of ['core/armature.js', 'core/camera.js', 'core/captions.js', 'core/deform.js', 'core/instruments.js', 'core/particles.js', 'core/raster3d.js', 'core/score.js', 'core/solid.js']) {
    assert.ok(rigInspect.coreModules.includes(mod), `expected ${mod} in rig-probe coreModules`);
  }
  assert.equal(rigInspect.bounds.minCoverage, 0.95);
  assert.equal(rigInspect.bounds.maxCoverage, 1);
  assert.equal(rigInspect.contrast.minRange, 0.7);
  assert.equal(rigInspect.contrast.maxRange, 0.8);
  assert.equal(rigInspect.contrast.cells[0].p95MinusP5, 0.74);
  assert.equal(rigInspect.targets, null);
  assert.deepEqual(rigInspect.audio, { peakDb: -2.0, rawTruePeakDb: -14.8, rmsDb: { min: -28.5, max: -12.1 }, level: { gain: 24.77, measured: { lufs: -32.4, dbtp: -14.8 } }, error: null });
  const noMeasured = buildInspect(rigExt.piece, rigExt, { cells: rigSheet.cells, sound: { peakDb: -2.0, rmsDb: { min: -28.5, max: -12.1 }, level: null, error: null } }, []);
  assert.equal(noMeasured.audio.rawTruePeakDb, null);
  assert.deepEqual(rigInspect.png, [{ path: 'out/rig-probe-inspect.png', width: 480, height: 600 }]);

  const latInspect = buildInspect(latExt.piece, latExt, { cells: [{ frame: 0, seconds: 0, seed: 2, bbox: null, coverage: 1, rasterSize: { w: 560, h: 340 }, lightness: null, error: null }] }, []);
  assert.deepEqual(latInspect.targets, { count: 3, minPx: 48, minTargetPx: 24, small: [] });
  assert.equal(latInspect.audio, null);
  assert.ok(latInspect.coreModules.includes('core/mesh.js'));
  assert.ok(latInspect.coreModules.includes('core/spatial.js'));
  assert.ok(latInspect.coreModules.includes('core/play.js'));
});

test('contact sheet: main() with --inspect attaches sheet.inspect to stdout JSON and writes the -inspect sheet', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-inspect-main-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'probe.cjs');
  fs.writeFileSync(file, [
    "const { rng } = require('artifex/core/rand.js');",
    "const { poissonDisk } = require('artifex/core/spatial.js');",
    'module.exports = {',
    "  name: 'ext-inspect', size: { w: 120, h: 80 }, seed: 2,",
    '  play: {',
    '    hz: 20,',
    '    targets: () => [{ name: "btn", label: "Button", x: 20, y: 20, w: 32, h: 32 }],',
    '    step() {},',
    '  },',
    '  build: [["pts", (s) => { s.pts = poissonDisk(rng(s.seed), "p", [8, 8, 112, 72], 24); }]],',
    '  draw(g) { g.fillStyle = "#182030"; g.fillRect(0, 0, 120, 80); },',
    '};',
  ].join('\n'));
  const origArgv = process.argv, origLog = console.log, origErr = console.error;
  const stdout = [], stderr = [];
  let seenStem = null, seenImages = null;
  process.argv = ['node', 'tools/contact-sheet.js', file, '--inspect'];
  console.log = (line) => stdout.push(line);
  console.error = (line) => stderr.push(line);
  try {
    await main(async (_html, stem, opts) => {
      seenStem = stem;
      seenImages = opts.images;
      const pngFile = stem + '.png';
      return {
        shots: [{ file: pngFile, width: 1280, height: 600 }],
        failures: 0,
        sheet: {
          names: ['ext-inspect'],
          cells: [
            { frame: 0, seconds: 0, seed: 2, bbox: { x: 0, y: 0, width: 120, height: 80 }, coverage: 1, rasterSize: { w: 120, h: 80 }, lightness: { mean: 0.25, min: 0.2, max: 0.8, range: 0.6, p5: 0.2, p95: 0.8 }, error: null,
              nonFinite: { count: 2, first: { op: 'lineTo', got: 'NaN', stack: 'Error\n    at Object.draw (' + file + ':11:30)' } }, invalidStyles: { count: 0, first: null } },
          ],
          flags: null,
          smallTargets: [],
        },
      };
    });
  } finally {
    process.argv = origArgv;
    console.log = origLog;
    console.error = origErr;
  }
  assert.equal(seenImages, true);
  assert.match(seenStem, /probe-inspect$/);
  assert.equal(stdout.length, 1);
  const emitted = JSON.parse(stdout[0]);
  assert.equal(emitted.ok, true);
  assert.equal(emitted.tool, 'seeds');
  assert.ok(emitted.inspect, 'stdout JSON carries sheet.inspect');
  assert.ok(emitted.inspect.coreModules.includes('core/rand.js'));
  assert.ok(emitted.inspect.coreModules.includes('core/spatial.js'));
  assert.equal(emitted.inspect.bounds.minCoverage, 1);
  assert.equal(emitted.inspect.contrast.maxRange, 0.6);
  assert.deepEqual(emitted.inspect.targets, { count: 1, minPx: 32, minTargetPx: 24, small: [] });
  assert.equal(emitted.inspect.audio, null);
  assert.equal(emitted.inspect.png.length, 1);
  assert.match(emitted.inspect.png[0].path, /probe-inspect\.png$/);
  assert.deepEqual([emitted.inspect.png[0].width, emitted.inspect.png[0].height], [1280, 600]);
  assert.ok(stderr.length > 0, 'human summary goes to stderr');
  // A silent call is reported, never failed: the run keeps exit 0.
  const silent = { count: 2, first: { op: 'lineTo', got: 'NaN', file, line: 11 } };
  assert.deepEqual([emitted.inspect.nonFinite, emitted.flags.nonFinite, emitted.cells[0].nonFinite], [silent, silent, silent]);
  assert.deepEqual(emitted.inspect.invalidStyles, { count: 0, first: null });
  assert.notEqual(process.exitCode, 1);
  assert.ok(stderr.some((line) => /^silent: 2 canvas calls ignored for a NaN or infinite argument, first lineTo\(NaN\) at .*probe\.cjs:11$/.test(line)), stderr.join('\n'));

  // Registered sounding timeline through main() with fake capture verifies frames=3, auto sound, and rawTruePeakDb.
  const timelineOut = [];
  let timelineCells = 0, timelineStem = null;
  process.argv = ['node', 'tools/contact-sheet.js', 'cues', '--inspect'];
  console.log = (line) => timelineOut.push(line);
  console.error = () => {};
  try {
    await main(async (_html, stem, opts) => {
      timelineStem = stem;
      timelineCells = opts.cells;
      return {
        shots: [{ file: stem + '.png', width: 1954, height: 900 }],
        failures: 0,
        sheet: {
          names: ['cues'],
          cells: [
            { frame: 0, seconds: 0, seed: 3, bbox: { x: 0, y: 0, width: 480, height: 300 }, coverage: 1, rasterSize: { w: 480, h: 300 }, lightness: { mean: 0.25, min: 0.1, max: 0.85, range: 0.75, p5: 0.12, p95: 0.8 }, error: null },
            { frame: 6, seconds: 0.5, seed: 3, bbox: { x: 0, y: 0, width: 480, height: 300 }, coverage: 1, rasterSize: { w: 480, h: 300 }, lightness: { mean: 0.26, min: 0.1, max: 0.85, range: 0.75, p5: 0.12, p95: 0.8 }, error: null },
            { frame: 11, seconds: 11 / 12, seed: 3, bbox: { x: 0, y: 0, width: 480, height: 300 }, coverage: 1, rasterSize: { w: 480, h: 300 }, lightness: { mean: 0.27, min: 0.1, max: 0.85, range: 0.75, p5: 0.12, p95: 0.8 }, error: null },
          ],
          sound: { peakDb: -2.0, rmsDb: { min: -120, max: -12.1 }, level: { gain: 24.77, measured: { lufs: -32.4, dbtp: -14.77 } }, error: null },
        },
      };
    });
  } finally {
    process.argv = origArgv;
    console.log = origLog;
    console.error = origErr;
    if (timelineStem && fs.existsSync(timelineStem + '.html')) fs.unlinkSync(timelineStem + '.html');
  }
  assert.equal(timelineCells, 3);
  const cuesEmitted = JSON.parse(timelineOut[0]);
  assert.equal(cuesEmitted.ok, true);
  assert.equal(cuesEmitted.tool, 'seeds');
  assert.equal(cuesEmitted.inspect.audio.peakDb, -2.0);
  assert.equal(cuesEmitted.inspect.audio.rawTruePeakDb, -14.77);
  assert.ok(cuesEmitted.inspect.coreModules.includes('core/sound.js'));
});

test('contact sheet: main() sets exit code 1 when a drawn sheet has failed cells, keeping its JSON on stdout', async () => {
  const { main } = require('../tools/contact-sheet.js');
  const cell = (error) => ({ name: 'drift', frame: 0, seconds: 0, seed: 1, bbox: { x: 0, y: 0, width: 10, height: 10 }, coverage: 1, rasterSize: { w: 10, h: 10 }, lightness: { mean: 0.5, min: 0.1, max: 0.9, range: 0.8, p5: 0.1, p95: 0.9 }, error });
  const origArgv = process.argv, origLog = console.log, origErr = console.error, origCode = process.exitCode;
  const run = async (flags, failures) => {
    const stdout = [];
    let stem = null;
    process.argv = ['node', 'tools/contact-sheet.js', 'drift', ...flags];
    process.exitCode = undefined;
    console.log = (line) => stdout.push(line);
    console.error = () => {};
    try {
      const returned = await main(async (_html, s) => {
        stem = s;
        return { shots: [], failures, sheet: { names: ['drift'], cells: [cell(failures ? 'drift.missing is not a function' : null)] } };
      });
      return { code: process.exitCode, stdout, returned };
    } finally {
      process.argv = origArgv;
      console.log = origLog;
      console.error = origErr;
      process.exitCode = origCode;
      if (stem && fs.existsSync(stem + '.html')) fs.unlinkSync(stem + '.html');
    }
  };
  for (const flags of [['--json'], ['--inspect'], ['--png']]) {
    const failed = await run(flags, 1);
    assert.equal(failed.code, 1, `${flags} with a failed cell`);
    if (flags[0] !== '--png') {
      const failedRecord = JSON.parse(failed.stdout[0]);
      assert.equal(failedRecord.ok, false, `${flags} emits fail-closed ok: false on failed cells`);
      assert.equal(failedRecord.tool, 'seeds');
      assert.equal(failedRecord.cells[0].error, 'drift.missing is not a function', `${flags} keeps the sheet on stdout`);
      assert.equal(failed.returned.ok, false, `${flags} returns ok: false`);
      assert.equal(failed.returned.tool, 'seeds');
    }
    const passed = await run(flags, 0);
    assert.equal(passed.code, undefined, `${flags} with no failed cell`);
    if (flags[0] !== '--png') {
      const passedRecord = JSON.parse(passed.stdout[0]);
      assert.equal(passedRecord.ok, true, `${flags} emits ok: true when failures === 0`);
      assert.equal(passedRecord.tool, 'seeds');
      assert.equal(passed.returned.ok, true);
    }
  }
});

test('contact sheet: single-example sheet bundles only reached core modules and the requested example', () => {
  const html = page(['specimen'], 2, 0, [], null, null, null, null, null, null);
  const defined = [...html.matchAll(/^__def\("([^"]+)"/gm)].map((m) => m[1]);
  assert.equal(defined.includes('examples/specimen.js'), true);
  assert.equal(defined.includes('examples/index.js'), true);
  assert.equal(defined.includes('examples/quince-and-shadow.js'), false, 'unrelated examples are omitted from single-example sheets');
  assert.equal(defined.includes('core/planck.js'), false, 'unreached physics engine is omitted');
  assert.equal(defined.includes('core/medium.js'), false, 'unreached paint engine is omitted');
});

test('contact sheet: unknown short flags are refused instead of read as piece names', () => {
  for (const args of [['-x'], ['drift', '-x'], ['drift', '-'], ['drift', '-f', '3']]) {
    const bad = args.find((a) => a.startsWith('-'));
    assert.throws(() => parseArgs(args), { message: `seeds: unknown option ${bad}\n${USAGE}` }, args.join(' '));
  }
  for (const args of [['--plan', '-x'], ['drift', '--plan', '-x']]) {
    assert.throws(() => parseArgs(args), { message: `seeds: --plan takes one piece, --seed and --json, got -x\n${USAGE}` }, args.join(' '));
  }
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'tools', 'contact-sheet.js'), 'drift', '-x', '--json'], { encoding: 'utf8', input: '' });
  assert.equal(run.status, 1);
  const record = JSON.parse(run.stdout.trim());
  assert.equal(record.ok, false);
  assert.equal(record.error.code, 'unknown-option');
  assert.equal(record.error.got, '-x');
});

test('contact sheet: --help prints compact usage and --help --all groups specialist inspection flags', () => {
  const cliPath = path.join(__dirname, '..', 'tools', 'contact-sheet.js');
  const plain = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8', input: '' });
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stdout, USAGE + '\n');
  assert.ok(USAGE.includes('--help [--all]'));
  for (const specialist of ['--armature', '--slip', '--onion', '--loop', '--two-values', '--style-reference', '--sound-reference', '--values', '--readout', '--grey', '--colour-vision', '--motion', '--part', '--sample']) {
    assert.ok(!USAGE.includes(specialist), `compact USAGE omits specialist flag ${specialist}`);
    assert.ok(HELP_ALL.includes(specialist), `HELP_ALL lists specialist flag ${specialist}`);
  }
  for (const flags of [['--help', '--all'], ['-h', '--all']]) {
    const full = spawnSync(process.execPath, [cliPath, ...flags], { encoding: 'utf8', input: '' });
    assert.equal(full.status, 0, full.stderr);
    assert.equal(full.stdout, HELP_ALL + '\n');
    assert.match(full.stdout, /Specialist inspection flags:/);
    assert.match(full.stdout, /views:/);
    assert.match(full.stdout, /references:/);
    assert.match(full.stdout, /analysis:/);
  }
  assert.throws(() => parseArgs(['drift', '--all']), { message: `seeds: unknown option --all\n${USAGE}` });
});

test('contact sheet: sound-metrics module exports pure audio helpers shared with film-cli', () => {
  const metrics = require('../tools/lib/sound-metrics.js');
  assert.equal(typeof metrics.soundSquares, 'function');
  assert.equal(typeof metrics.soundFft, 'function');
  assert.equal(metrics.SOUND_HELPERS, SOUND_HELPERS);
  assert.equal(metrics.soundPicture, soundPicture);
  assert.equal(metrics.soundSummary, soundSummary);
  assert.equal(metrics.soundStems, soundStems);
  assert.equal(metrics.shotGaps, shotGaps);
  assert.equal(metrics.silentSpans, silentSpans);
  assert.equal(metrics.soundProfile, soundProfile);
  const tone = [Float32Array.from({ length: 4800 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000))];
  const sq = metrics.soundSquares(tone);
  assert.equal(sq.length, 4801);
  assert.ok(Math.abs(sq[4800] / 4800 - 0.125) < 1e-3);
});
