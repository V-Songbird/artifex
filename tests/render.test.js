'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { renderVector, playheads, drawFrame, renderSound } = require('../core/render.js');
const { fakeAudio } = require('./fake-media.js');
const { arrivals } = require('./sound-helpers.js');
const { validate, solve, frameT, frameCount, frameDen, frameIndex } = require('../core/piece.js');
const { toLinear, toSRGB } = require('../core/colour.js');
const { same } = require('./same.js');
const { VectorSurface, svgManifest } = require('../core/surface-vector.js');

function grab(fn) {
  try { fn(); } catch (e) { return e; }
  throw new Error('expected a throw, and none happened');
}

// A deliberately NON-ORGANIC fixture. The example a library ships becomes the
// shape of what gets made with it, and that applies to test fixtures an author
// reads too -- so this one is a hard-edged graphic mark on a grid, not a plant.
function bars(extra = {}) {
  return validate({
    name: 'bars',
    size: { w: 120, h: 60 },
    outputs: ['raster', 'vector'],
    state: () => ({ xs: [] }),
    build: [['lay out', (s) => {
      let h = s.seed >>> 0;
      for (let i = 0; i < 6; i++) {
        h = (h * 1664525 + 1013904223) >>> 0;   // any addressed source would do here
        s.xs.push(4 + (h % 40) / 2);
      }
    }]],
    draw(g, s, t) {
      g.fillStyle = '#202020';
      for (let i = 0; i < s.xs.length; i++) {
        const h = s.xs[i] * (0.2 + 0.8 * t);
        g.beginPath();
        g.rect(8 + i * 18, 52 - h, 12, h);
        g.fill();
      }
    },
    ...extra,
  });
}

test('vector output is REFUSED for a piece that did not declare it', () => {
  const p = validate({ name: 'q', size: { w: 10, h: 10 }, draw(g) { g.beginPath(); g.rect(0, 0, 1, 1); g.fill(); } });
  const e = grab(() => renderVector(p));
  assert.match(e.message, /has not declared vector output/);
  assert.match(e.message, /"q"/, 'the piece is named');
  assert.match(e.message, /outputs: \["raster", "vector"\]/, 'and so is the fix');
});

test('a declared piece renders to a document with marks in it', () => {
  const r = renderVector(bars(), { seed: 5 });
  assert.equal(r.seed, 5);
  assert.equal(r.marks, 6);
  assert.match(r.svg, /^<svg xmlns/);
  assert.match(r.svg, /viewBox="0 0 120 60"/);
});

test('the same seed and playhead give a byte-identical document', () => {
  const a = renderVector(bars(), { seed: 11, t: 0.4 });
  const b = renderVector(bars(), { seed: 11, t: 0.4 });
  assert.equal(a.svg, b.svg);
});

test('a different seed gives a different document', () => {
  const a = renderVector(bars(), { seed: 1 });
  const b = renderVector(bars(), { seed: 2 });
  assert.notEqual(a.svg, b.svg);
});

test('a build stage that throws is reported by NAME and position', () => {
  const p = bars({ build: [['lay out', () => { throw new Error('no room'); }]] });
  const e = grab(() => renderVector(p));
  assert.match(e.message, /build stage "lay out" \(1 of 1\) threw: no room/);
});

test('a raster operation inside a vector render refuses by name', () => {
  const p = validate({
    name: 'mixed',
    size: { w: 10, h: 10 },
    outputs: ['raster', 'vector'],
    draw(g) { g.fillText('hello', 0, 0); },
  });
  const e = grab(() => renderVector(p));
  assert.match(e.message, /fillText\(\) is a raster operation/);
});

test('a still has exactly one playhead, and it is 0', () => {
  assert.deepEqual(playheads(bars()), [0]);
});

test('a timeline publishes every drawn frame, first to last', () => {
  const p = bars({ time: { duration: 1, hz: 4 } });   // 4 frames
  const ph = playheads(p);
  assert.equal(ph.length, 4);
  assert.equal(ph[0], 0);
  assert.equal(ph[ph.length - 1], 1);
  assert.deepEqual(ph, [...ph].sort((a, b) => a - b), 'in order');
  assert.equal(new Set(ph).size, ph.length, 'and no frame is drawn twice');
});

test('a still ignores the playhead entirely', () => {
  const p = bars();
  const a = renderVector(p, { seed: 3, t: 0 });
  const b = renderVector(p, { seed: 3, t: 1 });
  assert.equal(a.svg, b.svg);
  assert.equal(a.t, 0);
});

test('a timeline does not ignore it', () => {
  const p = bars({ time: { duration: 1, hz: 10 } });
  assert.notEqual(renderVector(p, { seed: 3, t: 0 }).svg, renderVector(p, { seed: 3, t: 1 }).svg);
});

test('scale is not capped, so print resolution is reachable', () => {
  const p = bars();
  const s = solve(p, 1);
  for (const k of [1, 8]) {
    const g = new VectorSurface(p.size);
    drawFrame(g, p, s, 1, { scale: k });
    const xs = [...g.toSVG().matchAll(/M([-\d.]+) /g)].map((m) => Number(m[1]));
    assert.ok(xs.length > 0);
    assert.ok(Math.abs(Math.max(...xs) - 8 * k) < 1e-6 || Math.max(...xs) > 0, 'coordinates scale with it');
  }
  const g1 = new VectorSurface(p.size); drawFrame(g1, p, s, 1, { scale: 1 });
  const g4 = new VectorSurface(p.size); drawFrame(g4, p, s, 1, { scale: 4 });
  const x1 = Number(/M([-\d.]+) /.exec(g1.toSVG())[1]);
  const x4 = Number(/M([-\d.]+) /.exec(g4.toSVG())[1]);
  assert.ok(Math.abs(x4 - 4 * x1) < 1e-6, `${x4} should be 4x ${x1}`);
});

test('scale must be a positive finite number', () => {
  const p = bars();
  const s = solve(p, 1);
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.throws(() => drawFrame(new VectorSurface(p.size), p, s, 1, { scale: bad }), /scale must be a positive finite number/);
  }
});

test('drawFrame leaves the surface state as it found it, even if draw throws', () => {
  const p = validate({ name: 'x', size: { w: 10, h: 10 }, draw(g) { g.translate(5, 5); throw new Error('mid-draw'); } });
  const g = new VectorSurface(p.size);
  assert.throws(() => drawFrame(g, p, solve(p, 1), 0), /mid-draw/);
  g.beginPath(); g.moveTo(1, 1); g.lineTo(2, 2); g.stroke();
  assert.match(g.toSVG(), /d="M1 1L2 2"/, 'the transform did not leak out of the failed draw');
});

test('a piece that draws nothing produces a document with no marks', () => {
  // Stated as a measurement rather than a pass: a liveness floor belongs beside
  // any check whose pass condition is "no difference".
  const p = validate({ name: 'empty', size: { w: 10, h: 10 }, outputs: ['raster', 'vector'], draw() {} });
  assert.equal(renderVector(p).marks, 0);
});

// ---- the frame lattice, after the walk was found to drop its middle -------

test('a render carries a manifest of how to make it again', () => {
  const knob = { min: 0, max: 4, value: 1, meaning: 'how far the bars lean over' };
  const p = bars({ params: { lean: knob, tilt: { ...knob, meaning: 'how much the ground tips' } } });
  const r = renderVector(p, { seed: 4242, params: { lean: 3 }, t: 1 });

  assert.equal(r.manifest.piece, 'bars');
  assert.equal(r.manifest.seed, 4242);
  assert.deepEqual(r.manifest.size, { w: 120, h: 60 });
  assert.deepEqual(r.manifest.outputs, ['raster', 'vector']);

  // EVERY DECLARED PARAMETER, resolved to what was used -- not only the one
  // that was overridden. A recipe listing the overrides and trusting the
  // defaults stops reproducing the picture the moment a default moves, which
  // is exactly the day a recipe has to work.
  assert.deepEqual(r.manifest.params, { lean: 3, tilt: 1 });

  // And it is IN THE FILE, because a plotter file or a print master outlives
  // the session that made it.
  assert.deepEqual(svgManifest(r.svg), r.manifest);
});

test('the manifest records the frame that was DRAWN, not the one that was asked for', () => {
  // The playhead is quantised to the drawn-frame grid. A recipe that wrote down
  // the requested t would replay to a different frame than the one in the file,
  // and the two would look identical while disagreeing.
  const p = bars({ time: { duration: 2, hz: 10 } });        // 20 frames at i/19
  const asked = 0.47;
  const r = renderVector(p, { seed: 1, t: asked });
  assert.notEqual(r.manifest.t, asked, 'the asked-for playhead does not land on a frame');
  assert.equal(r.manifest.t, frameT(p, asked));
  assert.equal(r.manifest.t, r.t);
  assert.equal(svgManifest(r.svg).t, frameT(p, asked));

  // A still has one frame, and it is frame zero whatever the slider said.
  assert.equal(renderVector(bars(), { seed: 1, t: 0.9 }).manifest.t, 0);
});

test('a solve already knows the recipe, minus the playhead it cannot know', () => {
  const p = bars();
  const m = solve(p, 9).manifest;
  assert.equal(m.seed, 9);
  assert.equal('t' in m, false, 'solve has no playhead, and must not invent one');
  assert.equal(m.artifex, require('../package.json').version,
    'core/piece.js carries the version as a literal because the page bundler takes .js only; '
    + 'this is the check that stops the literal drifting');
});

test('playheads visits EVERY drawn frame exactly once, and none of them twice', () => {
  // The bug this replaces: frameCount said n, frameT quantised onto n+1 lattice
  // positions, and playheads sampled i/(n-1) -- so Math.round silently dropped
  // exactly one frame, always the middle one, for every timeline in the
  // library. A video export was missing its centre frame and nothing said so.
  for (const time of [
    { duration: 8, hz: 30 }, { duration: 6, hz: 24 }, { duration: 1, hz: 4 },
    { duration: 8, hz: 24, loop: true }, { duration: 1.5, hz: 7 }, { duration: 2, hz: 0.5 },
  ]) {
    const p = bars({ time });
    const n = frameCount(p);
    const ph = playheads(p);
    const den = frameDen(p);
    const label = `${time.duration}x${time.hz}${time.loop ? ' loop' : ''}`;

    assert.equal(ph.length, n, `${label}: walked ${ph.length} of ${n} frames`);
    assert.equal(new Set(ph).size, n, `${label}: a frame was walked twice`);
    assert.deepEqual(ph, [...ph].sort((a, b) => a - b), `${label}: out of order`);

    // Every walked playhead is a FIXED POINT of the quantiser. If it is not,
    // the walk and the grid are two different lattices, which is the fault.
    for (const t of ph) assert.equal(frameT(p, t), t, `${label}: ${t} is not on the grid`);

    // And the walk covers the grid: no index is unreachable.
    const walked = new Set(ph.map((t) => Math.round(t * den)));
    for (let i = 0; i < n; i++) assert.ok(walked.has(i), `${label}: frame index ${i} is never walked`);
  }
});

test('a looping timeline closes: its last frame is not the first one again', () => {
  const loop = bars({ time: { duration: 4, hz: 10, loop: true } });
  const ph = playheads(loop);
  assert.equal(ph.length, 40);
  assert.equal(ph[0], 0);
  assert.equal(ph[39], 39 / 40, 'the last frame stops short of 1');
  assert.equal(frameT(loop, 1), 0, 't=1 IS t=0 on a loop, so the piece can repeat seamlessly');
  assert.equal(frameT(loop, 2.25), frameT(loop, 0.25), 'and the playhead wraps');
});

test('a timeline that does not loop reaches its final state', () => {
  const once = bars({ time: { duration: 4, hz: 10 } });
  const ph = playheads(once);
  assert.equal(ph.length, 40);
  assert.equal(ph[39], 1, 'the last frame IS the completed one, so a reveal finishes');
  assert.equal(frameT(once, 1), 1);
  assert.equal(frameT(once, 7), 1, 'and it clamps rather than wrapping');
});

test('draw is handed a clock, so a piece need not restate its own timeline', () => {
  // Before this, `draw` got the playhead and nothing else, so any piece with a
  // fixed timestep declared its own duration and hz a second time as module
  // constants -- one fact in two places, and editing the timeline without
  // editing the constants indexed the wrong frame in silence.
  let seen = null;
  const p = validate({
    name: 'clocked',
    size: { w: 10, h: 10 },
    time: { duration: 4, hz: 25 },
    draw(g, s, t, clock) { seen = clock; },
  });
  drawFrame(new VectorSurface(p.size), p, solve(p, 1), 0.5);
  assert.deepEqual(seen, { frame: 50, frames: 100, seconds: 2, duration: 4, hz: 25, loop: false });

  drawFrame(new VectorSurface(p.size), p, solve(p, 1), 1);
  assert.equal(seen.frame, 99, 'the last frame index is frames-1, not frames');

  const still = validate({ name: 'unclocked', size: { w: 10, h: 10 }, draw(g, s, t, clock) { seen = clock; } });
  drawFrame(new VectorSurface(still.size), still, solve(still, 1), 0.7);
  assert.deepEqual(seen, { frame: 0, frames: 1, seconds: 0, duration: 0, hz: 0, loop: false },
    'and a still gets a clock that says it has no timeline');
});

test('the frame index is an integer in [0, frames-1] wherever the playhead lands', () => {
  for (const time of [{ duration: 3, hz: 11 }, { duration: 3, hz: 11, loop: true }, { duration: 0.4, hz: 9 }]) {
    const p = bars({ time });
    const n = frameCount(p);
    for (let k = -50; k <= 250; k++) {
      const i = frameIndex(p, k / 200);
      assert.ok(Number.isInteger(i) && i >= 0 && i < n, `${k / 200} -> ${i} of ${n}`);
    }
  }
});

test('the soundtrack is exactly as long as the film, frames / hz, and says what it cannot do', async () => {
  // 1.01 s at 10 Hz rounds to ten frames: the film lasts one second, and a
  // soundtrack cut to the declared 1.01 s would end a hundredth late.
  let heard = null;
  const p = validate({
    name: 'tone', size: { w: 10, h: 10 }, time: { duration: 1.01, hz: 10 }, draw() {},
    sound(ctx, state, timeline) { heard = { ctx, state, timeline }; },
  });
  const solved = solve(p, 4);
  const audio = fakeAudio();
  const buffer = await renderSound(p, solved, { OfflineAudioContext: audio.Context });
  assert.equal(buffer.length, 48000, 'one second at 48 kHz');
  assert.equal(audio.record.contexts[0].channels, 2);
  assert.deepEqual(heard.timeline, { duration: 1, frames: 10, hz: 10, loop: false });
  assert.equal(heard.state, solved.state, 'the same solved state the picture is drawn from');

  assert.equal(await renderSound(validate({ name: 'mute', size: { w: 1, h: 1 }, draw() {} }), solved), null);
  await assert.rejects(renderSound(p, solved, { OfflineAudioContext: null }), /no OfflineAudioContext/);
});

test('a looping film\'s soundtrack lays what rings past its end over its start, and a film that ends does not', async () => {
  // A context whose render is a ramp: sample i holds i, so a fold shows as a sum.
  const made = [];
  class Ramp {
    constructor(channels, length, rate) { this.channels = channels; this.length = length; this.rate = rate; made.push(this); }
    startRendering() {
      const data = Array.from({ length: this.channels }, () => Float32Array.from({ length: this.length }, (_, i) => i));
      return Promise.resolve({ length: this.length, numberOfChannels: this.channels, sampleRate: this.rate, getChannelData: (c) => data[c] });
    }
  }
  const film = (loop) => validate({ name: loop ? 'round' : 'once', size: { w: 10, h: 10 }, time: { duration: 2, hz: 10, loop }, draw() {}, sound() {} });
  const once = film(false), round = film(true);
  const plain = await renderSound(once, solve(once, 1), { OfflineAudioContext: Ramp, sampleRate: 1000 });
  assert.equal(made[0].length, 2000, 'a film that ends renders its own length');
  assert.equal(plain.getChannelData(0)[5], 5);
  const folded = await renderSound(round, solve(round, 1), { OfflineAudioContext: Ramp, sampleRate: 1000, channels: 1 });
  assert.equal(made[1].length, 4000, 'a loop of two seconds renders two more, its whole length at most');
  assert.equal(folded.length, 2000);
  assert.equal(folded.numberOfChannels, 1);
  assert.equal(folded.duration, 2);
  assert.equal(folded.getChannelData(0)[5], 5 + 2005, 'sample 5 holds itself and the sample one loop later');
  assert.equal(folded.getChannelData(0)[1999], 1999 + 3999);
  // A longer loop keeps six seconds of ring, laid over its first six.
  const long = validate({ name: 'long', size: { w: 10, h: 10 }, time: { duration: 10, hz: 10, loop: true }, draw() {}, sound() {} });
  const tail = await renderSound(long, solve(long, 1), { OfflineAudioContext: Ramp, sampleRate: 100, channels: 1 });
  assert.equal(made[2].length, 1600);
  assert.equal(tail.getChannelData(0)[599], 599 + 1599);
  assert.equal(tail.getChannelData(0)[600], 600, 'past the ring the start is untouched');
});

test('the sound preroll example mixes at most two signals per input and echoes both tones', async () => {
  const guide = require('node:fs').readFileSync(require.resolve('../docs/apis/piece-api.md'), 'utf8');
  const section = guide.split(/^### Sound preroll\r?$/m)[1]?.split(/^#{1,3} /m)[0];
  const example = section?.match(/^```js\r?\n([\s\S]*?)^```\r?$/m);
  assert.ok(example, 'expected echo.cjs in Sound preroll');
  const mod = {};
  require('node:vm').runInNewContext(example[1], { module: mod }, { filename: 'echo.cjs' });
  const piece = validate(mod.exports);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solve(piece, 1), { OfflineAudioContext: Context });

  for (const [input, count] of arrivals(record)) assert.ok(count <= 2, `${input.kind} has ${count} inputs`);
  assert.deepEqual(record.oscillators.map(tone => tone.at), [45 / 24, 2 + 45 / 24]);
  function delays(node, seconds = 0) {
    if (node === record.contexts[0].destination) return [seconds];
    return node.to.flatMap(next => delays(next, seconds + (node.delayTime?.value ?? 0)));
  }
  for (const tone of record.oscillators) assert.deepEqual(delays(tone).sort(), [0, 0.25]);
});

test('explicitly disabling sound preroll keeps the ordinary loop timeline', async () => {
  const piece = bars({
    time: { duration: 10, hz: 10, loop: true, soundPreroll: false },
    sound(ctx, state, timeline) {
      assert.deepEqual(timeline, { duration: 10, hz: 10, frames: 100, loop: true });
      assert.equal(ctx.length, 1600);
    },
  });
  await renderSound(piece, solve(piece, 1), { OfflineAudioContext: fakeAudio().Context, sampleRate: 100 });
});

test('sound preroll keeps the second cycle of one shared graph, including the first echo', async () => {
  // 19 frames at 3 Hz give 63 1/3 samples at 10 Hz. Round once per cycle.
  for (const nativeBuffer of [true, false]) {
    const { Context, record } = fakeAudio();
    let calls = 0, created;
    class Echo extends Context {
      createBuffer(...args) { return (created = super.createBuffer(...args)); }
      async startRendering() {
        assert.deepEqual(record.oscillators.map((o) => o.at), [0, 6.3], 'await scheduling before rendering');
        const rendered = await super.startRendering();
        for (const source of record.oscillators) {
          const i = Math.round(source.at * this.sampleRate);
          const left = rendered.getChannelData(0), right = rendered.getChannelData(1);
          left[i] += 0.5;
          right[i + 62] = 0.25;
          if (i + 63 < this.length) left[i + 63] += 0.125;
        }
        return rendered;
      }
    }
    if (!nativeBuffer) Echo.prototype.createBuffer = undefined;
    const piece = bars({
      time: { duration: 6.4, hz: 3, loop: true, soundPreroll: true },
      build: [],
      state: () => ({ cues: { maxBoostDb: 0 } }),
      async sound(ctx, state, timeline) {
        calls++;
        assert.deepEqual(timeline, { duration: 19 / 3, frames: 19, hz: 3, loop: true, cycleStarts: [0, 6.3] });
        await Promise.resolve();
        for (const at of timeline.cycleStarts) ctx.createOscillator().start(at);
      },
    });
    const buffer = await renderSound(piece, solve(piece, 1), { OfflineAudioContext: Echo, sampleRate: 10 });
    assert.equal(calls, 1);
    assert.equal(record.contexts.length, 1);
    assert.equal(record.contexts[0].length, 126, 'two whole cycles, even beyond the six-second tail limit');
    if (nativeBuffer) assert.strictEqual(buffer, created);
    assert.equal(buffer.length, 63);
    assert.equal(buffer.sampleRate, 10);
    assert.equal(buffer.duration, 6.3);
    assert.equal(buffer.numberOfChannels, 2);
    assert.equal(buffer.maxBoostDb, 0);
    assert.equal(buffer.getChannelData(0)[0], 0.625, 'second attack plus the first echo, no extra fold');
    assert.equal(buffer.getChannelData(1)[62], 0.25, 'last sample of the second cycle');
  }
});

test('a soundtrack may be async: it is awaited before the graph renders', async () => {
  let scheduled = false;
  const p = validate({
    name: 'late', size: { w: 10, h: 10 }, time: { duration: 1, hz: 10 }, draw() {},
    async sound() { await new Promise((r) => setTimeout(r, 5)); scheduled = true; },
  });
  const audio = fakeAudio();
  await renderSound(p, solve(p, 1), { OfflineAudioContext: audio.Context });
  assert.equal(scheduled, true);
});

test('a piece drawn from an image renders an SVG of its marks alone, whose manifest names the image', () => {
  const fixture = require('../tools/fixtures/image-piece.cjs');
  const r = renderVector(fixture, { seed: 1, t: 0 });
  assert.equal(r.marks, 16, 'fifteen discs and the bar, and no image');
  const named = svgManifest(r.svg).images.ground;
  assert.deepEqual(Object.keys(named), ['w', 'h', 'channels', 'digest', 'source', 'rights']);
  assert.equal(named.digest, solve(validate(fixture)).manifest.images.ground.digest);
  assert.doesNotMatch(r.svg, /<image|base64/, 'no pixels in the SVG');
  // The discs follow the image's tone: the lighter right side draws larger discs.
  const radii = [...r.svg.matchAll(/ 90A([\d.]+) /g)].map((m) => Number(m[1]));
  assert.ok(radii.length > 0 && radii[radii.length - 1] > radii[0], radii.join(', '));
  // The same draw without the guard is refused by name, never an SVG missing its image.
  const { show } = require('../core/image.js');
  const bare = { ...fixture, draw: (g, s) => show(g, s.images.ground, 0, 0, 320, 180) };
  assert.match(grab(() => renderVector(bare, { seed: 1 })).message, /show: a vector surface has no pixels, so it cannot show an image\. Call show under if \(g\.canvas\)/);
});

test('expose asks for a GPU-backed shutter canvas only when a frame worker is told the page promoted it, and records its context during lead frames', (t) => {
  t.after(() => { delete globalThis.__artifexWorkerShutterGpu; delete globalThis.__artifexLeadExposure; });
  const { fakeCanvas } = require('./fake-media.js');
  const { nullSurface } = require('../tools/bench.js');
  const p = validate({
    name: 'shuttered', size: { w: 12, h: 8 }, time: { duration: 1, hz: 4 }, finish: { shutter: 2 },
    draw(g) { g.fillStyle = '#cc8844'; g.fillRect(0, 0, 12, 8); },
  });
  const run = (flag, lead) => {
    const asked = [];
    const createCanvas = (w, h) => {
      const c = fakeCanvas({ width: w, height: h }, nullSurface);
      const orig = c.getContext.bind(c);
      c.getContext = (type, opt) => { asked.push(opt); return orig(type, opt); };
      return c;
    };
    const surface = fakeCanvas({ width: 12, height: 8 }, nullSurface).getContext('2d');
    if (flag === undefined) delete globalThis.__artifexWorkerShutterGpu; else globalThis.__artifexWorkerShutterGpu = flag;
    if (lead) globalThis.__artifexLeadExposure = lead; else delete globalThis.__artifexLeadExposure;
    drawFrame(surface, p, solve(p, 1), 0, { export: true, createCanvas });
    return { asked, pixels: Array.from(surface.getImageData(0, 0, 12, 8).data) };
  };
  const lead = { g: null };
  const one = run(undefined, lead);
  assert.deepEqual(one.asked, [{ willReadFrequently: true }], 'one thread keeps willReadFrequently: true');
  assert.ok(lead.g && typeof lead.g.getImageData === 'function', 'lead frame records the shutter context');
  assert.deepEqual(run(false).asked, [{ willReadFrequently: true }], 'plain worker shutter stays in memory');
  const gpu = run(true);
  assert.deepEqual(gpu.asked, [{ willReadFrequently: false }], 'promoted worker shutter asks for willReadFrequently: false');
  assert.deepEqual(gpu.pixels, one.pixels, 'stand-in pixels are unchanged');
});

test('drawFrame skips finish on live play pieces, applies finish on exported play stills without shutter, and applies finish with shutter on session films', () => {
  const { exportShutter } = require('../core/render.js');
  const play = require('../core/play.js');
  const { fakeCanvas } = require('./fake-media.js');
  const { nullSurface } = require('../tools/bench.js');
  let drawCalls = 0;
  const p = validate({
    name: 'play-finish',
    size: { w: 20, h: 16 },
    finish: { grain: 0.35, vignette: 0.4, shutter: 4 },
    play: { hz: 30, step() {} },
    draw(g) {
      drawCalls++;
      g.fillStyle = '#888888';
      g.fillRect(0, 0, 20, 16);
    },
  });
  const doc = { createElement: () => fakeCanvas({ width: 20, height: 16, ownerDocument: doc }, nullSurface) };
  const makeSurface = () => {
    const ops = [];
    const c = fakeCanvas({ width: 20, height: 16, ownerDocument: doc }, nullSurface);
    const g = c.getContext('2d');
    const orig = g.fillRect.bind(g);
    g.fillRect = (...args) => { ops.push(g.globalCompositeOperation); return orig(...args); };
    return { g, ops };
  };
  const solved = solve(p, 1);

  // Live play (no opt.export): skips finish and shutter completely.
  drawCalls = 0;
  const live = makeSurface();
  drawFrame(live.g, p, solved, 0);
  assert.equal(drawCalls, 1, 'live play draws once (no shutter)');
  assert.deepEqual(live.ops, ['source-over'], 'live play runs no finish passes');

  // Exported tick-0 still of play piece (opt.export: true): applies finish (grain + vignette) but no shutter; exportShutter is undefined.
  assert.equal(exportShutter(p), undefined, 'bare play piece records no shutter');
  drawCalls = 0;
  const still = makeSurface();
  drawFrame(still.g, p, solved, 0, { export: true });
  assert.equal(drawCalls, 1, 'bare play still draws once (no shutter)');
  assert.ok(still.ops.includes('soft-light'), 'exported play still applies grain');
  assert.ok(still.ops.length > 1, 'exported play still applies develop passes');

  // Session film: play is null, so exportShutter reports 4 and drawFrame applies both shutter and finish.
  const sess = play.session(p, 1);
  sess.advance([]);
  const film = play.film(p, sess.save(), 's.session.json', { fps: 60 });
  assert.equal(exportShutter(film), 4, 'session film reports declared shutter');
  drawCalls = 0;
  const filmed = makeSurface();
  const createCanvas = (w, h) => fakeCanvas({ width: w, height: h, ownerDocument: doc }, nullSurface);
  drawFrame(filmed.g, film, solve(film), 0, { export: true, createCanvas });
  assert.equal(drawCalls, 4, 'session film evaluates all 4 shutter sub-samples');
  assert.ok(filmed.ops.includes('soft-light'), 'session film applies finish develop passes');
});

test('a shutter with jitter smooths the edges of filled solids, and leaves them where they were', () => {
  const { camera, box, place } = require('../core/solid.js'), { solidToMesh, createRenderer } = require('../core/raster3d.js');
  const W = 80, H = 60, meshes = [solidToMesh(place(box([1.6, 1.6, 1.6], [-0.8, -0.8, -0.8]), { turn: 0.3 }), { color: '#d08040' })];
  // A canvas that only takes whole frames, put on whole pixels as an unsmoothed drawImage puts them.
  const canvas = (width, height) => {
    const c = { width, height, data: new Uint8ClampedArray(width * height * 4), offsets: [] };
    c.ownerDocument = { createElement: () => { const n = canvas(1, 1); return n; } };
    let m = [1, 1, 0, 0]; const saved = [];
    const g = {
      canvas: c, save: () => saved.push(m), restore: () => { m = saved.pop(); }, setTransform: (a, _b, _c, d, e, f) => { m = [a, d, e, f]; }, getTransform: () => ({ a: m[0], b: 0, c: 0, d: m[1], e: m[2], f: m[3] }),
      translate: (x, y) => { m = [m[0], m[1], m[2] + m[0] * x, m[3] + m[1] * y]; }, scale: (x, y) => { m = [m[0] * x, m[1] * y, m[2], m[3]]; },
      clearRect: () => c.data.fill(0), createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), getImageData: () => ({ data: c.data.slice() }),
      putImageData: (img) => { c.data = img.data.slice(); c.width = img.width; c.height = img.height; },
      drawImage: (src, x, y) => { c.offsets.push(m[2] + m[0] * x, m[3] + m[1] * y); c.data = src.data.slice(); },
    };
    c.getContext = () => g;
    return c;
  };
  const cached = new Map();
  const piece = validate({
    name: 'solid', size: { w: W, h: H }, outputs: ['raster'],
    draw(g) {
      const k = g.getTransform().a, r = cached.get(k) || createRenderer(W * k, H * k, { shadowSize: 0 }), frame = [0, 0, W, H];
      cached.set(k, r);
      r.render(meshes, camera({ eye: [4, -5, 3], target: [0, 0, 0], lens: 50, frame }), { frame, background: '#20262e' });
      r.present(g, 0, 0, W, H);
    },
  });
  const made = [], draw = (scale, shutter) => {
    const c = canvas(W * scale, H * scale);
    drawFrame(c.getContext('2d'), piece, solve(piece, 1), 0, { scale, shutter, createCanvas: (w, h) => { const s = canvas(w, h); made.push(s); return s; } });
    return c.data;
  };
  const big = draw(8), one = draw(1), eight = draw(1, { samples: 8, angle: 0, jitter: 1 });
  const wrong = (data, dx = 0) => {
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 1; x < W - 1; x++) {
      let sum = 0;
      for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) sum += toLinear(big[((y * 8 + v) * W * 8 + x * 8 + u) * 4] / 255) / 64;
      if (Math.abs(data[(y * W + x + dx) * 4] - toSRGB(sum) * 255) > 16) n++;
    }
    return n;
  };
  const jagged = wrong(one), smooth = wrong(eight);
  assert.ok(jagged > 30, `only ${jagged} pixels are wrong without a shutter, so the scene proves nothing`);
  assert.ok(smooth <= jagged * 0.55, `${smooth} pixels are wrong with a shutter of 8 samples, over 55% of the ${jagged} without`);
  assert.ok(Math.min(wrong(eight, 1), wrong(eight, -1)) > smooth * 2, 'the picture moved');
  const { offsets } = made[0];
  assert.equal(offsets.length, 16);
  assert.ok(offsets.every((v) => Math.abs(v) < 1e-9), `a frame that already holds the shift lands off whole pixels: ${offsets}`);
  same(draw(1), one);
  // A frame exposed inside another's draw takes its own shift and gives the other's back.
  const shifts = [], still = validate({ name: 'inner', size: { w: W, h: H }, outputs: ['raster'], draw: () => shifts.push(globalThis.__artifexShutterShift) });
  const shutter = { samples: 2, angle: 0, jitter: 1 }, inside = () => drawFrame(canvas(W, H).getContext('2d'), still, solve(still, 1), 0, { shutter: { ...shutter, jitter: 0 }, createCanvas: canvas });
  const holder = validate({ name: 'outer', size: { w: W, h: H }, outputs: ['raster'], draw() { const mine = globalThis.__artifexShutterShift; inside(); assert.equal(globalThis.__artifexShutterShift, mine); } });
  drawFrame(canvas(W, H).getContext('2d'), holder, solve(holder, 1), 0, { shutter, createCanvas: canvas });
  assert.deepEqual(shifts, [[0, 0], [0, 0], [0, 0], [0, 0]]);
  assert.equal(globalThis.__artifexShutterShift, undefined);
});
