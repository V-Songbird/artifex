'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hex, readableOn } = require('../core/colour.js');

test('colour.hex refuses non-finite channels and readableOn refuses an empty option list', () => {
  assert.throws(() => hex([NaN, 0, 0]), /colour\.hex: channels must be finite numbers/);
  assert.throws(() => hex([0, Infinity, 0]), /colour\.hex: channels must be finite numbers/);
  assert.throws(() => hex([0, 0, 0, NaN]), /colour\.hex: channels must be finite numbers/);
  assert.equal(hex([1, 0, 0]), '#ff0000');
  assert.throws(() => readableOn('#000000', []), /colour\.readableOn: options must be a non-empty array/);
});
