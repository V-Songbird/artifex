'use strict';

const assert = require('node:assert/strict');
const { inspect } = require('node:util');

const show = (v) => (typeof v === 'string' ? JSON.stringify(v.slice(0, 80)) : inspect(v, { depth: 0, maxArrayLength: 3, breakLength: Infinity }));
const isList = (v) => Array.isArray(v) || ArrayBuffer.isView(v);

/** Where two values first differ, as text, or null when none does: as assert/strict compares them, by Object.is. */
function difference(got, want, at = '') {
  if (Object.is(got, want)) return null;
  const here = at ? `${at} ` : '';
  if (typeof got === 'string' && typeof want === 'string') {
    let i = 0;
    while (got[i] === want[i]) i++;
    return `${here}differs from character ${i}: ${show(got.slice(i))}, not ${show(want.slice(i))}`;
  }
  if (!got || !want || typeof got !== 'object' || typeof want !== 'object' || Object.getPrototypeOf(got) !== Object.getPrototypeOf(want)) {
    return `${here}is ${show(got)}, not ${show(want)}`;
  }
  const keys = isList(got) ? null : Object.keys(got);
  const [length, wanted] = keys ? [keys.length, Object.keys(want).length] : [got.length, want.length];
  if (length !== wanted) return `${here}holds ${length} values, not ${wanted}`;
  for (let i = 0; i < length; i++) {
    const key = keys ? keys[i] : i;
    if (keys && !Object.hasOwn(want, key)) return `${at}[${key}] is not expected`;
    if (Object.is(got[key], want[key])) continue;
    const found = difference(got[key], want[key], `${at}[${key}]`);
    if (found) return found;
  }
  return null;
}

/**
 * deepEqual for large values, failing with the first difference only. A failed deepEqual compares
 * the two printed line by line, in memory that grows with the square of their size: two unlike
 * channels of 96,000 samples would take hundreds of gigabytes.
 */
function same(got, want, what = 'the values') {
  const found = difference(got, want);
  if (found) assert.fail(`${what}: ${found}`);
}

module.exports = { same };
