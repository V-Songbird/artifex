'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { same } = require('./same.js');

const refusal = (got, want) => {
  try { same(got, want, 'the two'); } catch (error) { return error.message; }
  return null;
};
const buffer = (...bytes) => Uint8Array.from(bytes).buffer;

test('same passes what deepEqual passes, and names the first difference of the rest', () => {
  const made = () => ({ w: 2, data: Float32Array.of(0.5, NaN, -0), rows: [[1, 'a'], []], none: undefined });
  for (const value of [made(), 'text', '', NaN, null, [], new Uint8Array(3), [made(), made()], new Map([[1, made()]]), new Set([1]), new Date(7), buffer(1, 2)]) {
    assert.equal(refusal(value, structuredClone(value)), null);
  }
  for (const [got, want, message] of [
    [Float32Array.of(1, 2, 3), Float32Array.of(1, 5, 4), '[1] is 2, not 5'],
    [[0], [-0], '[0] is 0, not -0'],
    [{ a: { b: [1, 2] } }, { a: { b: [1, 3] } }, '[a][b][1] is 2, not 3'],
    [[1, 2], [1], 'holds 2 values, not 1'],
    [{ a: undefined }, { b: undefined }, '[a] is not expected'],
    [[1], Uint8Array.of(1), 'is [ 1 ], not Uint8Array(1) [ 1 ]'],
    [Buffer.alloc(9, 7), undefined, 'is <Buffer 07 07 07 07 07 07 07 07 07>, not undefined'],
    ['one\ntwo', 'one\nten', "differs from character 5: 'wo', not 'en'"],
    ['page', 'pages', "differs from character 4: '', not 's'"],
    [1, '1', "is 1, not '1'"],
  ]) {
    assert.equal(refusal(got, want), 'the two: ' + message);
    assert.throws(() => assert.deepEqual(got, want), assert.AssertionError, `deepEqual refuses it too: ${message}`);
  }
  // What these hold is not among their keys, so a walk over keys alone would find nothing.
  for (const [got, want] of [
    [new Map([[1, 2]]), new Map([[1, 3]])], [new Set([1]), new Set([2])], [new Date(0), new Date(1)], [/a/, /b/],
    [buffer(1), buffer(2)], [new DataView(buffer(1)), new DataView(buffer(2))], [new Error('a'), new Error('b')], [Object(1), Object(2)],
    [[, 1], [undefined, 1]], [Object.assign([1], { note: 'a' }), Object.assign([1], { note: 'b' })],
    [{ [Symbol.iterator]: 1 }, { [Symbol.iterator]: 2 }],
  ]) {
    assert.match(refusal({ held: [got] }, { held: [want] }), /^the two: \[held\]\[0\] is .+, not /s);
    assert.throws(() => assert.deepEqual(got, want), assert.AssertionError);
  }
});

test('same fails on two large unlike values in a short message and little memory', () => {
  const ramp = (from) => Float32Array.from({ length: 500000 }, (_, i) => from + i);
  const [a, b] = [ramp(0), ramp(1)];
  const before = process.memoryUsage();
  assert.equal(refusal(a, b), 'the two: [0] is 0, not 1');
  for (const large of [Buffer.alloc(5000000, 7), 'line\n'.repeat(1000000), ['x'.repeat(5000000)], Array(500000).fill(0)]) {
    assert.ok(refusal(large, undefined).length < 500);
  }
  const after = process.memoryUsage();
  assert.ok(after.rss - before.rss < 64 * 1024 * 1024, `took ${Math.round((after.rss - before.rss) / 1048576)} MB`);
});
