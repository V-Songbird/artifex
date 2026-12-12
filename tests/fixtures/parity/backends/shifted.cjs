// A parity backend for the tests: flat.cjs's pattern one pixel to the right.

'use strict';

const { pattern } = require('./flat.cjs');

module.exports = { draw: async (piece, opts) => pattern(piece, opts, 1) };
