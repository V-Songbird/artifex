'use strict';

// How every tool reads a saved film's frames: seek, then ask until the browser
// holds the frame that was sought. It can report the seek done while it holds no
// frame yet, or still holds the one it showed before. And how a frame read is told
// from another frame's.

const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { seekFrame, likeness, mostDrawn, withSeekFrame } = require('../tools/lib/film-frame.js');
const { compareFilm, compareWebm, decodedFrame, scanFilm, filmFrames, replayVerdict } = require('../tools/replay.js');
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

/** What seekFrame says of the frame at `time` that starts at `from`, within `slack`, in `page`: the frame as its index. */
async function read(page, time, from, slack) {
  const got = await page.run(`(${seekFrame})`)(page.video(), time, from, slack);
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

test('two frames of a film at 240 a second are told apart, and one that starts a rounding away from its place is taken', async () => {
  const fast = Array.from({ length: 4 }, (_, i) => i / 240);
  assert.deepEqual(await read(filmPage(fast, { stale: 1 }), 1.5 / 240, 1 / 240), { frame: 1 }, 'not frame 0, 4 ms before');
  assert.deepEqual(await read(filmPage(fast.map((s) => s + 0.0009)), 2.5 / 240, 2 / 240), { frame: 2 });
  // An MP4 of 0.3333 frames a second counts 333 ticks a second, so its frame 4 starts at 12 s, not at 12.0012.
  const slow = [0, 1, 2, 3, 4, 5].map((i) => Math.round(i * 333 / 0.3333) / 333);
  assert.deepEqual(await read(filmPage(slow, { stale: 1 }), 4.5 / 0.3333, 4 / 0.3333), { frame: 4 });
  // A recording's frames 1 and 2 start 20 ms apart, and frame 2 lasts 190: frame 1 is not taken for it.
  const clock = [0, 0.04, 0.06, 0.25], late = filmPage(clock, { stale: Infinity });
  assert.match((await read(late, 0.155, 0.06, 0.0005)).error, /^it still held the frame that starts at 0 s, not 0.06 s$/);
});

test('every reader of a saved film draws the frames it sought while the browser still holds the one before', async () => {
  const hz = 12, even = Array.from({ length: 12 }, (_, i) => i / hz), all = even.map((_, i) => i);
  // A recording's blocks start when the clock said: frames 1 and 2 came early, a millisecond apart.
  const clock = [0, 42, 43, 250, 333, 417, 500, 583, 667, 750, 833, 917].map((ms) => ms / 1000);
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

/** Redraws of flat greys, `size` pixels each: frame j has level(j). `asked` holds the frames drawn. */
function greys(level, size = 100) {
  const asked = new Set(), at = (j) => Uint8ClampedArray.from({ length: size * 4 }, (_, k) => (k % 4 === 3 ? 255 : level(j)));
  return { asked, at, drawn: (j) => { asked.add(j); return at(j); } };
}
const byNumber = (set) => [...set].sort((a, b) => a - b);

test('a frame is held against the others compared, and against those 1, 2, 4... away on each side as far as the first that it plainly is not', () => {
  const frames = [0, 10, 20, 30, 40], slow = greys((j) => 3 * j);
  // Three levels a frame: 1 and 2 frames away change by under 8 levels, and 4 away by 12.
  assert.deepEqual(likeness(slow.at(16), 20, frames, slow.drawn), { psnr: 26.55, neighbours: [{ frame: 16, psnr: 99, times: 22.6 }] }, 'four frames late, which no other frame compared would tell');
  assert.deepEqual(byNumber(slow.asked), [0, 10, 12, 16, 18, 19, 20, 21, 22, 24, 28, 30, 40]);
  // Ten levels a frame, and the film two frames late: the frame before lies nearer, 3.8 times, and the one before it is the one shown.
  const quick = greys((j) => 10 * j);
  assert.deepEqual(likeness(quick.at(8), 10, [0, 5, 10, 15, 20], quick.drawn), { psnr: 22.11, neighbours: [{ frame: 8, psnr: 99, times: 61 }] });
  // One frame late, it plainly is neither the frame 2 after nor the one 4 before, so none beyond them is drawn.
  const brief = greys((j) => 10 * j);
  assert.deepEqual(likeness(brief.at(9), 10, [0, 10, 20], brief.drawn).neighbours.map((n) => n.frame), [9]);
  assert.deepEqual(byNumber(brief.asked), [0, 6, 8, 9, 10, 11, 12, 20]);
  // A loop as long as the step from one frame compared to the next looks the same at each of them.
  const loop = greys((j) => 10 * (5 - Math.abs(5 - (j % 10))));
  assert.deepEqual(likeness(loop.at(8), 10, [0, 10, 20], loop.drawn), { psnr: 22.11, neighbours: [{ frame: 8, psnr: 99, times: 61 }] }, 'two frames late');
  // The first frame and the last have one side.
  const first = greys((j) => 3 * j);
  likeness(first.at(4), 0, frames, first.drawn);
  assert.deepEqual(byNumber(first.asked), [0, 1, 2, 4, 8, 10, 20, 30, 40]);
});

test('the most frames that judging a film can draw are those drawn where nothing tells one from another', () => {
  for (const [n, most] of [[1, 1], [12, 12], [47, 47], [300, 208], [9000, 438]]) {
    const frames = filmFrames(n), still = greys(() => 90, 4);
    for (const i of frames) likeness(still.at(i), i, frames, still.drawn);
    assert.deepEqual([still.asked.size, mostDrawn(frames)], [most, most], `${n} frames`);
  }
});

test('a film a frame late is refused where all that moves is one pixel, which the others compared do not show', () => {
  // Pixel j of frame j is a dark grey on black, so a frame lies only 5400 squared levels from the redraw of the one before.
  const drawn = (j) => Uint8ClampedArray.from({ length: 4 * 47 }, (_, k) => (k % 4 === 3 ? 255 : Math.floor(k / 4) === j ? 30 : 0));
  const frames = filmFrames(47), read = (shown) => frames.map((i) => ({ frame: i, ...likeness(drawn(shown(i)), i, frames, drawn) }));
  assert.deepEqual(frames.slice(0, 3), [0, 2, 4], 'every other frame is compared');
  assert.equal(replayVerdict(read((i) => i)).match, true);
  const late = read((i) => Math.max(0, i - 1));
  assert.deepEqual(late[1], { frame: 2, psnr: 32.3, neighbours: [{ frame: 1, psnr: 99, times: 3.7 }] });
  assert.match(replayVerdict(late).detail, /^23 of the 24 frames compared look more like another frame than themselves; frame 2 looks more like frame 1 /);
});

test('what a frame owes another counts only the colours that tell the two apart, and only past a codec\'s small change', () => {
  // Frame 1's redraw changes the first `n` colours of black by `step`; the film holds `got` there, and noise in the rest.
  const picture = (n, value, rest = 0) => Uint8ClampedArray.from({ length: 1600 }, (_, k) => (k % 4 === 3 ? 255 : k - Math.floor(k / 4) < n ? value : rest));
  const held = (n, step, got, noise = 0) => likeness(picture(n, got, noise), 0, [0, 1], (j) => picture(n, j ? step : 0)).neighbours;
  assert.deepEqual(held(20, 20, 20), [{ frame: 1, psnr: 99, times: 5 }], '8000 squared levels say no more than five times');
  assert.deepEqual(held(21, 20, 20), [{ frame: 1, psnr: 99, times: 5.2 }], 'and 8400 say more');
  assert.deepEqual(held(21, 40, 30), [{ frame: 1, psnr: 45.7, times: 5.1 }], 'an error of 30 levels against one of 10');
  assert.deepEqual(held(900, 7, 7), [], 'a colour that changes by 7 levels tells nothing');
  assert.deepEqual(held(900, 8, 8), [{ frame: 1, psnr: 99, times: 29.8 }], 'one that changes by 8 does');
  // A small change over a rough picture: hardly nearer in dB, plainly another frame's all the same.
  const small = likeness(picture(30, 24, 7), 0, [0, 1], (j) => picture(30, j ? 24 : 0));
  assert.deepEqual(small, { psnr: 30.19, neighbours: [{ frame: 1, psnr: 31.34, times: 9.64 }] });
  // Drawn pixels count over black, as the film holds them.
  const veil = (level, alpha) => Uint8ClampedArray.from({ length: 400 }, (_, k) => (k % 4 === 3 ? alpha : level));
  assert.deepEqual(likeness(veil(100, 255), 0, [0, 1], (j) => (j ? veil(100, 255) : veil(200, 128))).psnr, 56.26);
});

test('the frame that lies closest and the one shown most plainly are both told', () => {
  // The film's frame 0 is a little nearer frame 1 all over, and is frame 2 in ten pixels.
  const part = (corner, rest) => Uint8ClampedArray.from({ length: 4000 }, (_, k) => (k % 4 === 3 ? 255 : k < 40 ? corner : rest));
  const drawn = (j) => [part(0, 100), part(0, 120), part(60, 100)][j];
  assert.deepEqual(likeness(part(55, 111), 0, [0, 1, 2], drawn).neighbours.map((n) => [n.frame, n.times]), [[1, 1.49], [2, 33.73]]);
});
