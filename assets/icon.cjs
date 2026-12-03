// The Artifex icon: the Compass Swift, a swift in a steep climb built from
// compass arcs and Bezier curves only, made to be read at 48 pixels as well as
// at 1024. assets/icon.png and assets/icon.svg are this piece at seed 1; from
// the repository root, draw them again with
//   npm run still -- assets/icon.cjs --out assets/icon.png
//   npm run still -- assets/icon.cjs --out assets/icon.svg
//
// What an icon needs, and so what this drawing does:
// - one silhouette as large as the tile allows: the wings span short enough and
//   the tail runs long enough that the swift is about as long as it is wide,
//   centred a quarter of the way from its box's middle to its visual mass and
//   scaled until it comes within MARGIN of an edge, so a host that masks the
//   tile to a rounded square cuts nothing off and a circle trims only the tip
//   of the upper wing and a hairline off the lower tail prong's point;
// - three flat colours and no outline: an alabaster upper wing, body and
//   forked tail over a vermilion underwing, each one fill, every part at least
//   three pixels wide where it leaves the body at 48 px before it tapers to its
//   point, the tail's prongs held wide apart so the fork stays open, and parts
//   of one colour overlap so no seam shows;
// - no eye, no feathers, no text, no scene: they turn to noise below 64 pixels;
// - a full-bleed obsidian ground.
//
// Every edge is a circular arc between two points (a compass with its point
// set by the arc's rise) or a cubic Bezier. Fills only, so the same drawing
// saves as SVG and the raster and vector agree.

'use strict';

const { path } = require('artifex/styles/kit.js');
const { bezier } = require('artifex/core/geom.js');

const S = 1024;
const CLIMB = 38 * Math.PI / 180;   // the body's axis above the horizon
const MARGIN = 40 / 1024;           // clear ground kept at the nearest edge, as a share of the tile
const MASS = 0.25;                  // how far the centre moves from the box's middle towards the visual mass
const STEP = 0.004;                 // sampling step along an edge, in body units

// Obsidian & Vermilion: obsidian ground, alabaster swift, vermilion underwing.
const OBSIDIAN = '#0B0E17', ALABASTER = '#F4EFE6', VERMILION = '#FF5C3E';

/**
 * A compass arc from `a` to `b` whose middle stands `rise` off the chord, on
 * the side of (-dy, dx) for a positive rise (the right of travel from `a` to
 * `b` in this y-down canvas) or the other side, sampled without its end point
 * so arcs chain into one outline. A rise of 0 is the straight chord.
 */
function arc(a, b, rise) {
  if (!rise) return [a];
  const dx = b[0] - a[0], dy = b[1] - a[1], c = Math.hypot(dx, dy);
  const nx = -dy / c, ny = dx / c, h = Math.abs(rise), sgn = Math.sign(rise);
  const r = (c * c / 4 + h * h) / (2 * h);
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const ox = mx - nx * sgn * (r - h), oy = my - ny * sgn * (r - h);
  const a0 = Math.atan2(a[1] - oy, a[0] - ox);
  let half = Math.atan2(my + ny * rise - oy, mx + nx * rise - ox) - a0;
  half = Math.atan2(Math.sin(half), Math.cos(half));
  const n = Math.max(2, Math.ceil(Math.abs(2 * half) * r / STEP));
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = a0 + 2 * half * i / n;
    out.push([ox + r * Math.cos(t), oy + r * Math.sin(t)]);
  }
  return out;
}

/** A closed outline through `corners`, each edge the arc of the matching rise. */
const arcs = (corners, rises) => corners.flatMap((p, i) => arc(p, corners[(i + 1) % corners.length], rises[i]));

// The swift in body units, flying along +x, its near wing towards -y.
// Each wing is a lune: a leading arc and a shallower trailing arc bowed the
// same way, which is the scythe a swift's wing makes.
function swift() {
  const body = bezier([[0.6, 0],
    [[0.6, -0.12], [0.32, -0.14], [0, -0.12]],
    [[-0.3, -0.1], [-0.48, -0.06], [-0.52, 0]],
    [[-0.48, 0.06], [-0.3, 0.1], [0, 0.12]],
    [[0.32, 0.14], [0.6, 0.12], [0.6, 0]]], STEP, true);
  const near = arcs([[0.26, -0.06], [-0.518, -1.284], [-0.14, -0.06]], [0.255, -0.102, 0]);
  const far = arcs([[0.2, 0.05], [-0.3155, 0.8575], [-0.1, 0.05]], [-0.153, 0.068, 0]);
  const tail = arcs([[-0.34, -0.08], [-1.354, -0.416], [-0.808, 0], [-1.354, 0.416], [-0.34, 0.08]],
    [0.02, -0.0195, -0.0195, 0.02, 0]);
  return { far, tail, body, near };
}

/** Build stage: the swift turned to its climb, scaled and centred on the tile. */
function pose(s) {
  const cos = Math.cos(-CLIMB), sin = Math.sin(-CLIMB);
  const parts = Object.entries(swift()).map(([name, ring]) =>
    [name, ring.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos])]);
  const all = parts.flatMap(([, ring]) => ring);
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  // Visual mass: the parts' area centroids weighted by area (overlaps count twice, which is close enough).
  let area = 0, mx = 0, my = 0;
  for (const [, ring] of parts) {
    let a = 0, x = 0, y = 0;
    ring.forEach(([x0, y0], i) => {
      const [x1, y1] = ring[(i + 1) % ring.length], c = x0 * y1 - x1 * y0;
      a += c; x += (x0 + x1) * c; y += (y0 + y1) * c;
    });
    area += Math.abs(a); mx += Math.abs(a) * x / (3 * a); my += Math.abs(a) * y / (3 * a);
  }
  const bx = (Math.min(...xs) + Math.max(...xs)) / 2, by = (Math.min(...ys) + Math.max(...ys)) / 2;
  const cx = bx + MASS * (mx / area - bx), cy = by + MASS * (my / area - by);
  const k = Math.min(...all.flatMap(([x, y]) => [(0.5 - MARGIN) * S / Math.abs(x - cx), (0.5 - MARGIN) * S / Math.abs(y - cy)]));
  for (const [name, ring] of parts) s[name] = ring.map(([x, y]) => [S / 2 + k * (x - cx), S / 2 + k * (y - cy)]);
}

function draw(g, s) {
  const fill = (colour, pts) => { g.fillStyle = colour; path(g, pts); g.fill(); };
  g.fillStyle = OBSIDIAN;
  g.fillRect(0, 0, S, S);
  fill(VERMILION, s.far);
  fill(ALABASTER, s.tail);
  fill(ALABASTER, s.body);
  fill(ALABASTER, s.near);
}

module.exports = {
  name: 'artifex-icon',
  size: { w: S, h: S },
  seed: 1,
  outputs: ['raster', 'vector'],
  state: () => ({ far: null, tail: null, body: null, near: null }),
  build: [['pose the swift', pose]],
  draw,
};
