'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { view, png, wav } = require('artifex-engine');
const browser = require('../tools/lib/native-page.js');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pixel = red => png(1, 1, { rgba: Uint8Array.of(red, 0, 0, 0) });
const tone = value => wav(8000, [[value]], { bits: 24 });

function temporary(t, name, data) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(tmpdir()), 'artifex-memory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, name);
  fs.writeFileSync(file, data);
  return file;
}

for (const [type, draft, before] of [['png', pixel(1), pixel(0)], ['wav', tone(0.5), tone(0)]]) {
  test(type + ' snapshots both inputs before other option getters and keeps exact bytes outside JSON', async t => {
    const file = temporary(t, 'draft.' + type, draft);
    const input = Buffer.from(draft), ref = Buffer.from(before);
    const pending = view(input, {
      get against() { input.fill(0); return ref; },
      get [type === 'png' ? 'regions' : 'ranges']() { ref.fill(0); return undefined; },
    });
    const report = await pending;
    assert.deepEqual(report.source, { sha256: hash(draft) });
    assert.deepEqual(report.against, { sha256: hash(before) });
    if (type === 'png') assert.equal(report.difference.pixels, 1);
    else assert.equal(report.ranges[0].difference.max, 4194304);
    const fromFile = await view(file, { against: before });
    const vsFile = await view(draft, { against: file });
    assert.deepEqual(fromFile.source, vsFile.against);
    assert.equal(fromFile.source.path, file);
    assert.deepEqual({ ...fromFile, source: report.source }, { ...report });
    fs.writeFileSync(file, before);
    for (const result of [report, fromFile, vsFile]) {
      const copy = result.bytes();
      assert.ok(Buffer.isBuffer(copy));
      assert.equal(copy.buffer.byteLength, copy.length);
      new Uint8Array(copy.buffer).fill(0);
      assert.deepEqual(result.bytes(), draft);
      assert.ok(!Object.keys(result).includes('bytes'));
      assert.doesNotMatch(JSON.stringify(result), /"bytes"|"Buffer"/);
      if (type === 'png') assert.equal(result.rgba()[0], 1);
      else {
        assert.equal(result.samples()[0][0], 0.5);
        assert.equal(result.pcm()[0][0], 4194304);
      }
    }
  });
}

test('only complete PNG or WAV Buffers reach measurement and browser references fail before capture', async t => {
  const page = t.mock.method(browser, 'page', () => assert.fail('unexpected capture'));
  const html = temporary(t, 'page.html', '<p>test</p>');
  const image = pixel(0), audio = tone(0);
  for (const bad of [Buffer.from(html), Buffer.from('<svg/>'), new Uint8Array(image),
    image.subarray(0, -1), audio.subarray(0, -1), Buffer.from('RIFF')]) {
    await assert.rejects(view(bad), /view:/);
    await assert.rejects(view(html, { against: bad }), /view:/);
  }
  await assert.rejects(view(image, { against: audio }), /reference PNG/);
  await assert.rejects(view(audio, { against: image }), /reference WAV/);
  await assert.rejects(view(html, { against: audio }), /reference PNG/);
  await assert.rejects(view(image, { width: 1 }), /png options/);
  for (const type of ['WEBP', 'AVI ']) {
    const riff = Buffer.from('RIFF\x04\0\0\0' + type);
    await assert.rejects(view(riff, { regions: [] }), /give a Buffer containing PNG or WAV bytes/);
  }
  await assert.rejects(view(audio, { regions: [] }), /wav options/);
  await assert.rejects(view(audio, {}, () => {}), /callback/);
  assert.equal(page.mock.callCount(), 0);
});

test('HTML and SVG compare every frame with the original in-memory PNG', async t => {
  t.mock.method(browser, 'page', async (bytes, settings, action) => {
    await action();
    return { initial: pixel(0), captures: [{ bytes: pixel(1) }] };
  });
  for (const type of ['html', 'svg']) {
    const file = temporary(t, 'page.' + type, type === 'html' ? '<p>test</p>' : '<svg/>');
    const against = pixel(0);
    const options = type === 'html' ? { against, width: 1, height: 1 } : { against };
    const report = await view(file, options, async () => {
      await Promise.resolve();
      against.fill(0);
    });
    assert.deepEqual(report.against, { sha256: hash(pixel(0)) });
    assert.equal(report.difference.pixels, 0);
    assert.equal(report.captures[0].difference.pixels, 1);
    assert.equal(report.bytes, undefined);
    assert.equal(report.captures[0].bytes, undefined);
  }
});
