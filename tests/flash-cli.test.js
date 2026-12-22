'use strict';

// npm run flashes in Node: arguments, target and range resolution, in-page
// counting against a stand-in canvas, and CLI human/JSON/mark output.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseArgs, flashTarget, countInPage, countFlashes, formatSummary, main, TIMEOUT_MS } = require('../tools/flash-cli.js');
const { validate, solve } = require('../core/piece.js');
const { exportFilm } = require('../core/film.js');
const { session: startSession } = require('../core/play.js');
const { fakeCodecs } = require('./fake-media.js');

const ROOT = path.join(__dirname, '..');

test('flashes: parseArgs accepts valid options and refuses malformed or conflicting ones', () => {
  assert.deepEqual(parseArgs(['readout']), {
    piece: 'readout', style: null, from: null, to: null, out: null,
    mark: false, json: false, browser: { timeoutMs: TIMEOUT_MS },
  });
  assert.deepEqual(
    parseArgs([
      './piece.cjs', '--from', '1', '--to', '2.5', '--seed', '7', '--scale', '1.5',
      '--shutter', '4', '--box', '405x720', '--mark', '--out', 'm.png', '--json',
      '--edge', 'e.exe', '--timeout-ms', '90000', '--headed',
    ]),
    {
      piece: './piece.cjs', style: null, from: 1, to: 2.5, seed: 7, scale: 1.5, shutter: 4,
      box: { w: 405, h: 720 }, out: 'm.png', mark: true, json: true,
      browser: { timeoutMs: 90000, edge: 'e.exe', headed: true },
    },
  );
  assert.deepEqual(parseArgs(['refit', '--reframe', '0:1280x720,1:405x720']).reframe, [
    { t: 0, w: 1280, h: 720 },
    { t: 1, w: 405, h: 720 },
  ]);
  assert.equal(parseArgs(['play-piece', '--session', 's.session.json']).session, 's.session.json');
  for (const [args, pattern] of [
    [[], /flashes: name the piece to count flashes for/],
    [['a', 'b'], /flashes: one piece per flash count/],
    [['--style', 'dots', 'readout'], /flashes: give a piece or --style, not both/],
    [['readout', '--unknown'], /flashes: unknown option --unknown/],
    [['readout', '--from'], /flashes: --from needs a value/],
    [['readout', '--from', '-1'], /flashes: --from must be a number of seconds/],
    [['readout', '--from', '0', '--from', '1'], /flashes: give --from only once/],
    [['readout', '--to', '0'], /flashes: --to must be a positive number/],
    [['readout', '--to', '1', '--to', '2'], /flashes: give --to only once/],
    [['readout', '--from', '2', '--to', '2'], /flashes: --to \(2\) must be greater than --from \(2\)/],
    [['readout', '--from', '3', '--to', '1'], /flashes: --to \(1\) must be greater than --from \(3\)/],
    [['readout', '--seed', '1.5'], /flashes: --seed takes a whole number/],
    [['readout', '--seed', '1', '--seed', '2'], /flashes: give --seed only once/],
    [['readout', '--scale', '0'], /flashes: --scale must be a positive number/],
    [['readout', '--scale', '1', '--scale', '2'], /flashes: give --scale only once/],
    [['readout', '--shutter', '0'], /flashes: --shutter takes a whole number/],
    [['readout', '--shutter', '17'], /flashes: --shutter takes a whole number/],
    [['readout', '--shutter', '2', '--shutter', '4'], /flashes: give --shutter only once/],
    [['readout', '--box', 'bad'], /flashes: --box needs a box as WIDTHxHEIGHT/],
    [['readout', '--box', '400x400', '--box', '500x500'], /flashes: give --box only once/],
    [['refit', '--reframe', 'bad'], /flashes: --reframe:/],
    [['refit', '--box', '405x720', '--reframe', '0:1280x720,1:405x720'], /flashes: give --box or --reframe, not both/],
    [['readout', '--session', 'a.json', '--session', 'b.json'], /flashes: give --session only once/],
    [['readout', '--out', 'a.mp4'], /flashes: --out must name a \.png file/],
    [['readout', '--out', 'a.png', '--out', 'b.png'], /flashes: give --out only once/],
    [['readout', '--timeout-ms', '50'], /flashes: --timeout-ms takes an integer/],
  ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));
});

test('flashes: flashTarget resolves paths, ranges, sessions, and refuses stills, styles and bad bounds', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-flashes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const readout = flashTarget(parseArgs(['readout']), ROOT);
  assert.equal(readout.name, 'readout');
  assert.equal(readout.markFile, null);
  assert.equal(readout.range.startFrame, 0);
  assert.equal(readout.range.endFrame, readout.range.totalFrames);

  const readoutMark = flashTarget(parseArgs(['readout', '--mark', '--seed', '7']), ROOT);
  assert.equal(readoutMark.markFile, path.join(ROOT, 'out', 'readout-seed7-flashes.png'));

  const readoutOut = flashTarget(parseArgs(['readout', '--out', 'sub/custom.png']), dir);
  assert.equal(readoutOut.markFile, path.join(dir, 'sub', 'custom.png'));

  const flashFixture = flashTarget(parseArgs(['tools/fixtures/flash-film.cjs', '--from', '1', '--to', '2', '--mark']), ROOT);
  assert.equal(flashFixture.range.startFrame, 24);
  assert.equal(flashFixture.range.endFrame, 48);
  assert.equal(flashFixture.range.from, 1);
  assert.equal(flashFixture.range.to, 2);
  assert.equal(flashFixture.markFile, path.join(ROOT, 'out', 'pieces', 'tools', 'fixtures', 'flash-film-from1-to2-flashes.png'));

  // Each option that changes the map names another file.
  const names = [['--seed', '7'], ['--scale', '2'], ['--shutter', '4'], ['--from', '2']].map((args) => path.basename(flashTarget(parseArgs(['readout', '--mark', ...args]), ROOT).markFile));
  assert.deepEqual(names, ['readout-seed7-flashes.png', 'readout-scale2-flashes.png', 'readout-shutter4-flashes.png', 'readout-from2-flashes.png']);

  // External piece outside library writes mark beside itself.
  const extPiece = path.join(dir, 'my-film.cjs');
  fs.writeFileSync(extPiece, "module.exports = { name: 'my-film', size: { w: 64, h: 48 }, time: { duration: 2, hz: 12 }, draw() {} };\n");
  const extTarget = flashTarget(parseArgs(['./my-film.cjs', '--mark']), dir);
  assert.equal(extTarget.markFile, path.join(dir, 'my-film-flashes.png'));

  // Refusals: still, style, out-of-range --from / --to, interactive without session, invalid box/reframe.
  assert.throws(() => flashTarget(parseArgs(['specimen']), ROOT), /flashes: specimen is a still/);
  assert.throws(() => flashTarget(parseArgs(['--style', 'nosuch']), ROOT), /flashes: --style draws nothing/);
  assert.throws(() => flashTarget(parseArgs(['tools/fixtures/flash-film.cjs', '--from', '3']), ROOT), /flashes: --from 3 is outside flash-film's 3 s/);
  assert.throws(() => flashTarget(parseArgs(['tools/fixtures/flash-film.cjs', '--to', '4']), ROOT), /flashes: --to 4 is outside flash-film's 3 s/);
  assert.throws(() => flashTarget(parseArgs(['tools/fixtures/play-piece.cjs']), ROOT), /flashes: play-piece is interactive/);
  assert.throws(() => flashTarget(parseArgs(['readout', '--box', '405x720']), ROOT), /flashes: readout declares no boxes/);
  assert.throws(() => flashTarget(parseArgs(['readout', '--reframe', '0:960x640,1:640x640']), ROOT), /flashes: --reframe:/);

  // Valid saved session on interactive piece.
  const playPiece = require('../tools/fixtures/play-piece.cjs');
  const sess = startSession(playPiece, 1);
  for (let i = 0; i < 24; i++) sess.advance(i === 2 ? [{ kind: 'down', x: 40, y: 40 }] : []);
  const sessionFile = path.join(dir, 'round-1.session.json');
  fs.writeFileSync(sessionFile, JSON.stringify(sess.save()));
  const sessTarget = flashTarget(parseArgs([path.join(ROOT, 'tools/fixtures/play-piece.cjs'), '--session', 'round-1.session.json', '--mark']), dir);
  assert.equal(sessTarget.range.totalFrames, 25, '24 ticks produces 25 frames (ticks 0..24)');
  assert.equal(sessTarget.range.hz, 60);
  assert.equal(sessTarget.session.name, 'round-1.session.json');
  assert.ok(sessTarget.markFile.endsWith('round-1-flashes.png'));
  // An existing different session file of the same basename beside the piece output must NOT block flashes.
  const subDir = path.join(dir, 'other');
  fs.mkdirSync(subDir);
  const sess2 = startSession(playPiece, 2);
  for (let i = 0; i < 12; i++) sess2.advance([]);
  const sessionFile2 = path.join(subDir, 'round-1.session.json');
  fs.writeFileSync(sessionFile2, JSON.stringify(sess2.save()));
  const extPlay = path.join(dir, 'game.cjs');
  fs.copyFileSync(path.join(ROOT, 'tools/fixtures/play-piece.cjs'), extPlay);
  // round-1.session.json already sits in dir (beside game.cjs), with different content than other/round-1.session.json.
  const noCollide = flashTarget(parseArgs(['./game.cjs', '--session', 'other/round-1.session.json']), dir);
  assert.equal(noCollide.range.totalFrames, 13);
  assert.equal(noCollide.markFile, null);
  assert.throws(
    () => flashTarget(parseArgs([path.join(ROOT, 'tools/fixtures/play-piece.cjs'), '--session', 'round-1.session.json', '--seed', '2']), dir),
    /give --seed or --session, not both/,
  );
  assert.throws(
    () => flashTarget(parseArgs([path.join(ROOT, 'tools/fixtures/play-piece.cjs'), '--session', 'round-1.session.json', '--box', '160x120']), dir),
    /give --box or --session, not both/,
  );
});

/** Stand-in 2D canvas supporting fillRect, drawImage (nearest-neighbour scale), imageData and toDataURL. */
class StandInCanvas {
  constructor(w, h) {
    this.width = w;
    this.height = h;
    this.canvas = this;
    this.px = new Uint8ClampedArray(w * h * 4);
    this.fillStyle = '#000000';
    this.strokeStyle = '#000000';
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.lineWidth = 1;
    this.font = '';
    this.textBaseline = 'top';
    this.imageSmoothingEnabled = true;
    this._scaleX = 1;
    this._scaleY = 1;
    this._stack = [];
  }
  getContext(type) { return type === '2d' ? this : null; }
  save() { this._stack.push([this.globalAlpha, this._scaleX, this._scaleY, this.fillStyle, this.strokeStyle, this.globalCompositeOperation]); }
  restore() {
    const s = this._stack.pop();
    if (s) [this.globalAlpha, this._scaleX, this._scaleY, this.fillStyle, this.strokeStyle, this.globalCompositeOperation] = s;
  }
  scale(sx, sy) { this._scaleX *= sx; this._scaleY *= sy; }
  setTransform(a = 1, _b = 0, _c = 0, d = 1) { this._scaleX = a; this._scaleY = d; }
  resetTransform() { this._scaleX = 1; this._scaleY = 1; }
  beginPath() {}
  arc() {}
  fill() {}
  setLineDash() {}
  strokeRect() {}
  fillText() {}
  measureText(text) { return { width: text.length * 8 }; }
  clearRect(x, y, w, h) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w)), y1 = Math.min(this.height, Math.ceil(y + h));
    for (let r = y0; r < y1; r++) this.px.fill(0, (r * this.width + x0) * 4, (r * this.width + x1) * 4);
  }
  fillRect(x, y, w, h) {
    const m = /^#([0-9a-f]{6})$/i.exec(this.fillStyle);
    const r8 = m ? parseInt(m[1].slice(0, 2), 16) : 0;
    const g8 = m ? parseInt(m[1].slice(2, 4), 16) : 0;
    const b8 = m ? parseInt(m[1].slice(4, 6), 16) : 0;
    const x0 = Math.max(0, Math.floor(x * this._scaleX)), y0 = Math.max(0, Math.floor(y * this._scaleY));
    const x1 = Math.min(this.width, Math.ceil((x + w) * this._scaleX)), y1 = Math.min(this.height, Math.ceil((y + h) * this._scaleY));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const q = (py * this.width + px) * 4;
        this.px[q] = r8; this.px[q + 1] = g8; this.px[q + 2] = b8; this.px[q + 3] = 255;
      }
    }
  }
  drawImage(src, sx, sy, sw = src.width, sh = src.height, dx = sx, dy = sy, dw = sw, dh = sh) {
    if (arguments.length === 3) { dx = sx; dy = sy; sx = 0; sy = 0; sw = src.width; sh = src.height; dw = sw; dh = sh; }
    for (let ry = 0; ry < dh; ry++) {
      const syi = Math.min(src.height - 1, sy + Math.floor((ry * sh) / dh));
      const dyi = dy + ry;
      if (dyi < 0 || dyi >= this.height) continue;
      for (let rx = 0; rx < dw; rx++) {
        const sxi = Math.min(src.width - 1, sx + Math.floor((rx * sw) / dw));
        const dxi = dx + rx;
        if (dxi < 0 || dxi >= this.width) continue;
        const sq = (syi * src.width + sxi) * 4;
        const dq = (dyi * this.width + dxi) * 4;
        this.px[dq] = src.px[sq]; this.px[dq + 1] = src.px[sq + 1]; this.px[dq + 2] = src.px[sq + 2]; this.px[dq + 3] = src.px[sq + 3];
      }
    }
  }
  createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  putImageData(img, dx, dy) {
    for (let r = 0; r < img.height; r++) {
      this.px.set(img.data.subarray(r * img.width * 4, (r + 1) * img.width * 4), ((dy + r) * this.width + dx) * 4);
    }
  }
  getImageData(x, y, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) {
      out.set(this.px.subarray(((y + r) * this.width + x) * 4, ((y + r) * this.width + x + w) * 4), r * w * 4);
    }
    return { width: w, height: h, data: out };
  }
  toDataURL() { return 'data:image/png;base64,' + Buffer.from('PNG_STUB').toString('base64'); }
}

test('flashes: countInPage counts full film, subranges and mark PNG on stand-in canvas', async () => {
  const flashPiece = require('../tools/fixtures/flash-film.cjs');
  const env = {
    require: (id) => (id === 'examples/index.js' ? { 'flash-film': flashPiece } : require(path.join(ROOT, id))),
    createCanvas: (w, h) => new StandInCanvas(w, h),
    now: () => 10,
  };
  // Use scale 1/15 (64x36) so stand-in canvas runs in milliseconds while preserving geometry.
  const full = await countInPage('flash-film', { scale: 1 / 15, mark: true }, env);
  assert.equal(full.piece, 'flash-film');
  assert.equal(full.width, 64);
  assert.equal(full.height, 36);
  assert.equal(full.frames, 72);
  assert.equal(full.general, 4);
  assert.equal(full.red, 5);
  assert.equal(full.worst.kind, 'red');
  assert.equal(full.worst.flashes, 5);
  assert.equal(full.over.length, 2);
  assert.equal(full.over[0].second, 0);
  assert.equal(full.over[0].kind, 'general');
  assert.equal(full.over[1].second, 1);
  assert.equal(full.over[1].kind, 'red');
  assert.equal('pixels' in full, false, 'raw pixel arrays stay out of the returned JSON');
  assert.equal(Buffer.from(full.markPng, 'base64').toString('utf8'), 'PNG_STUB');

  // Subrange [0, 24) and [24, 48): context ring captures closing falls so counts match the full film exactly.
  const sec0 = await countInPage('flash-film', { scale: 1 / 15, startFrame: 0, endFrame: 24, mark: false }, env);
  assert.equal(sec0.frames, 24);
  assert.equal(sec0.general, 4);
  assert.equal(sec0.red, 0);
  assert.equal(sec0.over.length, 1);
  assert.equal(sec0.over[0].second, 0);
  assert.equal(sec0.over[0].kind, 'general');
  assert.equal(sec0.over[0].flashes, 4);

  const sub = await countInPage('flash-film', { scale: 1 / 15, startFrame: 24, endFrame: 48, mark: false }, env);
  assert.equal(sub.frames, 24);
  assert.equal(sub.from, 1);
  assert.equal(sub.to, 2);
  assert.equal(sub.general, 0);
  assert.equal(sub.red, 5);
  assert.equal(sub.over.length, 1);
  assert.equal(sub.over[0].second, 1);
  assert.equal(sub.over[0].kind, 'red');
  assert.equal(sub.over[0].flashes, 5);
  assert.equal('markPng' in sub, false);
});

test('flashes: countInPage matches core/film.js exportFilm on size, shutter and { general, red, worst, over }', async () => {
  const createCanvas = (w, h) => new StandInCanvas(w, h);
  const runParity = async (rawPiece, opt = {}) => {
    const p = validate(rawPiece);
    const solved = solve(p, p.seed);
    const codecs = fakeCodecs();
    const filmRes = await exportFilm(
      p,
      solved,
      {
        VideoEncoder: codecs.VideoEncoder,
        VideoFrame: codecs.VideoFrame,
        createCanvas,
        now: () => 0,
        pause: async () => {},
      },
      opt,
    );
    const flashRes = await countInPage(
      p.name,
      opt,
      {
        require: (id) => (id === 'examples/index.js' ? { [p.name]: rawPiece } : require(path.join(ROOT, id))),
        createCanvas,
        now: () => 0,
      },
    );
    assert.equal(flashRes.width, filmRes.report.width, `${p.name} width matches exportFilm`);
    assert.equal(flashRes.height, filmRes.report.height, `${p.name} height matches exportFilm`);
    assert.deepEqual(
      { general: flashRes.general, red: flashRes.red, worst: flashRes.worst, over: flashRes.over },
      filmRes.report.flashes,
      `${p.name} { general, red, worst, over } matches exportFilm`,
    );
    return { filmRes, flashRes };
  };

  // 1. Real flash fixture at downscaled factor.
  await runParity(require('../tools/fixtures/flash-film.cjs'), { scale: 1 / 15 });

  // 2. Odd-dimension piece with declared finish.shutter (exercises even() rounding and shutter inheritance/override).
  const shutterPiece = {
    name: 'shutter-flash',
    size: { w: 65, h: 49 },
    seed: 1,
    time: { duration: 1.5, hz: 24 },
    finish: { shutter: 3 },
    draw(g, _s, _t, clock) {
      g.fillStyle = Math.floor((clock.frame * 8) / 24) % 2 === 1 ? '#ffffff' : '#000000';
      g.fillRect(0, 0, 65, 49);
    },
  };
  const withDefaultShutter = await runParity(shutterPiece, { scale: 1 });
  assert.equal(withDefaultShutter.flashRes.shutter, 3);
  assert.equal(withDefaultShutter.flashRes.shutter, withDefaultShutter.filmRes.report.manifest.film.shutter);
  assert.equal(withDefaultShutter.flashRes.width, 66, 'odd 65 rounds to even 66 like exportFilm');
  assert.equal(withDefaultShutter.flashRes.height, 50, 'odd 49 rounds to even 50 like exportFilm');
  const withOverrideShutter = await runParity(shutterPiece, { scale: 1, shutter: 1 });
  assert.equal(withOverrideShutter.flashRes.shutter, undefined, 'shutter 1 turns shutter off like exportFilm');
  assert.equal(withOverrideShutter.flashRes.shutter, withOverrideShutter.filmRes.report.manifest.film.shutter);
});

test('flashes: countFlashes uses a minimal bundled page and forwards target options', async () => {
  let servedPage = null;
  const sent = [];
  const reply = JSON.stringify({ piece: 'readout', seed: 1, width: 1920, height: 1280, scale: 2, hz: 24, frames: 24, totalFrames: 168, from: 0, to: 1, drawMs: 5, flashMs: 2, totalMs: 7, general: 0, red: 0, worst: null, over: [] });
  const client = {
    send: async (_method, { expression }) => {
      sent.push(expression);
      if (expression.startsWith('(async () => (globalThis.__artifexValue')) return { result: { value: reply.length } };
      if (expression.startsWith('globalThis.__artifexValue.slice')) return { result: { value: reply } };
      return { result: { value: true } };
    },
  };
  const edge = async (page, browser, work) => {
    servedPage = page;
    assert.equal(browser.command, 'flashes');
    return work(client, { errors: [], version: { Browser: 'HeadlessEdge/1' } });
  };
  const target = flashTarget(parseArgs(['readout', '--from', '0', '--to', '1']), ROOT);
  const { browser, result } = await countFlashes(target, { timeoutMs: 30000 }, edge);
  assert.equal(browser, 'HeadlessEdge/1');
  assert.equal(result.frames, 24);
  assert.ok(servedPage.startsWith('<!doctype html><meta charset="utf-8"><script>'), 'uses minimal bundle page');
  assert.equal(servedPage.includes('<aside>'), false, 'omits full viewer UI');
  assert.ok(sent.some((e) => e.includes('"startFrame":0,"endFrame":24')));
});

test('flashes: main prints human summary, compact --json, and writes --mark PNG', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-flashes-main-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const savedExit = process.exitCode;
  t.after(() => { process.exitCode = savedExit; });
  const sampleResult = {
    piece: 'flash-film', seed: 1, width: 1920, height: 1080, scale: 2, hz: 24,
    frames: 72, totalFrames: 72, from: 0, to: 3, drawMs: 80, flashMs: 20, totalMs: 100,
    general: 4, red: 5,
    worst: { kind: 'red', start: 1.042, flashes: 5, x: 400, y: 120, w: 320, h: 240 },
    over: [
      { second: 0, kind: 'general', start: 0.125, flashes: 4, x: 80, y: 40, w: 320, h: 240 },
      { second: 1, kind: 'red', start: 1.042, flashes: 5, x: 400, y: 120, w: 320, h: 240 },
    ],
    // A PNG's signature and IHDR, 640 x 360, as the page's heatmap starts.
    markPng: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 2, 128, 0, 0, 1, 104]).toString('base64'),
  };
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));

  // Human output with --out PNG fails closed with exit code 1 when over.length > 0.
  process.exitCode = undefined;
  await main(
    [path.join(ROOT, 'tools/fixtures/flash-film.cjs'), '--out', 'proof.png'],
    async () => ({ browser: 'Edge/1', result: sampleResult }),
    dir,
  );
  assert.equal(process.exitCode, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'proof.png')).toString('base64'), sampleResult.markPng);
  assert.match(lines[0], /flashes: flash-film .* 4 general, 5 red; 2 over the 3\/s WCAG 2\.3\.1 limit/);
  assert.match(lines[1], /second 0 \(from 0\.125 s\): 4\/s brightness/);
  assert.match(lines[2], /second 1 \(from 1\.042 s\): 5\/s saturated red/);
  assert.match(lines[3], /mark: .*proof\.png/);

  // JSON output with --out names the heatmap with its size in pixels and emits ok: false + exit code 1 when over.length > 0.
  lines.length = 0;
  process.exitCode = undefined;
  await main(
    [path.join(ROOT, 'tools/fixtures/flash-film.cjs'), '--out', 'proof.png', '--json'],
    async () => ({ browser: 'Edge/1', result: sampleResult }),
    dir,
  );
  assert.equal(process.exitCode, 1);
  const overRecord = JSON.parse(lines.at(-1));
  assert.equal(overRecord.ok, false);
  assert.equal(overRecord.tool, 'flashes');
  assert.deepEqual(overRecord.mark, { path: path.join(dir, 'proof.png'), width: 640, height: 360 });

  // JSON output without --mark writes no PNG, prints one parseable JSON line with ok: true, and leaves exitCode unset when over is empty.
  lines.length = 0;
  process.exitCode = undefined;
  const calmResult = { ...sampleResult, general: 0, red: 0, worst: null, over: [] };
  delete calmResult.markPng;
  await main(
    ['readout', '--json'],
    async () => ({ browser: 'Edge/1', result: calmResult }),
    dir,
  );
  assert.equal(process.exitCode, undefined);
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.tool, 'flashes');
  assert.equal(parsed.browser, 'Edge/1');
  assert.deepEqual(parsed.over, []);
  assert.equal('mark' in parsed, false);
  assert.equal('markPng' in parsed, false);

  // Human output for calm film leaves exitCode unset.
  lines.length = 0;
  process.exitCode = undefined;
  await main(
    ['readout'],
    async () => ({ browser: 'Edge/1', result: calmResult }),
    dir,
  );
  assert.equal(process.exitCode, undefined);

  // formatSummary for calm film.
  const calmLines = formatSummary(parsed);
  assert.equal(calmLines.length, 1);
  assert.match(calmLines[0], /within the 3\/s WCAG 2\.3\.1 limit/);
});

test('flashes: interactive piece declaring play.targets runs headlessly without --session and reports smallTargets in JSON and summary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-flashes-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const piecePath = path.join(dir, 'flash-targets.cjs');
  fs.writeFileSync(piecePath, [
    'module.exports = {',
    '  name: "flash-targets", size: { w: 100, h: 80 },',
    '  state: () => ({ n: 0 }),',
    '  play: {',
    '    hz: 20,',
    '    targets: () => [{ name: "ok", label: "Wide pad", x: 10, y: 10, w: 30, h: 30 }, { name: "tiny", label: "Tiny dot", x: 60, y: 20, w: 10, h: 10 }],',
    '    step(s, inputs) { for (const e of inputs) if (e.kind === "down" && e.target) s.n++; },',
    '  },',
    '  draw() {},',
    '};',
  ].join('\n'));
  const target = flashTarget(parseArgs(['./flash-targets.cjs']), dir);
  assert.equal(target.session.auto, true);
  assert.equal(target.session.name, 'flash-targets-auto.session.json');
  assert.deepEqual(target.session.smallTargets, [{ name: 'tiny', label: 'Tiny dot', w: 10, h: 10 }]);
  assert.deepEqual(target.session.presses.map((p) => p.name), ['ok', 'tiny']);

  const stubResult = {
    piece: 'flash-targets', seed: 1, width: 100, height: 80, scale: 1, hz: 20,
    frames: target.range.totalFrames, totalFrames: target.range.totalFrames,
    from: 0, to: target.range.to, drawMs: 5, flashMs: 2, totalMs: 7,
    general: 0, red: 0, worst: null, over: [],
  };
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  await main(['./flash-targets.cjs', '--json'], async () => ({ browser: 'Edge/1', result: stubResult }), dir);
  const parsed = JSON.parse(lines[0]);
  assert.deepEqual(parsed.smallTargets, [{ name: 'tiny', label: 'Tiny dot', w: 10, h: 10 }]);
  assert.deepEqual(parsed.presses.map((p) => p.name), ['ok', 'tiny']);

  lines.length = 0;
  await main(['./flash-targets.cjs'], async () => ({ browser: 'Edge/1', result: stubResult }), dir);
  assert.ok(lines.some((l) => /small targets \(< 24 px\): tiny \(10 x 10, "Tiny dot"\)/.test(l)));
});

test('flashes: parseArgs refuses single-hyphen flags, whitespace numeric values and duplicates, and supports --help --json', async (t) => {
  for (const [args, pattern] of [
    [['readout', '-x'], /flashes: unknown option -x/],
    [['-p'], /flashes: unknown option -p/],
    [['readout', '-'], /flashes: unknown option -/],
    [['readout', '--from', ''], /flashes: --from needs a value/],
    [['readout', '--from', '   '], /flashes: --from must be a number of seconds/],
    [['readout', '--to', '   '], /flashes: --to must be a positive number/],
    [['readout', '--scale', '   '], /flashes: --scale must be a positive number/],
    [['readout', '--style', 'a', '--style', 'b'], /flashes: give --style only once/],
    [['readout', '--edge', 'a', '--edge', 'b'], /flashes: give --edge only once/],
    [['readout', '--timeout-ms', '100', '--timeout-ms', '200'], /flashes: give --timeout-ms only once/],
  ]) assert.throws(() => parseArgs(args), pattern, args.join(' '));

  const out = [];
  t.mock.method(console, 'log', (line) => out.push(String(line)));
  try { await main(['--help', '--json']); } finally { t.mock.restoreAll(); }
  const rec = JSON.parse(out[0]);
  assert.equal(rec.ok, true);
  assert.equal(rec.tool, 'flashes');
  assert.match(rec.usage, /^usage: artifex flashes /);
});

test('flashes: countFlashes bundles core/finish and conditional core/play so external pieces run in-page without mocks', async (t) => {
  const vm = require('node:vm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-flashes-bundle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const resizableCanvas = () => {
    const c = new StandInCanvas(1, 1);
    let w = 1, h = 1;
    Object.defineProperties(c, {
      width: { get: () => w, set(v) { w = v; c.px = new Uint8ClampedArray(w * h * 4); } },
      height: { get: () => h, set(v) { h = v; c.px = new Uint8ClampedArray(w * h * 4); } },
    });
    for (const m of ['moveTo', 'lineTo', 'closePath', 'stroke', 'translate', 'rotate']) c[m] = () => {};
    return c;
  };

  const evalServedBundle = async (target) => {
    let servedPage = null;
    const edge = async (page, _browser, work) => {
      servedPage = page;
      const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
      const ctx = vm.createContext({
        document: { readyState: 'complete', createElement: resizableCanvas },
        performance: { now: () => 0 },
      });
      vm.runInContext(script, ctx);
      let kept = '';
      const client = {
        send: async (_method, { expression }) => {
          if (expression.startsWith('document.readyState')) return { result: { value: vm.runInContext(expression, ctx) } };
          const whole = /^\(async \(\) => \(globalThis\.__artifexValue = JSON\.stringify\(await \(([\s\S]*)\)\)\)\.length\)\(\)$/.exec(expression);
          if (whole) {
            kept = JSON.stringify(await vm.runInContext(whole[1], ctx));
            return { result: { value: kept.length } };
          }
          const slice = /^globalThis\.__artifexValue\.slice\((\d+), (\d+)\)$/.exec(expression);
          if (slice) return { result: { value: kept.slice(Number(slice[1]), Number(slice[2])) } };
          if (expression === 'delete globalThis.__artifexValue') return { result: { value: true } };
          return { result: { value: true } };
        },
      };
      return work(client, { errors: [], version: { Browser: 'VM/1' } });
    };
    const res = await countFlashes(target, {}, edge);
    const defs = [...servedPage.matchAll(/^__def\("([^"]+)"/gm)].map((m) => m[1]);
    return { ...res, defs };
  };

  // External timed piece without finish or play: bundles core/finish.js, omits core/play.js, and counts accurately.
  const filmTargetExt = flashTarget(parseArgs(['tools/fixtures/flash-film.cjs', '--scale', String(1 / 15), '--shutter', '2']), ROOT);
  const filmRun = await evalServedBundle(filmTargetExt);
  assert.equal(filmRun.defs.includes('core/finish.js'), true, 'external flashes bundle includes core/finish.js');
  assert.equal(filmRun.defs.includes('core/play.js'), false, 'non-session external flashes bundle omits core/play.js');
  assert.equal(filmRun.result.piece, 'flash-film');
  assert.equal(filmRun.result.shutter, 2);
  assert.equal(filmRun.result.general, 4);
  assert.equal(filmRun.result.red, 5);

  // External interactive piece with --session: bundles both core/finish.js and core/play.js and counts cleanly.
  const playPiece = require('../tools/fixtures/play-piece.cjs');
  const sess = startSession(playPiece, 1);
  for (let i = 0; i < 6; i++) sess.advance([]);
  const sessFile = path.join(dir, 'run.session.json');
  fs.writeFileSync(sessFile, JSON.stringify(sess.save()));
  const playTargetExt = flashTarget(parseArgs([path.join(ROOT, 'tools/fixtures/play-piece.cjs'), '--session', 'run.session.json', '--scale', '0.5']), dir);
  const playRun = await evalServedBundle(playTargetExt);
  assert.equal(playRun.defs.includes('core/finish.js'), true, 'session flashes bundle includes core/finish.js');
  assert.equal(playRun.defs.includes('core/play.js'), true, 'session flashes bundle includes core/play.js');
  assert.equal(playRun.result.piece, 'play-piece');
  assert.equal(playRun.result.frames, 7);
});
