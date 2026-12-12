// A parity backend for the tests: flat.cjs's pattern, except that it cannot draw
// the gradients corpus piece and says which call stopped it.

'use strict';

const { pattern } = require('./flat.cjs');

module.exports = {
  async draw(piece, opts) {
    if (piece.name === 'gradients') throw Object.assign(new Error('no conic gradients here'), { code: 'unsupported', call: 'createConicGradient' });
    return pattern(piece, opts);
  },
};
