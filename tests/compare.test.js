'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { compare, png } = require('artifex-engine');
const browser = require('../tools/lib/native-page.js');

const pixel = red => png(1, 1, { rgb: Uint8Array.of(red, 0, 0) });
const hash = data => createHash('sha256').update(data).digest('hex');
function report(first, ...rest) {
  return { initial: pixel(first), captures: rest.map(red => ({ bytes: pixel(red) })), controls: [] };
}

test('compare snapshots exact UTF-8 before options and keeps ordered sources and images outside JSON', async t => {
  const originals = ['\ufeff<p>🖌️\r\n', 'draft.html'];
  const sources = originals.slice();
  t.mock.method(browser, 'pages', async (buffers, options, action) => {
    assert.deepEqual(buffers, originals.map(s => Buffer.from(s)));
    assert.deepEqual(options, { width: 900, height: 768, timeoutMs: 100, raster: 'gpu', canvas: '#art' });
    return Promise.all(buffers.map(async (_, i) => ({
      ...report(0, 1, i + 2), controls: [i], result: await action({ snap: async () => {} }, i),
    })));
  });
  const rows = await compare(sources, {
    get width() { sources.length = 0; return 900; }, timeoutMs: 100, raster: 'gpu', canvas: '#art',
  }, async ({ snap }, i) => { await snap(); await snap(); return i + 4; });
  assert.deepEqual(rows.steps, [2]);
  assert.deepEqual(rows.ties, []);
  for (const [i, html] of originals.entries()) {
    const row = rows[i];
    assert.equal(row.html, html);
    assert.equal(row.sha256, hash(html));
    assert.deepEqual(row.controls, [i]);
    assert.equal(row.result, i + 4);
    assert.deepEqual(row.frames.map(f => f.rgba()[0]), [0, 1, i + 2]);
    assert.deepEqual(row.frames[2].png(), pixel(i + 2));
    assert.equal(row.frames[2].sha256, hash(pixel(i + 2)));
    assert.equal(row.frames[2].difference.pixels, i);
  }
  assert.doesNotMatch(JSON.stringify(rows), /"html"|"Buffer"/);
});

test('compare reads one pointer mode for all drafts and forwards the same action', async t => {
  const pages = t.mock.method(browser, 'pages', async () => [report(0), report(1)]);
  const action = async ({ input }) => input('button');
  for (const pointer of ['mouse', 'touch']) {
    let reads = 0;
    await compare(['a', 'b'], { get pointer() { reads++; return pointer; } }, action);
    assert.equal(reads, 1);
    const [, settings, callback] = pages.mock.calls.at(-1).arguments;
    assert.deepEqual(settings, { width: 1024, height: 768, timeoutMs: 60000, raster: 'software', canvas: undefined, pointer });
    assert.equal(callback, action);
  }
});

test('steps separate peers even when both differ equally from draft zero', async t => {
  t.mock.method(browser, 'pages', async (_, options) => {
    assert.deepEqual(options, { width: 1024, height: 768, timeoutMs: 60000, raster: 'software', canvas: undefined });
    return [report(1, 1), report(0, 0), report(0, 2), report(0, 2), report(1, 1)];
  });
  const rows = await compare(['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(rows.steps, [1]);
  assert.deepEqual(rows.ties, [[0, 4], [2, 3]]);
  assert.deepEqual(rows[1].frames[1].difference, rows[2].frames[1].difference);
});

test('retain complementary steps, skip repeats and distinguish a single draft from a tie', async t => {
  const reports = [report(0, 0, 0), report(0, 0, 1), report(1, 1, 0)];
  t.mock.method(browser, 'pages', async buffers => buffers.map(b => reports[Number(b.toString())]));
  assert.deepEqual((await compare(['0', '1', '2'])).steps, [0, 2]);
  const single = await compare(['0']);
  assert.deepEqual(single.steps, []);
  assert.deepEqual(single.ties, []);
  const tied = await compare(['1', '1']);
  assert.deepEqual(tied.steps, []);
  assert.deepEqual(tied.ties, [[0, 1]]);
});

test('reject invalid inputs before opening any page', async t => {
  const pages = t.mock.method(browser, 'pages', async () => []);
  for (const sources of ['a', [], Array(13).fill('a'), Array(1), [''], [' \n'], ['\ud800'], [Buffer.from('a')], [null]]) {
    await assert.rejects(compare(sources), /HTML/);
  }
  await assert.rejects(compare(Array(9).fill('é'.repeat(4 * 1024 * 1024))), /64 MiB/);
  for (const options of [null, [], { widht: 1 }, { out: 'x' }, { [Symbol()]: 1 }, { width: 0 }, { height: '2' },
    { width: 24000001, height: 1 }, { raster: 'cpu' }, { canvas: ' ' }, { canvas: 1 },
    { timeoutMs: 99 }, { timeoutMs: 300001 }, { timeoutMs: 100.5 }]) {
    await assert.rejects(compare(['a'], options), /options|width|height|raster|canvas|timeoutMs/);
  }
  await assert.rejects(compare(['a'], {}, true), /action/);
  for (const pointer of ['pen', null, undefined]) {
    await assert.rejects(compare(['a'], { pointer }), /pointer must be mouse or touch/);
  }
  assert.equal(pages.mock.callCount(), 0);
});

test('missing drafts, unequal steps and corrupt images cannot become ties', async t => {
  let reports;
  t.mock.method(browser, 'pages', async () => reports);
  for (reports of [[report(0)], [report(0), report(0, 1)], [report(0), { ...report(0), initial: Buffer.alloc(0) }]]) {
    await assert.rejects(compare(['a', 'b']));
  }
});
