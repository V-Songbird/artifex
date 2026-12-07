'use strict';

// The page's play mode on a stand-in page: ticks paced by real time with a
// catch-up cap, a hidden page that holds its tick, pointer and key input
// normalised and logged by tick, restart, save session, the describe live
// region, live-session PNG/SVG/film exports with pause/resume, and a saved
// session's film taking the piece's place.

const test = require('node:test');
const assert = require('node:assert/strict');
const { fakePage } = require('./fake-media.js');

function registry(module) {
  module.exports = {
    game: {
      name: 'game', size: { w: 80, h: 60 }, seed: 3,
      state: () => ({ inputs: [] }),
      play: {
        step(s, inputs, tick) { for (const e of inputs) s.inputs.push({ tick, ...e }); },
        describe: (s) => s.inputs.length + ' inputs so far',
      },
      draw(g, s, t) { g.fillRect(0, 0, 10 + s.inputs.length, 10 + t); },
    },
  };
}

function openGame(modules = { 'examples/index.js': registry }) {
  // The page's clock, which a test moves by hand.
  const clock = { now: 0 };
  const page = fakePage({
    modules,
    // The canvas shows at twice its design box, so a press is halved into design units.
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 10, top: 20, width: 160, height: 120 }), focus() {} }),
    now: () => clock.now,
  });
  return { ...page, clock, c: page.elements.get('c'), el: (id) => page.document.getElementById(id) };
}

const press = (kind, x, y, more = {}) => ({ clientX: x, clientY: y, isPrimary: true, pointerId: 1, preventDefault() {}, ...more });
const key = (k, more = {}) => ({ key: k, preventDefault() {}, ...more });
// The page runs in its own realm, so what it hands back is compared as plain data.
const plain = (v) => JSON.parse(JSON.stringify(v));

test('a piece with play ticks at its rate, hands each tick the inputs that landed in it, and logs them in design units', () => {
  const { api, c, frame, el, png } = openGame();
  assert.deepEqual(plain(api.read().play), { tick: 0, hz: 60, inputs: 0, describe: '0 inputs so far', cues: 0, heard: 0, sounding: 0, dropped: 0, sound: null, reducedMotion: false });
  assert.equal(el('playGroup').hidden, false);
  assert.equal(el('describe').textContent, '0 inputs so far');
  // Live exports, restart and save session are on; SVG stays off for raster-only game.
  assert.equal(png.disabled, false);
  assert.equal(el('svg').disabled, true);
  assert.equal(el('film1').disabled, false);
  assert.equal(el('film2').disabled, false);
  assert.equal(el('video').disabled, false);
  assert.equal(el('saveSession').disabled, false);
  assert.equal(c.attributes.role, 'application');
  frame(50);
  assert.equal(api.read().play.tick, 3);
  c.onpointerdown(press('down', 50, 50));
  c.onpointermove(press('move', 60, 60));
  c.onpointermove(press('move', 90, 80));
  // A second finger is not the pointer.
  c.onpointerdown(press('down', 0, 0, { isPrimary: false }));
  frame(70);
  c.onkeydown(key('ArrowLeft'));
  c.onkeydown(key('ArrowLeft', { repeat: true }));
  c.onkeydown(key('s', { ctrlKey: true }));
  c.onkeydown(key('Tab'));
  c.onkeydown(key('Shift'));
  c.onkeyup(key('ArrowLeft'));
  frame(90);
  assert.equal(api.read().play.tick, 5);
  assert.deepEqual(plain(api.saveSession().log), [
    [4, 'down', 20, 15], [4, 'move', 40, 30],
    [5, 'key', 'ArrowLeft', true], [5, 'key', 'ArrowLeft', false],
  ]);
  assert.equal(el('describe').textContent, '4 inputs so far');
  assert.equal(el('tickread').textContent, 'tick 5, 4 inputs');
});

test('a stall plays at most four ticks, and a hidden page advances none', () => {
  const { api, frame, document } = openGame();
  frame(50);
  assert.equal(api.read().play.tick, 3);
  frame(10000);
  assert.equal(api.read().play.tick, 7, 'a ten-second stall replayed as a burst');
  document.hidden = true;
  frame(20000);
  frame(30000);
  assert.equal(api.read().play.tick, 7, 'a hidden page advanced the session');
  document.hidden = false;
  frame(30050);
  assert.equal(api.read().play.tick, 10, 'the time the page was hidden reached the session');
});

test('a page hidden with no animation frames at all holds its tick from the moment it hides until it shows again', () => {
  const { api, frame, document, clock } = openGame();
  frame(50);
  assert.equal(api.read().play.tick, 3);
  // A real browser runs no frame while hidden: only the visibility events mark the gap.
  clock.now = 50;
  document.hidden = true;
  document.onvisibilitychange();
  clock.now = 60000;
  document.hidden = false;
  document.onvisibilitychange();
  frame(60000);
  assert.equal(api.read().play.tick, 3, 'the hidden minute reached the session as a burst on return');
  frame(60050);
  assert.equal(api.read().play.tick, 6);
});

test('a step that throws stops play with the error shown, and save session keeps every tick played before it', () => {
  function throwing(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 80, h: 60 }, seed: 3, state: () => ({ n: 0 }),
        play: { step(s, inputs, tick) { if (tick === 3) throw new Error('board on fire'); s.n = tick; } },
        draw(g, s) { g.fillRect(0, 0, s.n, 1); },
      },
    };
  }
  const { api, c, frame, el } = openGame({ 'examples/index.js': throwing });
  c.onpointerdown(press('down', 30, 40));
  frame(30);
  assert.equal(api.read().play.tick, 1);
  frame(40);
  assert.equal(api.read().play.tick, 2);
  c.onpointerdown(press('down', 50, 50));
  frame(55);
  assert.equal(api.read().play.tick, 2);
  assert.equal(el('err').textContent, 'Play stopped at tick 2: board on fire. Save session keeps the ticks played so far.');
  const saved = plain(api.saveSession());
  // The press that landed in the failed tick is not in the log, so the file runs again cleanly.
  assert.deepEqual(saved.log, [[1, 'down', 10, 10]]);
  assert.equal(saved.ticks, 2);
  assert.equal(api.play.rerun(api.examples.game, saved).tick, 2);
  frame(500);
  assert.equal(api.read().play.tick, 2, 'play went on after the step threw');
});

test('a describe that throws stops play with its error shown', () => {
  function telling(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 80, h: 60 }, state: () => ({}),
        play: { step() {}, describe() { throw new Error('no words'); } },
        draw(g) { g.fillRect(0, 0, 1, 1); },
      },
    };
  }
  const { api, el } = openGame({ 'examples/index.js': telling });
  assert.equal(el('err').textContent, 'play.describe threw at tick 0: no words');
  assert.equal(api.read().play.tick, 0);
});

test('the page plays each cue live once, after the first gesture made its context, and plays the session under reduced motion when asked', () => {
  const { fakeAudio } = require('./fake-media.js');
  const { Context, record } = fakeAudio();
  class Live extends Context {
    constructor() { super(2, 0, 48000); Object.assign(this, { state: 'suspended', currentTime: 2, baseLatency: 0.01 }); }
    resume() { this.state = 'running'; }
  }
  const drawn = [];
  function knocking(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 80, h: 60 }, state: () => ({ cues: { sounds: [] } }),
        play: {
          step(s, inputs, tick) {
            for (const e of inputs) if (e.kind === 'down') s.cues.sounds.push({ tick, name: 'knock ' + tick, impact: { modes: [[500, 0.2, 1]] }, wet: 0.3 });
          },
        },
        draw(g, s, t, clock) { globalThis.drawn.push(clock.reducedMotion); g.fillRect(0, 0, 1, 1); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': knocking }, now: () => clock.now,
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }), focus() {} }),
    window: { matchMedia: (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) },
    globals: { AudioContext: Live, drawn },
  });
  const { api, frame } = page, c = page.elements.get('c');
  const read = () => plain(api.read().play);
  assert.equal(read().sound, null, 'no context before a gesture');
  assert.equal(read().reducedMotion, true);
  assert.equal(drawn.every((r) => r === true) && drawn.length > 0, true);
  c.onpointerdown(press('down', 10, 10));
  frame(clock.now = 20);
  assert.deepEqual([read().cues, read().heard, read().sound], [1, 1, 'running']);
  const knocks = () => record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.equal(knocks().length, 1);
  assert.ok(Math.abs(knocks()[0].at - 2.01) < 1e-9, 'played at once, after the output latency');
  assert.equal(record.nodes.filter((n) => n.kind === 'convolver').length, 1);
  // Later ticks play nothing again; a second press plays one more, into the same room.
  frame(clock.now = 60);
  assert.equal(knocks().length, 1);
  c.onpointerdown(press('down', 20, 20));
  frame(clock.now = 80);
  assert.equal(knocks().length, 2);
  assert.equal(record.nodes.filter((n) => n.kind === 'convolver').length, 1);
  assert.equal(JSON.parse(JSON.stringify(api.saveSession())).reducedMotion, true);
});

test('the page re-runs its own saved session to the same state, and restart plays again from tick 0', () => {
  const { api, c, frame, el, downloads } = openGame();
  const ticks = [];
  api.onTick((s) => ticks.push(s.tick));
  c.onpointerdown(press('down', 30, 40));
  frame(50);
  c.onkeydown(key('Enter'));
  frame(100);
  assert.deepEqual(ticks, [1, 2, 3, 4, 5, 6]);
  const saved = JSON.parse(JSON.stringify(api.saveSession()));
  assert.equal(saved.ticks, 6);
  assert.equal(saved.seed, 3);
  const again = api.play.rerun(api.examples.game, saved);
  assert.equal(again.tick, 6);
  assert.deepEqual(JSON.parse(JSON.stringify(again.state.inputs)), [
    { tick: 1, kind: 'down', x: 10, y: 10 }, { tick: 4, kind: 'key', key: 'Enter', down: true },
  ]);
  el('saveSession').onclick();
  assert.deepEqual(downloads, ['game-3.session.json']);
  el('restart').onclick();
  assert.deepEqual(plain(api.read().play), { tick: 0, hz: 60, inputs: 0, describe: '0 inputs so far', cues: 0, heard: 0, sounding: 0, dropped: 0, sound: null, reducedMotion: false });
  api.onTick(null);
  frame(200);
  assert.deepEqual(ticks, [1, 2, 3, 4, 5, 6]);
});

test('a saved session\'s film takes its piece\'s place: one frame a tick, and a manifest naming the session', () => {
  const { api, c, frame, png } = openGame();
  c.onpointerdown(press('down', 30, 40));
  frame(50);
  frame(100);
  const saved = JSON.parse(JSON.stringify(api.saveSession()));
  assert.deepEqual(plain(api.session(saved, 'game-3.session.json')), { piece: 'game', ticks: 6, hz: 60, frames: 7 });
  api.select('game');
  const read = api.read();
  assert.equal(read.play, null);
  assert.equal(read.frames, 7);
  assert.equal(png.disabled, false);
  api.setT(1);
  const m = api.manifest();
  assert.deepEqual(plain(m.session), { hz: 60, ticks: 6, digest: api.play.digest(saved.log), file: 'game-3.session.json' });
  assert.equal(m.t, 1);
  // A second session replaces the first, from the piece's own declaration.
  assert.equal(api.session({ ...saved, ticks: 8 }, 'b.session.json').frames, 9);
  assert.throws(() => api.session({ ...saved, piece: 'other' }), /session: this page has no piece named "other"/);
  assert.throws(() => api.session({ ...saved, hz: 30 }), /session: the session ticks 30 times a second and game ticks 60/);
});

test('a --player page opens in the live player, toggles the studio panel and back while keeping a live play session, and shows cursor: pointer in both views', () => {
  const vm = require('node:vm');
  const { html, bundle } = require('../tools/build-page.js');
  const rawHtml = html(bundle(), { player: true });
  assert.match(rawHtml, /<body class="player">/);
  assert.match(rawHtml, /canvas\[role=application\]\s*\{[^}]*cursor:\s*pointer;/, 'interactive canvas shows pointer cursor in studio and player views');

  const clock = { now: 0 };
  const urls = [];
  const elements = new Map(), frames = new Map();
  let nextId = 0;
  const { fakeCanvas } = require('./fake-media.js');
  const { nullSurface } = require('../tools/bench.js');
  const makeEl = (tag) => fakeCanvas({
    tag, children: [], dataset: {}, textContent: '', value: '', width: 80, height: 60, style: {},
    classList: {
      set: new Set(tag === 'body' ? ['player'] : []),
      add(k) { this.set.add(k); },
      remove(k) { this.set.delete(k); },
      toggle(k, on) { if (on === undefined ? !this.set.has(k) : on) this.set.add(k); else this.set.delete(k); },
    },
    appendChild(ch) { this.children.push(ch); },
    setAttribute(k, v) { (this.attributes ||= {})[k] = String(v); },
    removeAttribute(k) { if (this.attributes) delete this.attributes[k]; },
    focus() { this.focused = true; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }),
  }, nullSurface);
  const pngBtn = makeEl('button');
  pngBtn.dataset.png = '1';
  const body = makeEl('body');
  const sandbox = {
    window: { innerWidth: 320, innerHeight: 240, devicePixelRatio: 1, addEventListener() {} },
    Blob,
    document: {
      body,
      getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl(id === 'c' ? 'canvas' : 'div')); return elements.get(id); },
      createElement: makeEl,
      querySelectorAll: () => [pngBtn],
    },
    history: { replaceState(_s, _u, url) { urls.push(url); } },
    location: { search: '' },
    performance: { now: () => clock.now },
    requestAnimationFrame(cb) { frames.set(++nextId, cb); return nextId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    setTimeout(cb) { cb(); },
  };
  const script = html(bundle() + `\n__def("examples/index.js", ${registry.toString()});`, { player: true }).match(/<script>([\s\S]*)<\/script>/)[1];
  vm.runInNewContext(script, sandbox);
  const api = sandbox.window.__artifex;
  const stepFrame = (tMs) => { clock.now = tMs; const list = [...frames.values()]; frames.clear(); list.forEach((cb) => cb(tMs)); };

  assert.equal(api.read().player, true, 'opens in live player by default');
  assert.equal(body.classList.set.has('player'), true);
  assert.equal(elements.get('studioOpen').hidden, false);

  const c = elements.get('c');
  c.onpointerdown(press('down', 20, 30));
  stepFrame(50);
  c.onkeydown(key('ArrowRight'));
  stepFrame(100);
  assert.equal(api.read().play.tick, 6);
  assert.equal(api.read().play.inputs, 2);

  // Open the studio panel via #studioOpen: session ticks and log survive intact.
  elements.get('studioOpen').onclick();
  assert.equal(api.read().player, false);
  assert.equal(body.classList.set.has('player'), false);
  assert.equal(elements.get('studioOpen').hidden, true);
  assert.equal(api.read().play.tick, 6);
  assert.equal(api.read().play.inputs, 2);
  assert.match(urls.at(-1), /player=0/);

  // Continue playing in studio view, then return to live player via #playerLink: session still survives.
  c.onpointerdown(press('down', 40, 20));
  stepFrame(150);
  assert.equal(api.read().play.tick, 9);
  assert.equal(api.read().play.inputs, 3);
  elements.get('playerLink').onclick({ button: 0, preventDefault() {} });
  assert.equal(api.read().player, true);
  assert.equal(body.classList.set.has('player'), true);
  assert.equal(elements.get('studioOpen').hidden, false);
  assert.equal(api.read().play.tick, 9);
  assert.equal(api.read().play.inputs, 3);
  assert.doesNotMatch(urls.at(-1), /player=/);
});

test('a piece declaring play.targets toggles cursor over targets, passes clock.focus without a page ring, preserves AT button focus across moving targets, and activates at live coordinates', () => {
  const seenFocus = [];
  function targetedRegistry(module) {
    module.exports = {
      targeted: {
        name: 'targeted', size: { w: 100, h: 80 }, seed: 1,
        state: () => ({ hits: [] }),
        play: {
          hz: 20,
          targets(st, t) {
            return [
              { name: 'pad', label: 'Moving pad', x: 10 + t * 20, y: 10, w: 30, h: 30 },
              { name: 'btn', label: 'Action button', cx: 75, cy: 50, r: 15 },
            ];
          },
          step(st, inputs, tick) {
            for (const e of inputs) if (e.kind === 'down') st.hits.push({ tick, target: e.target, x: e.x, y: e.y });
          },
        },
        draw(g, st, t, clock) {
          globalThis.seenFocus.push(clock.focus);
          g.fillRect(0, 0, 10 + st.hits.length, 10);
        },
      },
      occluded: {
        name: 'occluded', size: { w: 100, h: 100 }, seed: 1,
        state: () => ({ hits: [] }),
        play: {
          hz: 20,
          targets: () => [
            { name: 'panel', label: 'Panel', x: 0, y: 0, w: 100, h: 100 },
            { name: 'buried', label: 'Buried', x: 45, y: 45, w: 10, h: 10 },
            { name: 'close', label: 'Close', x: 40, y: 40, w: 20, h: 20 },
          ],
          step(st, inputs) {
            for (const e of inputs) if (e.kind === 'down') st.hits.push(e.target);
          },
        },
        draw(g) { g.fillRect(0, 0, 10, 10); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': targetedRegistry },
    fields: () => ({ disabled: false, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 80 }), focus() { this.focused = true; } }),
    now: () => clock.now,
    globals: { seenFocus },
  });
  const { api, frame, elements } = page;
  const c = elements.get('c'), host = elements.get('targets');

  // Visually-hidden AT buttons mirror declared targets; read().play exposes focus and targets.
  assert.equal(host.hidden, false);
  assert.equal(host.children.length, 2);
  assert.deepEqual(host.children.map((b) => [b.dataset.target, b.textContent]), [['pad', 'Moving pad'], ['btn', 'Action button']]);
  assert.equal(c.style.cursor, 'default', 'cursor starts default until hovering a target');
  assert.equal(api.read().play.focus, null);
  assert.equal(seenFocus.at(-1), null);

  // Hovering over target sets cursor: pointer; moving off or leaving resets to default.
  c.onpointermove(press('move', 25, 25));
  assert.equal(c.style.cursor, 'pointer');
  c.onpointermove(press('move', 2, 2));
  assert.equal(c.style.cursor, 'default');
  c.onpointermove(press('move', 75, 50));
  assert.equal(c.style.cursor, 'pointer');
  c.onpointerleave();
  assert.equal(c.style.cursor, 'default');

  // Focusing an AT button propagates clock.focus without rebuilding buttons when the target moves.
  const firstPadBtn = host.children[0];
  firstPadBtn.onfocus();
  assert.equal(api.read().play.focus, 'pad');
  assert.equal(seenFocus.at(-1), 'pad');

  // Advance 10 ticks (t = 0.5 s) across frames within MAX_CATCHUP: pad moved right by +10, button instance is reconciled in place so focus survives.
  frame(clock.now = 200);
  frame(clock.now = 400);
  frame(clock.now = 500);
  assert.equal(host.children[0], firstPadBtn, 'button element is reconciled in place across moving targets');
  assert.equal(api.read().play.focus, 'pad');

  // Activating the moved pad button dispatches pointer down+up at the live moved center (x = 36 at tick 11 -> t = 0.55 s, vs stale drawn 35 at t = 0.5 s).
  firstPadBtn.onclick();
  frame(clock.now = 550);
  const rerun = api.play.rerun(api.examples.targeted, plain(api.saveSession()));
  assert.equal(rerun.state.hits.length, 1);
  assert.equal(rerun.state.hits[0].target, 'pad');
  assert.equal(rerun.state.hits[0].x, 36, 'activation uses live (tick + 1) / hz coordinates, not stale drawn coordinates');

  // Blurring clears clock.focus; pointerdown on canvas also clears focus.
  firstPadBtn.onblur();
  assert.equal(api.read().play.focus, null);
  assert.equal(seenFocus.at(-1), null);
  host.children[1].onfocus();
  assert.equal(api.read().play.focus, 'btn');
  c.onpointerdown(press('down', 75, 50));
  assert.equal(api.read().play.focus, null);

  // Occlusion-aware AT activation: activating 'panel' whose center is covered by 'close' hits 'panel', and activating fully covered 'buried' does not hit 'close'.
  api.select('occluded');
  assert.deepEqual(host.children.map((b) => b.dataset.target), ['panel', 'buried', 'close']);
  host.children[0].onclick();
  frame(clock.now = 600);
  host.children[1].onclick();
  frame(clock.now = 650);
  const occRerun = api.play.rerun(api.examples.occluded, plain(api.saveSession()));
  assert.deepEqual(plain(occRerun.state.hits), ['panel']);
});

test('the page wires StereoPannerNode and wet send for panned cues and omits panner when pan is 0 or absent', () => {
  const { fakeAudio } = require('./fake-media.js');
  const { Context, record } = fakeAudio();
  class Live extends Context {
    constructor() { super(2, 0, 48000); Object.assign(this, { state: 'suspended', currentTime: 1, baseLatency: 0.01 }); }
    resume() { this.state = 'running'; }
  }
  function pannedGame(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 100, h: 60 }, state: () => ({ cues: { sounds: [] }, n: 0 }),
        play: {
          step(s, inputs, tick) {
            for (const e of inputs) {
              if (e.kind !== 'down') continue;
              const k = s.n++;
              const row = { tick, name: 'hit ' + k, impact: { modes: [[500, 0.2, 1]] } };
              if (k === 0) { row.pan = -1; row.wet = 0.3; }
              else if (k === 1) { row.pan = 1; row.wet = 0.25; }
              else if (k === 2) { row.wet = 0.2; }
              else { row.pan = 0; }
              s.cues.sounds.push(row);
            }
          },
        },
        draw(g) { g.fillRect(0, 0, 1, 1); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': pannedGame }, now: () => clock.now,
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60 }), focus() {} }),
    globals: { AudioContext: Live },
  });
  const c = page.elements.get('c');
  for (let i = 0; i < 4; i++) {
    c.onpointerdown(press('down', 10 + i * 25, 30));
    page.frame(clock.now = (i + 1) * 20);
  }
  const ctx = record.contexts[0];
  const sources = record.nodes.filter((n) => n.kind === 'bufferSource');
  const panners = record.nodes.filter((n) => n.kind === 'stereoPanner');
  const convs = record.nodes.filter((n) => n.kind === 'convolver');
  const shapers = record.nodes.filter((n) => n.kind === 'waveShaper');
  assert.equal(sources.length, 4);
  assert.equal(panners.length, 2, 'only non-zero pan cues create a StereoPannerNode');
  assert.deepEqual(panners.map((p) => p.pan.value), [-1, 1]);
  assert.equal(convs.length, 1, 'one live room shared by all wet cues');
  assert.equal(shapers.length, 1, 'one live bus limiter shared by all cues');
  const limiter = shapers[0];
  assert.equal(limiter.to.length === 1 && limiter.to[0] === ctx.destination, true, 'limiter feeds destination');
  const bus = record.nodes.find((n) => n.kind === 'gain' && n.to.includes(limiter));
  assert.ok(bus && bus.gain.value === 0.5 / 16, 'live headroom + 1/16 pre-scale gain feeds limiter at 0.03125');
  assert.equal(convs[0].to.length === 1 && convs[0].to[0] === bus, true, 'live room routes into the shared live bus, not destination');
  // Every cue routes through its own unity gate into liveBus, with wet sends tapped post-gate.
  const gateOf = (node) => node.to.find((n) => n.kind === 'gain' && n.gain.value === 1 && n.to.includes(bus));
  // Cue 0 (pan: -1, wet: 0.3): source -> panner(-1) -> gate -> bus, and gate -> wet send -> room -> bus.
  assert.equal(sources[0].to.length === 1 && sources[0].to[0] === panners[0], true);
  const gate0 = gateOf(panners[0]);
  assert.ok(gate0, 'left panner connects dry through gate to liveBus');
  const send0 = gate0.to.find((n) => n.kind === 'gain' && n.gain.value === 0.3);
  assert.ok(send0 && send0.to.includes(convs[0]), 'left cue gate feeds wet send to liveRoom');
  // Cue 1 (pan: 1, wet: 0.25): source -> panner(1) -> gate -> bus, and gate -> wet send -> room -> bus.
  assert.equal(sources[1].to.length === 1 && sources[1].to[0] === panners[1], true);
  const gate1 = gateOf(panners[1]);
  assert.ok(gate1, 'right panner connects dry through gate to liveBus');
  const send1 = gate1.to.find((n) => n.kind === 'gain' && n.gain.value === 0.25);
  assert.ok(send1 && send1.to.includes(convs[0]), 'right cue gate feeds wet send to liveRoom');
  // Cue 2 (no pan, wet: 0.2) and Cue 3 (pan: 0): source -> gate -> bus with no panner.
  const gate2 = gateOf(sources[2]);
  assert.ok(gate2 && gate2.to.some((n) => n.kind === 'gain' && n.gain.value === 0.2 && n.to.includes(convs[0])));
  const gate3 = gateOf(sources[3]);
  assert.ok(gate3 && gate3.to.length === 1 && gate3.to[0] === bus);
  // Nothing connects directly to destination except the shared limiter.
  const destFeeders = record.nodes.filter((n) => n.to.includes(ctx.destination));
  assert.equal(destFeeders.length === 1 && destFeeders[0] === limiter, true, 'only limiter connects to destination');
});

test('live session bus limits bursts without colouring quiet cues, caps sounding cues dropping oldest quietest first with fade, reports once via #soundnote, and resets on restart', () => {
  const { html, bundle } = require('../tools/build-page.js');
  const rawHtml = html(bundle());
  assert.match(rawHtml, /<div class="note" id="soundnote" role="status" aria-live="polite"><\/div>/, '#soundnote is a polite status region');

  const { fakeAudio } = require('./fake-media.js');
  const { Context, record } = fakeAudio();
  class Live extends Context {
    constructor() { super(2, 0, 48000); Object.assign(this, { state: 'suspended', currentTime: 1, baseLatency: 0.01 }); }
    resume() { this.state = 'running'; }
  }
  const timers = new Map();
  let nextTimer = 0;
  function burstGame(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 100, h: 60 }, state: () => ({ cues: { sounds: [] }, n: 0 }),
        play: {
          hz: 60,
          step(s, inputs, tick) {
            for (const e of inputs) {
              if (e.kind !== 'down') continue;
              // Encode batch size in x (1..30) and quiet flag in y (<30 = quiet 0.1, >=30 = loud 0.9)
              const count = Math.max(1, Math.round(e.x));
              const level = e.y < 30 ? 0.1 : 0.9;
              for (let k = 0; k < count; k++) {
                const idx = s.n++;
                s.cues.sounds.push({
                  tick, name: 'c' + idx,
                  impact: { modes: [[440 + (idx % 8) * 60, 0.5, 1]], level },
                  wet: 0.2,
                });
              }
            }
          },
        },
        draw(g) { g.fillRect(0, 0, 1, 1); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': burstGame }, now: () => clock.now,
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60 }), focus() {} }),
    globals: {
      AudioContext: Live,
      setTimeout(cb) { const id = ++nextTimer; timers.set(id, cb); return id; },
      clearTimeout(id) { timers.delete(id); },
    },
  });
  const { api, frame, elements } = page;
  const c = elements.get('c'), sn = elements.get('soundnote');
  const maxCues = api.play.MAX_LIVE_CUES;
  assert.equal(maxCues, 24);

  // Push 22 loud cues, 1 quiet cue, and 1 loud cue (24 total = exact cap, 0 dropped).
  c.onpointerdown(press('down', 22, 40));
  c.onpointerdown(press('down', 1, 10)); // cue index 22: quiet (level 0.1)
  c.onpointerdown(press('down', 1, 40)); // cue index 23: loud (level 0.9)
  frame(clock.now = 20);
  const ctx = record.contexts[0];
  assert.equal(api.read().play.sounding, 24);
  assert.equal(api.read().play.dropped, 0);
  assert.equal(sn.textContent, '');

  // Inspect live bus & pre-scaled limiter curve: exact linear y = 16*u for |u| <= 1/32 (|x| <= 0.5),
  // smooth tanh above knee with no clamp at |x| = 1, approaching -2 dBFS asymptote at u = +/-1 (|x| = 16).
  const shapers = record.nodes.filter((n) => n.kind === 'waveShaper');
  assert.equal(shapers.length, 1);
  const limiter = shapers[0];
  assert.equal(limiter.oversample, '4x');
  assert.equal(limiter.curve.length, 65537);
  const half = 32768;
  for (const k of [-1024, -512, -256, 0, 256, 512, 1024]) {
    const x = (k / half) * 16;
    assert.ok(Math.abs(limiter.curve[half + k] - x) < 1e-6, `linear identity at x=${x}, got ${limiter.curve[half + k]}`);
  }
  const ceiling = 10 ** (-2 / 20);
  assert.ok(limiter.curve[half + 4096] > limiter.curve[half + 2048], 'curve continues rising smoothly past x = 1.0 without hard clamp');
  assert.ok(Math.abs(limiter.curve[65536] - ceiling) < 1e-6 && Math.abs(limiter.curve[0] + ceiling) < 1e-6, 'curve approaches -2 dBFS asymptote at endpoints');
  const bus = record.nodes.find((n) => n.kind === 'gain' && n.to.includes(limiter));
  assert.equal(bus.gain.value, 0.5 / 16);
  const destFeeders = record.nodes.filter((n) => n.to.includes(ctx.destination));
  assert.equal(destFeeders.length === 1 && destFeeders[0] === limiter, true, 'only limiter feeds destination');

  // Now push 1 more loud cue: cue index 22 (the quiet cue, level 0.1) must be stolen first, NOT index 0 (loud 0.9)!
  const sourcesBefore = record.nodes.filter((n) => n.kind === 'bufferSource');
  const gateOfSrc = (src) => src.to.find((n) => n.kind === 'gain' && n.gain.value === 1);
  const quietGate = gateOfSrc(sourcesBefore[22]);
  const firstLoudGate = gateOfSrc(sourcesBefore[0]);
  c.onpointerdown(press('down', 1, 40));
  frame(clock.now = 40);
  assert.equal(api.read().play.sounding, 24);
  assert.equal(api.read().play.dropped, 1);
  assert.ok(sn.textContent.includes('24') && /exported films render every cue/.test(sn.textContent), 'soundnote explains cap and export parity');
  // Quiet cue gate ramped smoothly to 0 over 8 ms before deferred disconnect.
  assert.ok(quietGate.gain.events.some(([m]) => m === 'cancelScheduledValues'), 'stolen gate cancels prior automation');
  assert.ok(quietGate.gain.events.some(([m, v, t]) => m === 'linearRampToValueAtTime' && v === 0 && Math.abs(t - (1.01 + 0.008)) < 1e-6), 'stolen gate ramps linearly to 0 over 8 ms');
  assert.equal(firstLoudGate.gain.events.length, 0, 'louder cue was not stolen before quiet cue');
  // Flush deferred disconnect timer: stolen gate and its wet send disconnect.
  assert.equal(timers.size, 1);
  for (const cb of [...timers.values()]) cb();
  timers.clear();
  assert.deepEqual(quietGate.to, [], 'stolen gate disconnected after fade');
  assert.deepEqual(sourcesBefore[22].to, [], 'stolen source disconnected after fade');

  // Next drop among equal-level cues steals the oldest (index 0); #soundnote does not re-announce per tick.
  let noteWrites = 0;
  let snVal = sn.textContent;
  Object.defineProperty(sn, 'textContent', {
    get() { return snVal; },
    set(v) { noteWrites++; snVal = String(v); },
    configurable: true,
  });
  c.onpointerdown(press('down', 1, 40));
  frame(clock.now = 60);
  assert.equal(api.read().play.dropped, 2);
  assert.equal(noteWrites, 0, '#soundnote is not rewritten on subsequent drops');
  assert.ok(firstLoudGate.gain.events.some(([m, v]) => m === 'linearRampToValueAtTime' && v === 0), 'oldest equal-level cue stolen next');

  // Advance audio clock past cue duration: natural pruning frees finished cues.
  ctx.currentTime = 5;
  frame(clock.now = 80);
  assert.equal(api.read().play.sounding, 0, 'finished cues pruned naturally');

  // Push cues then restart: pending timers cancelled, active cues & room disconnected, dropped & #soundnote cleared, bus reused.
  c.onpointerdown(press('down', 26, 40));
  frame(clock.now = 100);
  assert.equal(api.read().play.sounding, 24);
  assert.equal(api.read().play.dropped, 4);
  const convBeforeRestart = record.nodes.filter((n) => n.kind === 'convolver')[0];
  assert.ok(timers.size > 0);
  elements.get('restart').onclick();
  assert.equal(api.read().play.sounding, 0);
  assert.equal(api.read().play.dropped, 0);
  assert.equal(sn.textContent, '');
  assert.deepEqual(convBeforeRestart.to, [], 'liveRoom disconnected on restart');
  assert.equal(timers.size, 0, 'pending disconnect timers cancelled on restart');
  // Next press after restart reuses the same bus and limiter without leaking duplicates.
  c.onpointerdown(press('down', 1, 40));
  frame(clock.now = 120);
  assert.equal(api.read().play.sounding, 1);
  assert.equal(record.nodes.filter((n) => n.kind === 'waveShaper').length, 1, 'limiter reused across restart');
});

test('sustained wind and ambience beds keep their held level during voice stealing and are not pruned early by outputLatency', () => {
  const { fakeAudio } = require('./fake-media.js');
  const { Context, record } = fakeAudio();
  class Live extends Context {
    constructor() { super(2, 0, 48000); Object.assign(this, { state: 'suspended', currentTime: 1, baseLatency: 0.05 }); }
    resume() { this.state = 'running'; }
  }
  function sustainedGame(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 100, h: 60 }, state: () => ({ cues: { sounds: [] }, n: 0 }),
        play: {
          hz: 60,
          step(s, inputs, tick) {
            for (const e of inputs) {
              if (e.kind !== 'down') continue;
              if (e.x < 10) {
                s.cues.sounds.push({ tick, name: 'bed-' + s.n++, wind: { length: 10, speed: 0.6, level: 0.8 } });
              } else if (e.x < 20) {
                s.cues.sounds.push({ tick, name: 'short-' + s.n++, shaker: { length: 0.5, rate: 400, level: 0.5 } });
              } else {
                const count = Math.round(e.x - 20);
                const lvl = e.y < 30 ? 0.2 : 0.9;
                for (let k = 0; k < count; k++) {
                  s.cues.sounds.push({ tick, name: 'imp-' + s.n++, impact: { modes: [[500, 0.4, 1]], level: lvl } });
                }
              }
            }
          },
        },
        draw(g) { g.fillRect(0, 0, 1, 1); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': sustainedGame }, now: () => clock.now,
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60 }), focus() {} }),
    globals: { AudioContext: Live },
  });
  const { api, frame, elements } = page;
  const c = elements.get('c');

  // Start a 10 s sustained wind bed at level 0.8 at t = 1.05 s.
  c.onpointerdown(press('down', 5, 40));
  frame(clock.now = 20);
  const ctx = record.contexts[0];
  const windSrc = record.nodes.filter((n) => n.kind === 'bufferSource')[0];
  const windGate = windSrc.to.find((n) => n.kind === 'gain' && n.gain.value === 1);
  assert.equal(api.read().play.sounding, 1);

  // Advance 5 seconds (mid-bed: t = 6 s): fill remaining 23 slots with 22 loud (0.9) and 1 quiet (0.2) impacts, then 1 more loud impact.
  ctx.currentTime = 6;
  c.onpointerdown(press('down', 42, 40)); // 22 loud impacts (0.9)
  c.onpointerdown(press('down', 21, 10)); // 1 quiet impact (0.2) -> index 23
  frame(clock.now = 40);
  assert.equal(api.read().play.sounding, 24);
  assert.equal(api.read().play.dropped, 0);
  const srcs = record.nodes.filter((n) => n.kind === 'bufferSource');
  const quietGate = srcs[23].to.find((n) => n.kind === 'gain' && n.gain.value === 1);

  c.onpointerdown(press('down', 21, 40)); // 1 more loud impact -> must steal quietGate (0.2), NOT windGate (still held at 0.8)!
  frame(clock.now = 60);
  assert.equal(api.read().play.dropped, 1);
  assert.equal(windGate.gain.events.length, 0, 'sustained wind bed at mid-length (held at 0.8) is not stolen ahead of quieter transient (0.2)');
  assert.ok(quietGate.gain.events.some(([m, v]) => m === 'linearRampToValueAtTime' && v === 0), 'quieter transient cue is stolen instead of sustained wind bed');

  // Natural pruning respects outputLatency: a 0.5 s shaker started at currentTime + 0.05 = 20.05 s must NOT be pruned when currentTime is 20.52 s.
  ctx.currentTime = 20;
  frame(clock.now = 80);
  assert.equal(api.read().play.sounding, 0);
  c.onpointerdown(press('down', 15, 40)); // 0.5 s shaker starting at 20.05 s, ending at 20.55 s (+ 0.02 s pad)
  frame(clock.now = 100);
  assert.equal(api.read().play.sounding, 1);
  ctx.currentTime = 20.52; // currentTime + baseLatency (20.57) > 20.55, but cue is still playing until 20.55!
  frame(clock.now = 120);
  assert.equal(api.read().play.sounding, 1, 'cue is not pruned early by outputLatency while still sounding');
  ctx.currentTime = 20.60;
  frame(clock.now = 140);
  assert.equal(api.read().play.sounding, 0, 'cue is pruned once currentTime passes its end');
});

test('live drawPlay skips declared finish passes and api.session supports custom fps', () => {
  const ops = [];
  function finishedGame(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 40, h: 30 }, seed: 2,
        finish: { grain: 0.35, vignette: 0.4, shutter: 4 },
        state: () => ({ n: 0 }),
        play: { hz: 30, step(s) { s.n++; } },
        draw(g, s, t) {
          g.fillStyle = '#808080';
          g.fillRect(0, 0, 10 + t * 5, 10);
        },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': finishedGame },
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 40, height: 30 }), focus() {} }),
    now: () => clock.now,
  });
  const { api, frame } = page;
  const ctx = page.elements.get('c').getContext('2d');
  const origFillRect = ctx.fillRect.bind(ctx);
  ctx.fillRect = (...args) => { ops.push(ctx.globalCompositeOperation); return origFillRect(...args); };
  frame(clock.now = 50);
  frame(clock.now = 100);
  assert.equal(api.read().play.tick, 3);
  assert.ok(ops.length > 0 && ops.every((op) => op === 'source-over'), 'live drawPlay runs no finish passes: ' + ops.join(','));

  const saved = plain(api.saveSession());
  assert.deepEqual(plain(api.session(saved, 'game-2.session.json', { fps: 60 })), { piece: 'game', ticks: 3, hz: 30, frames: 8, fps: 60 });
  api.select('game');
  assert.equal(api.read().frames, 8);
  assert.equal(api.manifest().session.fps, 60);
  // Explicit fps equal to play.hz omits fps from the summary and manifest.
  assert.deepEqual(plain(api.session(saved, 'game-2.session.json', { fps: 30 })), { piece: 'game', ticks: 3, hz: 30, frames: 4 });
  api.select('game');
  assert.equal('fps' in plain(api.manifest().session), false);
});

test('moving a parameter slider keeps a live play session by replaying its log silently, suppresses replayed sound cues while keeping live cues sounding, updates saved params and #paramnote, and resets on seed/piece/restart', () => {
  const { html, bundle } = require('../tools/build-page.js');
  const rawHtml = html(bundle());
  assert.match(rawHtml, /<div class="note" id="paramnote" role="status" aria-live="polite"><\/div>/, '#paramnote is a polite status region beside the sliders');

  const { fakeAudio } = require('./fake-media.js');
  const { Context, record } = fakeAudio();
  class Live extends Context {
    constructor() { super(2, 0, 48000); Object.assign(this, { state: 'suspended', currentTime: 1, baseLatency: 0.01 }); }
    resume() { this.state = 'running'; }
  }
  const drawn = [];
  function tunedGame(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 80, h: 60 }, seed: 5,
        params: {
          reach: { min: 4, max: 20, value: 10, meaning: 'visual mark radius (draw only)' },
          scale: { min: 1, max: 5, value: 1, meaning: 'score multiplier (feeds step)' },
        },
        state: () => ({ hits: [], score: 0, cues: { sounds: [] } }),
        play: {
          hz: 60,
          step(s, inputs, tick) {
            for (const e of inputs) {
              if (e.kind !== 'down') continue;
              s.hits.push({ tick, x: e.x, y: e.y });
              s.score += s.params.scale;
              s.cues.sounds.push({ tick, name: 'hit-' + s.hits.length, impact: { modes: [[500, 0.3, 1]] }, wet: 0.2 });
            }
          },
          describe: (s) => s.hits.length + ' hits, score ' + s.score,
        },
        draw(g, s) {
          globalThis.drawn.push({ reach: s.params.reach, score: s.score, hits: s.hits.length });
          g.fillRect(0, 0, s.params.reach, 10 + s.score);
        },
      },
      other: {
        name: 'other', size: { w: 80, h: 60 }, seed: 1,
        play: { step() {} },
        draw(g) { g.fillRect(0, 0, 1, 1); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': tunedGame }, now: () => clock.now,
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }), focus() {} }),
    window: { matchMedia: (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) },
    globals: { AudioContext: Live, drawn },
  });
  const { api, frame, elements } = page;
  const c = elements.get('c'), note = elements.get('paramnote');
  const sliders = () => elements.get('params').children.filter((ch) => ch.tag === 'input');
  const sources = () => record.nodes.filter((n) => n.kind === 'bufferSource');

  // Play to tick 6 with two presses -> 2 live cues sounding.
  c.onpointerdown(press('down', 20, 20));
  frame(clock.now = 50);
  c.onpointerdown(press('down', 40, 30));
  frame(clock.now = 100);
  const before = plain(api.saveSession());
  assert.equal(before.ticks, 6);
  assert.deepEqual(before.log, [[1, 'down', 20, 20], [4, 'down', 40, 30]]);
  assert.equal(before.reducedMotion, true);
  assert.equal(sources().length, 2);
  assert.equal(api.read().play.sounding, 2);
  assert.equal(note.textContent, '');

  // Move reach (read only in draw): tick, log, state and reducedMotion stay identical; zero replayed cues sound; live cues continue.
  const [reachSlider, scaleSlider] = sliders();
  const drawsBefore = drawn.length;
  reachSlider.value = '16';
  reachSlider.oninput();
  const afterReach = plain(api.saveSession());
  assert.equal(afterReach.ticks, 6);
  assert.deepEqual(afterReach.log, before.log);
  assert.deepEqual(afterReach.params, { reach: 16, scale: 1 });
  assert.equal(afterReach.reducedMotion, true);
  assert.equal(api.read().play.describe, '2 hits, score 2');
  assert.equal(drawn.length, drawsBefore + 1, 'silent replay draws only once at the preserved tick, not per replayed tick');
  assert.deepEqual(plain(drawn.at(-1)), { reach: 16, score: 2, hits: 2 });
  assert.equal(sources().length, 2, 'replayed ticks do not sound cues again');
  assert.equal(api.read().play.cues, 2);
  assert.equal(api.read().play.heard, 2);
  assert.equal(api.read().play.sounding, 2, 'already-sounding live cues continue naturally');
  assert.equal(record.nodes.filter((n) => n.kind === 'convolver').length, 1, 'shared liveRoom stays connected');
  assert.match(note.textContent, /Session played again to tick 6 with the new parameters/);

  // Continuing live advances cleanly from tick 6 -> tick 7 without stalling or replaying cues, and a new press plays only 1 new cue.
  c.onpointerdown(press('down', 60, 40));
  frame(clock.now = 120);
  assert.equal(api.read().play.tick, 7);
  assert.equal(sources().length, 3, 'only the new press cue sounded');
  assert.equal(api.read().play.cues, 3);
  assert.equal(api.read().play.heard, 3);

  // Move scale (feeds step): tick and log stay preserved while replayed state reflects new scale across all 3 presses.
  scaleSlider.value = '4';
  scaleSlider.oninput();
  const afterScale = plain(api.saveSession());
  assert.equal(afterScale.ticks, 7);
  assert.equal(afterScale.log.length, 3);
  assert.deepEqual(afterScale.params, { reach: 16, scale: 4 });
  assert.equal(api.read().play.describe, '3 hits, score 12');
  assert.equal(sources().length, 3, 'second parameter move also suppresses replayed cues');
  assert.equal(api.play.rerun(api.examples.game, afterScale).state.score, 12);

  // Seed change, reroll, Restart, and piece change all start a fresh tick-0 session with empty log and clear #paramnote.
  api.setSeed(9);
  assert.equal(api.read().play.tick, 0);
  assert.equal(api.read().play.inputs, 0);
  assert.equal(note.textContent, '');

  c.onpointerdown(press('down', 10, 10));
  frame(clock.now = 170);
  sliders()[0].value = '12';
  sliders()[0].oninput();
  assert.ok(api.read().play.tick > 0 && note.textContent.length > 0);
  elements.get('seed').value = 11;
  elements.get('seed').onchange();
  assert.equal(api.read().play.tick, 0);
  assert.equal(api.read().play.inputs, 0);
  assert.equal(note.textContent, '');

  c.onpointerdown(press('down', 10, 10));
  frame(clock.now = 220);
  sliders()[0].value = '14';
  sliders()[0].oninput();
  assert.ok(api.read().play.tick > 0 && note.textContent.length > 0);
  elements.get('restart').onclick();
  assert.equal(api.read().play.tick, 0);
  assert.equal(api.read().play.inputs, 0);
  assert.equal(note.textContent, '');

  c.onpointerdown(press('down', 10, 10));
  frame(clock.now = 270);
  sliders()[0].value = '18';
  sliders()[0].oninput();
  assert.ok(api.read().play.tick > 0 && note.textContent.length > 0);
  api.select('other');
  assert.equal(api.read().play.tick, 0);
  assert.equal(note.textContent, '');

  // --player Studio drawer: moving a parameter slider inside the opened Studio panel also keeps the live session.
  const playerClock = { now: 0 };
  const playerPage = fakePage({
    modules: { 'examples/index.js': tunedGame }, now: () => playerClock.now,
    search: '?player=1',
    window: { innerWidth: 320, innerHeight: 240, devicePixelRatio: 1, addEventListener() {} },
    fields: () => ({ disabled: false, style: {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }), focus() {} }),
    globals: { AudioContext: Live, drawn: [] },
  });
  const pc = playerPage.elements.get('c');
  assert.equal(playerPage.api.read().player, true);
  pc.onpointerdown(press('down', 15, 15));
  playerPage.frame(playerClock.now = 50);
  assert.equal(playerPage.api.read().play.tick, 3);
  playerPage.elements.get('studioOpen').onclick();
  assert.equal(playerPage.api.read().player, false);
  const pSlider = playerPage.elements.get('params').children.find((ch) => ch.tag === 'input');
  pSlider.value = '15';
  pSlider.oninput();
  assert.equal(playerPage.api.read().play.tick, 3);
  assert.equal(playerPage.api.read().play.inputs, 1);
  assert.equal(plain(playerPage.api.saveSession()).params.reach, 15);
  assert.match(playerPage.elements.get('paramnote').textContent, /Session played again to tick 3/);
  playerPage.elements.get('playerLink').onclick({ button: 0, preventDefault() {} });
  assert.equal(playerPage.api.read().player, true);
  assert.equal(playerPage.api.read().play.tick, 3);
  assert.equal(playerPage.api.read().play.inputs, 1);
});

test('moving a parameter slider falls back cleanly to a fresh tick-0 session when silent replay throws or exceeds 500 ms, and reports the fallback in #paramnote', () => {
  const { fakeAudio } = require('./fake-media.js');
  const { Context } = fakeAudio();
  class Live extends Context {
    constructor() { super(2, 0, 48000); Object.assign(this, { state: 'suspended', currentTime: 1, baseLatency: 0.01 }); }
    resume() { this.state = 'running'; }
  }
  const clock = { now: 0 };
  function brittleGame(module) {
    module.exports = {
      game: {
        name: 'game', size: { w: 80, h: 60 }, seed: 2,
        params: {
          limit: { min: 0, max: 10, value: 10, meaning: 'step threshold' },
          slow: { min: 0, max: 1, value: 0, meaning: 'slow replay trigger' },
          slowBuild: { min: 0, max: 1, value: 0, meaning: 'slow build stage trigger' },
          badBuild: { min: 0, max: 1, value: 0, meaning: 'build failure trigger' },
        },
        build: [['check', (s) => {
          if (s.params.slowBuild > 0.5) globalThis.tickClock.now += 600;
          if (s.params.badBuild > 0.5) throw new Error('broken build');
        }]],
        state: () => ({ n: 0, cues: { sounds: [] } }),
        play: {
          hz: 60,
          step(s, inputs, tick) {
            if (s.params.limit < 5 && tick >= 2) throw new Error('step overflow');
            if (s.params.slow > 0.5) globalThis.tickClock.now += 200;
            s.n = tick;
            for (const e of inputs) if (e.kind === 'down') s.cues.sounds.push({ tick, name: 'c' + tick, impact: { modes: [[500, 0.3, 1]] } });
          },
        },
        draw(g, s) { g.fillRect(0, 0, 1 + s.n, 1); },
      },
    };
  }
  const page = fakePage({
    modules: { 'examples/index.js': brittleGame }, now: () => clock.now,
    fields: () => ({ disabled: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }), focus() {} }),
    globals: { AudioContext: Live, tickClock: clock },
  });
  const { api, frame, elements } = page;
  const c = elements.get('c'), note = elements.get('paramnote');
  const [limitSlider, slowSlider, slowBuildSlider, buildSlider] = elements.get('params').children.filter((ch) => ch.tag === 'input');

  // Slow build (> 500 ms) with fast tick replay keeps the live session instead of triggering replay timeout.
  c.onpointerdown(press('down', 10, 10));
  frame(clock.now = 60);
  assert.equal(api.read().play.tick, 3);
  slowBuildSlider.value = '1';
  slowBuildSlider.oninput();
  assert.equal(api.read().error, null);
  assert.equal(api.read().play.tick, 3, 'slow build stage does not count toward replay timeout');
  assert.equal(api.read().play.inputs, 1);
  assert.match(note.textContent, /Session played again to tick 3/);
  slowBuildSlider.value = '0';
  slowBuildSlider.oninput();

  // Step throws during replay -> clean fallback to tick 0, empty log, sound reset, polite fallback note.
  assert.equal(api.read().play.tick, 3);
  assert.equal(api.read().play.sounding, 1);
  limitSlider.value = '1';
  limitSlider.oninput();
  assert.equal(api.read().error, null);
  assert.equal(api.read().play.tick, 0);
  assert.equal(api.read().play.inputs, 0);
  assert.equal(api.read().play.sounding, 0, 'fallback resets live cues');
  assert.equal(plain(api.saveSession()).params.limit, 1);
  assert.match(note.textContent, /Replaying the session with the new parameters failed \(step overflow\); started a new session from tick 0\./);

  // Restore safe limit, advance 4 ticks, then trigger timeout (> 500 ms between ticks) -> clean fallback to tick 0 with timeout note.
  limitSlider.value = '10';
  limitSlider.oninput();
  c.onpointerdown(press('down', 20, 20));
  frame(clock.now += 70);
  assert.ok(api.read().play.tick >= 4);
  slowSlider.value = '1';
  slowSlider.oninput();
  assert.equal(api.read().error, null);
  assert.equal(api.read().play.tick, 0);
  assert.equal(api.read().play.inputs, 0);
  assert.equal(plain(api.saveSession()).params.slow, 1);
  assert.match(note.textContent, /took over 500 ms; started a new session from tick 0\./);

  // Build failure on slider move still reports build error via failBuild and clears #paramnote.
  slowSlider.value = '0';
  slowSlider.oninput();
  buildSlider.value = '1';
  buildSlider.oninput();
  assert.match(api.read().error, /build stage "check" .* threw: broken build/);
  assert.equal(note.textContent, '');
  buildSlider.value = '0';
  buildSlider.oninput();
  assert.equal(api.read().error, null);
  assert.equal(api.read().play.tick, 0);
});

test('live play exports PNG, SVG and MP4 of the session played so far, pauses and resumes play around export, and disables SVG for raster-only pieces', async () => {
  const { fakeAudio, fakeCodecs } = require('./fake-media.js');
  const { pngManifest } = require('../core/export.js');
  const { svgManifest } = require('../core/surface-vector.js');
  const { readMp4 } = require('../core/film.js');

  function exportableRegistry(module) {
    module.exports = {
      vec: {
        name: 'vec', size: { w: 80, h: 60 }, seed: 3, outputs: ['raster', 'vector'],
        params: { gain: { value: 1, min: 0, max: 2, meaning: 'gain' } },
        state: () => ({ hits: [], keys: [], cues: { sounds: [] } }),
        play: {
          hz: 60,
          step(s, inputs, tick) {
            for (const e of inputs) {
              if (e.kind === 'down') {
                s.hits.push({ tick, x: e.x, y: e.y });
                s.cues.sounds.push({ tick, name: 'hit-' + tick, impact: { modes: [[500, 0.2, 1]] }, wet: 0.2 });
              } else if (e.kind === 'key') {
                s.keys.push({ tick, key: e.key, down: e.down });
              }
            }
          },
          describe: (s) => s.hits.length + ' hits',
        },
        draw(g, s, t) {
          g.fillStyle = '#f4f1ea';
          g.fillRect(0, 0, 80, 60);
          g.fillStyle = '#225588';
          g.fillRect(4, 4, 10 + s.hits.length * 4, 10 + Math.round(t * 10));
        },
      },
      'raster-only': {
        name: 'raster-only', size: { w: 80, h: 60 }, seed: 4, outputs: ['raster'],
        state: () => ({ n: 0 }),
        play: { hz: 60, step(s) { s.n++; } },
        draw(g, s) { g.fillRect(0, 0, 10 + s.n, 10); },
      },
      brittle: {
        name: 'brittle', size: { w: 80, h: 60 }, seed: 5, outputs: ['raster', 'vector'],
        state: () => ({ n: 0 }),
        play: {
          hz: 60,
          step(s, _inputs, tick) { if (tick === 3) throw new Error('stop here'); s.n = tick; },
        },
        draw(g, s) { g.fillRect(0, 0, 10 + s.n, 10); },
      },
    };
  }

  const clock = { now: 0 };
  let finishBlob = null;
  let failBlob = false;
  const codecs = fakeCodecs();
  const audio = fakeAudio();
  const winListeners = {};
  const win = {
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
  };
  const page = fakePage({
    modules: { 'examples/index.js': exportableRegistry },
    window: win,
    fields: () => ({
      disabled: false, hidden: false,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }),
      focus() {},
      setAttribute(k, v) { (this.attributes ||= {})[k] = String(v); },
    }),
    now: () => clock.now,
    onBlob: (finish) => {
      if (finishBlob === 'defer') finishBlob = finish;
      else finish();
    },
    globals: {
      VideoEncoder: codecs.VideoEncoder, VideoFrame: codecs.VideoFrame,
      VideoDecoder: codecs.VideoDecoder, EncodedVideoChunk: codecs.EncodedVideoChunk,
      AudioEncoder: codecs.AudioEncoder, AudioData: codecs.AudioData,
      OfflineAudioContext: audio.Context,
    },
  });
  const { api, frame, elements, png, downloads, blobs, frames } = page;
  const el = (id) => elements.get(id);
  const c = el('c');
  const origCreate = page.document.createElement;
  page.document.createElement = (tag) => {
    const made = origCreate(tag);
    if (tag === 'canvas') {
      const origToBlob = made.toBlob;
      made.toBlob = (cb) => (failBlob ? cb(null) : origToBlob.call(made, cb));
    }
    return made;
  };
  const emitWin = (type, evt) => (winListeners[type] || []).forEach((fn) => fn(evt));

  // Vector-capable play piece enables PNG, SVG and film buttons right away.
  assert.equal(png.disabled, false, 'PNG button is enabled during live play');
  assert.equal(el('svg').disabled, false, 'SVG button is enabled for vector-capable play piece');
  assert.equal(el('film1').disabled, false, 'MP4 1920 px button is enabled during live play');
  assert.equal(el('film2').disabled, false, 'MP4 1x draft button is enabled during live play');
  assert.equal(el('video').disabled, false, 'WebM button is enabled during live play');
  assert.equal(await api.filmFormat(), 'mp4', 'filmFormat offers mp4 for play piece when H.264 + AAC encode');
  assert.match(el('svgnote').textContent, /pauses during export/i);
  assert.match(el('filmnote').textContent, /pauses during export/i);

  // Tick-0 SVG export works before any tick advances and downloads BOTH tick-qualified SVG + companion .session.json.
  el('svg').onclick();
  assert.deepEqual(downloads.slice(-2), ['vec-3-t0.svg', 'vec-3-t0.session.json']);
  const svg0 = await blobs.at(-2).text();
  const sess0 = JSON.parse(await blobs.at(-1).text());
  const mSvg0 = svgManifest(svg0);
  assert.equal(mSvg0.t, 0);
  assert.deepEqual(mSvg0.session, { hz: 60, ticks: 0, digest: api.play.digest([]), file: 'vec-3-t0.session.json' });
  assert.equal(sess0.ticks, 0);
  assert.equal(api.play.digest(sess0.log), mSvg0.session.digest);

  // Advance 6 ticks with two presses (2 sound cues) and hold ArrowRight + pointer down into the export.
  c.onpointerdown(press('down', 20, 20));
  c.onpointerup(press('up', 20, 20));
  frame(clock.now = 50);
  c.onpointerdown(press('down', 40, 30));
  c.onkeydown(key('ArrowRight'));
  frame(clock.now = 100);
  assert.equal(api.read().play.tick, 6);
  const paramSlider = el('params').children.find((n) => n.type === 'range');
  const pieceButton = el('pieces').children[0];

  // Deferred PNG export pauses live RAF, locks session-mutating controls & export buttons,
  // ignores new presses/moves, lets keyup (even off-canvas on window) and pointerup release cleanly,
  // downloads BOTH tick-qualified PNG and companion .session.json, and restores controls & resumes without burst.
  finishBlob = 'defer';
  png.onclick();
  assert.equal(frames.size, 0, 'live RAF is paused while PNG export is in flight');
  assert.equal(png.disabled, true, 'PNG button disabled during active export');
  assert.equal(el('svg').disabled, true, 'SVG button disabled during active export');
  assert.equal(el('film1').disabled, true, 'MP4 1920 px disabled during active export');
  assert.equal(el('film2').disabled, true, 'MP4 1x draft disabled during active export');
  assert.equal(el('video').disabled, true, 'WebM button disabled during active export');
  assert.equal(el('restart').disabled, true, 'restart disabled during active export');
  assert.equal(el('saveSession').disabled, true, 'saveSession disabled during active export');
  assert.equal(el('seed').disabled, true, 'seed input disabled during active export');
  assert.equal(el('reroll').disabled, true, 'reroll disabled during active export');
  assert.equal(pieceButton.disabled, true, 'piece switcher disabled during active export');
  assert.equal(paramSlider.disabled, true, 'parameter slider disabled during active export');
  // Synthetic restart click during export does not reset the session.
  el('restart').onclick();
  assert.equal(api.read().play.tick, 6, 'restart is ignored while export is in flight');

  clock.now = 5100;
  // New press and new keydown during export pause are ignored, while releasing the held key/pointer drains cleanly.
  c.onpointermove(press('move', 60, 40));
  c.onkeydown(key('ArrowLeft'));
  emitWin('keyup', { ...key('ArrowRight'), target: el('film2') });
  c.onpointerup(press('up', 42, 32));
  frame(clock.now);
  assert.equal(api.read().play.tick, 6, 'ticks do not advance while paused for export');
  assert.equal(typeof finishBlob, 'function');
  const releasePng = finishBlob;
  finishBlob = null;
  releasePng();
  for (let i = 0; i < 10 && downloads.at(-1) !== 'vec-3-t6.session.json'; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(downloads.slice(-2), ['vec-3-t6@1x.png', 'vec-3-t6.session.json']);
  const mPng6 = pngManifest(new Uint8Array(await blobs.at(-2).arrayBuffer()));
  const sess6 = JSON.parse(await blobs.at(-1).text());
  assert.equal(mPng6.t, 1);
  assert.equal(mPng6.scale, 1);
  assert.deepEqual(mPng6.session, { hz: 60, ticks: 6, digest: api.play.digest(sess6.log), file: 'vec-3-t6.session.json' });
  assert.equal(sess6.ticks, 6);
  // Controls are restored after export finishes.
  assert.equal(png.disabled, false);
  assert.equal(el('svg').disabled, false);
  assert.equal(el('restart').disabled, false);
  assert.equal(el('seed').disabled, false);
  assert.equal(el('reroll').disabled, false);
  assert.equal(pieceButton.disabled, false);
  assert.equal(paramSlider.disabled, false);
  assert.equal(frames.size, 1, 'live RAF resumes after PNG export finishes');

  // Advancing right at resume time causes 0 catch-up ticks; 50 ms later advances 3 ticks to 9
  // and drains the queued ArrowRight keyup and pointerup without logging the ignored move/ArrowLeft.
  frame(clock.now);
  assert.equal(api.read().play.tick, 6, 'no catch-up burst on resume');
  frame(clock.now += 50);
  assert.equal(api.read().play.tick, 9, 'live play advances cleanly after resume');
  const logAfterResume = plain(api.saveSession()).log;
  assert.ok(logAfterResume.some((r) => r[0] === 7 && r[1] === 'key' && r[2] === 'ArrowRight' && r[3] === false), 'held key release during pause drained on tick 7');
  assert.ok(logAfterResume.some((r) => r[0] === 7 && r[1] === 'up'), 'held pointer release during pause drained on tick 7');
  assert.ok(!logAfterResume.some((r) => r[1] === 'key' && r[2] === 'ArrowLeft'), 'new keydown during pause was ignored');
  assert.ok(!logAfterResume.some((r) => r[1] === 'move'), 'pointer move during pause was ignored');

  // SVG export at tick 9 carries t: 1, tick-qualified filename, and matching companion .session.json.
  el('svg').onclick();
  assert.deepEqual(downloads.slice(-2), ['vec-3-t9.svg', 'vec-3-t9.session.json']);
  const mSvg9 = svgManifest(await blobs.at(-2).text());
  const sess9 = JSON.parse(await blobs.at(-1).text());
  assert.equal(mSvg9.t, 1);
  assert.deepEqual(mSvg9.session, { hz: 60, ticks: 9, digest: api.play.digest(sess9.log), file: 'vec-3-t9.session.json' });
  assert.equal(sess9.ticks, 9);
  assert.equal(frames.size, 1, 'live RAF stays active after SVG export');

  // MP4 1x draft button (#film2) exports all ticks so far (10 frames) with soundtrack,
  // tick-qualified MP4 + companion .session.json, pausing & locking controls, then resuming.
  el('film2').dataset.film = '1';
  el('film2').onclick();
  assert.equal(el('film2').disabled, true, 'film button disables while busy');
  assert.equal(el('restart').disabled, true, 'restart disables during MP4 export');
  assert.equal(frames.size, 0, 'live RAF is paused during MP4 export');
  assert.match(el('filmnote').textContent, /10 frames/, 'progress note uses live session frame count (tick + 1)');
  clock.now += 4000;
  for (let i = 0; i < 40 && el('film2').disabled; i++) await new Promise((r) => setImmediate(r));
  assert.equal(el('film2').disabled, false, 'film button re-enables after MP4 export');
  assert.equal(el('film1').disabled, false);
  assert.equal(el('restart').disabled, false);
  assert.deepEqual(downloads.slice(-2), ['vec-3-t9-80x60.mp4', 'vec-3-t9.session.json']);
  const mp4Bytes = new Uint8Array(await blobs.at(-2).arrayBuffer());
  const mp4Sess = JSON.parse(await blobs.at(-1).text());
  const parsed = readMp4(mp4Bytes);
  assert.deepEqual(parsed.manifest.session, { hz: 60, ticks: 9, digest: api.play.digest(mp4Sess.log), file: 'vec-3-t9.session.json' });
  assert.equal(mp4Sess.ticks, 9);
  assert.deepEqual(parsed.manifest.film, { frames: 10, hz: 60, loop: false, scale: 1 });
  assert.ok(parsed.tracks.some((tr) => tr.kind === 'soun'), 'live MP4 carries soundtrack from live cues');
  assert.equal(frames.size, 1, 'live RAF resumes after MP4 export');
  frame(clock.now);
  assert.equal(api.read().play.tick, 9, 'resumed at the exact same tick without burst');

  // MP4 1920 px button (#film1) also exports live session at filmScale with companion session.
  el('restart').onclick();
  assert.equal(api.read().play.tick, 0);
  el('film1').dataset.film = '';
  el('film1').onclick();
  for (let i = 0; i < 40 && el('film1').disabled; i++) await new Promise((r) => setImmediate(r));
  assert.equal(el('film1').disabled, false);
  assert.equal(downloads.at(-1), 'vec-3-t0.session.json');
  assert.match(downloads.at(-2), /^vec-3-t0-\d+x\d+\.mp4$/);
  const parsedFull = readMp4(new Uint8Array(await blobs.at(-2).arrayBuffer()));
  assert.equal(parsedFull.manifest.film.frames, 1);
  assert.ok(parsedFull.manifest.film.scale >= 24, 'full film button scales long edge to 1920 px');
  assert.deepEqual(parsedFull.manifest.session, { hz: 60, ticks: 0, digest: api.play.digest([]), file: 'vec-3-t0.session.json' });
  assert.equal(frames.size, 1, 'live RAF resumes after full MP4 export');

  // Failed PNG export reports error, downloads nothing, restores controls, and still resumes live RAF cleanly.
  const dlBeforeFail = downloads.length;
  failBlob = true;
  png.onclick();
  for (let i = 0; i < 10 && !el('err').textContent; i++) await new Promise((r) => setImmediate(r));
  failBlob = false;
  assert.match(el('err').textContent, /could not encode.*PNG/);
  assert.equal(downloads.length, dlBeforeFail, 'failed export downloads no media or companion file');
  assert.equal(png.disabled, false, 'controls restore after failed export');
  assert.equal(frames.size, 1, 'live RAF resumes even after a failed PNG export');

  // Raster-only play piece keeps PNG and film enabled but disables SVG with raster-only note.
  api.select('raster-only');
  assert.equal(png.disabled, false);
  assert.equal(el('svg').disabled, true, 'SVG stays disabled for raster-only play piece');
  assert.equal(el('film1').disabled, false);
  assert.equal(el('film2').disabled, false);
  assert.equal(el('svgnote').textContent, 'SVG is off: this piece draws pixels, not vector paths. Export PNG instead.');

  // A session stopped by a throwing step stays stopped after export (does not resume broken loop).
  api.select('brittle');
  frame(clock.now += 60);
  assert.equal(api.read().play.tick, 2);
  assert.equal(frames.size, 0, 'throwing step stopped live RAF');
  el('svg').onclick();
  assert.deepEqual(downloads.slice(-2), ['brittle-5-t2.svg', 'brittle-5-t2.session.json']);
  assert.equal(svgManifest(await blobs.at(-2).text()).session.ticks, 2);
  assert.equal(frames.size, 0, 'exporting a stopped session does not resume it');

  // Without H.264, an interactive piece offers WebM instead of MP4 with its live-session note.
  const noH264 = fakeCodecs({ supported: () => false });
  const webmPage = fakePage({
    modules: { 'examples/index.js': exportableRegistry },
    fields: () => ({ disabled: false, hidden: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }), focus() {} }),
    globals: { VideoEncoder: noH264.VideoEncoder, VideoFrame: noH264.VideoFrame },
  });
  assert.deepEqual(plain(await webmPage.api.filmOffer()), { format: 'webm', reason: 'h264' });
  assert.equal(webmPage.elements.get('mp4').hidden, true);
  assert.equal(webmPage.elements.get('webm').hidden, false);
  assert.match(webmPage.elements.get('videonote').textContent, /session played so far.*pauses during export/i);

  // With H.264 supported but neither AAC nor Opus supported, an interactive piece also falls back to WebM
  // rather than offering MP4 that would fail on live sound cues.
  const noAudio = fakeCodecs({ aac: false, opus: false });
  const noAudioPage = fakePage({
    modules: { 'examples/index.js': exportableRegistry },
    fields: () => ({ disabled: false, hidden: false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 60 }), focus() {} }),
    globals: {
      VideoEncoder: noAudio.VideoEncoder, VideoFrame: noAudio.VideoFrame,
      AudioEncoder: noAudio.AudioEncoder, AudioData: noAudio.AudioData,
    },
  });
  assert.deepEqual(plain(await noAudioPage.api.filmOffer()), { format: 'webm', reason: 'soundtrack' });
  assert.equal(noAudioPage.elements.get('mp4').hidden, true);
  assert.equal(noAudioPage.elements.get('webm').hidden, false);
  assert.match(noAudioPage.elements.get('videonote').textContent, /AAC nor Opus.*session sound cues/i);
});

test('play.panel emits zero bytes on external pages without it, and renders an accessible Escape-dismissible popover that queues actions', () => {
  const path = require('node:path');
  const { html, bundle, pageModules } = require('../tools/build-page.js');
  const { loadExternal } = require('../tools/piece-input.js');

  // External play piece without play.panel emits zero panel markup, CSS or wiring.
  const noPanelExt = loadExternal(path.join(__dirname, '..', 'tools', 'fixtures', 'play-piece.cjs'));
  const noPanelHtml = html(bundle(noPanelExt, pageModules(noPanelExt)), { count: 1, player: true });
  assert.equal(noPanelHtml.includes('playPanel'), false, 'zero playPanel DOM/JS emitted when play.panel is omitted');
  assert.equal(noPanelHtml.includes('play-panel'), false, 'zero play-panel CSS emitted when play.panel is omitted');

  // Studio/player page with a piece declaring play.targets + play.panel:
  const winListeners = {};
  let focusedEl = null;
  let popoverShown = 0, popoverHidden = 0;
  function panelRegistry(module) {
    module.exports = {
      inspector: {
        name: 'inspector', size: { w: 80, h: 60 }, seed: 2,
        state: () => ({ count: 0 }),
        play: {
          targets: () => [
            { name: 'node-a', label: 'Node A', x: 10, y: 10, w: 28, h: 28 },
            { name: 'node-b', label: 'Node B', x: 45, y: 10, w: 28, h: 28 },
          ],
          panel: (s, target) => ({
            title: target === 'node-a' ? 'Node A Inspector' : 'Node B Inspector',
            rows: [['Count', String(s.count)]],
            actions: [{ id: 'inc', label: 'Increment' }],
          }),
          step(s, inputs) {
            for (const e of inputs) if (e.kind === 'action' && e.action === 'inc') s.count++;
          },
        },
        draw(g, s) { g.fillRect(0, 0, 10 + s.count, 10); },
      },
    };
  }
  const clock = { now: 0 };
  const page = fakePage({
    modules: { 'examples/index.js': panelRegistry },
    window: {
      innerWidth: 800, innerHeight: 600,
      addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    },
    fields: () => ({
      disabled: false, hidden: true, style: {},
      getBoundingClientRect: () => ({ left: 20, top: 30, right: 180, bottom: 150, width: 160, height: 120 }),
      focus() { focusedEl = this; },
      showPopover() { popoverShown++; },
      hidePopover() { popoverHidden++; },
    }),
    now: () => clock.now,
  });
  const targetsHost = page.document.getElementById('targets');
  const panelEl = page.document.getElementById('playPanel');
  assert.equal(targetsHost.children.length, 2);
  const btnA = targetsHost.children[0], btnB = targetsHost.children[1];
  assert.equal(btnA.attributes['aria-controls'], 'playPanel');
  assert.equal(btnA.attributes['aria-expanded'], 'false');

  // Keyboard/AT button activation opens popover anchored to node-a, moves focus inside, and updates aria-expanded.
  btnA.onclick();
  assert.equal(panelEl.hidden, false);
  assert.equal(popoverShown, 1);
  assert.equal(btnA.attributes['aria-expanded'], 'true');
  assert.equal(btnB.attributes['aria-expanded'], 'false');
  assert.match(String(panelEl.style.left), /^\d+px$/);
  assert.deepEqual(plain(page.api.read().play.panel), {
    target: 'node-a',
    card: { title: 'Node A Inspector', rows: [['Count', '0']], actions: [{ name: 'inc', label: 'Increment' }] },
  });

  // Clicking the action button queues { kind: 'action', target: 'node-a', action: 'inc' } for the next tick,
  // and in-place DOM reconciliation preserves the exact action <button> node across live row value updates!
  const actionsWrap = panelEl.children.find((ch) => ch.className === 'play-panel-actions');
  const actBtn = actionsWrap.children[0];
  actBtn.focus();
  assert.equal(focusedEl, actBtn);
  actBtn.onclick();
  page.frame(clock.now += 20);
  assert.deepEqual(plain(page.api.saveSession().log).filter((r) => r[1] === 'action'), [[1, 'action', 'node-a', 'inc']]);
  assert.equal(plain(page.api.read().play.panel).card.rows[0][1], '1', 'open panel refreshes row value on redraw');
  assert.equal(panelEl.children.find((ch) => ch.className === 'play-panel-actions').children[0], actBtn, 'action button node is reconciled in place without detaching focus');
  assert.equal(focusedEl, actBtn, 'keyboard focus inside panel survives live row updates');

  // Escape closes popover and restores focus to the triggering target button.
  panelEl.onkeydown({ key: 'Escape', preventDefault() {} });
  assert.equal(panelEl.hidden, true);
  assert.equal(popoverHidden, 1);
  assert.equal(btnA.attributes['aria-expanded'], 'false');
  assert.equal(page.api.read().play.panel, null);
  assert.equal(focusedEl, btnA, 'Escape restores focus to triggering target button');
});
