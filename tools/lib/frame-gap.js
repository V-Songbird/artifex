'use strict';

// Pixel-by-pixel frame comparison shared between tools/contact-sheet.js and
// tools/replay.js. frameGap is also serialized into browser pages as source,
// so beyond its arguments it reads only FRAME_THRESHOLD and FRAME_GRID.

// frameGap's defaults: a pixel is off when a channel differs by more than
// this, and the frame is split into this many regions each way.
const FRAME_THRESHOLD = 32;
const FRAME_GRID = 8;

/**
 * How far `render` is from `reference`, two RGBA images `{ data, width, height }`
 * of one size, compared pixel by pixel at the same place, so a shape drawn in
 * the wrong place counts where styleGap does not. Each pixel is laid over
 * white, as styleStats lays it. `mean` is the mean difference of the red,
 * green and blue channels over the whole frame, from 0 to 255; `off`, the
 * share of pixels whose largest channel difference is over `threshold`;
 * `grid`, that share in each of `cols` x `rows` regions (FRAME_GRID each way,
 * fewer for a frame narrower than that), `off` as rows from the top; and
 * `worst`, the region with the largest share and its pixel bounds, the first
 * in reading order on a tie, or null when no pixel is off. Shares and `mean`
 * are rounded to 4 decimals. Two sizes are refused: nothing is rescaled.
 */
function frameGap(reference, render, threshold = FRAME_THRESHOLD) {
  const { width: W, height: H } = reference;
  if (render.width !== W || render.height !== H) {
    throw new Error(`seeds: the render is ${render.width} x ${render.height} px and the reference ${W} x ${H} px; the comparison is pixel by pixel at the same place and rescales nothing,`
      + ' so draw the render at the reference\'s size, such as with artifex still <piece> --scale k, or crop the reference to the render\'s');
  }
  const round = (v) => +v.toFixed(4), cols = Math.min(FRAME_GRID, W), rows = Math.min(FRAME_GRID, H);
  const off = new Float64Array(cols * rows), area = new Float64Array(cols * rows);
  const over = (d, i, c) => 255 - d[i + 3] / 255 * (255 - d[i + c]);
  let sum = 0, offs = 0;
  for (let y = 0; y < H; y++) {
    const row = Math.floor(y * rows / H) * cols;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, cell = row + Math.floor(x * cols / W);
      let most = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(over(render.data, i, c) - over(reference.data, i, c));
        sum += d; most = Math.max(most, d);
      }
      area[cell]++;
      if (most > threshold) { offs++; off[cell]++; }
    }
  }
  const shares = Array.from(off, (v, i) => v / area[i]);
  const top = shares.reduce((best, v, i) => (v > shares[best] ? i : best), 0);
  const from = (i, n, size) => Math.ceil(i * size / n);
  const col = top % cols, row = Math.floor(top / cols);
  return {
    width: W, height: H, threshold, mean: round(sum / (3 * W * H)), off: round(offs / (W * H)),
    grid: { cols, rows, off: Array.from({ length: rows }, (_, r) => shares.slice(r * cols, (r + 1) * cols).map(round)) },
    worst: offs ? { col, row, x: from(col, cols, W), y: from(row, rows, H), width: from(col + 1, cols, W) - from(col, cols, W), height: from(row + 1, rows, H) - from(row, rows, H), off: round(shares[top]) } : null,
  };
}

// frameGap's `gap` as lines: the numbers, the grid of shares, the worst region.
function frameText(gap) {
  const pct = (v) => (100 * v).toFixed(1) + '%';
  const { cols, rows } = gap.grid, w = gap.worst;
  return [`${gap.width} x ${gap.height} px: mean channel difference ${gap.mean.toFixed(2)} of 255; ${pct(gap.off)} of pixels off by more than ${gap.threshold}`,
    `share off by region, ${cols} x ${rows}, top row first:`,
    ...gap.grid.off.map((r) => r.map((v) => pct(v).padStart(7)).join('')),
    w ? `most off: column ${w.col + 1} of ${cols}, row ${w.row + 1} of ${rows}, pixels ${w.x} to ${w.x + w.width - 1} across and ${w.y} to ${w.y + w.height - 1} down: ${pct(w.off)} off` : 'no pixel is off'];
}

module.exports = { FRAME_THRESHOLD, FRAME_GRID, frameGap, frameText };
