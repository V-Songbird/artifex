// A parity backend for the tests: draws no piece, only a pattern made from the
// piece's name, size, seed and playhead, so two copies of it agree exactly.

'use strict';

/** The pattern's bytes, shifted `dx` pixels to the right (the left column repeats). */
function pattern(piece, { seed, at, scale }, dx = 0) {
  const width = Math.round(piece.size.w * scale), height = Math.round(piece.size.h * scale);
  const rgba = new Uint8Array(width * height * 4);
  const k = piece.name.length * 17 + seed * 5 + Math.round(at * 40);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const sx = Math.max(0, x - dx);
      rgba[i] = (sx * 7 + k) & 255;
      rgba[i + 1] = (y * 11 + sx * 3) & 255;
      rgba[i + 2] = ((sx >> 3) * 40 + k) & 255;
      rgba[i + 3] = 255;
    }
  }
  return { width, height, rgba };
}

module.exports = { draw: async (piece, opts) => pattern(piece, opts), pattern };
