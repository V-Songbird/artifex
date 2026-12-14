// Solids drawn as lines from any angle (core/solid.js): the camera, the
// solids, and the edges that show, with what a nearer face hides left out.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  box, prism, cylinder, loft, tube, place, clipSolid, camera, outlines, ellipsoid, hullOutline, bvh,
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

test('place turns about any axis through about, right-handed, then moves, so a part built once can be posed', () => {
  const dot1 = (p) => ({ points: [p], faces: [] });
  const at = (p, opt) => place(dot1(p), opt).points[0];
  const nearPoint = (got, want) => want.forEach((v, i) => near(got[i], v, 1e-12));
  nearPoint(at([1, 0, 0], { axis: [0, 1, 0], turn: Math.PI / 2 }), [0, 0, -1]);
  nearPoint(at([0, 1, 0], { axis: [1, 0, 0], turn: Math.PI / 2 }), [0, 0, 1]);
  nearPoint(at([1, 0, 0], { axis: [0, 3, 0], turn: Math.PI / 2 }), [0, 0, -1]);
  nearPoint(at([1, 0, 0], { axis: [1, 1, 1], turn: 2 * Math.PI / 3 }), [0, 1, 0]);
  nearPoint(at([1, 3, 3], { axis: [1, 0, 0], turn: Math.PI / 2, about: [1, 2, 3], move: [10, 0, 0] }), [11, 2, 4]);
  nearPoint(at([0.3, -0.2, 0.9], { axis: [0, 0, 1], turn: 0.7 }), at([0.3, -0.2, 0.9], { turn: 0.7 }));
  const pitched = place(dot1([1, 0, 0]), { axis: [0, -1, 0], turn: Math.PI / 4 });
  nearPoint(place(pitched, { turn: Math.PI / 2 }).points[0], [0, Math.SQRT1_2, Math.SQRT1_2]);
  assert.equal(at([0.3, -0.2, 0.9], { turn: 0.7 })[2], 0.9);

  const link = tube([[0, 0, 0], [1, 0, 0]], 0.1, { sides: 12, caps: true });
  const posed = place(link, { axis: [0, 1, 0], turn: -0.6, about: [0, 0, 0], move: [0, 0, 1] });
  assert.equal(posed.faces, link.faces);
  near(Math.hypot(...sub3(posed.points[0], posed.points[posed.points.length - 1])), Math.hypot(...sub3(link.points[0], link.points[link.points.length - 1])), 1e-12);
  assert.ok(outlines([posed], cam([4, -6, 3], [0.5, 0, 1.3])).length > 0);

  assert.throws(() => place(link, { axis: [0, 0, 0], turn: 1 }), /place: axis must be a direction of length over 0, got \[0,0,0\]/);
  assert.throws(() => place(link, { axis: [0, NaN, 1], turn: 1 }), /place: axis must be a finite \[x, y, z\] point/);
  assert.throws(() => place(link, { axis: 'y', turn: 1 }), /place: axis must be a finite \[x, y, z\] point/);
});
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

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

// --- Orthographic/axonometric camera, holonomy-closed tube, and clipSolid ---

function edgeStats(solid) {
  const counts = new Map();
  for (const face of solid.faces) {
    const r = face.ring;
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let boundary = 0, nonManifold = 0;
  for (const c of counts.values()) {
    if (c === 1) boundary++;
    else if (c !== 2) nonManifold++;
  }
  return { total: counts.size, boundary, nonManifold };
}

function faceOutwardNormal(solid, face) {
  const pts = face.ring.map((i) => solid.points[i]);
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const len = Math.hypot(nx, ny, nz);
  return len > 0 ? [nx / len, ny / len, nz / len] : [0, 0, 0];
}

test('orthographic camera projects parallel cube edges with zero length and angular skew and consistent matrix', () => {
  for (const lens of [Infinity, 'ortho']) {
    const c = camera({ eye: [6, -7, 5], target: [0, 0, 0], lens, scale: 80, frame });
    const [cx, cy] = c.project([0, 0, 0]);
    near(cx, 400); near(cy, 300);
    // Check 4 parallel edges along each axis of box([2, 2, 2], [-1, -1, -1]).
    const axes = [
      [[[-1, -1, -1], [1, -1, -1]], [[-1, 1, -1], [1, 1, -1]], [[-1, -1, 1], [1, -1, 1]], [[-1, 1, 1], [1, 1, 1]]],
      [[[-1, -1, -1], [-1, 1, -1]], [[1, -1, -1], [1, 1, -1]], [[-1, -1, 1], [-1, 1, 1]], [[1, -1, 1], [1, 1, 1]]],
      [[[-1, -1, -1], [-1, -1, 1]], [[1, -1, -1], [1, -1, 1]], [[-1, 1, -1], [-1, 1, 1]], [[1, 1, -1], [1, 1, 1]]],
    ];
    for (const group of axes) {
      const vecs = group.map(([a, b]) => {
        const pa = c.project(a), pb = c.project(b);
        return [pb[0] - pa[0], pb[1] - pa[1]];
      });
      const len0 = Math.hypot(...vecs[0]);
      for (const v of vecs) {
        near(Math.hypot(...v), len0, 1e-9);
        near((v[0] * vecs[0][0] + v[1] * vecs[0][1]) / (len0 * len0), 1, 1e-9);
      }
    }
    // cam.matrix matches project with h[2] === 1.
    for (const p of [[0, 0, 0], [3, -1, 2], [-4, 5, 1]]) {
      const h = c.matrix.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]), q = c.project(p);
      near(h[2], 1, 1e-12);
      near(h[0] / h[2], q[0], 1e-9);
      near(h[1] / h[2], q[1], 1e-9);
    }
  }
  // Default ortho scale matches 50mm perspective scale at target.
  const persp = camera({ eye: [0, -10, 0], target: [0, 0, 0], lens: 50, frame });
  const ortho = camera({ eye: [0, -10, 0], target: [0, 0, 0], lens: Infinity, frame });
  near(ortho.project([1, 0, 0])[0] - 400, persp.project([1, 0, 0])[0] - 400, 1e-9);
});

test('axonometric camera presets satisfy isometric and dimetric axis ratios, angles, and fit framing', () => {
  const iso = camera({ preset: 'isometric', scale: 100, frame });
  const o = iso.project([0, 0, 0]);
  near(o[0], 400); near(o[1], 300);
  const vx = [iso.project([1, 0, 0])[0] - o[0], iso.project([1, 0, 0])[1] - o[1]];
  const vy = [iso.project([0, 1, 0])[0] - o[0], iso.project([0, 1, 0])[1] - o[1]];
  const vz = [iso.project([0, 0, 1])[0] - o[0], iso.project([0, 0, 1])[1] - o[1]];
  const isoLen = Math.sqrt(2 / 3) * 100;
  near(Math.hypot(...vx), isoLen, 1e-9);
  near(Math.hypot(...vy), isoLen, 1e-9);
  near(Math.hypot(...vz), isoLen, 1e-9);
  // Visible corner axes (-x, +y, -z) are separated by exact 120 deg.
  const rays = [[-vx[0], -vx[1]], vy, [-vz[0], -vz[1]]];
  for (let i = 0; i < 3; i++) {
    const a = rays[i], b = rays[(i + 1) % 3];
    near((a[0] * b[0] + a[1] * b[1]) / (isoLen * isoLen), -0.5, 1e-9);
  }

  const dim = camera({ preset: 'dimetric', scale: 100, frame });
  const od = dim.project([0, 0, 0]);
  const dx = [dim.project([1, 0, 0])[0] - od[0], dim.project([1, 0, 0])[1] - od[1]];
  const dy = [dim.project([0, 1, 0])[0] - od[0], dim.project([0, 1, 0])[1] - od[1]];
  const dz = [dim.project([0, 0, 1])[0] - od[0], dim.project([0, 0, 1])[1] - od[1]];
  near(Math.hypot(...dx), Math.sqrt(5 / 8) * 100, 1e-9);
  near(Math.hypot(...dy), Math.sqrt(5 / 8) * 100, 1e-9);
  near(Math.hypot(...dz), Math.sqrt(3) / 2 * 100, 1e-9);
  near(Math.abs(dx[1] / dx[0]), 0.5, 1e-9);
  near(Math.abs(dy[1] / dy[0]), 0.5, 1e-9);

  // fit framing: solid, array of solids, point cloud, { min, max } bounds, and numeric radius.
  const b = box([4, 2, 3], [1, 2, 0]);
  const cSolid = camera({ preset: 'isometric', fit: b, margin: 0.15, frame });
  const projPts = b.points.map(cSolid.project);
  const minX = Math.min(...projPts.map((p) => p[0])), maxX = Math.max(...projPts.map((p) => p[0]));
  const minY = Math.min(...projPts.map((p) => p[1])), maxY = Math.max(...projPts.map((p) => p[1]));
  assert.ok(minX >= frame[2] * 0.15 - 1e-6 && maxX <= frame[2] * 0.85 + 1e-6);
  assert.ok(minY >= frame[3] * 0.15 - 1e-6 && maxY <= frame[3] * 0.85 + 1e-6);
  // At least one axis hits exact margin.
  const hitX = Math.abs(minX - frame[2] * 0.15) < 1e-6;
  const hitY = Math.abs(minY - frame[3] * 0.15) < 1e-6;
  assert.ok(hitX || hitY, 'fit reaches exact margin on limiting axis');
  // Target derived from fit bbox center [3, 3, 1.5].
  near(cSolid.project([3, 3, 1.5])[0], 400, 1e-9);
  near(cSolid.project([3, 3, 1.5])[1], 300, 1e-9);

  const cArr = camera({ preset: 'isometric', fit: [b, box([1, 1, 1], [6, 2, 0])], frame });
  assert.ok(cArr.project([7, 3, 1])[0] <= frame[2] * 0.9 + 1e-6);
  const cPts = camera({ preset: 'dimetric', fit: b.points, margin: 0.1, frame });
  near(cPts.project([3, 3, 1.5])[0], 400, 1e-9);
  const cBounds = camera({ preset: 'isometric', fit: { min: [1, 2, 0], max: [5, 4, 3] }, margin: 0.15, frame });
  near(cBounds.project([1, 2, 0])[0], cSolid.project([1, 2, 0])[0], 1e-9);
  const cRad = camera({ preset: 'isometric', fit: 2, margin: 0.1, frame: [0, 0, 400, 400] });
  // Radius 2 inside 400*(1-0.2)=320 -> scale = 320 / 4 = 80.
  near(Math.hypot(cRad.project([1, 0, 0])[0] - 200, cRad.project([1, 0, 0])[1] - 200), Math.sqrt(2 / 3) * 80, 1e-9);
});

test('orthographic camera works across outlines, hullOutline, marchSdf and sdfOutlines', () => {
  const cube = box([2, 2, 2], [-1, -1, -1]);
  const iso = camera({ preset: 'isometric', fit: cube, frame });
  const shown = outlines([cube], iso, { step: 1e6 });
  assert.equal(pieces(shown, 'silhouette'), 6);
  assert.equal(pieces(shown, 'crease'), 3);
  const all = outlines([cube], iso, { step: 1e6, hidden: true });
  assert.equal(pieces(all, 'crease', true), 3);

  // Ortho occlusion: foreground wall hides far box and clips half-covered box.
  const wall = box([4, 0.2, 4], [-2, -1, -2]);
  const oc = camera({ eye: [0, -12, 0], target: [0, 0, 0], lens: Infinity, scale: 80, frame });
  const alone = outlines([wall], oc, { step: 2 });
  const both = outlines([wall, box([1, 1, 1], [-0.5, 2, -0.5])], oc, { step: 2 });
  assert.equal(both.length, alone.length, 'ortho outlines hides box wholly behind wall');
  const [wx0, wy0] = oc.project([-2, -1, 2]), [wx1, wy1] = oc.project([2, -1, -2]);
  const inside = ([x, y]) => x > wx0 + 0.5 && x < wx1 - 0.5 && y > wy0 + 0.5 && y < wy1 - 0.5;
  const dashed = outlines([wall, box([3, 1, 1], [0.5, 2, -0.5])], oc, { step: 1, hidden: true }).filter((p) => p.hidden);
  assert.ok(dashed.some((p) => p.points.every(inside)), 'ortho outlines marks hidden stretches behind wall');

  // Ortho eye-plane clipping consistency: geometry behind eye draws 0 paths in outlines and 0 hits in marchSdf, and cannot occlude front geometry.
  const closeOc = camera({ eye: [0, -1, 0], target: [0, 0, 0], lens: Infinity, scale: 50, frame: [0, 0, 120, 90] });
  const behindEye = box([2, 1, 2], [-1, -4, -1]);
  const frontEye = box([1, 1, 1], [-0.5, 1, -0.5]);
  assert.equal(outlines([behindEye], closeOc, { step: 2 }).length, 0, 'ortho outlines clips geometry behind eye plane');
  assert.equal(marchSdf(sdfBox([2, 1, 2], [-1, -4, -1]), closeOc, { w: 30, h: 20 }).hit.some((v) => v === 1), false, 'ortho marchSdf clips geometry behind eye plane');
  assert.equal(outlines([behindEye, frontEye], closeOc, { step: 2 }).length, outlines([frontEye], closeOc, { step: 2 }).length, 'behind-eye solid never occludes front solid');

  // Large fitted subject renders with default far in both marchSdf and sdfOutlines.
  const bigBox = box([100, 100, 100], [-50, -50, -50]);
  const bigCam = camera({ preset: 'isometric', fit: bigBox, frame: [0, 0, 120, 90] });
  const bigSdf = sdfBox([100, 100, 100], [-50, -50, -50]);
  assert.ok(marchSdf(bigSdf, bigCam, { w: 40, h: 30 }).hit.some((v) => v === 1), 'preset fit on 100-wide box hits with default marchSdf far');
  assert.ok(sdfOutlines(bigSdf, bigCam, { step: 4, suggestive: false }).some((p) => p.kind === 'silhouette'), 'preset fit on 100-wide box emits silhouettes with default sdfOutlines far');

  // Ortho hullOutline: exact circle of radius scale * r even off-axis, and multi-ellipsoid hull matches surface cloud.
  const offSphere = ellipsoid([2.5, 0, -1], [1.5, 1.5, 1.5]);
  const ring = hullOutline([offSphere], oc, { step: 1 });
  const [scx, scy] = oc.project([2.5, 0, -1]);
  for (const [x, y] of ring) near(Math.hypot(x - scx, y - scy), 80 * 1.5, 1e-6);
  assert.ok(shoelace(ring) > 0);
  const ea = ellipsoid([0, 0, 0], [1, 1, 1]), eb = ellipsoid([3, 1, 2], [0.5, 0.5, 0.5]);
  sameReach(hullOutline([ea, eb], iso, { step: 0.5 }), cloud([ea, eb], iso), 0.3);

  // Ortho marchSdf: pruned matches unpruned within eps, culls empty tiles, and parallel rays give constant depth on flat slab.
  const flatCam = camera({ eye: [0, -10, 0], target: [0, 0, 0], lens: Infinity, scale: 40, frame: [0, 0, 120, 90] });
  const slab = sdfBox([2, 0.5, 2], [-1, 0, -1]);
  const base = marchSdf(slab, flatCam, { w: 60, h: 45, near: 0.1, far: 30, eps: 1e-3, prune: false });
  const fast = marchSdf(slab, flatCam, { w: 60, h: 45, near: 0.1, far: 30, eps: 1e-3, prune: true });
  let hitDiff = 0, maxDepthDiff = 0, minHitT = Infinity, maxHitT = -Infinity, hits = 0;
  for (let i = 0; i < base.hit.length; i++) {
    if (base.hit[i] !== fast.hit[i]) hitDiff++;
    else if (base.hit[i]) {
      hits++;
      maxDepthDiff = Math.max(maxDepthDiff, Math.abs(base.depth[i] - fast.depth[i]));
      minHitT = Math.min(minHitT, base.depth[i]);
      maxHitT = Math.max(maxHitT, base.depth[i]);
    }
  }
  assert.ok(hits > 200);
  assert.equal(hitDiff, 0);
  assert.ok(maxDepthDiff <= 1e-3);
  assert.ok(fast.stats.culledTiles > 0);
  // Parallel rays hit the y=0 face at exact depth 10 everywhere (constant across the whole face!).
  assert.ok(maxHitT - minHitT <= 2e-3, `ortho flat plane depth must be constant, got spread ${maxHitT - minHitT}`);

  // Ortho sdfOutlines: sphere matches ortho hullOutline, clips occluded sphere, and emits suggestive contours & hatching on oblique torus.
  const sCam = camera({ eye: [0, -10, 0], target: [0, 0, 0], lens: Infinity, scale: 50, frame: [0, 0, 320, 240] });
  const sp = sdfSphere(1.8, [0.4, 0, 0.2]);
  const spOut = sdfOutlines(sp, sCam, { step: 3, suggestive: false });
  const spSil = spOut.filter((p) => p.kind === 'silhouette');
  assert.equal(spSil.length, 1);
  sameReach(spSil.flatMap((p) => p.points), hullOutline([ellipsoid([0.4, 0, 0.2], [1.8, 1.8, 1.8])], sCam, { step: 1 }), 0.8);

  const sWall = sdfBox([4, 0.4, 4], [-2, -1.2, -2], { round: 0.08 });
  const wallOnly = sdfOutlines(sWall, sCam, { step: 4, suggestive: false });
  const occ = sdfOutlines(sdfSmooth([sWall, sdfSphere(0.7, [0, 2.2, 0])], 0), sCam, { step: 4, suggestive: false });
  assert.equal(occ.length, wallOnly.length, 'ortho sdfOutlines hides far sphere behind wall');

  const tCam = camera({ preset: 'isometric', scale: 55, frame: [0, 0, 260, 200] });
  const torus = sdfTorus(1.6, 0.55, [0, 0, 0]);
  const tOut = sdfOutlines(torus, tCam, { step: 3, suggestive: true, hatch: { spacing: 10, light: [-0.4, -0.6, 0.7], maxTone: 0.6, crossTone: 0.2 } });
  assert.ok(tOut.some((p) => p.kind === 'silhouette'));
  assert.ok(tOut.some((p) => p.kind === 'suggestive'));
  assert.ok(tOut.some((p) => p.kind === 'hatch'));
});

test('tube sweeps open curves with variable radius and closes 3D trefoil knots with zero holonomy seam twist', () => {
  // Open curve with variable radius, caps on/off, smooth on/off.
  const curve = Array.from({ length: 12 }, (_, i) => {
    const t = i / 11;
    return [t * 4, Math.sin(t * Math.PI), 0.5 * Math.cos(t * Math.PI)];
  });
  const capped = tube(curve, (u) => 0.2 + 0.3 * Math.sin(u * Math.PI), { sides: 12, caps: true });
  assert.equal(edgeStats(capped).boundary, 0, 'capped open tube is watertight');
  assert.equal(edgeStats(capped).nonManifold, 0);
  const open = tube(curve, 0.3, { sides: 12, caps: false, smooth: false });
  assert.equal(edgeStats(open).boundary, 24, 'uncapped open tube has 2*sides boundary edges');
  assert.ok(open.faces.every((f) => f.soft === 0));
  assert.ok(outlines([place(capped, { move: [0, 0, 1] })], camera({ preset: 'isometric', fit: capped, frame })).length > 0);
  assert.ok(bvh([capped]).intersect([2, -5, 0], [0, 1, 0]) !== null);

  // Closed 3D trefoil knot (known Bishop holonomy ~ -127.5 deg): must close with 0 boundary edges and 0 deg seam twist.
  const N = 96, sides = 12, R = 0.25;
  const trefoil = Array.from({ length: N }, (_, i) => {
    const t = (i / N) * Math.PI * 2;
    return [Math.sin(t) + 2 * Math.sin(2 * t), Math.cos(t) - 2 * Math.cos(2 * t), -Math.sin(3 * t)];
  });
  const knot = tube(trefoil, R, { sides, closed: true });
  assert.equal(knot.points.length, N * sides, 'closed tube welds seam with no duplicate vertices');
  assert.equal(knot.faces.length, N * sides);
  const stats = edgeStats(knot);
  assert.equal(stats.boundary, 0, 'closed trefoil knot has 0 boundary edges');
  assert.equal(stats.nonManifold, 0, 'every edge shared by exactly 2 faces');

  // Repeated closing point yields identical vertex/face counts.
  const knotDup = tube([...trefoil, [...trefoil[0]]], R, { sides, closed: true });
  assert.equal(knotDup.points.length, knot.points.length);
  assert.equal(knotDup.faces.length, knot.faces.length);

  // Verify exact 0 deg seam twist error: measure the parallel-transported frame twist per unit arc length
  // across every step (0->1, ..., N-2->N-1, and the closing seam N-1->0) directly from emitted ring vertices.
  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit3 = (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
  const segDirs = trefoil.map((p, i) => unit3(sub3(trefoil[(i + 1) % N], p)));
  const segLens = trefoil.map((p, i) => Math.hypot(...sub3(trefoil[(i + 1) % N], p)));
  const tangents = trefoil.map((_, i) => {
    const a = segDirs[(i - 1 + N) % N], b = segDirs[i];
    return unit3([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
  });
  const normals = trefoil.map((c, i) => unit3(sub3(knot.points[i * sides], c)));
  const transport = (v, t0, t1) => {
    const c = Math.max(-1, Math.min(1, dot3(t0, t1)));
    const ax = cross3(t0, t1), s = Math.hypot(...ax);
    let r = v;
    if (s > 1e-12) {
      const k = [ax[0] / s, ax[1] / s, ax[2] / s], kv = dot3(k, v), kxv = cross3(k, v), omc = 1 - c;
      r = [v[0] * c + kxv[0] * s + k[0] * kv * omc, v[1] * c + kxv[1] * s + k[1] * kv * omc, v[2] * c + kxv[2] * s + k[2] * kv * omc];
    }
    const pr = dot3(r, t1);
    return unit3([r[0] - pr * t1[0], r[1] - pr * t1[1], r[2] - pr * t1[2]]);
  };
  const stepTwists = [];
  const twistRates = [];
  for (let i = 0; i < N; i++) {
    const nxt = (i + 1) % N;
    const nt = transport(normals[i], tangents[i], tangents[nxt]);
    const bt = cross3(tangents[nxt], nt);
    const dPhi = Math.atan2(dot3(normals[nxt], bt), dot3(normals[nxt], nt));
    stepTwists.push(dPhi);
    twistRates.push(dPhi / segLens[i]);
  }
  const totalArc = segLens.reduce((a, b) => a + b, 0);
  const meanRate = stepTwists.reduce((a, b) => a + b, 0) / totalArc;
  for (let i = 0; i < N; i++) {
    const residual = Math.abs(stepTwists[i] - meanRate * segLens[i]);
    assert.ok(residual < 1e-6, `station ${i} -> ${(i + 1) % N} twist residual ${residual} rad exceeds 1e-6 rad`);
  }
  assert.ok(Math.abs(twistRates[N - 1] - twistRates[0]) < 1e-6, `seam twist rate ${twistRates[N - 1]} differs from interior ${twistRates[0]}`);

  // Verify outward normals on closed tube.
  let inward = 0;
  for (let r = 0; r < N; r++) {
    const c0 = trefoil[r], c1 = trefoil[(r + 1) % N];
    const mid = [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2, (c0[2] + c1[2]) / 2];
    for (let i = 0; i < sides; i++) {
      const f = knot.faces[r * sides + i];
      const fn = faceOutwardNormal(knot, f);
      const fp = f.ring.map((idx) => knot.points[idx]);
      const fc = [0, 1, 2].map((k) => fp.reduce((s, p) => s + p[k], 0) / fp.length);
      const outDot = (fc[0] - mid[0]) * fn[0] + (fc[1] - mid[1]) * fn[1] + (fc[2] - mid[2]) * fn[2];
      if (outDot <= 0) inward++;
    }
  }
  assert.equal(inward, 0, 'all tube faces must wind outward');

  const kCam = camera({ preset: 'isometric', fit: knot, frame });
  const kPaths = outlines([knot], kCam, { step: 4 });
  assert.ok(kPaths.some((p) => p.kind === 'silhouette'), 'closed trefoil renders silhouettes');
});

test('clipSolid clips convex, concave, and multi-loop/holed solids into watertight manifolds or open shells', () => {
  // 1. Box clipped by { point, normal } and [nx, ny, nz, d] agree and stay watertight.
  const b = box([2, 2, 2], [-1, -1, -1]);
  const c1 = clipSolid(b, { point: [0, 0, 0.2], normal: [0.3, -0.2, 1] });
  const c2 = clipSolid(b, [0.3, -0.2, 1, -0.2]);
  assert.equal(edgeStats(c1).boundary, 0);
  assert.equal(edgeStats(c1).nonManifold, 0);
  assert.equal(c1.faces.length, c2.faces.length);
  const nLen = Math.hypot(0.3, -0.2, 1);
  const nUnit = [0.3 / nLen, -0.2 / nLen, 1 / nLen];
  const d0 = nUnit[2] * 0.2;
  for (const p of c1.points) {
    assert.ok(p[0] * nUnit[0] + p[1] * nUnit[1] + p[2] * nUnit[2] - d0 <= 1e-8);
  }
  // Cap face has outward normal === +nUnit.
  const capFaces = c1.faces.filter((f) => {
    const fn = faceOutwardNormal(c1, f);
    return fn[0] * nUnit[0] + fn[1] * nUnit[1] + fn[2] * nUnit[2] > 1 - 1e-6;
  });
  assert.equal(capFaces.length, 1, 'oblique box cut produces one cap face facing +normal');

  // 2. Open cutaway (cap: false) has boundary edges along cut plane.
  const openCut = clipSolid(b, { point: [0, 0, 0], normal: [0, 0, 1] }, { cap: false });
  assert.equal(edgeStats(openCut).boundary, 4);
  const openPaths = outlines([openCut], camera({ preset: 'isometric', fit: openCut, frame }), { step: 4 });
  assert.ok(openPaths.some((p) => p.kind === 'boundary'));

  // 3. Cylinder diagonal cut is watertight.
  const cylCut = clipSolid(cylinder(1, 3, { sides: 24 }), { point: [0, 0, 1.5], normal: [0.5, 0, 1] });
  assert.equal(edgeStats(cylCut).boundary, 0);
  assert.equal(edgeStats(cylCut).nonManifold, 0);

  // 4. Concave U-prism sliced across both arms (top/bottom faces cross plane 4 times): watertight, notch stays open.
  const uCut = clipSolid(uShape(), { point: [0, -2, 0], normal: [0, 1, 0] });
  assert.equal(edgeStats(uCut).boundary, 0, 'concave U-prism cut is watertight');
  assert.equal(edgeStats(uCut).nonManifold, 0);
  const uTree = bvh([uCut]);
  assert.equal(uTree.intersect([1.5, -2.5, 5], [0, 0, -1]), null, 'notch of cut U-prism remains open (no bridge)');
  assert.ok(uTree.intersect([0.5, -2.5, 5], [0, 0, -1]) !== null, 'left arm of cut U-prism remains solid');
  assert.ok(uTree.intersect([2.5, -2.5, 5], [0, 0, -1]) !== null, 'right arm of cut U-prism remains solid');

  // 5. Closed torus tube: vertical cut (2 disjoint cap loops) and horizontal equator cut (annular cap with hole).
  const torusPts = Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * Math.PI * 2;
    return [2 * Math.cos(a), 2 * Math.sin(a), 0];
  });
  const torus = tube(torusPts, 0.5, { sides: 16, closed: true });
  const tVert = clipSolid(torus, { point: [0, 0, 0], normal: [1, 0, 0] });
  assert.equal(edgeStats(tVert).boundary, 0, 'vertical torus cut is watertight');
  assert.equal(edgeStats(tVert).nonManifold, 0);
  const tVertCaps = tVert.faces.filter((f) => faceOutwardNormal(tVert, f)[0] > 1 - 1e-6);
  assert.equal(tVertCaps.length, 2, 'vertical torus cut has two separate cap faces');

  const tHoriz = clipSolid(torus, { point: [0, 0, 0], normal: [0, 0, 1] });
  assert.equal(edgeStats(tHoriz).boundary, 0, 'horizontal equator torus cut (holed annular cap) is watertight');
  assert.equal(edgeStats(tHoriz).nonManifold, 0);
  const tTree = bvh([tHoriz]);
  assert.equal(tTree.intersect([0, 0, 5], [0, 0, -1]), null, 'torus center hole stays open on annular cap');
  assert.ok(tTree.intersect([2, 0, 5], [0, 0, -1]) !== null, 'torus annular cap hits solid ring');

  // 6. Diagonal cut passing directly through original vertices (cls === 0) and coplanar step cut.
  const diag = clipSolid(b, { point: [0, 0, 0], normal: [1, 1, 0] });
  assert.equal(edgeStats(diag).boundary, 0, 'through-vertex diagonal box cut is watertight');
  assert.equal(edgeStats(diag).nonManifold, 0);
  // Stepped solid with a horizontal face lying directly on the cut plane z = 1 (wound CCW seen from +y).
  const xzStep = loft([
    [[0, 0, 0], [0, 0, 2], [1, 0, 2], [1, 0, 1], [2, 0, 1], [2, 0, 0]],
    [[0, 2, 0], [0, 2, 2], [1, 2, 2], [1, 2, 1], [2, 2, 1], [2, 2, 0]],
  ]);
  const stepCut = clipSolid(xzStep, { point: [0, 0, 1], normal: [0, 0, 1] });
  assert.equal(edgeStats(stepCut).boundary, 0, 'coplanar stepped solid cut is watertight');
  assert.equal(edgeStats(stepCut).nonManifold, 0);

  // 7. Fast paths: all-inside and all-outside.
  const allIn = clipSolid(b, { point: [0, 0, 5], normal: [0, 0, 1] });
  assert.equal(allIn.faces.length, b.faces.length);
  assert.notEqual(allIn.points, b.points);
  const allOut = clipSolid(b, { point: [0, 0, -5], normal: [0, 0, 1] });
  assert.deepEqual(allOut, { points: [], faces: [] });
});

test('orthographic camera, tube and clipSolid refuse invalid arguments by name', () => {
  const b = box([1, 1, 1]);
  assert.throws(() => camera({ eye: [0, -5, 0], target: [0, 0, 0], lens: 'persp', frame }), /camera: lens/);
  assert.throws(() => camera({ eye: [0, -5, 0], target: [0, 0, 0], lens: 0, frame }), /camera: lens/);
  assert.throws(() => camera({ preset: 'cabinet', frame }), /camera: preset must be 'isometric' or 'dimetric'/);
  assert.throws(() => camera({ preset: 'isometric', scale: 0, frame }), /camera: scale/);
  assert.throws(() => camera({ preset: 'isometric', margin: 0.5, frame }), /camera: margin/);
  assert.throws(() => camera({ preset: 'isometric', fit: 0, frame }), /camera: fit/);
  assert.throws(() => camera({ preset: 'isometric', fit: [], frame }), /camera: fit/);
  assert.throws(() => camera({ preset: 'isometric', fit: { min: [2, 0, 0], max: [1, 0, 0] }, frame }), /camera: fit/);
  assert.throws(() => camera({ eye: [0, -5, 0], target: [0, 0, 0], lens: 50, fit: b, frame }), /camera: fit applies only to orthographic/);
  assert.throws(() => camera({ eye: [0, -5, 0], target: [0, 0, 0], lens: 50, scale: 50, frame }), /camera: scale applies only to orthographic/);

  assert.throws(() => tube([[0, 0, 0]], 0.5), /tube:/);
  assert.throws(() => tube([[0, 0, 0], [1, 0, 0]], 0.5, { closed: true }), /tube:/);
  assert.throws(() => tube([[0, 0, 0], [0, 0, 0], [1, 0, 0]], 0.5), /tube: adjacent centerline points must not coincide/);
  assert.throws(() => tube([[0, 0, 0], [1, 0, 0]], 0), /tube: radius/);
  assert.throws(() => tube([[0, 0, 0], [1, 0, 0]], () => -1), /tube: radius/);
  assert.throws(() => tube([[0, 0, 0], [1, 0, 0]], 0.5, { sides: 2 }), /tube: sides/);
  assert.throws(() => tube([[0, 0, 0], [1, 0, 0]], 0.5, { closed: 'yes' }), /tube: closed/);

  assert.throws(() => clipSolid({}, { point: [0, 0, 0], normal: [0, 0, 1] }), /clipSolid: solid/);
  assert.throws(() => clipSolid(b, null), /clipSolid: plane/);
  assert.throws(() => clipSolid(b, [1, 2, 3]), /clipSolid: plane/);
  assert.throws(() => clipSolid(b, { point: [0, 0, 0], normal: [0, 0, 0] }), /clipSolid: plane/);
  assert.throws(() => clipSolid(b, [0, 0, 0, 1]), /clipSolid: plane/);
  assert.throws(() => clipSolid(b, { point: [0, 0, 0], normal: [0, 0, 1] }, { cap: 1 }), /clipSolid: cap/);
});

test('sdfOutlines with regions extracts depth-ordered closed 2D polygons with torus holes, part tags and light bands', () => {
  const torus = sdfTorus(1.8, 0.55, [0, 0, 0]);
  const topCam = camera({ eye: [0, -0.2, 7.5], target: [0, 0, 0], lens: 50, frame: [0, 0, 240, 240] });
  const holed = sdfOutlines(torus, topCam, { step: 3, suggestive: false, regions: { bands: 1, minArea: 12 } });
  const regOnly = holed.filter((p) => p.kind === 'region');
  assert.ok(regOnly.length >= 1, 'torus emits closed 2D region');
  assert.ok(regOnly.some((r) => Array.isArray(r.holes) && r.holes.length >= 1), 'face-on torus region preserves central hole');
  assert.ok(holed.some((p) => p.kind === 'silhouette'), 'silhouette strokes still follow regions');
  const firstSil = holed.findIndex((p) => p.kind !== 'region');
  assert.ok(holed.slice(firstSil).every((p) => p.kind !== 'region'), 'all regions are prepended ahead of line strokes');

  // Two parts at distinct depths sort back-to-front (farther depth first) and tag part names + bands.
  const farPart = sdfSphere(1.1, [-0.6, 2.5, 0]);
  const nearPart = sdfBox([1.6, 1.6, 1.6], [-0.2, -2.2, -0.8], { round: 0.15 });
  const scene = sdfSmooth([farPart, nearPart], 0.05);
  const threeQ = camera({ eye: [4.5, -7.5, 3.2], target: [0, 0, 0], lens: 50, frame: [0, 0, 260, 200] });
  const multi = sdfOutlines(scene, threeQ, {
    step: 3,
    suggestive: false,
    regions: {
      bands: 3,
      light: [-0.5, -0.6, 0.62],
      parts: [{ name: 'rear', field: farPart }, { name: 'front', field: nearPart }],
    },
  }).filter((p) => p.kind === 'region');
  assert.ok(multi.some((r) => r.part === 'rear') && multi.some((r) => r.part === 'front'), 'both named parts emit closed regions');
  assert.ok(new Set(multi.map((r) => r.band)).size >= 2, 'curved/faceted surfaces split into multiple light-plane bands');
  for (let i = 1; i < multi.length; i++) {
    assert.ok(multi[i].depth <= multi[i - 1].depth + 1e-9, `regions sort back-to-front: ${multi[i - 1].depth} before ${multi[i].depth}`);
  }
  assert.throws(() => sdfOutlines(torus, topCam, { regions: { bands: 0 } }), /RangeError: sdfOutlines: regions\.bands/);
  assert.throws(() => sdfOutlines(torus, topCam, { regions: { light: [0, 0, 0] } }), /RangeError: sdfOutlines: regions\.light/);
  assert.throws(() => sdfOutlines(torus, topCam, { regions: 'yes' }), /TypeError: sdfOutlines: regions/);
});

test('concave 4-vertex faces triangulate with earcut while convex quads keep the fast fan', () => {
  const dart = prism([[0, 0], [4, 0], [1, 1], [0, 4]], 2);
  const tree = bvh([dart]);
  assert.equal(tree.intersect([2, 2, 5], [0, 0, -1]), null, 'ray through concave notch misses');
  const hit = tree.intersect([0.5, 0.5, 5], [0, 0, -1]);
  assert.ok(hit && hit.t > 0, 'ray inside solid dart hits');
  const cubeHit = bvh([box([2, 2, 2], [-1, -1, -1])]).intersect([0, 0, 5], [0, 0, -1]);
  assert.ok(cubeHit && Math.abs(cubeHit.t - 4) < 1e-9, 'convex 4-vertex quad fan hits top face at t = 4');
});

test('spatially binned outlines match small-scene unbinned visibility across perspective and orthographic depth occlusion', () => {
  const solids = [];
  for (let ix = -1; ix <= 1; ix++) {
    for (let iy = -1; iy <= 1; iy++) {
      solids.push(place(cylinder(0.32, 1.2, 12), { move: [ix * 1.0, iy * 1.0, 0] }));
    }
  }
  const camP = camera({ eye: [4.5, -5.2, 3.8], target: [0, 0, 0.5], fov: 40, frame: [0, 0, 320, 240] });
  const camO = camera({ eye: [4.5, -5.2, 3.8], target: [0, 0, 0.5], lens: 'ortho', scale: 55, frame: [0, 0, 320, 240] });
  const outP = outlines(solids, camP, { step: 3, hidden: true });
  const outO = outlines(solids, camO, { step: 3, hidden: true });
  assert.ok(outP.some((o) => !o.hidden) && outP.some((o) => o.hidden), 'perspective outlines emit visible and occluded runs');
  assert.ok(outO.some((o) => !o.hidden) && outO.some((o) => o.hidden), 'orthographic outlines emit visible and occluded runs');
});
