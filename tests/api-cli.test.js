'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { lookup, run } = require('../tools/api.js');

const ROOT = path.resolve(__dirname, '..');
const API = path.join(ROOT, 'tools', 'api.js');
const KIT = 'skills/artifex/styles/kit.js';

const api = (...args) => run(args);
const apiSubprocess = (...args) => spawnSync(process.execPath, [API, ...args], { encoding: 'utf8', cwd: ROOT, input: '' });
const lineOf = (file, text) => fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/).findIndex((line) => line.includes(text)) + 1;

test('api: an export with a doc block prints its place, doc block, parameter line and options destructure', async (t) => {
  await t.test('evenStreamlines destructures its options on the second body line', () => {
    const r = api('field', 'evenStreamlines');
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.split('\n');
    assert.equal(out[0], 'core/field.js:' + lineOf('core/field.js', 'function evenStreamlines('));
    assert.ok(r.stdout.includes(' * Lines along a direction field that fill `bounds`'), r.stdout);
    assert.ok(out.includes('evenStreamlines(field, bounds, opt = {})'), r.stdout);
    assert.ok(out.some((line) => /^ {2}const \{ separation, gap = separation \/ 2, .*\} = opt;$/.test(line)), r.stdout);
  });
  await t.test('room destructures its options on the third body line', () => {
    const r = api('sound.js', 'room');
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(' * A room a soundtrack plays in'), r.stdout);
    assert.ok(r.stdout.includes('\nroom(ctx, R, name, opts = {})\n'), r.stdout);
    assert.ok(r.stdout.includes('\n  const { size = 1.6, predelay = 0.012, bright = 7000, dark = 900, early = 6 } = opts;'), r.stdout);
  });
});

test('api: an export without a doc block prints its parameter line and where docs/apis names it', () => {
  const r = api('sound', 'impact');
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim().split('\n');
  assert.equal(out[0], 'core/sound.js:' + lineOf('core/sound.js', 'function impact('));
  assert.equal(out[1], 'impact(ctx, R, name, at, spec)');
  assert.ok(out.includes('docs/apis/piece-api.md:' + lineOf('docs/apis/piece-api.md', '| `impact(ctx, R, name, at, spec)`')), r.stdout);
  assert.ok(!out.includes('docs/apis/piece-api.md:' + lineOf('docs/apis/piece-api.md', 'the first frame that shows the impact')), 'prose mentions are not pointers');
});

test('api: an export re-exported from another core module prints its definition there', () => {
  const r = api('deform', 'drawMesh');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^core\/image\.js:\d+\n/);
});

test('api: the methods of an object an export returns', async (t) => {
  const render = 'core/raster3d.js:' + lineOf('core/raster3d.js', 'function render(');
  const present = 'core/raster3d.js:' + lineOf('core/raster3d.js', 'function present(');
  await t.test('print under the export, each with its place, doc block, parameter line and options destructure', () => {
    const r = api('raster3d', 'createRenderer');
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.split('\n');
    assert.ok(out.includes('createRenderer returns { w, h, rgba, depth, render, present }; its methods:'), r.stdout);
    const at = out.indexOf(render);
    assert.ok(at > 0 && out.indexOf(present) > at, r.stdout);
    assert.ok(r.stdout.includes(' * Draw `meshes` seen by `cam` into a fresh frame.'), r.stdout);
    assert.ok(out.includes('render(meshes, cam, ropt = {})'), r.stdout);
    assert.ok(out.some((line) => /^ {2}const \{ frame = \[0, 0, w, h\], near = 0\.05, .*\} = ropt;$/.test(line)), r.stdout);
    assert.ok(out.includes('present(g, x = 0, y = 0, dw = w, dh = h)'), r.stdout);
  });
  await t.test('print by name, saying which export returns them', () => {
    const r = api('raster3d', 'render');
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.trim().split('\n');
    assert.equal(out[0], render);
    assert.ok(out.includes('render(meshes, cam, ropt = {})'), r.stdout);
    assert.equal(out.at(-1), 'render is a method of the object createRenderer returns');
  });
  await t.test('print by name under every export that returns one of that name', () => {
    const r = api('image', 'at');
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.trim().split('\n');
    assert.ok(out.includes('at is a method of the object regions returns'), r.stdout);
    assert.equal(out.at(-1), 'at is a method of the object inkRegions returns');
  });
  await t.test('list under the export in a module listing, indented', () => {
    const r = api('raster3d');
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    const at = lines.findIndex((line) => line.startsWith('createRenderer('));
    assert.ok(lines[at + 1].startsWith('  .render(meshes, cam, ropt = {})  Draw `meshes` seen by `cam` into a fresh frame.'), r.stdout);
    assert.ok(lines[at + 2].startsWith('  .present(g, x = 0, y = 0, dw = w, dh = h)'), r.stdout);
  });
});

test('api: a module prints one line per export, in export order', () => {
  const r = api('field');
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  const names = Object.keys(require('../core/field.js'));
  assert.equal(lines.length, names.length, r.stdout);
  lines.forEach((line, i) => assert.ok(line.startsWith(names[i] + '(') || line.startsWith(names[i] + ' '), line));
  assert.ok(lines.includes(lines.find((line) => line.startsWith('evenStreamlines(field, bounds, opt = {})  Lines along a direction field'))));
});

test('api: every function the library exports is found at a declaration', () => {
  const missing = [];
  for (const file of fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js'))) {
    const lib = require(path.join(ROOT, 'core', file));
    for (const name of Object.keys(lib)) if (typeof lib[name] === 'function' && !/^[A-Z]/.test(name) && !lookup(file, name).line) missing.push(file + ' ' + name);
  }
  for (const name of Object.keys(require('../' + KIT))) if (!lookup(KIT, name).line) missing.push(KIT + ' ' + name);
  assert.equal(missing.length, 0, 'not found: ' + missing.slice(0, 10).join(', '));
});

test('api: the option keys a body reads from its options parameter, beyond the destructure it prints', async (t) => {
  await t.test('castShadow reads each of its options as opt.<key>', () => {
    const r = api('cast-shadow', 'castShadow');
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.split('\n');
    assert.ok(out.includes('castShadow(g, surface, outline, opt = {})'), r.stdout);
    assert.deepEqual(out.filter((line) => line.startsWith('  reads ')), ['  reads opt.light, opt.depth, opt.reach, opt.step, opt.alpha, opt.colour']);
  });
  await t.test('evenStreamlines reads seeds beyond its destructure', () => {
    const out = api('field', 'evenStreamlines').stdout.split('\n');
    assert.deepEqual(out.filter((line) => line.startsWith('  reads ')), ['  reads opt.seeds']);
  });
  await t.test('the last parameter counts as options without a {} default', () => {
    const out = api('armature', 'stance').stdout.split('\n');
    assert.ok(out.some((line) => line.startsWith('  reads spec.root, spec.up, ')), out.join('\n'));
  });
  await t.test('a method call and length are not option keys', () => {
    assert.deepEqual(api('film', 'measureLoudness').stdout.split('\n').filter((line) => line.startsWith('  reads ')), ['  reads buffer.numberOfChannels, buffer.sampleRate']);
    assert.deepEqual(api('colour', 'hex').stdout.split('\n').filter((line) => line.startsWith('  reads ')), []);
  });
  await t.test('a destructure past the fifth body line prints', () => {
    const out = api('image', 'drawMesh').stdout.split('\n');
    assert.ok(out.includes('  const { box = [0, 0, sw, sh], uvs = null, smoothing = true, filter, alpha = 1 } = opt;'), out.join('\n'));
  });
});

test('api: an export without a doc block prints the docs/apis lines that define it', async (t) => {
  await t.test('a table row that opens with the call', () => {
    const out = api('sound', 'impact').stdout.split('\n');
    const at = out.indexOf('docs/apis/piece-api.md:' + lineOf('docs/apis/piece-api.md', '| `impact(ctx, R, name, at, spec)`') + ' defines it:');
    assert.ok(at > 0, out.join('\n'));
    assert.ok(out[at + 1].startsWith('  | `impact(ctx, R, name, at, spec)` | One hit on a thing that rings'), out[at + 1]);
    assert.ok(out[at + 1].includes('Give `modes` as `[hertz, seconds, level]` triples, or give `pitch`'), out[at + 1]);
    assert.equal(out[at + 2], '');
  });
  await t.test('a line that opens with the call wins over an earlier one that holds it', () => {
    const out = api('sound', 'foley').stdout.split('\n');
    assert.ok(out.includes('docs/apis/piece-api.md:' + lineOf('docs/apis/piece-api.md', '| `foley(ctx, R, cues, {') + ' defines it:'), out.join('\n'));
  });
  await t.test('a line that only mentions the call in prose defines nothing', () => {
    const out = api('path', 'outline').stdout.split('\n');
    assert.ok(out.includes('docs/apis/piece-api.md:' + lineOf('docs/apis/piece-api.md', 'mark filled with `outline(points, width)`')), out.join('\n'));
    assert.ok(!out.some((line) => line.endsWith(' defines it:')), out.join('\n'));
  });
  await t.test('a paragraph that opens with the call', () => {
    const r = api('sim', 'fluid', '--json');
    const { definition } = JSON.parse(r.stdout).results[0].docs;
    assert.equal(definition.at, 'docs/apis/piece-api.md:' + lineOf('docs/apis/piece-api.md', '`fluid(spec)` in [`core/sim.js`]'));
    assert.ok(definition.lines[0].startsWith('`fluid(spec)` in [`core/sim.js`]'), definition.lines[0]);
    assert.ok(definition.lines.length <= 12 && definition.lines.join('').length <= 2000, definition.lines.join('\n'));
  });
});

test('api: several words in one call', async (t) => {
  await t.test('bare exports, a module.export and styles/kit print in turn', () => {
    const r = api('castShadow', 'evenStreamlines', 'impact', 'kit.stageTimes');
    assert.equal(r.status, 0, r.stderr);
    const heads = r.stdout.split('\n').filter((line) => /^(?:core|skills)\/[\w/.-]+\.js:\d+$/.test(line));
    assert.deepEqual(heads, [
      'core/cast-shadow.js:' + lineOf('core/cast-shadow.js', 'function castShadow('),
      'core/field.js:' + lineOf('core/field.js', 'function evenStreamlines('),
      'core/sound.js:' + lineOf('core/sound.js', 'function impact('),
      KIT + ':' + lineOf(KIT, 'function stageTimes('),
    ]);
  });
  await t.test('module.export prints what module export prints', () => {
    assert.equal(api('field.evenStreamlines').stdout, api('field', 'evenStreamlines').stdout);
    assert.equal(api('styles/kit.stageTimes').stdout, api('kit', 'stageTimes').stdout);
    assert.equal(api('artifex/styles/kit.js', 'stageTimes').stdout, api('kit', 'stageTimes').stdout);
  });
  await t.test('a bare export of several modules prints its declaration once and names them', () => {
    const out = api('drawMesh').stdout.trim().split('\n');
    assert.equal(out[0], 'core/image.js:' + lineOf('core/image.js', 'function drawMesh('));
    assert.ok(out.includes('exported by core/deform.js, core/image.js'), out.join('\n'));
  });
  await t.test('two modules list one after the other, each under its file', () => {
    const out = api('field', 'geom').stdout.split('\n');
    assert.equal(out[0], 'core/field.js');
    const at = out.indexOf('core/geom.js');
    assert.equal(out[at - 1], '');
    assert.equal(at, Object.keys(require('../core/field.js')).length + 2);
  });
  await t.test('a module named after a module is still its method', () => {
    assert.equal(api('raster3d', 'render').stdout.trim().split('\n').at(-1), 'render is a method of the object createRenderer returns');
  });
});

test('api: the paint sheet and the scene print each mark a call returns, and render alone is still core/render.js', () => {
  const sheet = api('paint', 'sheet'), scene = api('styles/render', 'stage'), core = api('render');
  for (const r of [sheet, scene, core]) assert.equal(r.status, 0, r.stderr);
  assert.match(sheet.stdout, /^skills\/artifex\/styles\/paint\.js:\d+/m);
  for (const mark of ['lay(shape, colour, opt = {})', 'stroke(pts, width, colour, opt = {})', 'wash(shape, colour, opt = {})']) assert.ok(sheet.stdout.includes(mark), mark);
  for (const part of ['add(what, matter = {}, place = {})', 'shoot(width, height, opt = {})']) assert.ok(scene.stdout.includes(part), part);
  assert.match(core.stdout, /drawFrame\(/); assert.doesNotMatch(core.stdout, /stage\(/);
});

test('api: no word lists the modules, the shared ones of styles/ last', () => {
  const r = api();
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  const core = fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js'));
  assert.equal(lines.length, core.length + 3);
  assert.match(lines[0], new RegExp('^' + core[0].slice(0, -3) + ' +core/' + core[0] + '$'));
  ['paint', 'render', 'kit'].forEach((name, i) => assert.match(lines.at(i - 3), new RegExp(`^styles/${name} +skills/artifex/styles/${name}\\.js$`)));
});

test('api: --json prints one record with every result', () => {
  const r = api('field', 'evenStreamlines', 'cast-shadow.castShadow', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n').length, 1);
  const { ok, tool, results } = JSON.parse(r.stdout);
  assert.deepEqual([ok, tool, results.length], [true, 'api', 2]);
  assert.equal(results[0].at, 'core/field.js:' + lineOf('core/field.js', 'function evenStreamlines('));
  assert.deepEqual(results[0].reads, { opt: ['seeds'] });
  assert.deepEqual(results[1].reads, { opt: ['light', 'depth', 'reach', 'step', 'alpha', 'colour'] });
  assert.deepEqual(results[1].modules, ['core/cast-shadow.js']);
});

test('api: refusals', async (t) => {
  const refused = (r, ...causes) => {
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    const lines = r.stderr.trim().split('\n');
    assert.deepEqual(lines.slice(0, -1), causes);
    assert.match(lines.at(-1), /^usage: artifex api \[<module> \[<export>\] \| <module>\.<export> \| <export>\]\.\.\. \[--json\]$/);
  };
  await t.test('a misspelled name names the closest module or export', () => refused(api('feild'), 'api: no module or export named feild; the closest is field'));
  await t.test('a misspelled module before a dot names the closest', () => refused(api('feild.curl'), 'api: no module feild; the closest is field'));
  await t.test('a misspelled export names the closest', () => refused(api('field', 'evenStreamline'), 'api: core/field.js has no export evenStreamline; the closest is evenStreamlines'));
  await t.test('a misspelled method names the closest', () => refused(api('raster3d', 'rendr'), 'api: core/raster3d.js has no export rendr; the closest is render'));
  await t.test('an export of another module names that module', () => refused(api('field', 'room'), 'api: core/field.js has no export room; core/sound.js exports room'));
  await t.test('an unknown export with nothing close says how to list them', () => refused(api('field', 'zzzzzzzzzzzz'), 'api: core/field.js has no export zzzzzzzzzzzz; ' + require('../tools/piece-input.js').hint('api', 'field') + ' lists them'));
  await t.test('every word refused in a batch is named, and nothing is printed for the rest', () => refused(api('feild', 'field', 'curl', 'field.evenStreamline'),
    'api: no module or export named feild; the closest is field',
    'api: core/field.js has no export evenStreamline; the closest is evenStreamlines'));
  await t.test('an unknown option', () => refused(api('field', '--bogus'), 'api: unknown option --bogus'));
  await t.test('under --json a refusal is also one record on stdout', () => {
    const r = api('feild', '--json');
    assert.equal(r.status, 1);
    assert.deepEqual(JSON.parse(r.stdout), { ok: false, error: { code: 'refused', message: 'api: no module or export named feild; the closest is field' } });
  });
});

test('api: --help prints the usage line and exits 0', () => {
  const r = api('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^usage: artifex api \[<module> \[<export>\] /);
});

test('api: run(args, io) forwards output to custom stdout and stderr writers', () => {
  let out = '';
  let err = '';
  const ok = run(['--help'], { stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } } });
  assert.equal(ok.status, 0);
  assert.equal(out, ok.stdout);
  assert.equal(err, '');

  out = '';
  err = '';
  const bad = run(['feild', '--json'], { stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
  assert.equal(bad.status, 1);
  assert.equal(out, bad.stdout);
  assert.equal(err, bad.stderr);
  assert.equal(JSON.parse(out).ok, false);
});

test('api: subprocess smoke test for successful JSON lookup', () => {
  const direct = api('field', 'evenStreamlines', '--json');
  const sub = apiSubprocess('field', 'evenStreamlines', '--json');
  assert.equal(sub.status, 0, sub.stderr);
  assert.equal(sub.stdout, direct.stdout);
  assert.equal(sub.stderr, direct.stderr);
});

test('api: subprocess smoke test for JSON refusal', () => {
  const direct = api('feild', '--json');
  const sub = apiSubprocess('feild', '--json');
  assert.equal(sub.status, 1);
  assert.equal(sub.stdout, direct.stdout);
  assert.equal(sub.stderr, direct.stderr);
});
