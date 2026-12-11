'use strict';
// Refusals that name the nearest fix, so an agent need not look it up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadExternal } = require('../tools/piece-input.js');
const { failureText } = require('../tools/contact-sheet.js');
const { validate } = require('../core/piece.js');

const CORE_DIR = path.join(__dirname, '..', 'core').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('refusal hints: core module refusals', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-hint-'));
  const refusal = (spec) => {
    fs.writeFileSync(path.join(dir, 'p.cjs'), `require(${JSON.stringify(spec)});module.exports={name:'p',size:{w:1,h:1},draw(){}};`);
    try { loadExternal('./p.cjs', dir); } catch (error) { return error.message; }
    assert.fail(spec + ' loaded');
  };
  try {
    await t.test('refusal hints: a misspelled core module names the closest one and where the modules are', () => {
      assert.match(refusal('artifex/core/color.js'), new RegExp('core/ has no module color\\.js; the closest is colour\\.js; the modules are the \\.js files of ' + CORE_DIR + '$'));
    });
    await t.test('refusal hints: a core module with no near name says where the modules are', () => {
      assert.match(refusal('artifex/core/zzzzzzzz.js'), new RegExp('core/ has no module zzzzzzzz\\.js; the modules are the \\.js files of ' + CORE_DIR + '$'));
    });
  }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('refusal hints: seeds failure lines', async (t) => {
  await t.test('refusal hints: a missing function names the core module that exports it', () => {
    const sheet = { strip: null, cells: [{ name: 'p', seed: 1, error: 'geom.union is not a function' }] };
    assert.deepEqual(failureText(sheet), ['failed: geom.union is not a function (core/clip.js exports union) -- p seed 1']);
  });
  await t.test('refusal hints: a missing function no core module exports adds nothing', () => {
    const sheet = { strip: null, cells: [{ name: 'p', seed: 1, error: 'x.noSuchName is not a function' }] };
    assert.deepEqual(failureText(sheet), ['failed: x.noSuchName is not a function -- p seed 1']);
  });
});

test('refusal hints: size refusals', async (t) => {
  await t.test('refusal hints: size names its unknown keys before its value checks', () => {
    assert.throws(() => validate({ name: 'p', size: { width: 1, height: 1 }, draw() {} }), /unknown key\(s\) in size: width, height; size takes w and h/);
  });
  await t.test('refusal hints: size with only w and h still checks their values', () => {
    assert.throws(() => validate({ name: 'p', size: { w: 0, h: 1 }, draw() {} }), /size\.w must be a positive finite number/);
  });
});
