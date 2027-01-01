'use strict';

// Until 0.8.0 the product was called artifex. Nothing writes that name now, and
// what was made under it is still read: each test takes something 0.7.0 wrote, or
// a piece as people wrote it then. The list is in docs/knowledge/development.md.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VERSION, madeBy, validate } = require('../core/piece.js');
const { pngManifest, webmManifest } = require('../core/export.js');
const { svgManifest, plotSVG } = require('../core/surface-vector.js');
const { shaderSource, linearShaderSource } = require('../core/webgpu-preview.js');
const { imitation } = require('../core/sound-shape.js');
const play = require('../core/play.js');
const styles = require('../tools/styles.js');
const replay = require('../tools/replay.js');
const { loadExternal } = require('../tools/piece-input.js');
const { browserArgs } = require('../tools/lib/edge-cdp.js');
const { html, bundle } = require('../tools/build-page.js');
const KEPT = require('./fixtures/first-name.json');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-first-name-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the recipe inside a PNG, an SVG and a WebM of 0.7.0 is read, and names that version', () => {
  assert.equal(KEPT.manifest.artifex, '0.7.0');
  for (const [kind, read] of [['png', () => pngManifest(Buffer.from(KEPT.png, 'base64'))], ['webm', () => webmManifest(Buffer.from(KEPT.webm, 'base64'))], ['svg', () => svgManifest(KEPT.svg)]]) {
    const { piece, seed, size } = read();
    assert.deepEqual({ piece, seed, size }, { piece: 'kept', seed: 7, size: { w: 20, h: 20 } }, kind);
    assert.equal(madeBy(read()), '0.7.0', kind);
  }
  assert.equal(madeBy({ art: VERSION }), VERSION);
  const damaged = Buffer.from(KEPT.webm, 'base64');
  damaged[damaged.indexOf('{"')] = 33;
  assert.throws(() => webmManifest(damaged), /^Error: the WebM ARTIFEX_MANIFEST tag does not hold JSON: /);
  assert.throws(() => replay.pieceFor(KEPT.manifest), /made by A·R·T "0\.7\.0" and this is /);
  assert.match(plotSVG(KEPT.svg.replace(/<rect[^>]*\/>|<path[^>]*\/>/g, '').replace('</svg>', '<path d="M1 1L9 9" fill="none" stroke="#000000" stroke-width="1"/></svg>'), { width: 2, unit: 'cm' }).svg, /width="2cm"/);
});

test('a session saved by 0.7.0 is refused by the version that made it, not as damaged', () => {
  const game = validate({ name: 'kept-game', size: { w: 20, h: 20 }, draw() {}, play: { hz: 10, inputs: ['key'], step() {} } });
  assert.throws(() => play.checkSession(game, KEPT.session), /the session was made by A·R·T "0\.7\.0" and this is /);
});

test('a piece that requires the library by its first names gets the same modules', (t) => {
  const dir = folder(t), file = path.join(dir, 'kept.cjs');
  const made = (core, short, kit, whole) => {
    fs.writeFileSync(file, `const a = require('${core}');\nconst b = require('${short}');\nconst c = require('${kit}');\nconst d = require('${whole}');\n`
      + "module.exports = { name: 'kept', size: { w: 9, h: 9 }, draw() { return [a, b, c, d]; } };\n");
    return loadExternal(file);
  };
  const before = made('artifex/core/num.js', 'artifex-engine/core/rand', 'artifex/styles/kit.js', 'artifex-engine/skills/artifex/styles/kit.js');
  const now = made('art/core/num.js', '@oscinium/art/core/rand', 'art/styles/kit.js', '@oscinium/art/skills/art/styles/kit.js');
  assert.deepEqual(before.library, now.library);
  const names = (made) => made.piece.draw().map((module) => Object.keys(module));
  assert.deepEqual(names(before), names(now));
  assert.ok(names(before).every((list) => list.length > 3));
  assert.throws(() => made('artifexes/core/num.js', 'art/core/rand.js', 'art/styles/kit.js', 'art/styles/kit.js'), /cannot resolve artifexes\/core\/num\.js/);
});

test('a script that changes only the package name still reaches the helpers by their first folder', () => {
  assert.equal(require.resolve('@oscinium/art/skills/artifex/styles/kit.js'), require.resolve('../skills/art/styles/kit.js'));
});

test('a style pack made by 0.7.0 is listed, trusted and drawn with from its old home', async (t) => {
  const dir = folder(t), pack = path.join(dir, 'styles', 'kept-dots');
  const files = {
    'marks.cjs': "const { lerp } = require('artifex/core/num.js');\nmodule.exports = { dot(g, x) { g.fillRect(lerp(x, x, 0), 1, 2, 2); } };\n",
    'proof.cjs': "module.exports = { dot: { box: [0, 0, 9, 9], draw(g, marks) { marks.dot(g, 3); } } };\n",
    'guide.md': ['# Dots', '## What makes it read as dots', '## Marks', '## Creative direction', '## Palette', '## Pitfalls'].join('\n\nDots.\n\n') + '\n\nDots.\n',
  };
  fs.mkdirSync(pack, { recursive: true });
  const hashes = {};
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(pack, name), text);
    hashes[name] = crypto.createHash('sha256').update(text).digest('hex');
  }
  fs.writeFileSync(path.join(pack, 'style.json'), JSON.stringify({ stylePack: 2, name: 'kept-dots', title: 'Dots', version: '1.0.0', artifex: '0.7.0', summary: 'Dots.', guide: 'guide.md', module: 'marks.cjs', proof: 'proof.cjs', marks: ['dot'], files: hashes }));
  const env = { ARTIFEX_HOME: dir };
  const { packs, problems } = styles.scan(env);
  assert.deepEqual(problems, []);
  assert.equal(packs[0].art, '0.7.0');
  styles.trust('kept-dots', env, () => {});
  assert.equal(styles.scan(env).packs[0].trusted, true);
  assert.deepEqual((await styles.check('kept-dots', env, () => {})).marks, ['dot']);
});

test('the settings of the first name serve until the new ones are given', (t) => {
  const user = folder(t), was = os.homedir;
  os.homedir = () => user;
  t.after(() => { os.homedir = was; });
  assert.equal(styles.home({}), path.join(user, '.art'), 'neither folder');
  fs.mkdirSync(path.join(user, '.artifex'));
  assert.equal(styles.home({}), path.join(user, '.artifex'), 'only the old folder');
  fs.mkdirSync(path.join(user, '.art'));
  assert.equal(styles.home({}), path.join(user, '.art'), 'both folders');
  assert.equal(styles.home({ ARTIFEX_HOME: path.join(user, 'a') }), path.join(user, 'a'));
  assert.equal(styles.home({ ARTIFEX_HOME: path.join(user, 'a'), ART_HOME: path.join(user, 'b') }), path.join(user, 'b'));
  assert.deepEqual(browserArgs({}, { ARTIFEX_BROWSER_ARGS: '--one --two' }), ['--one', '--two']);
  assert.deepEqual(browserArgs({}, { ARTIFEX_BROWSER_ARGS: '--one', ART_BROWSER_ARGS: '--two' }), ['--two']);
});

test('a shader that defines artifexPixel gets a frame with the names it reads', () => {
  const shader = (name) => `fn ${name}Pixel(p: vec2f) -> vec3f { return vec3f(${name}.time.x); }`;
  for (const source of [shaderSource, linearShaderSource]) {
    const now = source(shader('art')), before = source(shader('artifex'));
    assert.match(before, /var<uniform> artifex: ArtifexInputs;/);
    assert.match(before, /struct ArtifexInputs \{/);
    assert.match(before, /clamp\(artifexPixel\(/);
    assert.doesNotMatch(before, /\bart(?:Pixel\b|\.|:)/);
    assert.doesNotMatch(now, /artifex/i);
    // The entry points the pipeline names are the same in both.
    assert.deepEqual(before.match(/@(?:vertex|fragment) fn \w+/g), now.match(/@(?:vertex|fragment) fn \w+/g));
    // What a comment says defines nothing, and the comments of WGSL nest.
    for (const comment of ['// was artifexPixel\n', '// /* fn artifexPixel(p)\n', '/* fn artifexPixel(\n) */', '/* a /* b */ fn artifexPixel() */']) {
      assert.match(source(comment + shader('art')), /clamp\(artPixel\(/, comment);
    }
    for (const comment of ['// /* fn artPixel(p)\n', '/* // */', '/* a /* b */ fn artPixel() */']) {
      assert.match(source(comment + shader('artifex')), /clamp\(artifexPixel\(/, comment);
    }
    assert.match(source(shader('artifex').replace('fn ', 'fn/* a */')), /clamp\(artifexPixel\(/);
  }
});

test('a learned sound of 0.7.0 is taken as one', () => {
  const ask = (kind) => () => imitation({}, () => 0.5, 'hit', 1, { shape: { kind } });
  assert.throws(ask('artifex sound shape 1'), /its numbers are damaged/);
  assert.throws(ask('art sound shape 1'), /its numbers are damaged/);
  assert.throws(ask('another sound shape 1'), /it is not one/);
});

test('a host that shares a render among threads is found by either mark', (t) => {
  const { stage, ball } = require('../skills/art/styles/render.js');
  const marks = { now: Symbol.for('art.crew'), before: Symbol.for('artifex.crew') };
  t.after(() => { for (const mark of Object.values(marks)) delete globalThis[mark]; });
  const host = (name) => ({ fast: true, start(n) { throw new Error(`${name} was asked for ${n} pixels`); } });
  const shoot = () => {
    const s = stage({ seed: 1 });
    s.add(ball(0.5), { colour: '#808080' });
    return s.shoot(8, 6, { eye: [0, -3, 0], target: [0, 0, 0], samples: 1 });
  };
  globalThis[marks.before] = host('before');
  assert.throws(shoot, /^Error: before was asked for 12 pixels$/);
  globalThis[marks.now] = host('now');
  assert.throws(shoot, /^Error: now was asked for 12 pixels$/);
});

test('a page answers to both names', () => {
  // `ok`, not `match`: a failure must not print the whole page.
  assert.ok(html(bundle()).includes('window.__artifex = window.__art;'), 'the page does not set window.__artifex');
});
