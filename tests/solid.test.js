// Solids drawn as lines from any angle (core/solid.js): the camera, the
// solids, and the edges that show, with what a nearer face hides left out.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  box, prism, cylinder, loft, place, camera, outlines, ellipsoid, hullOutline, bvh,
  sdfSphere, sdfBox, sdfCapsule, sdfTorus, sdfPlace, sdfSmooth, marchSdf, sdfOutlines,
} = require('../core/solid.js');
const { pose, project } = require('../core/armature.js');
const { rng } = require('../core/rand.js');
const { lengthOf } = require('../core/geom.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);
const frame = [0, 0, 800, 600];
const cam = (eye, target = [0, 0, 0], lens = 50) => camera({ eye, target, lens, frame });
const pieces = (paths, kind, hidden = false) => paths.filter((p) => p.kind === kind && p.hidden === hidden).reduce((n, p) => n + p.points.length - 1, 0);

test('camera puts its target on the middle of the frame, with x to the right, z up and depth ahead', () => {
  const c = cam([0, -10, 0]);
  const [x, y, depth] = c.project([0, 0, 0]);
  near(x, 400); near(y, 300); near(depth, 10);
  assert.ok(c.project([1, 0, 0])[0] > 400, 'a point to the right lands to the right');
  assert.ok(c.project([0, 0, 1])[1] < 300, 'a point above lands higher in the picture');
  near(c.project([1, 0, 0])[0] - 400, 50 / 36 * 800 / 10);
  near(cam([0, -10, 0], [0, 0, 0], 100).project([1, 0, 0])[0] - 400, 2 * (c.project([1, 0, 0])[0] - 400));
  assert.ok(c.project([0, -20, 0])[2] < 0, 'behind the eye the depth is under 0');
  assert.throws(() => camera({ eye: [0, 0, 0], target: [0, 0, 0], frame }), /camera: eye and target must be two different points/);
  assert.throws(() => camera({ eye: [0, 0, 5], target: [0, 0, 0], frame }), /camera: the camera cannot look straight up or down/);
  assert.throws(() => camera({ eye: [0, -1, 0], target: [0, 0, 0], frame: [0, 0, 0, 1] }), /camera: frame must be \[x, y, w, h\] with a positive size/);
  assert.throws(() => camera({ eye: [0, -1], target: [0, 0, 0], frame }), /camera: eye must be a finite \[x, y, z\] point/);
});

test('a box seen from a corner shows six outline edges and three creases, and its far edges only when asked', () => {
  const cube = box([2, 2, 2], [-1, -1, -1]), c = cam([6, -7, 5]);
  const shown = outlines([cube], c, { step: 1e6 });
  assert.equal(pieces(shown, 'silhouette'), 6);
  assert.equal(pieces(shown, 'crease'), 3);
  assert.equal(shown.filter((p) => p.hidden).length, 0);
  const all = outlines([cube], c, { step: 1e6, hidden: true });
  assert.equal(pieces(all, 'crease', true), 3, 'the three edges behind the box');
  assert.equal(pieces(all, 'silhouette', true), 0);
  const outline = shown.filter((p) => p.kind === 'silhouette');
  assert.equal(outline.length, 1, 'the outline is one closed path');
  assert.deepEqual(outline[0].points[0], outline[0].points[outline[0].points.length - 1]);
  for (const p of shown) assert.ok(p.depth > 8 && p.depth < 13, `a path's depth is its distance from the eye, got ${p.depth}`);
  assert.deepEqual(outlines([cube], c, { step: 1e6 }), shown, 'the same solids and camera give the same paths');
});

test('a nearer solid hides what lies behind it and cuts what it half covers', () => {
  const wall = box([4, 0.2, 4], [-2, -1, -2]), c = cam([0, -12, 0]);
  const behind = box([1, 1, 1], [-0.5, 2, -0.5]);
  const both = outlines([wall, behind], c, { step: 2 });
  const [wx0, wy0] = c.project([-2, -1, 2]), [wx1, wy1] = c.project([2, -1, -2]);
  const inside = ([x, y]) => x > wx0 + 0.5 && x < wx1 - 0.5 && y > wy0 + 0.5 && y < wy1 - 0.5;
  const alone = outlines([wall], c, { step: 2 });
  assert.equal(both.length, alone.length, 'a box wholly behind the wall adds no path');
  const half = outlines([wall, box([3, 1, 1], [0.5, 2, -0.5])], c, { step: 1 });
  const extra = half.filter((p) => p.points.some(([x]) => x > wx1 + 1));
  assert.ok(extra.length > 0, 'the part beside the wall shows');
  for (const p of extra) for (const q of p.points) assert.ok(!inside(q), `a point of the far box lies behind the wall at ${q}`);
  const dashed = outlines([wall, box([3, 1, 1], [0.5, 2, -0.5])], c, { step: 1, hidden: true }).filter((p) => p.hidden);
  assert.ok(dashed.some((p) => p.points.every(inside)), 'asked for, the part behind the wall comes back marked hidden');
});

test('a cylinder shows its two sides and its rims, not its facets', () => {
  const c = cam([0, -20, 10]), paths = outlines([cylinder(2, 6, { sides: 48 })], c, { step: 1 });
  assert.equal(paths.filter((p) => p.kind === 'crease').length <= 2, true, 'creases only along the rims');
  const sides = paths.filter((p) => p.kind === 'silhouette');
  const tall = sides.flatMap((p) => p.points).reduce((m, q) => [Math.min(m[0], q[1]), Math.max(m[1], q[1])], [Infinity, -Infinity]);
  assert.ok(tall[1] - tall[0] > 150, 'the outline runs the cylinder\'s height');
  const total = paths.reduce((n, p) => n + lengthOf(p.points), 0);
  const few = outlines([cylinder(2, 6, { sides: 12 })], c, { step: 1 }).reduce((n, p) => n + lengthOf(p.points), 0);
  assert.ok(Math.abs(total - few) / total < 0.05, `more facets add no lines: ${total} against ${few}`);
  assert.throws(() => cylinder(0, 1), /cylinder: r, h and top must be over 0/);
  assert.throws(() => cylinder(1, 1, { sides: 2 }), /cylinder: sides must be a whole number from 3 to 720, got 2/);
});

test('a prism of any outline hides through its body and not through its notch', () => {
  const ell = prism([[-3, 0], [3, 0], [3, 1], [-1, 1], [-1, 4], [-3, 4]], 3), c = cam([0.5, -30, 12], [0.5, 2, 1.5], 80);
  const post = (x, y) => box([0.4, 0.4, 2.6], [x, y, 0]);
  const count = (solids) => outlines(solids, c, { step: 1 }).reduce((n, p) => n + lengthOf(p.points), 0);
  const base = count([ell]);
  assert.ok(count([ell, post(-2.2, 5)]) - base < count([ell, post(1.5, 5)]) - base, 'a post behind the tall arm shows less than one behind the notch');
  assert.throws(() => prism([[0, 0], [1, 0]], 1), /prism: takes a ring of at least 3 finite \[x, y\] points/);
  assert.throws(() => prism([[0, 0], [1, 0], [0, 1]], 2, 1), /prism: the high z must lie above the low one, got 2 and 1/);
  assert.throws(() => box([1, 0, 1]), /box: every side must be over 0/);
});

test('loft joins sections, place turns and moves, and outlines refuses what is not a solid', () => {
  const ring = (r, z) => [[r, r, z], [-r, r, z], [-r, -r, z], [r, -r, z]];
  const spire = loft([ring(2, 0), ring(1, 3), ring(0.2, 5)]);
  assert.equal(spire.points.length, 12);
  assert.equal(spire.faces.length, 10);
  assert.ok(outlines([spire], cam([9, -12, 6], [0, 0, 2.5])).length > 0);
  const turned = place(box([1, 1, 1]), { turn: Math.PI / 2, move: [0, 0, 2] });
  near(turned.points[1][0], 0); near(turned.points[1][1], 1); near(turned.points[1][2], 2);
  assert.throws(() => loft([ring(1, 0)]), /loft: takes two or more rings/);
  assert.throws(() => loft([ring(1, 0), ring(1, 1).slice(1)]), /loft: every ring must have the same number of points, 3 or more/);
  assert.throws(() => outlines([{}], cam([0, -5, 1])), /outlines: each solid must come from box, prism, cylinder, loft or place/);
  assert.throws(() => outlines([box([1, 1, 1])], {}), /outlines: takes a camera made by camera\(\)/);
  assert.throws(() => outlines([box([1, 1, 1])], cam([0, -5, 1]), { step: 0 }), /outlines: step must be a spacing over 0, got 0/);
});

// Smooth parts: the outline of ellipsoids and of the convex hull of several.
const shoelace = (r) => r.reduce((s, a, i) => { const b = r[(i + 1) % r.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
const support = (pts, t) => pts.reduce((m, [x, y]) => Math.max(m, x * Math.cos(t) + y * Math.sin(t)), -Infinity);
// Points on each ellipsoid's surface, projected: a convex body's outline reaches exactly as far as its surface does.
const cloud = (parts, c) => parts.flatMap((e) => {
  const out = [];
  for (let i = 0; i <= 120; i++) for (let j = 0; j < 240; j++) {
    const th = i / 120 * Math.PI, ph = j / 240 * 2 * Math.PI, s = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
    out.push(c.project([0, 1, 2].map((k) => e.at[k] + e.axes[0][k] * s[0] + e.axes[1][k] * s[1] + e.axes[2][k] * s[2])));
  }
  return out;
});
const sameReach = (ring, pts, tol) => {
  for (let k = 0; k < 90; k++) {
    const t = k / 90 * 2 * Math.PI, a = support(ring, t), b = support(pts, t);
    assert.ok(Math.abs(a - b) <= tol, `along ${t.toFixed(2)} the outline reaches ${a.toFixed(3)}, the surface ${b.toFixed(3)}`);
  }
};

test('camera matrix projects as project does', () => {
  const c = cam([7, -9, 4], [1, 2, 0.5], 35);
  for (const p of [[0, 0, 0], [3, -1, 2], [-4, 5, 1]]) {
    const h = c.matrix.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]), q = c.project(p);
    near(h[0] / h[2], q[0], 1e-9); near(h[1] / h[2], q[1], 1e-9); near(h[2], q[2], 1e-9);
  }
});

test('a sphere on the axis outlines as a circle of the tangent cone, wider than its middle section', () => {
  const c = cam([0, -10, 0]), focal = 50 / 36 * 800, ring = hullOutline([ellipsoid([0, 0, 0], [3, 3, 3])], c, { step: 1 });
  const radius = focal * 3 / Math.sqrt(91);
  for (const [x, y] of ring) near(Math.hypot(x - 400, y - 300), radius, 1e-6);
  assert.ok(radius - focal * 3 / 10 > 10, 'the tangent cone, not the middle section seen flat');
  assert.ok(shoelace(ring) > 0, 'wound as union winds its outer rings');
  for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1 + 1e-9); }
});

test('an ellipsoid seen along an axis gives the ellipse of the other two, turned or not', () => {
  const c = cam([0, -10, 0]), focal = 50 / 36 * 800, wide = focal * 1 / Math.sqrt(96), tall = focal * 3 / Math.sqrt(96);
  for (const e of [ellipsoid([0, 0, 0], [1, 2, 3]), ellipsoid([0, 0, 0], [[0, 0, 3], [0, -2, 0], [1, 0, 0]])]) {
    const ring = hullOutline([e], c, { step: 0.5 });
    for (const [x, y] of ring) near(((x - 400) / wide) ** 2 + ((y - 300) / tall) ** 2, 1, 1e-9);
    near(Math.max(...ring.map((p) => p[1])) - 300, tall, 0.01);
    assert.ok(shoelace(ring) > 0);
  }
});

test('a skewed ellipsoid off the axis reaches exactly as far as its surface, from an oblique camera', () => {
  const c = cam([9, -11, 6], [0.5, 0.5, 0.5], 40), e = ellipsoid([1.5, -0.5, 1], [[1.2, 0.4, 0.1], [-0.3, 0.9, 0.5], [0.2, -0.4, 1.6]]);
  sameReach(hullOutline([e], c, { step: 0.5 }), cloud([e], c), 0.3);
});

test('the hull of two spheres holds both outlines and reaches as far as the two surfaces, no further', () => {
  const c = cam([6, -12, 5], [1, 0, 1], 50), a = ellipsoid([0, 0, 0], [1, 1, 1]), b = ellipsoid([3, 1, 2], [0.5, 0.5, 0.5]);
  const ring = hullOutline([a, b], c, { step: 0.5 });
  assert.ok(shoelace(ring) > 0);
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length], r = ring[(i + 2) % ring.length];
    assert.ok((q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]) >= -1e-9, 'convex');
  }
  const own = [...hullOutline([a], c, { step: 0.5 }), ...hullOutline([b], c, { step: 0.5 })];
  for (let k = 0; k < 90; k++) { const t = k / 90 * 2 * Math.PI; assert.ok(support(ring, t) >= support(own, t) - 1e-9); }
  sameReach(ring, cloud([a, b], c), 0.3);
  assert.ok(support(ring, 0) > support(hullOutline([a], c), 0) + 10, 'the smaller sphere widens it');
});

test('hullOutline gives null for a part at or behind the eye, and refuses what is not an ellipsoid', () => {
  const c = cam([0, -10, 0]);
  assert.equal(hullOutline([ellipsoid([0, -10, 0], [1, 1, 1])], c), null, 'the eye inside');
  assert.equal(hullOutline([ellipsoid([0, 0, 0], [1, 1, 1]), ellipsoid([0, -9.5, 0], [1, 1, 1])], c), null, 'one part across the eye plane');
  assert.equal(hullOutline([ellipsoid([0, -20, 0], [1, 1, 1])], c), null, 'behind');
  assert.throws(() => ellipsoid([0, 0, 0], [1, 0, 1]), /ellipsoid: axes must be three lengths over 0/);
  assert.throws(() => ellipsoid([0, 0, 0], [[1, 0, 0], [0, 1, 0], [1, 1, 0]]), /ellipsoid: the three axes must not lie in one plane/);
  assert.throws(() => ellipsoid([0, 0], [1, 1, 1]), /ellipsoid: at must be a finite \[x, y, z\] point/);
  assert.throws(() => hullOutline([], c), /hullOutline: takes a list of one or more ellipsoids/);
  assert.throws(() => hullOutline([{ at: [0, 0, 0], axes: [1, 1] }], c), /ellipsoid: axes must be three lengths/);
  assert.throws(() => hullOutline([ellipsoid([0, 0, 0], [1, 1, 1])], { project: c.project }), /hullOutline: takes a camera made by camera\(\)/);
  assert.throws(() => hullOutline([ellipsoid([0, 0, 0], [1, 1, 1])], c, { step: -1 }), /hullOutline: step must be a spacing over 0, got -1/);
});

// A ray against each face's own plane, then even-odd inside its ring: no triangles, no tree.
function bruteHits(solids, o, d, near = 1e-6) {
  const hits = [];
  solids.forEach((solid, s) => solid.faces.forEach((face, f) => {
    const pts = face.ring.map((i) => solid.points[i]);
    const n = [0, 0, 0];
    pts.forEach((a, i) => { const b = pts[(i + 1) % pts.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); });
    const nd = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
    if (Math.abs(nd) < 1e-12) return;
    const t = (n[0] * (pts[0][0] - o[0]) + n[1] * (pts[0][1] - o[1]) + n[2] * (pts[0][2] - o[2])) / nd;
    if (!(t >= near)) return;
    const p = [0, 1, 2].map((k) => o[k] + d[k] * t), drop = [0, 1, 2].reduce((m, k) => (Math.abs(n[k]) > Math.abs(n[m]) ? k : m), 0);
    const [i, j] = [0, 1, 2].filter((k) => k !== drop);
    let inside = false;
    for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
      const pa = pts[a], pb = pts[b];
      if ((pa[j] > p[j]) !== (pb[j] > p[j]) && p[i] < pa[i] + (pb[i] - pa[i]) * (p[j] - pa[j]) / (pb[j] - pa[j])) inside = !inside;
    }
    if (inside) hits.push({ t, solid: s, face: f });
  }));
  return hits.sort((a, b) => a.t - b.t);
}

const uShape = () => prism([[0, -4], [3, -4], [3, -1], [2, -1], [2, -3], [1, -3], [1, -1], [0, -1]], 0, 2);
const scene = () => [
  box([2, 2, 2], [-3, -3, 0]),
  place(box([1, 2, 1]), { turn: 0.7, move: [2, 1, 0.5] }),
  cylinder(1, 2, { at: [0, 3, 0] }),
  cylinder(1, 2, { at: [-3, 2, 0], top: 0.4, sides: 9 }),
  uShape(),
];

test('bvh finds the same first face as a ray tested against every face, axis-parallel rays, rays from inside and misses included', () => {
  const solids = scene(), tree = bvh(solids), R = rng(11);
  let bad = 0, first = -1, hits = 0, misses = 0, compared = 0;
  for (let i = 0; i < 400; i++) {
    const o = [R('ray', 'x', i) * 12 - 6, R('ray', 'y', i) * 12 - 6, R('ray', 'z', i) * 5 - 1];
    let d;
    if (i % 4 === 0) { d = [0, 0, 0]; d[i % 3] = R('ray', 's', i) < 0.5 ? -1 : 1; } else if (i % 4 !== 3) {
      const aim = [R('aim', 'x', i) * 7 - 3.5, R('aim', 'y', i) * 8 - 4, R('aim', 'z', i) * 2], len = Math.hypot(...aim.map((v, k) => v - o[k]));
      d = aim.map((v, k) => (v - o[k]) / len);
    } else {
      d = [R('ray', 'dx', i) * 2 - 1, R('ray', 'dy', i) * 2 - 1, R('ray', 'dz', i) * 2 - 1];
      const len = Math.hypot(...d); d = d.map((v) => v / len);
    }
    const want = bruteHits(solids, o, d), got = tree.intersect(o, d);
    let ok = (got === null) === (want.length === 0);
    if (ok && got) {
      ok = Math.abs(got.t - want[0].t) < 1e-9;
      const tied = want.some((h) => (h.solid !== want[0].solid || h.face !== want[0].face) && h.t - want[0].t < 1e-7);
      if (ok && !tied) { ok = got.solid === want[0].solid && got.face === want[0].face; compared++; }
    }
    if (ok && tree.occluded(o, d) !== (want.length > 0)) ok = false;
    if (got) hits++; else misses++;
    if (!ok) { bad++; if (first < 0) first = i; }
  }
  assert.equal(bad, 0, `${bad} of 400 rays disagree, the first at ray ${first}`);
  assert.ok(hits > 100 && misses > 50 && compared > 100, `${hits} hits, ${misses} misses, ${compared} faces compared`);
});

test('bvh cuts a concave end face along its own outline, so a ray down the notch of a U misses it', () => {
  const tree = bvh([uShape()]);
  assert.equal(tree.intersect([1.6, -2.2, 5], [0, 0, -1]), null);
  const hit = tree.intersect([0.5, -2, 5], [0, 0, -2]);
  near(hit.t, 3, 1e-12);
  assert.deepEqual(hit.normal, [0, 0, 1]);
  assert.deepEqual(hit.point, [0.5, -2, 2]);
  assert.equal(tree.intersect([0.5, -2, 1], [0, 0, 1]).normal[2], 1, 'from inside, the ray meets the face it leaves by, its normal still outward');
  assert.equal(tree.intersect([0.5, -2, 5], [0, 0, -1], 1e-6, 2.5), null, 'nothing nearer than far');
  assert.deepEqual(tree.bounds, { min: [0, -4, 0], max: [3, -1, 2] });
});

test('bvh ambient occlusion is open over a floor, half open at the foot of a wall, closed inside a box', () => {
  const R = rng(7), floor = box([20, 20, 1], [-10, -10, -1]);
  assert.equal(bvh([floor]).ao([0, 0, 0], [0, 0, 1], R, 0, { samples: 64, radius: 5 }), 1);
  const walled = bvh([floor, box([1, 2000, 2000], [-1, -1000, 0])]);
  let sum = 0;
  for (let id = 0; id < 50; id++) sum += walled.ao([1e-3, 0, 0], [0, 0, 1], R, id, { samples: 64, radius: 1e5 });
  near(sum / 50, 0.5, 0.03);
  assert.equal(bvh([box([2, 2, 2], [-1, -1, -1])]).ao([0, 0, 0], [0, 0, 1], R, 3, { samples: 64, radius: 10 }), 0);
});

test('bvh soft shadows are dark under a roof, lit in the open, partial at the roof edge, and the same for the same R and id', () => {
  const R = rng(3), floor = box([20, 20, 1], [-10, -10, -1]), roofed = bvh([floor, box([4, 4, 0.2], [-2, -2, 2])]);
  assert.equal(roofed.softShadow([0, 0, 0], [0, 0, 1], [0, 0, 1], R, 1), 0);
  assert.equal(bvh([floor]).softShadow([0, 0, 0], [0, 0, 1], [0, 0, 1], R, 1), 1);
  const edge = roofed.softShadow([2, 0, 0], [0, 0, 1], [0, 0, 1], R, 2, { samples: 64, spread: 0.5 });
  assert.ok(edge > 0.1 && edge < 0.9, `the roof edge gives ${edge}`);
  assert.equal(roofed.softShadow([2, 0, 0], [0, 0, 1], [0, 0, 1], R, 2, { samples: 64, spread: 0.5 }), edge);
  assert.equal(bvh([]).intersect([0, 0, 0], [1, 0, 0]), null);
});

test('bvh refuses what it cannot use', () => {
  const tree = bvh([box([1, 1, 1])]), R = rng(1);
  assert.throws(() => bvh('box'), /bvh: takes a list of solids/);
  assert.throws(() => bvh([{}]), /bvh: each solid must come from box, prism, cylinder, loft or place/);
  assert.throws(() => tree.intersect([0, 0, 0], [0, 0, 0]), /intersect: dir must not be \[0, 0, 0\]/);
  assert.throws(() => tree.occluded([0, 0], [1, 0, 0]), /occluded: origin must be a finite \[x, y, z\] point/);
  assert.throws(() => tree.ao([0, 0, 0], [0, 0, 0], R), /ao: normal must not be \[0, 0, 0\]/);
  assert.throws(() => tree.softShadow([0, 0, 0], [0, 0, 1], [0, 0, 0], R), /softShadow: toLight must not be \[0, 0, 0\]/);
  assert.throws(() => tree.ao([0, 0, 0], [0, 0, 1], 7),/ao: R must be the piece's random source/);
  assert.throws(() => tree.ao([0, 0, 0], [0, 0, 1], R, -1), /ao: id must be a whole number from 0 to 2\^25 - 1, got -1/);
  assert.throws(() => tree.softShadow([0, 0, 0], [0, 0, 1], [0, 0, 1], R, 0, { samples: 65 }), /softShadow: samples must be a whole number from 1 to 64, got 65/);
});

// --- Signed distance solids, interval pruning, and smooth-SDF 2D contours ---

test('SDF primitives, transforms and smooth booleans keep sound interval bounds and bit-exact subtree pruning', () => {
  const R = rng(41);
  const parts = [
    sdfSphere(1.1, [-2.2, 0.3, 0.5]),
    sdfBox([1.4, 1.2, 1.6], [1.2, -0.6, -0.4], { round: 0.2 }),
    sdfCapsule([-0.6, -1.5, -0.5], [0.8, 1.4, 1.1], 0.45, 0.2),
    sdfTorus(1.1, 0.3, [0, 0, 1.8]),
    sdfPlace(sdfBox([1, 1, 1], [-0.5, -0.5, -0.5]), { turn: 0.7, move: [2.4, 1.5, 0.3], scale: 0.8 }),
  ];
  const fields = [
    ...parts,
    sdfSmooth(parts, 0),
    sdfSmooth(parts, 0.25),
    sdfSmooth([sdfSphere(1.5, [0, 0, 0]), sdfBox([2, 2, 2], [-1, -1, -1])], { k: 0.15, op: 'intersect' }),
    sdfSmooth([sdfBox([2.4, 2.4, 2.4], [-1.2, -1.2, -1.2], { round: 0.1 }), sdfSphere(1.1, [0.4, 0, 0.2])], { k: 0.2, op: 'subtract' }),
  ];
  let badBound = 0, badPrune = 0;
  for (let b = 0; b < 60; b++) {
    const cx = R('box', 'x', b) * 8 - 4, cy = R('box', 'y', b) * 8 - 4, cz = R('box', 'z', b) * 6 - 2;
    const hw = 0.2 + R('box', 'w', b) * 0.9, hd = 0.2 + R('box', 'd', b) * 0.9, hh = 0.2 + R('box', 'h', b) * 0.9;
    const x0 = cx - hw, x1 = cx + hw, y0 = cy - hd, y1 = cy + hd, z0 = cz - hh, z1 = cz + hh;
    for (const f of fields) {
      const [lo, hi] = f.interval(x0, x1, y0, y1, z0, z1);
      const pruned = f.prune(x0, x1, y0, y1, z0, z1);
      for (let k = 0; k < 8; k++) {
        const idx = b * 8 + k;
        const px = x0 + R('pt', 'x', idx) * (x1 - x0);
        const py = y0 + R('pt', 'y', idx) * (y1 - y0);
        const pz = z0 + R('pt', 'z', idx) * (z1 - z0);
        const d = f(px, py, pz);
        if (!(d >= lo - 1e-9 && d <= hi + 1e-9)) badBound++;
        if (Math.abs(pruned(px, py, pz) - d) > 1e-12) badPrune++;
      }
    }
  }
  assert.equal(badBound, 0, `${badBound} interval bound violations`);
  assert.equal(badPrune, 0, `${badPrune} pruned evaluation mismatches`);
  // On a box tight around the first sphere, distant smooth-union parts must prune away.
  const union = sdfSmooth(parts, 0.25);
  const local = union.prune(-2.6, -1.8, -0.1, 0.7, 0.1, 0.9);
  assert.ok(local.size < union.size, `expected pruned size < ${union.size}, got ${local.size}`);
});

test('capsule intervals stay sound inside and across plain and tapered capsules, and their booleans prune exactly', () => {
  const R = rng(17);
  const plain = sdfCapsule([0, 0, 0], [2, 0, 0], 0.5);
  const taper = sdfCapsule([0, 0, 0], [1, 0.5, 1], 0.6, 0.1);
  const probe = sdfSphere(0.3, [1, 0, 0.1]);
  const fields = [
    plain, taper,
    sdfSmooth([probe, plain], 0), sdfSmooth([probe, taper], 0),
    sdfSmooth([sdfBox([4, 2, 1.3], [-1, -1, -1]), plain], { op: 'subtract' }),
    sdfSmooth([plain, probe], { op: 'subtract' }),
    sdfSmooth([taper, probe], { op: 'subtract', k: 0.2 }),
  ];
  // Box centres on each capsule's axis (inside) and at its surface (straddling), half sizes 0.01 to 0.3.
  const centres = [];
  for (let b = 0; b < 80; b++) {
    const t = R('c', 't', b), up = R('c', 'up', b) < 0.5 ? 0 : 1;
    centres.push([2 * t, up * 0.5, 0], [t, 0.5 * t, t + up * (0.6 - 0.5 * t) * 0.7]);
  }
  let badBound = 0, badPrune = 0, inside = 0;
  centres.forEach(([cx, cy, cz], b) => {
    const s = 0.01 + 0.29 * R('c', 's', b);
    const box = [cx - s, cx + s, cy - s, cy + s, cz - s, cz + s];
    for (const f of fields) {
      const [lo, hi] = f.interval(...box);
      const pruned = f.prune(...box);
      for (let k = 0; k < 8; k++) {
        const p = [cx + s * (2 * R('p', 'x', b * 8 + k) - 1), cy + s * (2 * R('p', 'y', b * 8 + k) - 1), cz + s * (2 * R('p', 'z', b * 8 + k) - 1)];
        const d = f(...p);
        if (d < 0) inside++;
        if (!(lo <= d && d <= hi)) badBound++;
        if (pruned(...p) !== d) badPrune++;
      }
    }
  });
  assert.ok(inside > 1000, `samples reach inside the capsules (${inside})`);
  assert.equal(badBound, 0, `${badBound} capsule interval bound violations`);
  assert.equal(badPrune, 0, `${badPrune} pruned capsule boolean mismatches`);
  // The case that read lo = 0 > hi before: a box deep inside the capsule.
  const [lo, hi] = plain.interval(0.95, 1.05, -0.05, 0.05, -0.05, 0.05);
  assert.ok(lo <= -0.5 && -0.5 <= hi, `interval [${lo}, ${hi}] holds the true -0.5`);
});

test('smooth union, intersect and subtract prune to within float rounding of the full field', () => {
  const R = rng(23);
  let cases = 0, pruned = 0, worst = 0;
  for (let t = 0; t < 600; t++) {
    const parts = [];
    const n = 2 + Math.floor(R('u', 'n', t) * 4);
    for (let i = 0; i < n; i++) {
      const at = [R('u', 'x', t * 8 + i) * 4 - 2, R('u', 'y', t * 8 + i) * 4 - 2, R('u', 'z', t * 8 + i) * 4 - 2];
      parts.push(sdfSphere(0.2 + 0.8 * R('u', 'r', t * 8 + i), at));
    }
    const op = ['union', 'intersect', 'subtract'][t % 3];
    const f = sdfSmooth(parts, { k: 0.2 + 1.5 * R('u', 'k', t), op });
    const c = [R('b', 'x', t) * 6 - 3, R('b', 'y', t) * 6 - 3, R('b', 'z', t) * 6 - 3], s = 0.05 + 0.5 * R('b', 's', t);
    const p = f.prune(c[0] - s, c[0] + s, c[1] - s, c[1] + s, c[2] - s, c[2] + s);
    cases++;
    if (p.size < f.size) pruned++;
    for (let k = 0; k < 20; k++) {
      const q = [c[0] + s * (2 * R('q', 'x', t * 20 + k) - 1), c[1] + s * (2 * R('q', 'y', t * 20 + k) - 1), c[2] + s * (2 * R('q', 'z', t * 20 + k) - 1)];
      const full = f(...q);
      worst = Math.max(worst, Math.abs(p(...q) - full) / Math.max(1, Math.abs(full)));
    }
  }
  assert.ok(pruned > cases / 10, `pruning still drops parts (${pruned} of ${cases} boxes)`);
  assert.ok(worst <= 1e-12, `pruned smooth booleans differ from the full field by ${worst} (relative)`);
});

test('marchSdf with hierarchical Keeter pruning matches unpruned sphere tracing while cutting evaluations', () => {
  const c = camera({ eye: [8, -10, 4.5], target: [0, 0, 0.8], lens: 50, frame: [0, 0, 160, 120] });
  const sceneSdf = sdfSmooth([
    sdfSphere(1.2, [-1.8, 0, 0.8]),
    sdfBox([1.6, 1.4, 1.8], [0.6, -0.7, 0], { round: 0.18 }),
    sdfCapsule([-0.8, 0.4, 0.4], [0.9, -0.3, 1.6], 0.42, 0.2),
    sdfTorus(1.0, 0.28, [0, 0.5, 2.2]),
    sdfSphere(0.7, [2.6, 1.1, 0.6]),
    sdfSphere(0.6, [-2.5, -1.2, 1.8]),
  ], 0.22);
  const base = marchSdf(sceneSdf, c, { w: 120, h: 90, near: 0.1, far: 30, eps: 1e-3, maxSteps: 96, prune: false });
  const fast = marchSdf(sceneSdf, c, { w: 120, h: 90, near: 0.1, far: 30, eps: 1e-3, maxSteps: 96, prune: true });
  let hitDiff = 0, maxDepthDiff = 0, hits = 0;
  for (let i = 0; i < base.hit.length; i++) {
    if (base.hit[i] !== fast.hit[i]) hitDiff++;
    else if (base.hit[i]) {
      hits++;
      const err = Math.abs(base.depth[i] - fast.depth[i]);
      if (err > maxDepthDiff) maxDepthDiff = err;
    }
  }
  assert.ok(hits > 1000, `expected > 1000 hit pixels, got ${hits}`);
  assert.equal(hitDiff, 0, `hit/miss differences: ${hitDiff} of ${base.hit.length}`);
  // Pruned rays start at the first slab that can hold surface, not at `near`, so they step through other
  // points and stop at another point within the hit tolerance: depths agree to about eps, not bit for bit.
  assert.ok(maxDepthDiff <= 1e-3, `max hit depth difference ${maxDepthDiff} exceeds eps`);
  assert.ok(fast.stats.culledTiles > 0, 'empty tiles must be culled');
  assert.ok(fast.stats.evals < base.stats.evals * 0.35, `expected >= 65% eval reduction: ${fast.stats.evals} vs ${base.stats.evals}`);
  // Custom plain Lipschitz-1 SDF function without .interval also works.
  const custom = marchSdf((x, y, z) => Math.hypot(x, y, z - 1) - 1.2, c, { w: 40, h: 30, near: 0.1, far: 30 });
  assert.ok(custom.hit.some((v) => v === 1));
});

test('sdfOutlines matches analytic sphere silhouette, clips occluded forms, extracts suggestive contours and hatches shaded curvature', () => {
  const c = camera({ eye: [0, -10, 0], target: [0, 0, 0], lens: 50, frame: [0, 0, 400, 300] });
  const sphere = sdfSphere(2.2, [0.3, 0, 0.2]);
  const spherePaths = sdfOutlines(sphere, c, { step: 3 });
  const sils = spherePaths.filter((p) => p.kind === 'silhouette');
  assert.equal(sils.length, 1, 'a single sphere yields one closed silhouette loop');
  assert.equal(spherePaths.filter((p) => p.kind === 'suggestive').length, 0, 'a convex sphere emits zero suggestive contours');
  const analytic = hullOutline([ellipsoid([0.3, 0, 0.2], [2.2, 2.2, 2.2])], c, { step: 1 });
  const silPts = sils.flatMap((p) => p.points);
  sameReach(silPts, analytic, 0.8);

  // Occlusion: a foreground SDF slab hides a sphere wholly behind it, and clips a half-covered one.
  const wall = sdfBox([4, 0.4, 4], [-2, -1.2, -2], { round: 0.08 });
  const hiddenBall = sdfSphere(0.7, [0, 2.2, 0]);
  const sideBall = sdfSphere(1.0, [2.4, 2.2, 0]);
  const [wx0, wy0] = c.project([-2, -1.2, 2]), [wx1, wy1] = c.project([2, -1.2, -2]);
  const insideWall = ([x, y]) => x > wx0 + 4 && x < wx1 - 4 && y > wy0 + 4 && y < wy1 - 4;
  const wallOnly = sdfOutlines(wall, c, { step: 4, suggestive: false });
  const occluded = sdfOutlines(sdfSmooth([wall, hiddenBall], 0), c, { step: 4, suggestive: false });
  assert.equal(occluded.length, wallOnly.length, 'a sphere wholly behind the wall adds no silhouette');
  const partial = sdfOutlines(sdfSmooth([wall, sideBall], 0), c, { step: 4, suggestive: false });
  const sidePts = partial.flatMap((p) => p.points).filter(([x]) => x > wx1 + 4);
  assert.ok(sidePts.length > 5, 'the exposed side of the far sphere shows');
  for (const p of partial) {
    if (p.depth > 10) for (const q of p.points) assert.ok(!insideWall(q), `far silhouette leaked behind wall at ${q}`);
  }

  // DeCarlo suggestive contours on an oblique torus and curvature hatching on its shaded side.
  const tc = camera({ eye: [0, -7.5, 3.6], target: [0, 0, 0], lens: 50, frame: [0, 0, 320, 240] });
  const torus = sdfTorus(1.8, 0.65, [0, 0, 0]);
  const withSc = sdfOutlines(torus, tc, { step: 3, suggestive: true, hatch: { spacing: 10, light: [-0.4, -0.6, 0.7], maxTone: 0.55, crossTone: 0.2 } });
  assert.ok(withSc.some((p) => p.kind === 'silhouette'), 'torus has silhouettes');
  assert.ok(withSc.some((p) => p.kind === 'suggestive'), 'oblique torus emits DeCarlo suggestive contours');
  assert.ok(withSc.some((p) => p.kind === 'hatch'), 'curvature hatching emits strokes on shaded surface');
  const noSc = sdfOutlines(torus, tc, { step: 3, suggestive: false });
  assert.equal(noSc.filter((p) => p.kind === 'suggestive').length, 0, 'suggestive: false omits suggestive contours');

  // Armature + SDF capsule integration: posed limb segments drop straight into sdfCapsule.
  const limb = pose([0, 0, 0], { forward: [0, 0, 1], side: [1, 0, 0] }, [
    { length: 2, radius: [0.45, 0.35], bend: 0.3 },
    { length: 1.8, radius: [0.35, 0.2], bend: 0.5 },
  ]);
  const proj = project(limb, { view: [0, 1, 0], up: [0, 0, 1], focal: 12, perspective: 'joint' });
  assert.ok(proj.segments[1].scale[1] !== proj.segments[0].scale[0], 'armature per-joint perspective scales by depth');
  const limbSdf = sdfSmooth(limb.map((s) => sdfCapsule(s.start, s.end, s.radius[0], s.radius[1])), 0.15);
  const limbOut = sdfOutlines(limbSdf, camera({ eye: [0, -9, 1.8], target: [0, 0, 1.8], frame: [0, 0, 240, 240] }), { step: 4, suggestive: false });
  assert.ok(limbOut.some((p) => p.kind === 'silhouette'), 'posed armature capsules produce smooth silhouettes');
});

test('SDF helpers refuse invalid arguments by name', () => {
  const c = cam([0, -8, 2]);
  const s = sdfSphere(1);
  assert.throws(() => sdfSphere(0), /sdfSphere: r must be over 0/);
  assert.throws(() => sdfBox([1, 1, 1], [0, 0, 0], { round: 0.6 }), /sdfBox: round must be from 0 to 0\.5/);
  assert.throws(() => sdfCapsule([0, 0, 0], [1, 0, 0], 0, 0), /sdfCapsule: radii must be finite, not below 0, and not both 0/);
  assert.throws(() => sdfTorus(1, 0), /sdfTorus: major and minor must be over 0/);
  assert.throws(() => sdfPlace(s, { scale: 0 }), /sdfPlace: scale must be over 0/);
  assert.throws(() => sdfSmooth([]), /sdfSmooth: takes a non-empty list of signed distance functions/);
  assert.throws(() => sdfSmooth([s], { op: 'xor' }), /sdfSmooth: op must be 'union', 'intersect' or 'subtract'/);
  assert.throws(() => marchSdf(s, {}), /marchSdf: takes a camera made by camera\(\)/);
  assert.throws(() => marchSdf(s, c, { w: 0 }), /marchSdf: w and h must be whole numbers/);
  assert.throws(() => sdfOutlines(s, c, { step: 0 }), /sdfOutlines: step must be a spacing over 0/);
  assert.throws(() => sdfOutlines(s, c, { hatch: { direction: 'both' } }), /sdfOutlines: hatch\.direction must be 'max' or 'min'/);
});
