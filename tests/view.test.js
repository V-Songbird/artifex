'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { crc32, deflateSync } = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { view } = require('artifex-engine');
const browser = require('../tools/lib/native-page.js');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function pixel(red, alpha = 255) {
  function chunk(name, data) {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
    chunk('IDAT', deflateSync(Buffer.from([0, red, 0, 0, alpha]))), chunk('IEND', Buffer.alloc(0))]);
}

function project(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(tmpdir()), 'artifex-view-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, name);
  fs.writeFileSync(file('before.png'), pixel(0));
  fs.writeFileSync(file('test.html'), '<button>Test</button>');
  return file;
}

function mockPage(t) {
  return t.mock.method(browser, 'page', async (bytes, settings, action) => {
    const captures = [];
    const result = await action({ snap: async out => { captures.push({ out, bytes: pixel(100 + captures.length) }); } });
    return { initial: pixel(0), controls: [{ tag: 'button' }], result, captures };
  });
}

test('the package measures a file directly and the installed command reports the same measurements', async t => {
  const file = project(t);
  const run = (...args) => spawnSync(process.execPath, [require.resolve('../tools/cli.js'), 'view', ...args, '--json'],
    { encoding: 'utf8', cwd: file('.') });
  const report = await view(file('before.png'));
  const child = run('before.png');
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { ok: true, tool: 'view', ...report });
  assert.equal(report.source.sha256, hash(pixel(0)));
  assert.equal(report.opaque, 1);
  const bad = run('before.png', '--agains', 'before.png');
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).error.hint, '--against');
  assert.match(bad.stderr, /usage: artifex view/);
});

test('direct and browser images expose independent RGBA copies outside JSON', async t => {
  const file = project(t);
  fs.writeFileSync(file('hidden.png'), pixel(73, 0));
  const direct = await view(file('hidden.png'));
  mockPage(t);
  const page = await view(file('test.html'), { width: 1, height: 1 }, ({ snap }) => snap());
  for (const [image, red, alpha] of [[direct, 73, 0], [page, 0, 255], [page.captures[0], 100, 255]]) {
    image.rgba().fill(99);
    assert.deepEqual(image.rgba(), new Uint8Array([red, 0, 0, alpha]));
    assert.ok(!Object.keys(image).includes('rgba'));
    assert.doesNotMatch(JSON.stringify(image), /"rgba"/);
  }
});

test('PCM24 exposes bit depth in JSON and editable samples only in Node', async t => {
  const file = project(t);
  const bytes = Buffer.from('524946462800000057415645666d74201000000001000100401f0000c05d000003001800646174610300000001008000', 'hex');
  fs.writeFileSync(file('mono.wav'), bytes);
  const report = await view(file('mono.wav'));
  report.samples()[0][0] = 0;
  report.pcm()[0][0] = 0;
  assert.deepEqual(report.pcm(), [new Int32Array([-8388607])]);
  assert.ok(!Object.keys(report).includes('pcm'));
  assert.deepEqual(report.samples(), [new Float64Array([-8388607 / 8388608])]);
  assert.ok(!Object.keys(report).includes('samples'));
  const json = JSON.parse(JSON.stringify(report));
  assert.equal(json.bits, 24);
  assert.ok(!Object.hasOwn(json, 'samples'));
  assert.ok(!Object.hasOwn(json, 'pcm'));
});

test('WAV reference and range reach the sample reader', async t => {
  const file = project(t);
  const wav = Buffer.from('524946462800000057415645666d74201000000001000100401f0000803e000002001000646174610400000000000100', 'hex');
  fs.writeFileSync(file('a.wav'), wav);
  wav.writeInt16LE(-3, 46);
  fs.writeFileSync(file('b.wav'), wav);
  const report = await view(file('a.wav'), { against: file('b.wav'), ranges: [[0, 2 / 8000]] });
  assert.equal(report.bits, 16);
  assert.deepEqual(report.samples(), [new Float64Array([0, 1 / 32768])]);
  assert.deepEqual(report.pcm(), [new Int16Array([0, 1])]);
  assert.equal(report.against.sha256, hash(wav));
  assert.equal(report.ranges[0].difference.max, 4);
});

test('view reads the HTML pointer once and preserves the action and viewport', async t => {
  const file = project(t);
  const page = mockPage(t);
  const action = async ({ snap }) => snap();
  for (const pointer of ['mouse', 'touch']) {
    let reads = 0;
    await view(file('test.html'), { width: 1, height: 1, get pointer() { reads++; return pointer; } }, action);
    assert.equal(reads, 1);
    const [, settings, callback] = page.mock.calls.at(-1).arguments;
    assert.deepEqual(settings, { type: 'html', width: 1, height: 1, pointer });
    assert.equal(callback, action);
  }
});

test('view refuses unknown and non-HTML pointer modes before opening a page', async t => {
  const file = project(t);
  const page = mockPage(t);
  for (const pointer of ['pen', null, undefined]) {
    await assert.rejects(view(file('test.html'), { pointer }), /pointer must be mouse or touch/);
  }
  for (const name of ['test.svg', 'before.png', 'test.wav']) {
    for (const pointer of ['mouse', 'touch']) await assert.rejects(view(file(name), { pointer }), /options/);
  }
  assert.equal(page.mock.callCount(), 0);
});

test('initial and later captures carry independent byte hashes and region differences', async t => {
  const file = project(t);
  const page = mockPage(t);
  const report = await view(file('test.html'), { out: file('a.png'), against: file('before.png'),
    width: 1, height: 1, raster: 'software', timeoutMs: 500, regions: [[0, 0, 1, 1]] }, async ({ snap }) => {
    await snap(file('b.png'));
    return 42;
  });
  const [bytes, settings] = page.mock.calls[0].arguments;
  assert.equal(bytes.toString(), '<button>Test</button>');
  assert.equal(hash(bytes), report.source.sha256);
  assert.deepEqual(settings, { type: 'html', width: 1, height: 1, raster: 'software', timeoutMs: 500 });
  assert.equal(report.result, 42);
  assert.equal(hash(report.png()), report.out.sha256);
  assert.equal(hash(report.captures[0].png()), report.captures[0].sha256);
  assert.equal(report.controls[0].tag, 'button');
  assert.equal(report.difference.pixels, 0);
  assert.equal(report.captures[0].regions[0].difference.max, 100);
  for (const record of [report.out, ...report.captures]) assert.equal(hash(fs.readFileSync(record.path)), record.sha256);
  assert.doesNotMatch(JSON.stringify(report), /"Buffer"/);
});

test('unnamed frames expose fresh PNG copies without files or serialized bytes', async t => {
  const file = project(t);
  mockPage(t);
  const report = await view(file('test.html'), { width: 1, height: 1 }, ({ snap }) => snap());
  const [shot] = report.captures;
  assert.equal(shot.sha256, hash(pixel(100)));
  assert.equal(Object.hasOwn(shot, 'path'), false);
  assert.equal(Object.hasOwn(report, 'out'), false);
  for (const [record, red] of [[report, 0], [shot, 100]]) {
    record.png().fill(0);
    assert.equal(hash(record.png()), hash(pixel(red)));
    assert.equal(Object.keys(record).includes('png'), false);
  }
  assert.doesNotMatch(JSON.stringify(report), /"Buffer"/);
  assert.deepEqual(fs.readdirSync(file('.')).sort(), ['before.png', 'test.html']);
});

test('known image constraints fail before opening a page', async t => {
  const file = project(t);
  const page = mockPage(t);
  fs.writeFileSync(file('test.svg'), '<svg/>');
  fs.writeFileSync(file('bad.png'), 'broken');
  for (const options of [{ width: 1 }, { height: 1 }, { width: 0, height: 1 },
    { width: 6000, height: 5000 }, { against: file('before.png') }, { regions: [[1024, 0, 1, 1]] }]) {
    await assert.rejects(view(file('test.html'), options));
  }
  for (const name of ['test.html', 'test.svg']) {
    await assert.rejects(view(file(name), { against: file('bad.png') }));
    await assert.rejects(view(file(name), { regions: [[0, 0, 0, 1]] }));
  }
  assert.equal(page.mock.callCount(), 0);
});

test('refuse stale inputs before publishing the first capture', async t => {
  for (const name of ['test.html', 'before.png']) await t.test(name, async t => {
    const file = project(t);
    mockPage(t);
    const out = file('new.png');
    await assert.rejects(view(file('test.html'), { out, width: 1, height: 1, against: file('before.png') }, async () => {
      fs.appendFileSync(file(name), 'changed');
    }), error => {
      assert.match(error.message, /changed/);
      assert.equal('frames' in error, false);
      return true;
    });
    assert.equal(fs.existsSync(out), false);
  });
});

test('preflight all paths before creating any output', async t => {
  const file = project(t);
  mockPage(t);
  fs.mkdirSync(file('saved'));
  fs.writeFileSync(file('saved/edition.json'), '{}');
  const out = file('new.png');
  for (const [name, pattern] of [['saved/a.png', /edition/], ['new.png', /duplicate/], ['before.png', /new PNG/], ['bad.svg', /png/]]) {
    await t.test(name, async () => {
      await assert.rejects(view(file('test.html'), { out, width: 1, height: 1 }, ({ snap }) => snap(file(name))), pattern);
      assert.equal(fs.existsSync(out), false);
      assert.equal(hash(fs.readFileSync(file('before.png'))), hash(pixel(0)));
    });
  }
});

test('a failed second write leaves no public images or partial work', async t => {
  const file = project(t);
  mockPage(t);
  const write = fs.writeFileSync;
  let writes = 0;
  t.mock.method(fs, 'writeFileSync', (name, bytes, options) => {
    if (++writes === 2) {
      write(name, bytes.subarray(0, 3), options);
      throw new Error('disk full');
    }
    write(name, bytes, options);
  });
  await assert.rejects(view(file('test.html'), { out: file('a.png'), width: 1, height: 1 }, ({ snap }) => snap(file('b.png'))),
    { message: /disk full/, published: [] });
  assert.deepEqual(fs.readdirSync(file('.')).sort(), ['before.png', 'test.html']);
});

test('link failure survives cleanup errors and later staging directories are cleaned', async t => {
  const file = project(t);
  mockPage(t);
  const denied = Object.assign(new Error('link denied'), { code: 'EPERM', syscall: 'link' });
  t.mock.method(fs, 'linkSync', () => { throw denied; });
  const remove = t.mock.method(fs, 'rmSync');
  remove.mock.mockImplementationOnce(() => { throw new Error('file busy'); });
  await assert.rejects(view(file('test.html'), { out: file('a.png'), width: 1, height: 1 }, ({ snap }) => snap(file('b.png'))), error => {
    assert.equal(error, denied);
    assert.deepEqual(error.published, []);
    assert.match(error.message, /link denied.*hard links.*file busy/s);
    assert.equal(error.cleanup.length, 2);
    return true;
  });
  assert.equal(remove.mock.callCount(), 2);
  assert.equal(fs.readdirSync(file('.')).filter(name => name.startsWith('.view-')).length, 1);
});

test('a failed second link keeps every measured PNG in order, including unnamed frames', async t => {
  const file = project(t);
  const page = mockPage(t);
  const first = file('first.png');
  const second = file('second.png');
  const failure = new Error('link denied');
  const link = fs.linkSync;
  t.mock.method(fs, 'linkSync', (source, target) => {
    if (target === second) throw failure;
    link(source, target);
  });
  await assert.rejects(view(file('test.html'), { width: 1, height: 1 }, async ({ snap }) => {
    await snap(first);
    await snap();
    await snap(second);
  }), error => {
    assert.equal(error, failure);
    assert.deepEqual(error.published, [first]);
    assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(error)), 'frames'), false);
    assert.ok(Object.isFrozen(error.frames));
    const hashes = [0, 100, 101, 102].map(red => hash(pixel(red)));
    assert.deepEqual(error.frames.map(frame => frame.sha256), hashes);
    for (const frame of error.frames) {
      assert.ok(Object.isFrozen(frame));
      assert.deepEqual(Reflect.ownKeys(frame).sort(), ['png', 'sha256']);
      const bytes = frame.png();
      assert.ok(Buffer.isBuffer(bytes));
      assert.equal(hash(bytes), frame.sha256);
      bytes.fill(0);
      assert.equal(hash(frame.png()), frame.sha256);
    }
    return true;
  });
  assert.equal(page.mock.callCount(), 1);
  assert.equal(hash(fs.readFileSync(first)), hash(pixel(100)));
  assert.equal(fs.existsSync(second), false);
});

test('a competing writer keeps the second path and only the first link is reported', async t => {
  for (const busy of [false, true]) await t.test(busy ? 'cleanup fails' : 'cleanup succeeds', async t => {
    const file = project(t);
    mockPage(t);
    const out = file('first.png');
    const second = file('second.png');
    const link = fs.linkSync;
    t.mock.method(fs, 'linkSync', (source, target) => {
      if (target === second) fs.writeFileSync(second, 'other writer', { flag: 'wx' });
      link(source, target);
    });
    const cleanup = new Error('directory busy');
    if (busy) t.mock.method(fs, 'rmdirSync').mock.mockImplementationOnce(() => { throw cleanup; });
    await assert.rejects(view(file('test.html'), { out, width: 1, height: 1 }, async ({ snap }) => {
      await snap(second);
      await snap(file('third.png'));
    }), error => {
      assert.equal(error.code, 'EEXIST');
      assert.deepEqual(error.published, [out]);
      assert.equal(error.message.split('Published PNGs:\n')[1], out);
      assert.doesNotMatch(error.message, /in-memory/);
      if (busy) {
        assert.deepEqual(error.cleanup, [cleanup]);
        assert.match(error.message, /directory busy/);
      }
      return true;
    });
    assert.equal(hash(fs.readFileSync(out)), hash(pixel(0)));
    assert.equal(fs.readFileSync(second, 'utf8'), 'other writer');
    assert.equal(fs.existsSync(file('third.png')), false);
    assert.equal(fs.readdirSync(file('.')).filter(name => name.startsWith('.view-')).length, Number(busy));
  });
});

test('unsupported links explain how to capture in memory', async t => {
  const file = project(t);
  mockPage(t);
  const link = t.mock.method(fs, 'linkSync');
  for (const code of ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']) {
    const failure = Object.assign(new Error('cannot link'), { code, syscall: 'link' });
    link.mock.mockImplementationOnce(() => { throw failure; });
    await assert.rejects(view(file('test.html'), { out: file('new.png'), width: 1, height: 1 }, async () => {}),
      { code, message: /cannot link.*hard links.*in-memory/, published: [] });
    assert.ok(failure.message.includes('error.frames[i].png()'));
    assert.equal(failure.frames.length, 1);
    assert.equal(failure.frames[0].sha256, hash(pixel(0)));
    assert.equal(hash(failure.frames[0].png()), hash(pixel(0)));
  }
  assert.deepEqual(fs.readdirSync(file('.')).sort(), ['before.png', 'test.html']);
});

test('cleanup failure after publication reports the error and leaves the complete PNG', async t => {
  const file = project(t);
  mockPage(t);
  const out = file('new.png');
  t.mock.method(fs, 'rmdirSync').mock.mockImplementationOnce(() => { throw new Error('directory busy'); });
  const later = file('later.png');
  await assert.rejects(view(file('test.html'), { out, width: 1, height: 1 }, ({ snap }) => snap(later)), error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /cleanup failed.*directory busy/);
    assert.equal(error.errors.length, 1);
    assert.deepEqual(error.published, [out, later]);
    assert.equal(error.message.split('Published PNGs:\n')[1], [out, later].join('\n'));
    return true;
  });
  assert.equal(hash(fs.readFileSync(later)), hash(pixel(100)));
  assert.equal(hash(fs.readFileSync(out)), hash(pixel(0)));
});

test('reject mismatched operations and directory links', async t => {
  const file = project(t);
  await assert.rejects(view(file('before.png'), { out: file('a.png') }), /options/);
  await assert.rejects(view(file('before.png'), {}, () => {}), /callback/);
  await assert.rejects(view(file('test.html'), { against: file('test.html') }), /png/);
  await assert.rejects(view(file('before.png'), { regions: Array(1) }), /region/i);
  fs.mkdirSync(file('real'));
  fs.symlinkSync(file('real'), file('link'), 'junction');
  await assert.rejects(view(file('test.html'), { out: file('link/a.png') }), /links/);
  assert.equal(fs.existsSync(file('real/a.png')), false);
});

test('framePixels verifies PNG CRC32 via native-read.js and CLI help respects -- and docs/apis/work.md', async t => {
  const viewTool = require('../tools/view.js');
  const file = project(t);
  const frame = pixel(42);
  t.mock.method(browser, 'page', async () => ({ initial: frame, controls: [], result: undefined, captures: [] }));
  const report = await view(file('test.html'), { width: 1, height: 1 });
  assert.deepEqual(report.rgba(), new Uint8Array([42, 0, 0, 255]));
  // Flip one bit in the IDAT chunk's CRC32: native-read.js rejects it instead of silently decoding.
  frame[frame.length - 13] ^= 1;
  assert.throws(() => report.rgba(), /checksum mismatch/);
  assert.equal(fs.readFileSync(require.resolve('../tools/view.js'), 'utf8').includes('measure-reference.js'), false);

  const lines = [];
  await viewTool.main(['--help'], file('.'), line => lines.push(line));
  assert.match(lines[0], /docs\/apis\/work\.md/);
  assert.doesNotMatch(lines[0], /package README/);

  assert.deepEqual(viewTool.parseArgs(['--help']), { help: true, json: false });
  assert.deepEqual(viewTool.parseArgs(['-h', '--json']), { help: true, json: true });
  assert.deepEqual(viewTool.parseArgs(['--', '--help']), { file: '--help', options: {}, json: false, help: false });
  assert.deepEqual(viewTool.parseArgs(['--', '-h']), { file: '-h', options: {}, json: false, help: false });
  assert.deepEqual(viewTool.parseArgs(['--', '--json']), { file: '--json', options: {}, json: false, help: false });
  assert.deepEqual(viewTool.parseArgs(['--', '-']), { file: '-', options: {}, json: false, help: false });
  assert.deepEqual(viewTool.parseArgs(['--out=-h.png', 'a.html']), { file: 'a.html', options: { out: '-h.png' }, json: false, help: false });
  assert.throws(() => viewTool.parseArgs(['--out', '-h', 'a.html']), /--out needs a value/);

  fs.writeFileSync(file('-h.png'), pixel(12));
  const out = [];
  const dashReport = await viewTool.main(['--', '-h.png'], file('.'), line => out.push(line));
  assert.equal(dashReport.opaque, 1);
  assert.match(out[0], /^view: -h\.png \(png, 1 x 1\)/);
  await assert.rejects(viewTool.main(['--', '--help'], file('.'), () => {}), /give a local html or svg or png or wav file/);
});
