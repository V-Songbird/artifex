// lattice-probe -- neutral interactive geometric smoke fixture exercising
// mesh, spatial, grow, diagram, maps, and play with declared hit targets.
'use strict';

const { rng } = require('../../core/rand.js');
const { delaunay, voronoi } = require('../../core/mesh.js');
const { poissonDisk, pointIndex, innerCircle } = require('../../core/spatial.js');
const { stipple } = require('../../core/grow.js');
const { radar } = require('../../core/diagram.js');
const { noise, levels, toImage } = require('../../core/maps.js');
const { hitTarget, targetCenter, smallTargets, MIN_TARGET_PX } = require('../../core/play.js');

const W = 560;
const H = 340;
const PADS = [
  { name: 'voronoi', label: 'Voronoi cells', x: 368, y: 266, w: 52, h: 48 },
  { name: 'delaunay', label: 'Delaunay mesh', x: 428, y: 266, w: 52, h: 48 },
  { name: 'stipple', label: 'Stipple points', x: 488, y: 266, w: 52, h: 48 },
];

module.exports = {
  name: 'lattice-probe',
  size: { w: W, h: H },
  outputs: ['raster'],
  seed: 2,
  params: {
    spacing: {
      min: 44, max: 96, value: 64,
      meaning: 'minimum separation distance between seeded Poisson lattice sites',
    },
    threshold: {
      min: 0.2, max: 0.85, value: 0.5,
      meaning: 'cutoff level controlling stipple density and radar axis scaling',
    },
  },
  state: () => ({
    pts: null, mesh: null, cells: null, poles: null, dots: null, chart: null,
    swatches: null, active: 'voronoi', presses: 0, nearCount: 0, smallCount: 0,
  }),
  build: [
    ['generate spatial lattice, mesh cells, stipples and map', (s) => {
      const R = rng(s.seed);
      const box = [24, 24, 332, 316];
      s.pts = poissonDisk(R, 'sites', box, s.params.spacing);
      s.mesh = delaunay(s.pts);
      s.cells = voronoi(s.pts, box);
      const index = pointIndex(s.pts);
      s.nearCount = index.within([178, 170], s.params.spacing * 1.4).length;
      s.poles = s.cells.slice(0, 6).map((cell) => innerCircle(cell));
      s.dots = stipple(R, () => s.params.threshold, box, Math.round(18 + 26 * s.params.threshold), { steps: 2 });
      const field = levels(noise(R, 12, 8, { scale: 4, name: 'lat' }), 0.1, 0.9, 1);
      const img = toImage(field, ['#1c2533', '#7ea3c4']);
      s.swatches = Array.from({ length: 12 }, (_, i) => [img.data[i * 4], img.data[i * 4 + 1], img.data[i * 4 + 2]]);
      s.chart = radar([
        Math.min(1, s.pts.length / 40),
        s.params.threshold,
        Math.min(1, s.nearCount / 8),
        Math.min(1, s.dots.length / 64),
        Math.min(1, s.poles.length / 6),
      ], { centre: [452, 132], radius: 74, max: 1 });
      s.smallCount = smallTargets(PADS, MIN_TARGET_PX).length;
    }],
  ],
  play: {
    hz: 24,
    inputs: ['pointer'],
    targets: () => PADS,
    step(s, inputs) {
      for (const e of inputs) {
        if (e.kind !== 'down') continue;
        const hit = e.target || hitTarget(PADS, e.x, e.y);
        if (!hit) continue;
        s.active = hit.name;
        s.presses++;
      }
    },
    describe(s) {
      return `Lattice probe showing ${s.active} mode after ${s.presses} target presses (${s.smallCount} undersized targets).`;
    },
  },
  draw(g, s) {
    g.fillStyle = '#151922';
    g.fillRect(0, 0, W, H);

    s.swatches.forEach(([r, gr, b], i) => {
      g.fillStyle = `rgb(${r}, ${gr}, ${b})`;
      g.fillRect(368 + i * 14, 24, 12, 18);
    });

    g.strokeStyle = s.active === 'voronoi' ? '#88c0d0' : '#43536b';
    g.lineWidth = s.active === 'voronoi' ? 1.8 : 1;
    for (const cell of s.cells) {
      if (cell.length < 3) continue;
      g.beginPath();
      cell.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1]));
      g.closePath();
      g.stroke();
    }

    g.strokeStyle = s.active === 'delaunay' ? '#ebcb8b' : '#39465c';
    g.lineWidth = s.active === 'delaunay' ? 1.6 : 0.8;
    for (const [ia, ib, ic] of s.mesh.triangles) {
      const a = s.pts[ia], b = s.pts[ib], c = s.pts[ic];
      g.beginPath();
      g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(c[0], c[1]);
      g.closePath();
      g.stroke();
    }

    g.strokeStyle = '#a3be8c';
    g.lineWidth = 1.2;
    for (const pole of s.poles) {
      g.beginPath();
      g.arc(pole.centre[0], pole.centre[1], Math.max(2, pole.radius * 0.4), 0, Math.PI * 2);
      g.stroke();
    }

    g.fillStyle = s.active === 'stipple' ? '#f29e74' : '#7b8a9e';
    for (const d of s.dots) {
      g.beginPath();
      g.arc(d[0], d[1], s.active === 'stipple' ? 2.8 : 1.7, 0, Math.PI * 2);
      g.fill();
    }

    g.strokeStyle = '#81a1c1';
    g.lineWidth = 1.5;
    g.beginPath();
    s.chart.shape.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1]));
    g.closePath();
    g.stroke();

    for (const pad of PADS) {
      const on = s.active === pad.name;
      g.fillStyle = on ? '#d08770' : '#2b3445';
      g.fillRect(pad.x, pad.y, pad.w, pad.h);
      const center = targetCenter(pad);
      g.fillStyle = on ? '#151922' : '#d8dee9';
      g.beginPath();
      g.arc(center.x, center.y, 6, 0, Math.PI * 2);
      g.fill();
    }
  },
};
