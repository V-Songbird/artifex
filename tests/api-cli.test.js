'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const API = path.join(ROOT, 'tools', 'api.js');

const api = (...args) => spawnSync(process.execPath, [API, ...args], { encoding: 'utf8', cwd: ROOT });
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
  const { lookup } = require('../tools/api.js');
  for (const file of fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js'))) {
    const lib = require(path.join(ROOT, 'core', file));
    for (const name of Object.keys(lib)) if (typeof lib[name] === 'function' && !/^[A-Z]/.test(name) && !lookup(file, name).line) missing.push(file + ' ' + name);
  }
  assert.equal(missing.length, 0, 'not found: ' + missing.slice(0, 10).join(', '));
});

test('api: refusals', async (t) => {
  const refused = (r, first) => {
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    const lines = r.stderr.trim().split('\n');
    assert.equal(lines[0], first);
    assert.match(lines[1], /^usage: node tools\/api\.js <module> \[export\]/);
  };
  await t.test('no module', () => refused(api(), 'api: needs a core module, got nothing; the modules are ' + fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).join(', ')));
  await t.test('a misspelled module names the closest', () => refused(api('feild'), 'api: core/ has no module feild; the closest is field'));
  await t.test('a misspelled export names the closest', () => refused(api('field', 'evenStreamline'), 'api: core/field.js has no export evenStreamline; the closest is evenStreamlines'));
  await t.test('a misspelled method names the closest', () => refused(api('raster3d', 'rendr'), 'api: core/raster3d.js has no export rendr; the closest is render'));
  await t.test('an export of another module names that module', () => refused(api('field', 'room'), 'api: core/field.js has no export room; core/sound.js exports room'));
  await t.test('an unknown export with nothing close says how to list them', () => refused(api('field', 'zzzzzzzzzzzz'), 'api: core/field.js has no export zzzzzzzzzzzz; ' + require('../tools/piece-input.js').hint('api', 'field') + ' lists them'));
  await t.test('too many arguments', () => refused(api('field', 'curl', 'extra'), 'api: takes a module and an export, got 3 arguments'));
});

test('api: --help prints the usage line and exits 0', () => {
  const r = api('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^usage: node tools\/api\.js <module> \[export\]/);
});
