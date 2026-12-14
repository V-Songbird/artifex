// field-probe -- neutral interactive vector+raster geometric smoke fixture
// exercising mesh, spatial, grow, diagram, and play with declared hit targets.
'use strict';

const { rng } = require('../../core/rand.js');
const { triangulate, delaunay } = require('../../core/mesh.js');
const { poissonDisk, pointIndex, innerCircle } = require('../../core/spatial.js');
const { lsystem, turtle } = require('../../core/grow.js');
const { sankey } = require('../../core/diagram.js');
const { hitTarget, targetCenter, smallTargets, MIN_TARGET_PX } = require('../../core/play.js');

const W = 560;
const H = 340;
const PADS = [
  { name: 'mesh', label: 'Mesh layer', x: 372, y: 266, w: 68, h: 48 },
  { name: 'flow', label: 'Flow layer', x: 454, y: 266, w: 68, h: 48 },
];

module.exports = {
  name: 'field-probe',
  size: { w: W, h: H },
  outputs: ['raster', 'vector'],
  seed: 6,
  params: {
    span: {
      min: 48, max: 96, value: 68,
      meaning: 'site separation distance controlling triangulation density and scale',
    },
    angle: {
      min: 0.25, max: 1.05, value: 0.55,
      meaning: 'turn angle in radians applied to the geometric turtle path',
    },
  },
  state: () => ({
    pts: null, del: null, hull: null, hullTris: null, pole: null, trace: null,
    flow: null, layer: 'mesh', presses: 0, smallCount: 0,
  }),
  build: [
    ['build triangulated hull, turtle trace and flow diagram', (s) => {
      const R = rng(s.seed);
      s.pts = poissonDisk(R, 'field', [28, 28, 336, 312], s.params.span);
      s.del = delaunay(s.pts);
      s.hull = s.del.hull.map((idx) => s.pts[idx]);
      s.hullTris = s.hull.length >= 3 ? triangulate(s.hull) : [];
      s.pole = s.hull.length >= 3 ? innerCircle(s.hull) : { centre: [180, 170], radius: 24 };
      const idx = pointIndex(s.pts);
      const countA = Math.max(1, idx.within([120, 170], s.params.span * 1.6).length);
      const countB = Math.max(1, idx.within([240, 170], s.params.span * 1.6).length);
      const word = lsystem(R, 'F', [{ of: 'F', to: 'F[+F][-F]' }], 2);
      s.trace = turtle(word, {
        start: [s.pole.centre[0], s.pole.centre[1] + 36],
        heading: -Math.PI / 2,
        step: 16 + s.params.span * 0.14,
        angle: s.params.angle,
      });
      s.flow = sankey(
        [{ id: 'in', label: 'IN' }, { id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
        [{ from: 'in', to: 'a', value: countA }, { from: 'in', to: 'b', value: countB }],
        { box: [372, 36, 152, 196], nodeWidth: 14, gap: 12 },
      );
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
        s.layer = hit.name;
        s.presses++;
      }
    },
    describe(s) {
      return `Field probe emphasizing ${s.layer} layer after ${s.presses} target presses (${s.smallCount} undersized targets).`;
    },
  },
  draw(g, s) {
    g.fillStyle = '#181c24';
    g.fillRect(0, 0, W, H);

    g.strokeStyle = s.layer === 'mesh' ? '#88c0d0' : '#4a5a70';
    g.lineWidth = s.layer === 'mesh' ? 1.6 : 1;
    for (const [ia, ib, ic] of s.del.triangles) {
      const a = s.pts[ia], b = s.pts[ib], c = s.pts[ic];
      g.beginPath();
      g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(c[0], c[1]);
      g.closePath();
      g.stroke();
    }

    g.strokeStyle = '#a3be8c';
    g.lineWidth = 1.1;
    for (const [a, b, c] of s.hullTris) {
      g.beginPath();
      g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(c[0], c[1]);
      g.closePath();
      g.stroke();
    }

    g.strokeStyle = '#ebcb8b';
    g.lineWidth = 1.8;
    for (let i = 0; i < s.trace.points.length; i++) {
      const p = s.trace.parent[i];
      if (p < 0) continue;
      g.beginPath();
      g.moveTo(s.trace.points[p][0], s.trace.points[p][1]);
      g.lineTo(s.trace.points[i][0], s.trace.points[i][1]);
      g.stroke();
    }

    g.strokeStyle = '#d08770';
    g.lineWidth = 1.4;
    g.beginPath();
    g.arc(s.pole.centre[0], s.pole.centre[1], Math.max(4, s.pole.radius * 0.25), 0, Math.PI * 2);
    g.stroke();

    for (const rib of s.flow.ribbons) {
      g.fillStyle = s.layer === 'flow' ? '#7aa2c4' : '#3a4b63';
      g.beginPath();
      rib.outline.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p[0], p[1]));
      g.closePath();
      g.fill();
    }
    g.fillStyle = '#dce4ee';
    for (const node of s.flow.nodes) g.fillRect(node.x, node.y, node.w, node.h);

    for (const pad of PADS) {
      const on = s.layer === pad.name;
      g.fillStyle = on ? '#d08770' : '#2d3748';
      g.fillRect(pad.x, pad.y, pad.w, pad.h);
      const center = targetCenter(pad);
      g.fillStyle = on ? '#181c24' : '#dce4ee';
      g.beginPath();
      g.arc(center.x, center.y, 6, 0, Math.PI * 2);
      g.fill();
    }
  },
};
