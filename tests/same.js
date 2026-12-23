'use strict';

const assert = require('node:assert/strict');
const { inspect, isDeepStrictEqual } = require('node:util');

const show = (v) => inspect(v, { depth: 0, maxArrayLength: 3, maxStringLength: 80, breakLength: Infinity }).slice(0, 200);
const isList = (v) => Array.isArray(v) || ArrayBuffer.isView(v);

/** Where two unlike values first differ, as text. */
function difference(got, want, at = '') {
  const here = at ? `${at} ` : '';
  if (typeof got === 'string' && typeof want === 'string') {
    let i = 0;
    while (got[i] === want[i]) i++;
    return `${here}differs from character ${i}: ${show(got.slice(i))}, not ${show(want.slice(i))}`;
  }
  if (got && want && typeof got === 'object' && Object.getPrototypeOf(got) === Object.getPrototypeOf(want)) {
    const keys = isList(got) ? null : Object.keys(got);
    const [length, wanted] = keys ? [keys.length, Object.keys(want).length] : [got.length, want.length];
    if (length !== wanted) return `${here}holds ${length} values, not ${wanted}`;
    for (let i = 0; i < length; i++) {
      const key = keys ? keys[i] : i;
      if (keys && !Object.hasOwn(want, key)) return `${at}[${key}] is not expected`;
      if (!isDeepStrictEqual(got[key], want[key])) return difference(got[key], want[key], `${at}[${key}]`);
    }
  }
  return `${here}is ${show(got)}, not ${show(want)}`;
}

/**
 * deepEqual for large values, failing with the first difference only. A failed deepEqual compares
 * the two printed line by line, in memory that grows with the square of their size: two unlike
 * channels of 96,000 samples would take hundreds of gigabytes.
 */
function same(got, want, what = 'the values') {
  if (!isDeepStrictEqual(got, want)) assert.fail(`${what}: ${difference(got, want)}`);
}

module.exports = { same };
