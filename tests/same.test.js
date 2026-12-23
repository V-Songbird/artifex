'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { same } = require('./same.js');

const refusal = (got, want) => {
  try { same(got, want, 'the two'); } catch (error) { return error.message; }
  return null;
};

test('same passes what deepEqual passes, and names the first difference of the rest', () => {
  const made = () => ({ w: 2, data: Float32Array.of(0.5, NaN, -0), rows: [[1, 'a'], []], none: undefined });
  for (const value of [made(), 'text', '', NaN, null, [], new Uint8Array(3), [made(), made()]]) {
    assert.equal(refusal(value, structuredClone(value)), null);
  }
  for (const [got, want, message] of [
    [Float32Array.of(1, 2, 3), Float32Array.of(1, 5, 4), 'the two: [1] is 2, not 5'],
    [[0], [-0], 'the two: [0] is 0, not -0'],
    [{ a: { b: [1, 2] } }, { a: { b: [1, 3] } }, 'the two: [a][b][1] is 2, not 3'],
    [[1, 2], [1], 'the two: holds 2 values, not 1'],
    [{ a: undefined }, { b: undefined }, 'the two: [a] is not expected'],
    [[1], Uint8Array.of(1), 'the two: is [ 1 ], not Uint8Array(1) [ 1 ]'],
    [Buffer.alloc(9, 7), undefined, 'the two: is <Buffer 07 07 07 07 07 07 07 07 07>, not undefined'],
    ['one\ntwo', 'one\nten', 'the two: differs from character 5: "wo", not "en"'],
    ['page', 'pages', 'the two: differs from character 4: "", not "s"'],
    [1, '1', "the two: is 1, not \"1\""],
  ]) {
    assert.equal(refusal(got, want), message);
    assert.throws(() => assert.deepEqual(got, want), assert.AssertionError, `deepEqual refuses it too: ${message}`);
  }
});

test('same fails on two large unlike values in a short message and little memory', () => {
  const ramp = (from) => Float32Array.from({ length: 500000 }, (_, i) => from + i);
  const [a, b] = [ramp(0), ramp(1)];
  const before = process.memoryUsage();
  assert.equal(refusal(a, b), 'the two: [0] is 0, not 1');
  assert.ok(refusal(Buffer.alloc(5000000, 7), undefined).length < 400);
  const after = process.memoryUsage();
  assert.ok(after.rss - before.rss < 64 * 1024 * 1024, `took ${Math.round((after.rss - before.rss) / 1048576)} MB`);
});
