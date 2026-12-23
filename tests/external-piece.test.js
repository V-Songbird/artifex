'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { same } = require('./same.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { loadExternal, callerDirectory, outputStem, outRoot, outputDirectory, resolvePiece } = require('../tools/piece-input.js');
const { bundle, html, wrap, checkParses, pageFile, pageModules, reach, optionalScript, SHELL_MODULES, MODULES } = require('../tools/build-page.js');
const { stripComments } = require('../tools/js-comments.js');
const { page } = require('../tools/contact-sheet.js');

const ROOT = path.resolve(__dirname, '..');

// A CLI command run to completion. Each one ends on its own, but an npm command
// can take well over 15 s on a loaded machine; the deadline only stops a
// command that hangs, so it sits far above that. A command that runs out of
// time says so first, before anything it printed.
const CLI_DEADLINE_MS = 120000;
function cli(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: CLI_DEADLINE_MS });
  assert.equal(result.status, 0, [result.error?.message, result.stderr].filter(Boolean).join('\n'));
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'project with spaces', 'lib', 'data'), { recursive: true });
  const project = path.join(dir, 'project with spaces');
  const file = path.join(project, 'My piece.cjs');
  fs.writeFileSync(path.join(project, 'lib', 'data', 'palette.json'), '{"ink":"#295c7b","paper":"#f5efe1","__proto__":"literal data"}');
  fs.writeFileSync(path.join(project, 'lib', 'palette.js'), 'module.exports = require /* data */ ("./data/palette.json");');
  fs.writeFileSync(file, `const palette = require('./lib/palette');
const { rng } = require(${JSON.stringify(path.join(ROOT, 'core', 'rand.js'))});
// require('node:fs') is a comment, not a dependency.
const label = "require('not-a-dependency')";
const templateText = \`require('not-a-dependency')\`;
const pattern = /["']/;
const importText = /require\('not-a-module'\)/;
importText.test(label + templateText);
module.exports = {
 name: 'external-study', size: {w: 120, h: 80}, seed: 17,
 outputs: ['raster', 'vector'], time: {duration: 1, hz: 4},
 params: { width: {min: 10, max: 90, value: 40, meaning: 'rectangle width'} },
 state: () => ({}),
 build: [['place', (s) => { s.x = 5 + rng(s.seed)('rectangle', 'x') * 10; s.ownData = Object.hasOwn(palette, '__proto__'); }]],
 draw(g, s, t) { g.fillStyle=palette.paper; g.fillRect(0,0,120,80);
 g.fillStyle=palette.ink; g.fillRect(s.x,10,s.params.width,20+t*40); }
};`);
  return { dir, project, file };
}

test('external piece resolves nested CommonJS/JSON and library helpers into a runnable bundle', (t) => {
  const { project, file } = fixture(t);
  const external = loadExternal('./My piece.cjs', project);
  assert.equal(external.entry, file);
  assert.equal(external.moduleCount, 3);
  assert.deepEqual(external.names, ['external-study']);
  const context = vm.createContext({});
  vm.runInContext(bundle(external), context);
  const result = vm.runInContext(`(() => {
    const req=__require(''), p=req('core/piece.js');
    const examples=req('examples/index.js'), value=p.validate(examples['external-study']);
    const solved=p.solve(value, 3); const marks=[];
    value.draw({fillRect(...args){marks.push(args);}},solved.state,0.5);
    return { names:Object.keys(examples), params:solved.state.params, ownData:solved.state.ownData, marks, error:solved.stages.error };
  })()`, context);
  assert.deepEqual(Array.from(result.names), ['external-study']);
  assert.equal(result.params.width, 40);
  assert.equal(result.error, null);
  assert.equal(result.ownData, true, 'JSON keys keep their own-property meaning in the browser');
  assert.equal(result.marks.length, 2);
  assert.ok(Number.isFinite(result.marks[1][0]));
  assert.equal(result.marks[1][2], 40);
  assert.equal(checkParses(html(bundle(external), { count: 1 })), true);
  assert.match(html(bundle(external), { count: 1 }), /declared parameters of your piece/);
  const sheet = page(external.names, 3, 0.5, ['width'], external);
  const plans = JSON.parse(/var PLANS = (.*);/.exec(sheet)[1]);
  assert.deepEqual(plans[0].map((cell) => cell.params.width), [10, 50, 90]);
  assert.ok(plans[0].every((cell) => cell.seed === 17));
  assert.equal(checkParses(sheet), true);
});

test('an external piece with an image module beside it loads, solves the same bytes in the page as in Node, and builds a page', (t) => {
  const { project } = fixture(t);
  const { imageModule } = require('../tools/image.js');
  const rgba = Uint8Array.from({ length: 6 * 4 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 256));
  const made = imageModule({ w: 6, h: 4, rgba }, { width: null, channels: null, source: 'made from code', rights: 'the tests\'' }, 'grid.png');
  fs.writeFileSync(path.join(project, 'grid.image.js'), made.text);
  fs.writeFileSync(path.join(project, 'over.cjs'), `const { tone } = require('artifex/core/image.js');
module.exports = { name: 'over', size: { w: 60, h: 40 }, images: { grid: require('./grid.image.js') },
  draw(g, s) { g.fillRect(0, 0, 60 * tone(s.images.grid, 0.5, 0.5), 40); } };`);
  const external = loadExternal('./over.cjs', project);
  assert.equal(external.moduleCount, 2, 'the piece and its image module');
  const context = vm.createContext({ atob });
  vm.runInContext(bundle(external), context);
  const inPage = vm.runInContext(`(() => {
    const req = __require(''), p = req('core/piece.js'), s = p.solve(p.validate(req('examples/index.js').over));
    return { bytes: Array.from(s.state.images.grid.data), manifest: JSON.stringify(s.manifest) };
  })()`, context);
  const { solve } = require('../core/piece.js');
  const inNode = solve(external.piece);
  assert.deepEqual([...inPage.bytes], Array.from(inNode.state.images.grid.data));
  assert.equal(inPage.manifest, JSON.stringify(inNode.manifest), 'one recipe, digest included, on both routes');
  assert.equal(inNode.manifest.images.grid.digest, made.digest, 'the digest the tool printed');
  const page = html(bundle(external), { count: 1 });
  assert.equal(checkParses(page), true);
  assert.match(page, /id="imagesGroup" hidden/);
});

test('npm run browser\'s image fixture checks the page\'s credit, and a failure keeps the run\'s report and says whether cleanup failed', async (t) => {
  const zlib = require('node:zlib');
  const { checkImageFixture, main } = require('../tools/check-browser.js');
  const { solve } = require('../core/piece.js');
  const { sample } = require('../core/image.js');
  const { piece } = loadExternal(path.join(ROOT, 'tools', 'fixtures', 'image-piece.cjs'), ROOT);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-image-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A PNG of the fixture's size: the image as sample reads it, or transparent.
  const png = (shown) => {
    const { w, h } = piece.size, img = solve(piece).state.images.ground, rows = Buffer.alloc((w * 4 + 1) * h);
    if (shown) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows.set(sample(img, (x + 0.5) / w, (y + 0.5) / h).map(Math.round), y * (w * 4 + 1) + 1 + x * 4);
    const chunk = (type, data) => {
      const out = Buffer.alloc(12 + data.length);
      out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
      out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
      return out;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
  };
  const d = piece.images.ground;
  const credit = { images: [{ name: 'ground', w: d.w, h: d.h, channels: d.channels, source: d.source, rights: d.rights }], group: 'ground · 64 x 36 · ' + d.source + ' · ' + d.rights };
  // The page answers the credit read; the still runs its work in that page.
  const edgeAnswering = (value) => (page, opts, work) => work({ send: async () => ({ result: { value } }) }, {});
  const still = (bytes) => async (external, name, seed, at, width, browser, box, edge) => { await edge(null, {}, async () => null); return { bytes }; };
  // The gAMA 1.0 PNG's pixels as Edge hands them back converted to sRGB, and as Node would read them unconverted.
  const decoded = (rgb) => async () => ({ w: 3, h: 1, rgba: Uint8Array.from([0, 1, 2].flatMap((p) => [...rgb.slice(p * 3, p * 3 + 3), 255])) });
  const deps = (over) => ({ dir, edge: edgeAnswering(credit), still: still(png(true)), exportFilm: async () => ({ bytes: Buffer.from('film') }), replay: async () => ({ match: true, detail: 'same', frames: [] }),
    decode: decoded([188, 137, 255, 137, 255, 188, 255, 188, 137]), ...over });
  const run = () => ({ films: [], pieces: [] });

  const report = run();
  const fixture = await checkImageFixture(report, {}, deps());
  assert.deepEqual([fixture.png.shows, fixture.png.match, fixture.replay.match, fixture.decode.converted], [true, true, true, true]);
  const raw = run();
  await assert.rejects(checkImageFixture(raw, {}, deps({ decode: decoded([128, 64, 255, 64, 255, 128, 255, 128, 64]) })),
    (error) => /^browser: the image fixture: npm run image read a PNG tagged gAMA 1\.0 as \[128,64,255,/.test(error.message) && error.report === raw);
  assert.equal(raw.imageFixture.decode.converted, false);

  await assert.rejects(checkImageFixture(run(), {}, deps({ edge: edgeAnswering({ ...credit, group: null }) })), /^Error: browser: the image fixture's page credits /);
  await assert.rejects(checkImageFixture(run(), {}, deps({ edge: edgeAnswering({ ...credit, images: [] }) })), /^Error: browser: the image fixture's page credits /);

  // A failure that is not a cleanup failure says the browsers were cleaned up.
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  const missed = run();
  await assert.rejects(main([], () => checkImageFixture(missed, {}, deps({ still: still(png(false)) })), dir), /^Error: browser: the image fixture's PNG shows /);
  assert.equal(missed.imageFixture.png.shows, false);
  assert.match(logged[0], /; owned browser, server and profile cleaned up$/);
  // A still whose Edge failed only to clean up is named as the fixture's and carries the run's report, so main still writes it.
  const stuck = async () => { throw Object.assign(new Error('browser: cleanup failed: profile p: EBUSY'), { report: { png: 'its own' } }); };
  const kept = run();
  await assert.rejects(main([], () => checkImageFixture(kept, {}, deps({ still: stuck })), dir),
    (error) => error.message === 'browser: the image fixture: browser: cleanup failed: profile p: EBUSY' && error.report === kept);
  assert.match(logged.at(-2), /; cleanup failed$/);
  // A plain failure inside the fixture is named as the fixture's and keeps the run's report, so main prints the summary and saves it.
  const plain = run();
  await assert.rejects(main([], () => checkImageFixture(plain, {}, deps({ exportFilm: async () => { throw new Error('encoder gone'); } })), dir),
    (error) => error.message === 'browser: the image fixture: encoder gone' && error.report === plain);
  assert.equal(plain.imageFixture.png.match, true);
  assert.match(logged.at(-2), /; owned browser, server and profile cleaned up$/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'browser.json'), 'utf8')).imageFixture.png.match, true);
});

test('external piece diagnostics reject missing modules, invalid pieces and unsupported browser dependencies', (t) => {
  const { project } = fixture(t);
  assert.throws(() => loadExternal('./missing.cjs', project), /cannot load/);
  for (const [name, source, expected] of [
    ['invalid.cjs', 'module.exports = {};', /invalid module.*name/],
    ['missing-dependency.cjs', "require('./missing-helper');", /cannot resolve.*missing-helper/],
    ['node-only.cjs', "require('node:fs');", /Node builtin node:fs cannot run in the browser/],
    ['dynamic.cjs', "const target='./lib/palette'; require(target);", /literal module path/],
    ['dynamic-import.cjs', "import('./lib/palette.js');", /dynamic import is not supported/],
    ['alias.cjs', "const local = require; local('./lib/palette.js');", /direct literal require calls/],
    ['esm.js', 'export default {};', /expected browser-compatible CommonJS/],
    ['bad-name.cjs', "module.exports={name:'../escape',size:{w:1,h:1},draw(){}};", /kebab-case/],
  ]) {
    fs.writeFileSync(path.join(project, name), source);
    assert.throws(() => loadExternal('./' + name, project), expected, name);
  }
});

test('external piece inline script markers retain their string value without closing the HTML script', (t) => {
  const { project } = fixture(t);
  fs.writeFileSync(path.join(project, 'marker.cjs'), `const marker = '</ScRiPt>';
module.exports={name:'script-marker',size:{w:20,h:20},draw(g){g.fillRect(0,0,marker.length,1);}};`);
  const external = loadExternal('./marker.cjs', project);
  const generated = html(bundle(external), { count: 1 });
  assert.equal((generated.match(/<\/script/gi) || []).length, 1);
  assert.equal(checkParses(generated), true);
  const piece = vm.runInNewContext(bundle(external) + "\n__require('')('examples/index.js')['script-marker']");
  let width;
  piece.draw({ fillRect(_x, _y, w) { width = w; } });
  assert.equal(width, '</ScRiPt>'.length);
});

test('external piece rejects tagged/raw script-boundary text rather than changing its raw value', (t) => {
  const { project } = fixture(t);
  for (const [name, prefix] of [
    ['raw', 'const value=String.raw`</ScRiPt>`;'],
    ['tagged', 'const tag = strings => strings.raw[0]; const value=tag`</script>`;'],
    ['unicode-tag', 'const λ = String.raw; const value=λ`</script>`;'],
  ]) {
    const file = path.join(project, name + '.cjs');
    fs.writeFileSync(file, prefix + "module.exports={name:'marker',size:{w:20,h:20},draw(g){g.fillRect(0,0,value.length,1);}};");
    assert.throws(() => loadExternal(file), /template.*script/i);
  }
});

for (const [name, expression] of [
  ['a direct function-expression tag', 'function(parts){return parts.raw[0];}`</script>`'],
  ['an untagged template', '`</script>`'],
]) {
  test('external piece rejects a script-end marker inside ' + name, (t) => {
    const { project } = fixture(t);
    const file = path.join(project, 'template-marker.cjs');
    fs.writeFileSync(file, 'const value=' + expression + ";module.exports={name:'marker',size:{w:20,h:20},draw(g){g.fillRect(0,0,value.length,1);}};");
    assert.throws(() => loadExternal(file), /template.*script/i);
  });
}

for (const [name, prefix] of [
  ['object property', "const value={require:'data'};"],
  ['regex after control parentheses', "if(true) /require('node:fs')/.test('x');"],
]) {
  test('external piece does not mistake ' + name + ' for a module import', (t) => {
    const { project } = fixture(t);
    const file = path.join(project, 'lexical.cjs');
    fs.writeFileSync(file, prefix + "module.exports={name:'lexical',size:{w:20,h:20},draw(g){g.fillRect(0,0,9,1);}};");
    const external = loadExternal(file);
    const piece = vm.runInNewContext(bundle(external) + "\n__require('')('examples/index.js').lexical");
    let width;
    piece.draw({ fillRect(_x, _y, w) { width = w; } });
    assert.equal(width, 9);
  });
}

test('external malformed JSON diagnostics identify the nested file and retain the parse cause', (t) => {
  const { project, file } = fixture(t);
  const jsonFile = path.join(project, 'lib', 'data', 'palette.json');
  fs.writeFileSync(jsonFile, '{"value":}');
  assert.throws(() => loadExternal(file), (error) => error instanceof SyntaxError
    && error.message.includes(jsonFile) && error.cause instanceof SyntaxError);
});

test('external parameter-sheet filenames encode Windows wildcards and stay beside the piece', (t) => {
  const { project, file } = fixture(t);
  for (const [key, filename] of [
    ['width*height', 'My piece-param-width%2Aheight.html'],
    ['../../../escape', 'My piece-param-..%2F..%2F..%2Fescape.html'],
  ]) {
    const params = { [key]: { min: 1, max: 2, value: 1, meaning: 'rectangle width' } };
    fs.writeFileSync(file, "module.exports={name:'filenames',size:{w:20,h:20},params:" + JSON.stringify(params) + ',draw(){}};');
    cli([path.join(ROOT, 'tools', 'contact-sheet.js'), file, '2', '0.5', '--param', key], project);
    const output = path.join(project, filename);
    assert.equal(fs.existsSync(output), true);
    assert.equal(path.dirname(fs.realpathSync(output)), project);
    assert.doesNotMatch(path.basename(output), /[<>:"/\\|?*]/);
  }
});

test('page: a piece inside the library writes its page under out/pieces/, one outside beside itself', (t) => {
  const inside = loadExternal(path.join(ROOT, 'tests', 'fixtures', 'gradient-film.cjs'));
  assert.equal(pageFile(inside),path.join(ROOT, 'out', 'pieces', 'tests', 'fixtures', 'gradient-film-page.html'));
  const { project, file } = fixture(t);
  assert.equal(pageFile(loadExternal(file)), path.join(project, 'My piece-page.html'));
  assert.equal(pageFile(null), path.join(ROOT, 'out', 'index.html'));
});

test('output: run from a folder outside the library, the page and a registered example write to that folder\'s out/, never into the library', (t) => {
  const { project, file } = fixture(t);
  // An installed plugin is a copy its host replaces on update, so it must hold no output; a clone keeps its own out/.
  assert.equal(outRoot(ROOT), path.join(ROOT, 'out'));
  assert.equal(outRoot(path.join(ROOT, 'tools')), path.join(ROOT, 'out'), 'a folder inside the library still means the library\'s out/');
  assert.equal(outRoot(project), path.join(project, 'out'));
  assert.equal(outputDirectory(null, project), path.join(project, 'out'));
  assert.equal(pageFile(null, project), path.join(project, 'out', 'index.html'));
  const refuse = (cause) => new Error(cause);
  assert.equal(resolvePiece({ piece: 'drift', style: null, out: null, seed: 7 }, project, refuse, '.png').file, path.join(project, 'out', 'drift-seed7.png'));
  const inside = loadExternal(path.join(ROOT, 'tests', 'fixtures', 'gradient-film.cjs'));
  assert.equal(outputDirectory(inside, project), path.join(project, 'out', 'pieces', 'tests', 'fixtures'), 'a piece in a tracked folder of the library goes under the caller\'s out/pieces/');
  assert.equal(outputDirectory(loadExternal(file), project), project, 'an external piece still writes beside itself');
  const before = fs.existsSync(path.join(ROOT, 'out', 'index.html')) ? fs.statSync(path.join(ROOT, 'out', 'index.html')).mtimeMs : null;
  cli([path.join(ROOT, 'tools', 'build-page.js')], project);
  assert.equal(checkParses(fs.readFileSync(path.join(project, 'out', 'index.html'), 'utf8')), true);
  const after = fs.existsSync(path.join(ROOT, 'out', 'index.html')) ? fs.statSync(path.join(ROOT, 'out', 'index.html')).mtimeMs : null;
  assert.equal(after, before, 'the library\'s own out/index.html was not written');
});

test('external piece paths use the npm caller only for this library page/seeds script', () => {
  const cwd = path.join(ROOT, 'caller'), initial = path.join(ROOT, 'initial');
  const env = { npm_lifecycle_event: 'page', npm_package_json: path.join(ROOT, 'package.json'), INIT_CWD: initial };
  assert.equal(callerDirectory(cwd, env), initial);
  assert.equal(callerDirectory(cwd, { ...env, npm_lifecycle_event: 'seeds' }), initial);
  assert.equal(callerDirectory(cwd, { ...env, npm_lifecycle_event: 'film' }), initial);
  assert.equal(callerDirectory(cwd, { ...env, npm_lifecycle_event: 'test' }), cwd);
  assert.equal(callerDirectory(cwd, { INIT_CWD: initial }), cwd);
  assert.equal(callerDirectory(cwd, { ...env, npm_package_json: path.join(initial, 'package.json') }), cwd);
  assert.equal(outputStem('My piece.cjs'), 'My piece');
  assert.doesNotMatch(outputStem('unsafe:piece?.cjs'), /[<>:"/\\|?*]/);
});

test('external CLI commands resolve caller paths with spaces and write beside the piece', (t) => {
  const { project, file } = fixture(t);
  const run = (args) => cli(args, project);
  run([path.join(ROOT, 'tools', 'build-page.js'), './My piece.cjs']);
  assert.equal(checkParses(fs.readFileSync(path.join(project, 'My piece-page.html'), 'utf8')), true);
  run([path.join(ROOT, 'tools', 'contact-sheet.js'), file, '3', '0.5']);
  assert.equal(checkParses(fs.readFileSync(path.join(project, 'My piece-seeds.html'), 'utf8')), true);
  // Outside npm, npm-cli.js sits beside node on Windows and under ../lib on POSIX.
  const bin = path.dirname(process.execPath);
  const npmPaths = [path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const npm = process.env.npm_execpath || npmPaths.find((p) => fs.existsSync(p));
  assert.ok(npm, `npm-cli.js not found at ${npmPaths.join(' or ')}; set npm_execpath to its path`);
  run([npm, '--prefix', ROOT, 'run', 'page', '--', './My piece.cjs']);
  run([npm, '--prefix', ROOT, 'run', 'seeds', '--', './My piece.cjs', '3', '0.5', '--param', 'width']);
  const sweep = fs.readFileSync(path.join(project, 'My piece-param-width.html'), 'utf8');
  assert.equal(checkParses(sweep), true);
  assert.match(sweep, /external-study/);
  assert.equal(fs.existsSync(path.join(project, 'out')), false);
  assert.equal(fs.existsSync(file), true);
});

test('external pieces loaded as a list define a shared helper once and name what each piece reaches', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  const piece = (name, needs) => needs + "\nmodule.exports = { name: '" + name + "', size: { w: 10, h: 10 }, draw(g) { g.fillRect(0, 0, 10, 10); } };";
  write('shared.js', "module.exports = require('./deep.json');");
  write('deep.json', '{"x": 1}');
  write('own.js', 'module.exports = 2;');
  write('a.cjs', piece('list-a', "require('./shared.js'); require('./own.js');"));
  write('b.cjs', piece('list-b', "require('./shared.js'); require(" + JSON.stringify(path.join(ROOT, 'core', 'num.js')) + ');'));
  write('c.cjs', piece('list-a', ''));
  const external = loadExternal(['./a.cjs', './b.cjs', './a.cjs'], dir);
  assert.equal(external.moduleCount, 5);
  assert.deepEqual(external.names, ['list-a', 'list-b']);
  assert.equal(external.modules.length, 5);
  const file = (id) => path.basename(external.modules.find((m) => m.id === id).file);
  assert.deepEqual(external.pieces.map((p) => p.modules.map(file).sort()), [
    ['a.cjs', 'deep.json', 'own.js', 'shared.js'], ['b.cjs', 'deep.json', 'shared.js'], ['a.cjs', 'deep.json', 'own.js', 'shared.js']]);
  assert.equal(external.pieces[0].modules[0], external.pieces[0].id, 'a piece reaches itself first');
  // The joined source runs every piece from one registry, as bundle() takes it.
  const context = vm.createContext({});
  vm.runInContext(bundle(external), context);
  assert.equal(vm.runInContext('Object.keys(__require("t")("examples/index.js")).join()', context), 'list-a,list-b');
  assert.throws(() => loadExternal(['./a.cjs', './c.cjs'], dir), /are both named list-a/);
  assert.throws(() => loadExternal([], dir), /at least one piece/);
  // One path keeps the single-piece shape.
  assert.deepEqual(Object.keys(loadExternal('./b.cjs', dir)).sort(), ['directory', 'entry', 'moduleCount', 'names', 'piece', 'source', 'stem']);
});

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

test('external piece requires artifex/core modules from any folder, as the page resolves them', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'mid.js'), "module.exports = require('artifex/core/num.js').lerp(0, 10, 0.5);");
  fs.writeFileSync(path.join(dir, 'core.cjs'), "const { rng } = require('artifex/core/rand.js'); const mid = require('./lib/mid.js');\n"
    + "module.exports = { name: 'core-import', size: { w: 20, h: 20 }, seed: 3, draw(g, s) { g.fillRect(0, 0, mid, typeof rng); } };");
  const external = loadExternal('./core.cjs', dir);
  assert.deepEqual(external.piece.size, { w: 20, h: 20 });
  assert.match(external.source, /require\("core\/rand\.js"\)/);
  assert.match(external.source, /require\("core\/num\.js"\)/);
  const piece = vm.runInNewContext(bundle(external) + "\n__require('')('examples/index.js')['core-import']");
  const marks = [];
  piece.draw({ fillRect(...args) { marks.push(args); } });
  assert.deepEqual(marks, [[0, 0, 5, 'function']]);
  for (const spec of ['artifex/core/nope.js', 'artifex/core/../examples/drift.js']) {
    fs.writeFileSync(path.join(dir, 'bad.cjs'), 'require(' + JSON.stringify(spec) + ");module.exports={name:'bad',size:{w:1,h:1},draw(){}};");
    assert.throws(() => loadExternal('./bad.cjs', dir), new RegExp('cannot resolve ' + escape(spec)), spec);
  }
});

test('external piece requires the shared style kit as artifex/styles/kit.js from any folder, bundled with the piece', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'inked.cjs'), "const K = require('artifex/styles/kit.js');\n"
    + "module.exports = { name: 'inked', size: { w: 40, h: 20 }, seed: 3, draw(g) { K.path(g, K.ellipse(20, 10, 15, 6)); g.fill(); } };");
  const external = loadExternal('./inked.cjs', dir);
  assert.equal(external.moduleCount, 2, 'the piece and the kit it requires are bundled as the piece\'s own modules');
  assert.match(external.source, /function bristles\(/);
  const piece = vm.runInNewContext(bundle(external) + "\n__require('')('examples/index.js')['inked']");
  const calls = [];
  piece.draw(new Proxy({}, { get: (o, k) => (k in o ? o[k] : (...args) => calls.push(k)), set: () => true }), { seed: 3 });
  assert.ok(calls.includes('fill'), 'the ellipse is filled');
  // A module the library lacks is looked up among installed style packs: here an empty ARTIFEX_HOME, never the real one.
  const home = process.env.ARTIFEX_HOME;
  process.env.ARTIFEX_HOME = dir;
  t.after(() => { if (home === undefined) delete process.env.ARTIFEX_HOME; else process.env.ARTIFEX_HOME = home; });
  for (const spec of ['artifex/styles/nope.js', 'artifex/styles/catalog.md']) {
    fs.writeFileSync(path.join(dir, 'bad.cjs'), 'require(' + JSON.stringify(spec) + ");module.exports={name:'bad',size:{w:1,h:1},draw(){}};");
    assert.throws(() => loadExternal('./bad.cjs', dir), new RegExp('cannot resolve ' + escape(spec) + '.*skills/artifex/styles/ has no module'), spec);
  }
});

test('external piece runs in Node from the module table the page runs, without Node-only module globals', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // What a module sees of its surroundings, carried out through a parameter's meaning.
  fs.writeFileSync(path.join(dir, 'probe.js'), 'module.exports = JSON.stringify([typeof __dirname, typeof __filename, this === module.exports, typeof module.id]);');
  fs.writeFileSync(path.join(dir, 'probe.cjs'), "const probe = require('./probe.js');\n"
    + "module.exports = { name: 'probe', size: { w: 1, h: 1 }, params: { p: { min: 0, max: 1, value: 0, meaning: probe } }, draw() {} };");
  const external = loadExternal('./probe.cjs', dir);
  const page = vm.runInNewContext(bundle(external) + "\n__require('')('examples/index.js').probe");
  assert.equal(page.params.p.meaning, '["undefined","undefined",false,"undefined"]');
  assert.equal(external.piece.params.p.meaning, page.params.p.meaning);
  fs.writeFileSync(path.join(dir, 'dirname.cjs'), "module.exports = { name: 'dirname', size: { w: 1, h: 1 }, draw() { return __dirname; }, seed: __dirname.length };");
  assert.throws(() => loadExternal('./dirname.cjs', dir), /invalid module.*dirname\.cjs.*__dirname is not defined/);
});

test('external piece confined to its listed files refuses every other require by name', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pack = path.join(dir, 'pack');
  fs.mkdirSync(path.join(pack, 'lib'), { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  const piece = (needs) => needs + "\nmodule.exports = { name: 'dots', size: { w: 10, h: 10 }, draw(g) { g.fillRect(0, 0, 10, 10); } };";
  write('outside.js', 'module.exports = 1;');
  write('pack/lib/data.json', '{"r": 2}');
  write('pack/lib/dots.js', "module.exports = require('./data.json').r;");
  write('pack/lib/unlisted.js', 'module.exports = 3;');
  write('pack/lib/leak.js', "module.exports = require('../../outside.js');");
  write('pack/piece.cjs', piece("require('./lib/dots.js'); require('artifex/core/rand.js');"));
  const files = ['piece.cjs', 'lib/dots.js', 'lib/data.json', 'lib/leak.js'];
  const load = (name) => loadExternal('./' + name, pack, { confine: { root: pack, files: files.concat(name) } });
  assert.equal(load('piece.cjs').moduleCount, 3);
  assert.deepEqual(loadExternal(['./piece.cjs'], pack, { confine: { root: pack, files } }).library, ['core/rand.js']);
  for (const [name, spec, file = name] of [
    ['absolute-core.cjs', path.join(ROOT, 'core', 'rand.js')],
    ['library.cjs', 'artifex/examples/drift.js'],
    ['up.cjs', '../outside.js'],
    ['package.cjs', 'some-package'],
    ['unlisted.cjs', './lib/unlisted.js'],
    ['nested.cjs', '../../outside.js', 'lib/leak.js'],
  ]) {
    write('pack/' + name, piece(name === 'nested.cjs' ? "require('./lib/leak.js');" : 'require(' + JSON.stringify(spec) + ');'));
    assert.throws(() => load(name), new RegExp(escape(path.join(pack, file)) + ' requires ' + escape(spec) + '.*which is not a listed file of '), name);
  }
  assert.throws(() => loadExternal('./lib/unlisted.js', pack, { confine: { root: pack, files } }),
    new RegExp(escape(path.join(pack, 'lib', 'unlisted.js')) + ' is not a listed file of '));
});

// tools/piece-input.js folds case on win32 and darwin only, and a case-sensitive volume (a macOS one can be) resolves
// no second spelling; so this test runs where the platform folds and the temp volume ignores case.
const caseSkip = () => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return 'tools/piece-input.js folds case only on win32 and darwin';
  const tmp = os.tmpdir();
  return fs.existsSync(tmp === tmp.toUpperCase() ? tmp.toLowerCase() : tmp.toUpperCase()) ? false : 'the temp volume is case-sensitive, so a second spelling names no file';
};

test('a confine list spelled in another case lists the same files on a volume that ignores case', { skip: caseSkip() }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib', 'dots.js'), 'module.exports = 1;');
  fs.writeFileSync(path.join(dir, 'lib', 'unlisted.js'), 'module.exports = 2;');
  const piece = (needs) => needs + "\nmodule.exports = { name: 'cased', size: { w: 10, h: 10 }, draw(g) { g.fillRect(0, 0, 10, 10); } };";
  fs.writeFileSync(path.join(dir, 'piece.cjs'), piece("require('./lib/dots.js');"));
  const confine = { root: dir, files: ['PIECE.cjs', 'Lib/DOTS.js'] };
  assert.equal(loadExternal('./piece.cjs', dir, { confine }).moduleCount, 2, 'a miscased list names the files it lists');
  fs.writeFileSync(path.join(dir, 'piece.cjs'), piece("require('./lib/unlisted.js');"));
  assert.throws(() => loadExternal('./piece.cjs', dir, { confine }), /not a listed file of /, 'an unlisted file stays refused');
});

test('an external piece page bundles only reached core modules with one runtime, while the library page keeps every example', (t) => {
  const { project } = fixture(t);
  const external = loadExternal('./My piece.cjs', project);
  assert.deepEqual(external.library, ['core/rand.js']);
  const ids = pageModules(external);
  assert.ok(ids.every((id) => id.startsWith('core/')), 'no registered example is bundled into an external piece page');
  for (const unreached of ['core/planck.js', 'core/clipper2.js', 'core/medium.js', 'core/deform.js', 'core/raster3d.js', 'core/solid.js']) {
    assert.equal(ids.includes(unreached), false, `${unreached} is omitted when unreached`);
  }
  const externalPage = html(bundle(external), { count: 1 });
  const libraryPage = html(bundle());
  assert.equal((externalPage.match(/function __def\(/g) || []).length, 1, 'RUNTIME is emitted once in an external page');
  assert.equal((libraryPage.match(/function __def\(/g) || []).length, 1, 'RUNTIME is emitted once in out/index.html');
  const definedIn = (src) => [...src.matchAll(/^__def\((['"])([^'"]+)\1/gm)].map((m) => m[2]);
  assert.deepEqual(definedIn(bundle()), MODULES, 'out/index.html keeps every module and example');
  assert.deepEqual(definedIn(bundle(external)), [...ids, 'external/2.js', 'external/1.js', 'external/0.js', 'examples/index.js']);
  assert.ok(Buffer.byteLength(externalPage) < Buffer.byteLength(libraryPage) * 0.5, 'external page loses over half its bytes');
  // Every __req('...') in html() (aside from examples/index.js) is listed in SHELL_MODULES.
  const shellReqs = [...html('').matchAll(/__req\('([^']+)'\)/g)].map((m) => m[1]).filter((m) => m !== 'examples/index.js');
  assert.deepEqual(shellReqs.filter((m) => !SHELL_MODULES.includes(m)), [], 'SHELL_MODULES covers every shell __req');
});

test('external piece pages omit unused optional shell modules and run cleanly in page and worker bundles', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-optional-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, body) => { const p = path.join(dir, name); fs.writeFileSync(p, body); return p; };
  const rasterFile = write('raster.cjs', "module.exports = { name: 'raster-only', size: { w: 40, h: 30 }, draw(g) { g.fillRect(0, 0, 10, 10); } };");
  const vectorFile = write('vector.cjs', "module.exports = { name: 'vector-piece', size: { w: 40, h: 30 }, outputs: ['raster', 'vector'], draw(g) { g.fillRect(0, 0, 10, 10); } };");
  const gpuFile = write('gpu.cjs', "module.exports = { name: 'gpu-piece', size: { w: 40, h: 30 }, preview: { kind: 'webgpu-pixels', wgsl: 'fn main(){}', uniforms: () => [] }, draw(g) { g.fillRect(0, 0, 10, 10); } };");
  const directVecFile = write('direct-vec.cjs', "const { VectorSurface } = require('artifex/core/surface-vector.js');\nmodule.exports = { name: 'direct-vec', size: { w: 40, h: 30 }, draw(g) { if (VectorSurface) g.fillRect(0, 0, 10, 10); } };");

  const raster = loadExternal(rasterFile);
  const vector = loadExternal(vectorFile);
  const gpu = loadExternal(gpuFile);
  const directVec = loadExternal(directVecFile);
  const both = loadExternal([vectorFile, gpuFile]);

  const rasterIds = pageModules(raster);
  assert.equal(rasterIds.includes('core/surface-vector.js'), false, 'raster-only piece omits core/surface-vector.js');
  assert.equal(rasterIds.includes('core/webgpu-preview.js'), false, 'piece without preview omits core/webgpu-preview.js');

  const vectorIds = pageModules(vector);
  assert.equal(vectorIds.includes('core/surface-vector.js'), true, 'vector piece bundles core/surface-vector.js');
  assert.equal(vectorIds.includes('core/webgpu-preview.js'), false, 'vector piece without preview omits core/webgpu-preview.js');

  const gpuIds = pageModules(gpu);
  assert.equal(gpuIds.includes('core/surface-vector.js'), false, 'gpu piece without vector omits core/surface-vector.js');
  assert.equal(gpuIds.includes('core/webgpu-preview.js'), true, 'gpu piece bundles core/webgpu-preview.js');

  assert.equal(pageModules(directVec).includes('core/surface-vector.js'), true, 'direct artifex/core/surface-vector.js require keeps the module');
  assert.equal(pageModules(both).includes('core/surface-vector.js'), true, 'multi-piece list keeps surface-vector when any piece declares vector');
  assert.equal(pageModules(both).includes('core/webgpu-preview.js'), true, 'multi-piece list keeps webgpu-preview when any piece declares preview');

  // Run the built raster-only page in a minimal DOM sandbox without overriding __mods.
  const built = html(bundle(raster), { count: 1 });
  assert.equal(checkParses(built), true);
  const { fakeCanvas } = require('./fake-media.js');
  const { nullSurface } = require('../tools/bench.js');
  const elements = new Map();
  const el = (tag) => fakeCanvas({
    tag, children: [], dataset: {}, textContent: '', value: '', width: 40, height: 30,
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(child) { this.children.push(child); },
    setAttribute(name, value) { (this.attributes ||= {})[name] = String(value); },
    set innerHTML(v) { this.children = []; this.markup = v; },
    get innerHTML() { return this.markup || ''; },
  }, nullSurface);
  const sandbox = {
    window: {},
    document: {
      body: el('body'),
      getElementById(id) { if (!elements.has(id)) elements.set(id, el(id === 'c' ? 'canvas' : 'div')); return elements.get(id); },
      createElement: el,
      querySelectorAll: () => [],
    },
    history: { replaceState() {} },
    location: { search: '' },
    performance: { now: () => 1 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout(fn) { fn(); },
    addEventListener() {},
  };
  vm.runInNewContext(built.match(/<script>([\s\S]*)<\/script>/)[1], sandbox);
  const api = sandbox.window.__artifex;
  assert.equal(api.read().error, null, 'stripped raster-only page loads with no error');
  assert.equal(api.vector, null, 'omitted surface-vector exposes null on __artifex.vector');
  assert.equal(api.gpu, null, 'omitted webgpu-preview exposes null on __artifex.gpu');
  assert.throws(() => api.setPreview('gpu'), /no GPU preview/);
  assert.throws(() => api.render.renderVector(api.piece.validate(api.examples['raster-only'])), /has not declared vector output/);

  // Verify worker bundleSource()-style serialization runs cleanly without surface-vector or webgpu-preview.
  const workerCtx = vm.createContext({});
  vm.runInContext(bundle(raster), workerCtx);
  const workerBundle = vm.runInContext(`(function () {
    return 'var __mods = {}, __cache = {};\\n'
      + 'var __def = ' + __def.toString() + ';\\n'
      + 'var __resolve = ' + __resolve.toString() + ';\\n'
      + 'var __require = ' + __require.toString() + ';\\n'
      + Object.keys(__mods).map(function (k) {
        return '__def(' + JSON.stringify(k) + ', ' + __mods[k].toString() + ');';
      }).join('\\n');
  })()`, workerCtx);
  const workerRun = vm.runInNewContext(workerBundle + `\n(function () {
    var req = __require('');
    var p = req('core/piece.js'), r = req('core/render.js'), ex = req('core/export.js');
    var mod = p.validate(req('examples/index.js')['raster-only']);
    var solved = p.solve(mod, 1);
    var rects = [];
    r.drawFrame({ save(){}, restore(){}, scale(){}, fillRect(){ rects.push([].slice.call(arguments)); } }, mod, solved, 0);
    return { rects: rects, hasExporter: typeof ex.mp4 === 'function' };
  })()`);
  assert.equal(workerRun.hasExporter, true);
  assert.deepEqual(Array.from(workerRun.rects[0]), [0, 0, 10, 10]);
});

test('external piece pages strip non-licence comments while preserving licence notices and play-piece size targets', () => {
  const zlib = require('node:zlib');
  const playFile = path.join(ROOT, 'tools', 'fixtures', 'play-piece.cjs');
  const external = loadExternal(playFile);
  const ids = pageModules(external);
  assert.equal(ids.includes('core/surface-vector.js'), false, 'play-piece omits surface-vector.js');
  assert.equal(ids.includes('core/webgpu-preview.js'), false, 'play-piece omits webgpu-preview.js');
  assert.equal(ids.includes('core/stroke-font.js'), false, 'play-piece omits stroke-font.js');
  assert.equal(ids.includes('core/captions.js'), false, 'play-piece omits captions.js');
  const strippedPage = html(bundle(external, ids), { count: 1 });
  assert.equal(checkParses(strippedPage), true);
  // *.LICENSE notice for stroke-font stays verbatim whenever stroke-font.js is wrapped with { strip: true }.
  const fontNotice = fs.readFileSync(path.join(ROOT, 'core', 'stroke-font.LICENSE'), 'utf8').trim();
  const strippedFont = wrap('core/stroke-font.js', { strip: true });
  assert.ok(strippedFont.includes(`/* core/stroke-font.js: ${fontNotice}\n*/`), 'stroke-font.LICENSE stays in stripped external bundle');
  // In-file @license comment in vendored planck.js stays verbatim under wrap({ strip: true }).
  const strippedPlanck = wrap('core/planck.js', { strip: true });
  assert.ok(strippedPlanck.includes('@license The MIT license'), 'in-file @license comment is preserved');
  const planckNotice = fs.readFileSync(path.join(ROOT, 'core', 'planck.LICENSE'), 'utf8').trim();
  assert.ok(strippedPlanck.includes(`/* core/planck.js: ${planckNotice}\n*/`), 'planck.LICENSE is preserved');
  // Stripping removes substantial comment bytes from library modules and keeps brotli below 160 kB.
  const rawRand = Buffer.byteLength(wrap('core/rand.js'));
  const strippedRand = Buffer.byteLength(wrap('core/rand.js', { strip: true }));
  assert.ok(strippedRand < rawRand * 0.75, `expected stripped core/rand.js (${strippedRand}) < 75% of raw (${rawRand})`);
  const rawBytes = Buffer.byteLength(strippedPage);
  const brBytes = zlib.brotliCompressSync(Buffer.from(strippedPage)).length;
  assert.ok(rawBytes < 600 * 1024, `play-piece external page raw bytes (${rawBytes}) should stay under 600 kB`);
  assert.ok(brBytes < 160 * 1024, `play-piece external page brotli bytes (${brBytes}) should stay under 160 kB`);
  // User piece source comments stay untouched in external.source.
  assert.ok(strippedPage.includes('Each mark knocks once'), 'user piece comments are not stripped');
});

test('stripComments preserves ASI, token separation, regexes, templates, strings and licence notices across adversarial JS', () => {
  const cases = [
    ['regex after return', '(() => { return /a\\/\\/b/g.source; })()'],
    ['regex after return with comment', '(() => { return /* c */ /a\\/\\/b/g.source; })()'],
    ['regex after throw', '(() => { try { throw /err\\/\\/msg/; } catch (e) { return e.source; } })()'],
    ['regex after case', '(() => { const r = /x/; switch (r.source) { case /x\\/\\/y/.source: return 1; default: return 2; } })()'],
    ['regex after yield', '(() => { function* g() { yield /y\\/\\/z/i; } return g().next().value.source; })()'],
    ['regex after typeof', 'typeof /a\\/\\/b/'],
    ['regex after void', 'void /a\\/\\/b/'],
    ['regex after delete', '(() => { return delete /a\\/\\/b/.x; })()'],
    ['regex after in/instanceof', '(() => { return ["source" in /a\\/\\/b/, /a\\/\\/b/ instanceof RegExp]; })()'],
    ['regex after binary operators', '(() => { return [true && /a\\/\\/b/.test("a//b"), false || /c\\/\\*d/.test("c/*d"), 1 + /e/.source.length]; })()'],
    ['postfix ++/-- then division vs comment', '(() => { let a = 10, b = 10; return [a++ / 2 // c\n + a, b-- / 2 // c\n + b]; })()'],
    ['block comment before postfix ++ and division', '(() => { let a = 10; return a /* c */ ++ / 2 // drop\n + a; })()'],
    ['member and private return then division', '(() => { const o = { return: 10 }; class C { #return = 10; v() { return this.#return / 2 // c\n; } } return o. /* c */ return / 2 + new C().v(); })()'],
    ['template with comment and division', '(() => { const re = 10; return `pre // not comment ${ /* c */ re / 2 } /* also text */`; })()'],
    ['multiline template preserves blank lines and indent', '(() => { return `line1\n\n  line2\n    // kept\n`; })()'],
    ['strings with comments and </script>', '(() => { return ["http://a.b", "/* kept */", "</script>", "</ScRiPt>"]; })()'],
    ['block comment between identifiers and operators', '(() => { return/*x*/1 + (function(){ const a=10,b=2; return a+/**/+b + (a-/**/-b) + a/**//b + a/**/*b; })(); })()'],
    ['block comment with newline triggers ASI on return', '(() => { return /*\n*/ 42; })()'],
    ['block comment with newline triggers ASI on ++b', '(() => { let a = 1, b = 2; a /*\n*/ ++b; return [a, b]; })()'],
    ['block comment with CR or U+2028 triggers ASI', '(() => { return [(() => { return /*\r*/ 42; })(), (() => { return /*\u2028*/ 42; })()]; })()'],
    ['line comment after return triggers ASI', '(() => { return//\n42; })()'],
    ['two divisions on one line before comment', '(() => { const x = 1 / 2 + 3 / 4; // drop\n return x; })()'],
    ['regex character class with /* and //', '(() => { const r = /[/*]/; // drop\n return r.test("/") && r.test("*"); })()'],
  ];
  const norm = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));
  for (const [name, code] of cases) {
    for (const trimIndent of [false, true]) {
      const stripped = stripComments(code, { trimIndent });
      assert.equal(norm(vm.runInNewContext(stripped)), norm(vm.runInNewContext(code)), `${name} (trimIndent=${trimIndent})`);
    }
  }
  const withLic = '/* drop */\n/*! keep bang */\n/* @license MIT */\n/* Copyright 2026 */\n/* SPDX-License-Identifier: MIT */\n// @preserve line\n// drop line\nconst x = 1;\n';
  const strippedLic = stripComments(withLic, { trimIndent: true });
  for (const kept of ['/*! keep bang */', '/* @license MIT */', '/* Copyright 2026 */', '/* SPDX-License-Identifier: MIT */', '// @preserve line']) {
    assert.ok(strippedLic.includes(kept), `expected licence comment preserved: ${kept}`);
  }
  assert.ok(!strippedLic.includes('drop'), 'non-licence comments are removed');
  assert.equal(stripComments('// @license MIT\n', { trimIndent: true }), '// @license MIT\n', 'trailing line licence keeps its newline');
});

test('inLibrary preserves relative segment boundaries across UTF-16 case-fold length changes, filesystem roots, and package.json uses literal exclusions without public evals', () => {
  const { inLibrary } = require('../tools/piece-input.js');
  const root = path.resolve(__dirname, '..');
  const tricky = path.join(root, 'out', '\u0130', 'piece.cjs');
  const rel = inLibrary(tricky, 'win32');
  assert.equal(rel, path.join('out', '\u0130', 'piece.cjs'));
  assert.equal(rel.split(/[/\\]/)[0], 'out');
  const fsRoot = path.parse(root).root;
  assert.equal(inLibrary(path.join(fsRoot, 'out', 'piece.cjs'), process.platform, fsRoot), path.join('out', 'piece.cjs'));
  const pkg = require('../package.json');
  assert.ok(pkg.files.every((entry) => !/[*?[]/.test(entry)), 'package.json files uses concrete literal paths without globs');
  assert.equal(fs.existsSync(path.join(root, 'skills', 'artifex', 'evals')), false, 'skills/artifex/evals/ is absent from the public tree');
});

test('minimal external still omits film, sound, play, captions, flash, image, time, colour, layer and export modules and stays <= 25 KiB Brotli', async (t) => {
  const zlib = require('node:zlib');
  const { pngManifest } = require('../core/export.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-min-still-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'min-still.cjs');
  fs.writeFileSync(file, "'use strict';\nmodule.exports = { name: 'min-still', size: { w: 640, h: 360 }, outputs: ['raster'], draw(g) { g.fillStyle = '#14161d'; g.fillRect(0, 0, 640, 360); } };\n");
  const ext = loadExternal(file);
  const ids = pageModules(ext);
  for (const omitted of [
    'core/film.js', 'core/flash.js', 'core/captions.js', 'core/stroke-font.js',
    'core/play.js', 'core/sound.js', 'core/image.js', 'core/maps.js', 'core/rand.js',
    'core/time.js', 'core/colour.js', 'core/layer.js', 'core/export.js',
  ]) {
    assert.equal(ids.includes(omitted), false, `minimal still omits ${omitted}`);
  }
  const bundled = bundle(ext, ids);
  const playerHtml = html(bundled, { count: 1, player: true });
  assert.equal(checkParses(playerHtml), true);
  const brBytes = zlib.brotliCompressSync(Buffer.from(playerHtml, 'utf8'), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  assert.ok(brBytes <= 25600, `expected minimal still --player page (${brBytes} B Brotli) <= 25600 B (25 KiB)`);

  // Verify the runtime core/export.js raster-still shim writes a valid iTXt artifex-manifest and refuses MP4/SVG cleanly
  const shimCheck = vm.runInNewContext(bundled + `\n(function () {
    var req = __require('');
    var ex = req('core/export.js'), pMod = req('core/piece.js');
    var p = pMod.validate(req('examples/index.js')['min-still']);
    var s = pMod.solve(p, 9);
    var minimalPng = Uint8Array.from([137,80,78,71,13,10,26,10, 0,0,0,0,73,69,78,68,174,66,96,130]);
    var tagged = ex.pngWithManifest(minimalPng, Object.assign(ex.recipe(p, s, 0), { scale: 2 }));
    return {
      tagged: Array.from(tagged),
      file: ex.fileName('png', 'min-still', 9, 2),
      callMp4: function () { return ex.mp4(p); },
      callOffer: function () { return ex.filmOffer(p, {}); },
    };
  })()`);
  assert.equal(shimCheck.file, 'min-still-9@2x.png');
  const parsed = pngManifest(Uint8Array.from(shimCheck.tagged));
  assert.equal(parsed.piece, 'min-still');
  assert.equal(parsed.seed, 9);
  assert.equal(parsed.scale, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(await shimCheck.callOffer())), { format: null, reason: 'still' });
  await assert.rejects(() => shimCheck.callMp4(), /this piece is a still/);

  const fullHtml = html(bundle());
  const fullBrotli = zlib.brotliCompressSync(Buffer.from(fullHtml, 'utf8'), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
  assert.ok(fullBrotli < 520 * 1024, `expected comment-stripped library out/index.html (${fullBrotli} B Brotli) < 520 kB`);
});

test('default reach() omits core/webgpu-preview.js for render, film and export bundles without manual omit', () => {
  for (const roots of [['core/render.js'], ['core/film.js'], ['core/piece.js', 'core/render.js', 'core/export.js']]) {
    const ids = reach(roots);
    assert.equal(ids.includes('core/webgpu-preview.js'), false, `reach(${JSON.stringify(roots)}) omits core/webgpu-preview.js`);
    assert.doesNotThrow(() => bundle(null, ids), `bundle(null, reach(${JSON.stringify(roots)})) resolves cleanly without omit`);
  }
  assert.equal(reach(['core/webgpu-preview.js']).includes('core/webgpu-preview.js'), true);
});

test('html options.script seam injects validated optional scripts and lint-unread scans optionalScript templates as source', (t) => {
  const { unreadNames } = require('../tools/lint-unread.js');
  const { project } = fixture(t);
  const ext = loadExternal('./My piece.cjs', project);
  const b = bundle(ext);

  // Omitted, null, or empty options.script emits identical zero-overhead HTML.
  const baseHtml = html(b, { count: 1 });
  same(html(b, { count: 1, script: '' }), baseHtml, 'the page with an empty script');
  same(html(b, { count: 1, script: null }), baseHtml, 'the page with a null script');

  // Valid options.script stays inside the single script block, preserves its comments, and parses cleanly.
  const hook = '/* keep optional hook comment */\nwindow.__optionalHook = typeof window.__artifex;';
  const withHook = html(b, { count: 1, script: hook });
  assert.equal((withHook.match(/<\/script/gi) || []).length, 1);
  assert.equal(checkParses(withHook), true);
  assert.ok(withHook.includes('/* keep optional hook comment */'), 'optional script comments survive stripShell');
  assert.ok(withHook.includes('window.__optionalHook = typeof window.__artifex;'));

  // Fail closed on non-string or literal </script.
  assert.throws(() => html(b, { count: 1, script: 42 }), /TypeError: build: options\.script must be a string/);
  assert.throws(() => html(b, { count: 1, script: 'const s = "</ScRiPt>";' }), /options\.script contains a literal <\/script/);

  // optionalScript tagged template evaluates interpolations and is scanned as source by lint-unread.js.
  assert.equal(optionalScript`a=${1} b=${2}`, 'a=1 b=2');
  const { hits } = unreadNames([
    ['lib.js', 'function usedInOpt() {}\nfunction ghostInComment() {}\nfunction ignoredInCommentTag() {}\nmodule.exports = { usedInOpt, ghostInComment, ignoredInCommentTag };\n'],
    ['tools/build-page.js', [
      "const { usedInOpt, ghostInComment, ignoredInCommentTag } = require('./lib.js');",
      'const RUNTIME = `function __def(id, fn) { return fn(id); }`;',
      'const wrap = (src) => `__def(1, function () {\\n${src}\\n});`;',
      'const optionalScript = (s) => s[0];',
      '// optionalScript`ignoredInCommentTag();`',
      'const opt = optionalScript`usedInOpt(); // ghostInComment()`;',
      'const page = () => `<p>x</p>\n<script>\n${RUNTIME}\n${opt}\n</script>`;',
      'module.exports = { page, wrap };',
      '',
    ].join('\n')],
  ]);
  assert.deepEqual(
    hits.map((h) => `${h.file} ${h.name} ${h.kind}`),
    [
      'tools/build-page.js ghostInComment destructured',
      'tools/build-page.js ignoredInCommentTag destructured',
    ],
  );
});

test('NodePath2D.roundRect preserves and isolates corner radii across cloning and external renderVector', (t) => {
  const { PATH2D_OPS, installPath2D } = require('../tools/piece-input.js');
  const { renderVector } = require('../core/render.js');
  const P2D = installPath2D();
  const corner = { x: 6, y: 3 };
  const radii = [4, corner];
  const p = new P2D();
  p.roundRect(0, 0, 30, 16, radii);
  // Mutating input array and corner object after roundRect must not change recorded ops.
  radii[0] = 99;
  corner.x = 99;
  const clone = new P2D(p);
  p[PATH2D_OPS][0][5][1].y = 99;
  assert.deepEqual(clone[PATH2D_OPS][0], ['roundRect', 0, 0, 30, 16, [4, { x: 6, y: 3 }]]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-path2d-roundrect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rounded-path2d.cjs');
  fs.writeFileSync(file, `module.exports = {
  name: 'rounded-path2d', size: { w: 60, h: 40 }, outputs: ['raster', 'vector'],
  draw(g) {
    const p = new Path2D();
    p.roundRect(10, 10, 40, 20, [5, { x: 8, y: 4 }]);
    g.fillStyle = '#123456';
    g.fill(p);
  },
};`);
  const { piece } = loadExternal(file);
  const { svg, marks } = renderVector(piece, { seed: 1 });
  assert.equal(marks, 1);
  assert.match(svg, /A8 4 0 0 1 50 14/, 'NodePath2D roundRect elliptical radii reach renderVector SVG');
  assert.match(svg, /A5 5 0 0 1 45 30/, 'NodePath2D roundRect circular radii reach renderVector SVG');
});

test('omittedOptional honors OPTIONAL_CALLERS when external pieces import core/piece, core/render, or core/export', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-opt-callers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };

  const pieceImp = loadExternal(write('piece-imp.cjs', [
    "const { frameT } = require('artifex/core/piece.js');",
    "module.exports = { name: 'piece-imp', size: { w: 40, h: 30 }, draw(g) { g.fillRect(0, 0, frameT ? 10 : 0, 10); } };",
  ].join('\n')));
  const pieceIds = pageModules(pieceImp);
  for (const omitted of ['core/finish.js', 'core/image.js', 'core/time.js', 'core/colour.js', 'core/layer.js', 'core/surface-vector.js', 'core/webgpu-preview.js', 'core/film.js', 'core/flash.js', 'core/export.js']) {
    assert.equal(pieceIds.includes(omitted), false, `piece importing core/piece.js still omits ${omitted}`);
  }
  assert.equal(checkParses(html(bundle(pieceImp), { count: 1 })), true);

  const renderImp = loadExternal(write('render-imp.cjs', [
    "const { drawFrame } = require('artifex/core/render.js');",
    "module.exports = { name: 'render-imp', size: { w: 40, h: 30 }, draw(g) { g.fillRect(0, 0, typeof drawFrame === 'function' ? 10 : 0, 10); } };",
  ].join('\n')));
  const renderIds = pageModules(renderImp);
  for (const omitted of ['core/surface-vector.js', 'core/finish.js', 'core/colour.js', 'core/layer.js', 'core/image.js', 'core/time.js', 'core/export.js']) {
    assert.equal(renderIds.includes(omitted), false, `piece importing core/render.js still omits ${omitted}`);
  }
  assert.equal(checkParses(html(bundle(renderImp), { count: 1 })), true);

  const exportImp = loadExternal(write('export-imp.cjs', [
    "const { fileName } = require('artifex/core/export.js');",
    "module.exports = { name: 'export-imp', size: { w: 40, h: 30 }, draw(g) { g.fillRect(0, 0, fileName ? 10 : 0, 10); } };",
  ].join('\n')));
  const exportIds = pageModules(exportImp);
  assert.equal(exportIds.includes('core/export.js'), true, 'direct core/export.js require keeps core/export.js');
  for (const omitted of ['core/surface-vector.js', 'core/captions.js', 'core/stroke-font.js', 'core/film.js', 'core/flash.js', 'core/finish.js']) {
    assert.equal(exportIds.includes(omitted), false, `piece importing core/export.js still omits ${omitted}`);
  }

  const finishImp = loadExternal(write('finish-imp.cjs', [
    "const { shutterSpec } = require('artifex/core/finish.js');",
    "module.exports = { name: 'finish-imp', size: { w: 40, h: 30 }, draw(g) { g.fillRect(0, 0, shutterSpec ? 10 : 0, 10); } };",
  ].join('\n')));
  const finishIds = pageModules(finishImp);
  assert.equal(finishIds.includes('core/finish.js'), true);
  assert.equal(finishIds.includes('core/colour.js'), true);
  assert.equal(finishIds.includes('core/layer.js'), true);
});

test('HTML5 script openers (<!-- and <script) are escaped in external pieces and rejected in templates and options.script', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-html5-script-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'openers.cjs');
  fs.writeFileSync(file, [
    '// <!-- <script> </script> in comment',
    'const openComment = "<!--";',
    'const openTag = "<ScRiPt>";',
    'const oddSlash = "\\<!--";',
    'const evenSlash = "\\\\<!--";',
    'const rx = /<!--|<script/i;',
    'const script = 5, x = 2;',
    'const cmp = x<script;',
    'const rxCmp = (0</script/i);',
    '<!-- Annex B line comment',
    'module.exports = {',
    "  name: 'html5-openers', size: { w: 20, h: 20 },",
    '  draw(g) {',
    '    g.fillRect(0, 0, [openComment, openTag, oddSlash, evenSlash, rx.test("<!--") && rx.test("<SCRIPT"), cmp, typeof rxCmp].join("|"), 1);',
    '  },',
    '};',
  ].join('\n'));
  const ext = loadExternal(file);
  const b = bundle(ext);
  const generated = html(b, { count: 1 });
  const inner = generated.slice(generated.indexOf('<script>') + 8, generated.lastIndexOf('</script>'));
  assert.equal(/<!--|<\/?script/i.test(inner), false, 'emitted script body contains zero unescaped <!--, <script, or </script');
  assert.equal(checkParses(generated), true);

  const piece = vm.runInNewContext(b + "\n__require('')('examples/index.js')['html5-openers']");
  let recorded;
  piece.draw({ fillRect(_x, _y, w) { recorded = w; } });
  assert.equal(recorded, '<!--|<ScRiPt>|<!--|\\<!--|true|true|boolean', 'escaping preserves exact runtime string, regex, and expression semantics');

  // Template literals with <!-- or <script are refused rather than mutating raw values.
  for (const [name, expr] of [['comment-tpl', 'String.raw`<!--`'], ['open-tpl', '`<ScRiPt>`']]) {
    const f = path.join(dir, name + '.cjs');
    fs.writeFileSync(f, `const v = ${expr}; module.exports = { name: '${name}', size: { w: 10, h: 10 }, draw(g) { g.fillRect(0, 0, v.length, 1); } };`);
    assert.throws(() => loadExternal(f), /template.*script/i, name);
  }

  // options.script and checkParses reject literal <!-- and <script.
  assert.throws(() => html(b, { count: 1, script: 'const s = "<!--";' }), /options\.script contains a literal <!-- or <script/);
  assert.throws(() => html(b, { count: 1, script: 'const s = "<ScRiPt>";' }), /options\.script contains a literal <!-- or <script/);
  assert.throws(() => checkParses('<script>const s = "<!--<script>";</script>'), /unescaped HTML5 script boundary/);
});

test('external pieces resolve artifex-engine core and style kit import aliases identically to artifex', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-engine-alias-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'aliased.cjs');
  fs.writeFileSync(file, [
    "const { rng } = require('artifex-engine/core/rand.js');",
    "const { lerp } = require('artifex-engine/core/num');",
    "const k1 = require('artifex-engine/styles/kit.js');",
    "const k2 = require('artifex-engine/styles/kit');",
    "const k3 = require('artifex-engine/skills/artifex/styles/kit.js');",
    'module.exports = {',
    "  name: 'engine-alias', size: { w: 20, h: 20 }, seed: 3,",
    '  draw(g) { g.fillRect(0, 0, lerp(0, 10, 0.5), [typeof rng, k1 === k2, k2 === k3].join(",")); },',
    '};',
  ].join('\n'));
  const ext = loadExternal(file);
  assert.ok(ext.library.includes('core/rand.js'), 'artifex-engine/core/rand.js reaches core/rand.js');
  assert.ok(ext.library.includes('core/num.js'), 'artifex-engine/core/num reaches core/num.js');
  assert.ok(ext.library.includes('core/geom.js'), 'artifex-engine/styles/kit reaches kit dependencies');
  assert.match(ext.source, /require\("core\/rand\.js"\)/);
  assert.match(ext.source, /require\("core\/num\.js"\)/);
  const piece = vm.runInNewContext(bundle(ext) + "\n__require('')('examples/index.js')['engine-alias']");
  const marks = [];
  piece.draw({ fillRect(...args) { marks.push(args); } });
  assert.deepEqual(marks, [[0, 0, 5, 'function,true,true']]);

  // Confined loads also allow artifex-engine/core/*.
  const confinedFile = path.join(dir, 'confined.cjs');
  fs.writeFileSync(confinedFile, "const { lerp } = require('artifex-engine/core/num');\nmodule.exports = { name: 'confined-alias', size: { w: 10, h: 10 }, draw(g) { g.fillRect(0, 0, lerp(1, 3, 0.5), 1); } };");
  assert.deepEqual(loadExternal('./confined.cjs', dir, { confine: { root: dir, files: ['confined.cjs'] } }).library, ['core/num.js']);

  // Unknown or traversal specs stay refused by name.
  for (const spec of ['artifex-engine/core/nope', 'artifex-engine/core/../examples/drift.js']) {
    const bad = path.join(dir, 'bad.cjs');
    fs.writeFileSync(bad, `require(${JSON.stringify(spec)}); module.exports = { name: 'bad', size: { w: 1, h: 1 }, draw() {} };`);
    assert.throws(() => loadExternal(bad), new RegExp('cannot resolve ' + escape(spec)), spec);
  }
});
