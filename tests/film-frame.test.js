'use strict';

// How every tool reads a saved film's frames: seek, then ask until the browser
// holds the frame that was sought. It can report the seek done while it holds no
// frame yet, or still holds the one it showed before.

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { seekFrame, withSeekFrame } = require('../tools/lib/film-frame.js');
const { compareFilm, compareWebm, decodedFrame, scanFilm } = require('../tools/replay.js');
const { stripInPage } = require('../tools/check-run.js');
const { filmBoxes } = require('../tools/lib/changes.js');
const { frameDetail } = require('../tools/contact-sheet.js');

/**
 * A page whose film shows frame i from `starts[i]` seconds on. After each seek
 * its element throws for `empty` reads, then holds the frame it showed before for
 * `stale` reads, then the one sought. `log` counts the VideoFrames made and
 * closed, the frames drawn, in order, and the waits between reads, in ms.
 */
function filmPage(starts, { empty = 0, stale = 0, seeks = true, fail = null } = {}) {
  const log = { made: 0, closed: 0, drawn: [], waits: [] };
  const video = () => {
    const v = { videoWidth: 16, videoHeight: 8, readyState: 4, time: 0, held: 0, reads: 0 };
    Object.defineProperties(v, {
      src: { get: () => 'blob:film', set() { setImmediate(() => v.onloadeddata()); } },
      currentTime: { get: () => v.time, set(s) { v.time = s; v.reads = 0; if (seeks) setImmediate(() => v.onseeked()); } },
    });
    return v;
  };
  class VideoFrame {
    constructor(v) {
      v.reads++;
      if (fail) throw fail;
      if (v.reads <= empty) throw Object.assign(new Error('Invalid source state'), { name: 'InvalidStateError' });
      if (v.reads > empty + stale) v.held = starts.findLastIndex((s) => s <= v.time);
      log.made++;
      Object.assign(this, { index: v.held, timestamp: Math.round(starts[v.held] * 1e6) });
    }
    close() { log.closed++; }
  }
  const canvas = () => ({
    getContext: () => ({
      clearRect() {}, fillRect() {}, fillText() {}, drawImage(source) { if (source instanceof VideoFrame) log.drawn.push(source.index); },
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    }),
    toBlob: (done) => done({ arrayBuffer: async () => Uint8Array.of(1).buffer }),
  });
  const api = {
    examples: { a: { name: 'a', time: { hz: 12 } } }, piece: { validate: (p) => p, atBox: (p) => p, solve: () => ({}) },
    render: { playheads: () => starts, drawFrame() {} },
  };
  const globals = {
    window: { __artifex: api }, VideoFrame, Blob, btoa, clearTimeout, fetch: async () => ({ arrayBuffer: async () => new ArrayBuffer(8) }),
    // The 10 s a seek is given run out at once in a page that never seeks, and never in one that does.
    setTimeout: (fn, ms) => { if (ms === 10000) return seeks ? null : setImmediate(fn); log.waits.push(ms); return setImmediate(fn); },
    URL: { createObjectURL: () => 'blob:film', revokeObjectURL() {} },
    document: { createElement: (tag) => (tag === 'video' ? video() : canvas()) },
  };
  return { log, globals, video, run: (code) => vm.runInNewContext(code, globals) };
}

/** What seekFrame says of the frame at `time` that starts at `from`, in `page`: the frame as its index. */
async function read(page, time, from) {
  const got = await page.run(`(${seekFrame})`)(page.video(), time, from);
  return { ...got, ...(got.frame && { frame: got.frame.index }) };
}

test('a film frame is asked for until the browser holds it, past none and past the one before, and each one turned down is closed', async () => {
  const starts = [0, 0.25, 0.5, 0.75], page = filmPage(starts, { empty: 2, stale: 3 });
  assert.deepEqual(await read(page, 0.625, 0.5), { frame: 2 });
  assert.deepEqual([page.log.made, page.log.closed], [4, 3], 'the one handed over stays open for its reader');
  assert.deepEqual(page.log.waits, [20, 20, 20, 20, 20], 'asked again every 20 ms, and with no wait before the first');
  const ready = filmPage(starts);
  assert.deepEqual([await read(ready, 0.625, 0.5), ready.log.waits], [{ frame: 2 }, []]);
});

test('a frame the browser never holds is said to be so, with the one it kept, and a seek that never ends too', async () => {
  const starts = [0, 0.25, 0.5, 0.75], kept = filmPage(starts, { stale: Infinity });
  assert.deepEqual(await read(kept, 0.625, 0.5),
    { readTimeoutMs: 2000, error: 'it still held the frame that starts at 0 s, not 0.5 s', readyState: 4, currentTime: 0.625 });
  assert.deepEqual([kept.log.made, kept.log.closed, kept.log.waits.length], [100, 100, 99], 'a hundred reads, each closed');
  assert.deepEqual(await read(filmPage(starts, { empty: Infinity }), 0.625, 0.5),
    { readTimeoutMs: 2000, error: 'Invalid source state', readyState: 4, currentTime: 0.625 });
  assert.deepEqual(await read(filmPage(starts, { seeks: false }), 0.625, 0.5), { seekTimeoutMs: 10000 });
});

test('a film frame whose read fails for a reason of its own fails at once', async () => {
  const page = filmPage([0, 0.25], { fail: Object.assign(new Error('the format is not supported'), { name: 'NotSupportedError' }) });
  await assert.rejects(read(page, 0.375, 0.25), /the format is not supported/);
  assert.deepEqual(page.log.waits, []);
});

test('two frames of a film at 240 a second are told apart, and one that starts a rounding away is taken', async () => {
  const fast = Array.from({ length: 4 }, (_, i) => i / 240);
  assert.deepEqual(await read(filmPage(fast, { stale: 1 }), 1.5 / 240, 1 / 240), { frame: 1 }, 'not frame 0, 4 ms before');
  assert.deepEqual(await read(filmPage(fast.map((s) => s + 0.0009)), 2.5 / 240, 2 / 240), { frame: 2 });
});

test('every reader of a saved film draws the frames it sought while the browser still holds the one before', async () => {
  const hz = 12, even = Array.from({ length: 12 }, (_, i) => i / hz), all = even.map((_, i) => i);
  // A recording's blocks start when the clock said: frame 1 came late and frame 2 right after it.
  const clock = [0, 40, 60, 250, 333, 417, 500, 583, 667, 750, 833, 917].map((ms) => ms / 1000);
  const middles = clock.map((s, i) => (s + (clock[i + 1] ?? s + 1 / hz)) / 2), recipe = { piece: 'a', seed: 1, film: { scale: 1 } };
  const args = (...list) => `(${['new Uint8Array(8)', ...list.map((v) => JSON.stringify(v))].join(', ')})`;
  for (const [name, starts, code, want] of [
    ['compareFilm', even, withSeekFrame(compareFilm) + args(recipe, all, 0), all],
    ['compareFilm on a joined film\'s second scene', [...even, ...even.map((s) => s + 1)], withSeekFrame(compareFilm) + args(recipe, [0, 5, 11], 12), [12, 17, 23]],
    ['compareWebm', clock, withSeekFrame(compareWebm) + args(recipe, all, middles, clock), all],
    ['decodedFrame', even, withSeekFrame(decodedFrame) + args(7.5 / hz, 7 / hz), [7]],
    ['scanFilm', even, `(() => { const frameChange = () => 0; return ${withSeekFrame(scanFilm)}; })()` + args(hz, 12, 32, null), all],
    ['stripInPage', even, `(() => { ${frameDetail}; return ${withSeekFrame(stripInPage)}; })()` + args('mp4', [0, 4, 11], hz, 32, 32, 4, 10), [0, 4, 11]],
    ['filmBoxes', even, withSeekFrame(filmBoxes) + '(4, [0, 3, 11], 12, 16, 7)', [0, 0, 3, 3, 11, 11]],
  ]) {
    const page = filmPage(starts, { stale: 2 });
    await page.run(code);
    assert.deepEqual([page.log.drawn, page.log.made - page.log.closed], [want, 0], name);
  }
});
