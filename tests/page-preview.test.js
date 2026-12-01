'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fakePage } = require('./fake-media.js');

function registry(module) {
  module.exports = {
    pixels: { name: 'pixels', size: { w: 80, h: 40 }, seed: 1, time: { duration: 2, hz: 10 },
      params: { amount: { min: 0, max: 1, value: 0.5, meaning: 'changes the amount of ink' } },
      preview: { kind: 'webgpu-pixels', wgsl: 'shader fixture', uniforms: () => [] },
      draw(g, s, t) { g.fillRect(s.seed, t, s.params.amount, 1); } },
    still: { name: 'still', size: { w: 80, h: 40 }, draw(g) { g.fillRect(0, 0, 10, 10); } },
  };
}

function previewModule(module) {
  module.exports = { createPreview(options) {
    const session = {
      disposed: false, onLoss: options.onLoss,
      dispose() { this.disposed = true; },
      draw(p, s, t, w, h, hooks) {
        return new Promise((resolve, reject) => {
          window.requests.push({ seed: s.seed, t, w, h, session, reject,
            finish() {
              if (!hooks.isCurrent()) { resolve({ stale: true }); return; }
              hooks.present({ seed: s.seed, t });
              resolve({ stale: false, t: window.__artifex.piece.frameT(p, t), totalMs: 2 });
            },
          });
        });
      },
    };
    window.sessions.push(session);
    return session;
  } };
}

function page() {
  const activity = { cpu: [], gpu: [], saved: [] };
  // Every element is the shared stand-in canvas; a CPU frame is recorded by its
  // rectangle fills and a GPU frame by the image drawn onto it.
  const p = fakePage({
    modules: { 'examples/index.js': registry, 'core/webgpu-preview.js': previewModule },
    width: 80, height: 40, window: { requests: [], sessions: [] }, downloads: activity.saved,
    onContext(g) {
      const { fillRect } = g;
      g.fillRect = function (...args) { activity.cpu.push(args); return fillRect.apply(this, args); };
      g.drawImage = (image) => activity.gpu.push(image);
    },
  });
  return { api: p.api, requests: p.window.requests, sessions: p.window.sessions, elements: p.elements, frames: p.frames, activity, png: p.png };
}

const tick = () => new Promise(setImmediate);

test('page keeps CPU default, preview opt-in, and PNG on the reference renderer', async () => {
  const p = page();
  assert.equal(p.api.read().preview.mode, 'cpu');
  assert.equal(p.requests.length, 0);
  const pending = p.api.setPreview('gpu');
  p.requests[0].finish(); await pending;
  assert.equal(p.api.read().preview.status, 'active');
  assert.equal(p.activity.gpu.length, 1);
  const count = p.activity.cpu.length;
  p.png.onclick();
  assert.equal(p.activity.cpu.length, count + 1, 'PNG redraws with the CPU');
  await tick();
  assert.equal(p.activity.saved[0], 'pixels-1@1x.png');
  assert.equal('preview' in p.api.manifest(), false, 'reference recipes do not claim GPU identity');
  p.api.select('still');
  assert.equal(p.elements.get('previewGroup').hidden, true);
  assert.equal(p.api.read().preview.mode, 'cpu');
  assert.throws(() => p.api.setPreview('gpu'), /no GPU preview/);
});

test('page coalesces rapid seed and playhead changes and presents only the latest recipe', async () => {
  const p = page(), pending = p.api.setPreview('gpu');
  p.api.setSeed(2); p.api.setT(0.5); p.api.setSeed(3);
  assert.equal(p.requests.length, 1, 'only one frame is in flight');
  p.requests[0].finish(); await tick();
  assert.equal(p.activity.gpu.length, 0, 'old recipe is never presented');
  assert.equal(p.requests.length, 2, 'intermediate requests are replaced');
  assert.equal(p.requests[1].seed, 3);
  assert.equal(p.requests[1].t, 0.5);
  p.requests[1].finish(); await pending;
  assert.equal(p.activity.gpu.length, 1);
  assert.equal(p.api.read().preview.presented.seed, 3);
  assert.equal(p.api.read().preview.presented.t, p.api.manifest().t);
});

test('page ignores stale frame completions and device loss from an old piece', async () => {
  const p = page(), pending = p.api.setPreview('gpu');
  const old = p.sessions[0];
  p.api.select('still');
  old.onLoss('old device lost');
  p.requests[0].finish(); await pending;
  assert.equal(old.disposed, true);
  assert.equal(p.activity.gpu.length, 0);
  assert.equal(p.api.read().name, 'still');
  assert.equal(p.api.read().preview.status, 'reference');
  assert.equal(p.api.read().error, null);
});

test('page GPU failure restores the current CPU frame and allows an explicit retry', async () => {
  const p = page(), pending = p.api.setPreview('gpu');
  p.api.setSeed(9);
  p.requests[0].reject(new Error('adapter failed')); await pending;
  assert.equal(p.api.read().preview.status, 'fallback');
  assert.equal(p.api.read().preview.presented.seed, 9);
  assert.match(p.elements.get('previewStatus').textContent, /Choose GPU preview to retry/);
  assert.equal(p.elements.get('previewMode').value, 'cpu');
  const retry = p.api.setPreview('gpu');
  p.requests[1].finish(); await retry;
  assert.equal(p.api.read().preview.status, 'active');
  assert.equal(p.sessions.length, 2);
  p.sessions[1].onLoss('device removed');
  assert.equal(p.api.read().preview.status, 'fallback');
  assert.equal(p.api.read().preview.presented.seed, 9);
});

test('page playback waits for GPU completion and pause prevents an obsolete transport restart', async () => {
  const p = page(), ready = p.api.setPreview('gpu');
  p.requests[0].finish(); await ready;
  p.elements.get('play').onclick();
  assert.equal(p.requests.length, 2);
  assert.equal(p.frames.size, 0, 'GPU frame is allowed to finish without new animation requests');
  p.requests[1].finish(); await tick();
  assert.equal(p.frames.size, 1);
  const next = [...p.frames.values()][0]; p.frames.clear(); next(200);
  assert.equal(p.requests.length, 3);
  p.elements.get('play').onclick();
  p.requests[2].finish(); await tick();
  assert.equal(p.frames.size, 0, 'paused transport stays paused after late completion');
});

// Two pieces of the same three stages, one declaring the params each stage reads and
// one declaring nothing. Each stage records its name in window.runs and the draw
// shows what the stages made, so a rebuilt picture can be told from a reused one.
function layers(module) {
  const knob = (value) => ({ min: 0, max: 1, value, meaning: 'changes how much ink goes on' });
  const stage = (name, reads, all) => [name, (s) => {
    window.runs.push(name);
    s[name] = s.seed * 100 + (all ? s.params.a + s.params.b : reads.reduce((sum, k) => sum + s.params[k], 0)) + (s.box ? s.box.w : 0);
  }];
  const piece = (name, declare) => ({
    name, size: { w: 80, h: 40 }, seed: 3, boxes: { w: [40, 160], h: [20, 80] },
    params: { a: knob(0.5), b: knob(0.25) },
    build: [
      declare ? stage('base', [], false).concat([[]]) : stage('base', [], true),
      declare ? stage('mid', ['a'], false).concat([['a']]) : stage('mid', ['a'], true),
      declare ? stage('top', ['b'], false).concat([['b']]) : stage('top', ['b'], true),
    ],
    draw(g, s) { g.fillRect(s.base, s.mid, s.top, s.params.a + s.params.b); },
  });
  module.exports = { declared: piece('declared', true), plain: piece('plain', false), still: { name: 'still', size: { w: 80, h: 40 }, draw(g) { g.fillRect(0, 0, 10, 10); } } };
}

/** The page over `layers`, with each stage run noted in `runs` and each rectangle drawn in `drawn`. */
function layersPage() {
  const drawn = [], runs = [];
  const p = fakePage({
    modules: { 'examples/index.js': layers }, width: 80, height: 40, window: { runs },
    onContext(g) {
      const { fillRect } = g;
      g.fillRect = function (...args) { drawn.push(args); return fillRect.apply(this, args); };
    },
  });
  const slider = (i) => p.elements.get('params').children[3 * i + 2];
  const move = (i, value) => { slider(i).value = value; slider(i).oninput(); };
  return { ...p, drawn, runs, move, ran: () => runs.splice(0).join(' ') };
}

test('page moves a slider by building again only from the first stage that reads it, and draws what a full build draws', () => {
  const p = layersPage();
  assert.equal(p.ran(), 'base mid top', 'the first build runs every stage');
  p.move(0, 0.9);
  assert.equal(p.ran(), 'mid top', 'a reads the second stage and the one after it');
  p.move(1, 0.75);
  assert.equal(p.ran(), 'top', 'b is read by the last stage alone');
  p.move(0, 0.6);
  p.move(0, 0.7);
  assert.equal(p.ran(), 'mid top mid top');
  // The same two values on a fresh page, straight to them, draw the same marks.
  const fresh = layersPage();
  fresh.move(0, 0.7);
  fresh.move(1, 0.75);
  assert.deepEqual(p.drawn.at(-1), fresh.drawn.at(-1));
  assert.notDeepEqual(p.drawn.at(-1), p.drawn[0], 'and the sliders did move the picture');
  // The three pins of each slider, with the other where it stands.
  const at = { a: 0.7, b: 0.75 };
  for (const [i, k] of [[0, 'a'], [1, 'b']]) {
    for (const v of [0, 1, 0.5]) {
      p.move(i, v);
      at[k] = v;
      const straight = layersPage();
      straight.move(0, at.a);
      straight.move(1, at.b);
      assert.deepEqual(p.drawn.at(-1), straight.drawn.at(-1), `${k} at ${v}`);
    }
  }
});

test('page builds every stage again for a new piece, a new seed or a new box, and for a piece that declares nothing', () => {
  const p = layersPage();
  p.move(0, 0.9);
  p.ran();
  p.api.select('still');
  p.api.select('declared');
  assert.equal(p.ran(), 'base mid top', 'selecting a piece starts from nothing');
  p.api.setSeed(5);
  assert.equal(p.ran(), 'base mid top', 'another seed');
  p.move(1, 0.5);
  assert.equal(p.ran(), 'top');
  p.api.setBox(120, 60);
  assert.equal(p.ran(), 'base mid top', 'another box');
  p.move(0, 0.1);
  assert.equal(p.ran(), 'mid top');
  assert.equal(p.drawn.at(-1)[0], 5 * 100 + 120, 'recomposed for the box, as a full build is');
  p.api.setBox(40, 20);
  p.api.select('plain');
  p.ran();
  p.move(1, 0.9);
  assert.equal(p.ran(), 'base mid top', 'a piece that declares nothing builds every stage, as before');
  p.move(0, 0.9);
  assert.equal(p.ran(), 'base mid top');
});
