'use strict';

// The page's play mode on a stand-in page: ticks paced by real time with a
// catch-up cap, a hidden page that holds its tick, pointer and key input
// normalised and logged by tick, restart, save session, the describe live
// region, exports held back while playing, and a saved session's film taking
// the piece's place.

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
  assert.deepEqual(plain(api.read().play), { tick: 0, hz: 60, inputs: 0, describe: '0 inputs so far', cues: 0, heard: 0, sound: null, reducedMotion: false });
  assert.equal(el('playGroup').hidden, false);
  assert.equal(el('describe').textContent, '0 inputs so far');
  // Exports wait for a saved session; restart and save session are on.
  assert.equal(png.disabled, true);
  assert.equal(el('svg').disabled, true);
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
  assert.deepEqual(plain(api.read().play), { tick: 0, hz: 60, inputs: 0, describe: '0 inputs so far', cues: 0, heard: 0, sound: null, reducedMotion: false });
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
  assert.equal(sources.length, 4);
  assert.equal(panners.length, 2, 'only non-zero pan cues create a StereoPannerNode');
  assert.deepEqual(panners.map((p) => p.pan.value), [-1, 1]);
  assert.equal(convs.length, 1, 'one live room shared by all wet cues');
  // Cue 0 (pan: -1, wet: 0.3): source -> panner(-1) -> destination + wet send -> room.
  assert.deepEqual(sources[0].to, [panners[0]]);
  assert.ok(panners[0].to.includes(ctx.destination), 'left panner connects dry to destination');
  const send0 = panners[0].to.find((n) => n.kind === 'gain' && n.gain.value === 0.3);
  assert.ok(send0 && send0.to.includes(convs[0]), 'left panner feeds wet send to liveRoom');
  // Cue 1 (pan: 1, wet: 0.25): source -> panner(1) -> destination + wet send -> room.
  assert.deepEqual(sources[1].to, [panners[1]]);
  assert.ok(panners[1].to.includes(ctx.destination), 'right panner connects dry to destination');
  const send1 = panners[1].to.find((n) => n.kind === 'gain' && n.gain.value === 0.25);
  assert.ok(send1 && send1.to.includes(convs[0]), 'right panner feeds wet send to liveRoom');
  // Cue 2 (no pan, wet: 0.2) and Cue 3 (pan: 0): source connects directly to destination with no panner.
  assert.ok(sources[2].to.includes(ctx.destination));
  assert.ok(sources[2].to.some((n) => n.kind === 'gain' && n.gain.value === 0.2 && n.to.includes(convs[0])));
  assert.deepEqual(sources[3].to, [ctx.destination]);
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
