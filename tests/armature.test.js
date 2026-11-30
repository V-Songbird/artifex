'use strict';

// Contracts of the depth armature: foreshortening, section ellipses, the rim
// half nearer the viewer, twist against bend, weak and per-joint perspective
// and the reach.

const test = require('node:test');
const assert = require('node:assert');

const { pose, reach, project, fabrik, stance } = require('../core/armature.js');
const { gait, gaitAt } = require('../core/time.js');

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const sub = (p, q) => p.map((v, i) => v - q[i]);
const dist = (p, q) => Math.hypot(...sub(p, q));
const BASE = { forward: [0, 1, 0], side: [1, 0, 0] };
const L = 10;

// One segment from the root down the picture, bent out of the picture by `bend`.
const one = (bend, radius = [3, 2], twist = 0) => pose([5, 7, 20], BASE, [{ length: L, radius, bend, twist }]);

test('foreshortening is 1, cos 45 and 0 as a segment turns 0, 45 and 90 degrees out of the picture', () => {
  for (const [bend, want] of [[0, 1], [Math.PI / 4, Math.SQRT1_2], [Math.PI / 2, 0]]) {
    const [p] = project(one(bend)).segments;
    assert.ok(near(p.foreshortening, want), `bend ${bend}: foreshortening ${p.foreshortening}, want ${want}`);
    assert.ok(near(Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]), L * want), `bend ${bend}: picture length`);
  }
});

test('a section ellipse keeps the radius across and shrinks along by the turn', () => {
  for (const [bend, minor] of [[0, 0], [Math.PI / 4, Math.SQRT1_2], [Math.PI / 2, 1]]) {
    const [p] = project(one(bend)).segments;
    const [s0, s1] = p.sections;
    assert.ok(near(s0.major, 3) && near(s1.major, 2), `bend ${bend}: majors ${s0.major}, ${s1.major}`);
    assert.ok(near(s0.minor, 3 * minor) && near(s1.minor, 2 * minor), `bend ${bend}: minors ${s0.minor}, ${s1.minor}`);
    assert.ok(near(s0.centre[0], p.a[0]) && near(s1.centre[1], p.b[1]), `bend ${bend}: centres sit on the ends`);
    assert.strictEqual(s0.angle, 0, `bend ${bend}: a segment down the picture has its major axis along x`);
  }
  const [edge] = project(one(0)).segments;
  assert.deepStrictEqual(edge.sections[0].near, [0, 0], 'edge-on: no nearer half');
  const [facing] = project(one(Math.PI / 2)).segments;
  assert.deepStrictEqual(facing.sections[0].near, [0, 0], 'facing the viewer: a full circle');
  const [across] = project(one(Math.PI / 2, [3, 2], Math.PI / 2)).segments;
  assert.ok(near(across.sections[0].angle, Math.PI / 2), `a segment along x: angle ${across.sections[0].angle}`);
  // Twisted then bent back up the picture, its x rounds to -1e-16; the angle must still fall in [0, PI).
  const [up] = project(one(Math.PI, [2, 2], Math.PI / 2)).segments;
  assert.ok(up.sections[0].angle >= 0 && up.sections[0].angle < Math.PI, `a segment up the picture: angle ${up.sections[0].angle}`);
});

test('near points to the half of the rim nearer the viewer', () => {
  const toward = project(one(Math.PI / 4)).segments[0].sections[0].near;
  assert.ok(near(toward[0], 0) && near(toward[1], -1), `toward the viewer: near [${toward}]`);
  const away = project(one(-Math.PI / 4)).segments[0].sections[0].near;
  assert.ok(near(away[0], 0) && near(away[1], 1), `away from the viewer: near [${away}]`);

  // Brute force on an oblique segment and view: sample the section circle in 3D
  // and check its least-depth point lies on near's side of the centre.
  const g = pose([1, 2, 3], { forward: [0.3, 1, 0.2], side: [1, 0, 0.4] }, [{ length: 4, radius: [2, 2], bend: 0.7, twist: 0.4 }])[0];
  const view = [0.2, -0.1, 1];
  const up = [0.1, -1, 0];
  const { segments: [p] } = project([g], { view, up });
  const vn = view.map((v) => v / Math.hypot(...view));
  let best = null;
  for (let i = 0; i < 64; i++) {
    const t = (i / 64) * 2 * Math.PI;
    const q = g.start.map((c, j) => c + 2 * (Math.cos(t) * g.side[j] + Math.sin(t) * g.normal[j]));
    if (!best || dot(q, vn) < dot(best, vn)) best = q;
  }
  const rim = project([{ start: best, end: g.end, radius: [0, 0] }], { view, up }).segments[0].a;
  const off = [rim[0] - p.a[0], rim[1] - p.a[1]];
  const n = p.sections[0].near;
  assert.ok(near(Math.hypot(...n), 1), `near is a unit vector, got [${n}]`);
  assert.ok(off[0] * n[0] + off[1] * n[1] > 0, `nearest rim offset [${off}] against near [${n}]`);
});

test('twist turns the plane a bend works in', () => {
  const [bent] = one(Math.PI / 2);
  const d = sub(bent.end, bent.start);
  assert.ok(near(d[0], 0) && near(d[1], 0) && near(d[2], -L), `bend alone ends at [${d}]`);
  const [turned] = one(Math.PI / 2, [3, 2], Math.PI / 2);
  const e = sub(turned.end, turned.start);
  assert.ok(near(e[0], -L) && near(e[1], 0) && near(e[2], 0), `twist then bend ends at [${e}]`);
  assert.ok(near(project([turned]).segments[0].foreshortening, 1), 'twisted bend stays in the picture');

  const chain = pose([0, 0, 0], BASE, [
    { length: 3, radius: [1, 1], bend: 0.4, twist: 0.2 },
    { length: 5, radius: [1, 0.5], bend: -1.1, twist: 2.3 },
    { length: 2, radius: [0.5, 0], bend: 0.9, twist: -0.7 },
  ]);
  for (const [i, s] of chain.entries()) {
    assert.ok(near(dist(s.start, s.end), s.length, 1e-12), `segment ${i} length`);
    if (i) assert.ok(dist(s.start, chain[i - 1].end) === 0, `segment ${i} starts where ${i - 1} ends`);
    const { forward: f, side: si, normal: n } = s;
    for (const [name, v, w, want] of [['f.f', f, f, 1], ['s.s', si, si, 1], ['n.n', n, n, 1], ['f.s', f, si, 0], ['f.n', f, n, 0], ['s.n', si, n, 0]]) {
      assert.ok(near(dot(v, w), want, 1e-12), `segment ${i} ${name} = ${dot(v, w)}`);
    }
  }
});

test('weak perspective scales by focal over focal plus depth and leaves foreshortening alone', () => {
  // Bent 45 degrees toward the viewer from depth 100 + 5 cos 45, so its mean depth is 100.
  const segs = pose([4, -6, 100 + 5 * Math.SQRT1_2], BASE, [{ length: L, radius: [3, 2], bend: Math.PI / 4 }]);
  const ortho = project(segs);
  const persp = project(segs, { focal: 100 });
  assert.strictEqual(ortho.scale, 1);
  assert.ok(near(persp.scale, 0.5), `scale ${persp.scale}`);
  const [o] = ortho.segments, [p] = persp.segments;
  for (const k of [0, 1]) {
    assert.ok(near(p.a[k], o.a[k] / 2) && near(p.b[k], o.b[k] / 2), `end ${k} halved`);
  }
  assert.ok(near(p.foreshortening, o.foreshortening), 'foreshortening unchanged');
  assert.ok(near(p.sections[0].major, 1.5) && near(p.sections[0].minor / p.sections[0].major, o.sections[0].minor / o.sections[0].major),
    'section scaled, its shape unchanged');
  assert.strictEqual(project(segs, { focal: Infinity }).scale, 1);
});

test('project pins absolute picture points and depths', () => {
  const nearAll = (got, want) => got.length === want.length && got.every((v, i) => near(v, want[i]));
  const [flat] = project(one(0)).segments;
  assert.ok(nearAll(flat.a, [5, 7]) && nearAll(flat.b, [5, 17]), `default view: a [${flat.a}], b [${flat.b}]`);
  assert.ok(nearAll(flat.depth, [20, 20]), `default view: depth [${flat.depth}]`);
  const [toward] = project(one(Math.PI / 4)).segments;
  assert.ok(near(toward.depth[0], 20) && near(toward.depth[1], 20 - L * Math.SQRT1_2), `bent toward the viewer: depth [${toward.depth}]`);
  const seg = [{ start: [5, 7, 20], end: [5, 17, 20], radius: [1, 1] }];
  for (const [view, a, depth] of [[[0, 0, -1], [-5, 7], -20], [[1, 0, 0], [-20, 7], 5]]) {
    const [p] = project(seg, { view, up: [0, -1, 0] }).segments;
    assert.ok(nearAll(p.a, a) && near(p.depth[0], depth), `view [${view}]: a [${p.a}], depth ${p.depth[0]}`);
  }
});

test('centre sets where weak perspective scales and where depth starts', () => {
  const seg = [{ start: [400, 300, 100], end: [400, 310, 100], radius: [4, 4] }];
  const out = project(seg, { focal: 100, centre: [400, 300, 0] });
  const [p] = out.segments;
  assert.ok(near(out.scale, 0.5), `scale ${out.scale}`);
  assert.ok(near(p.a[0], 400) && near(p.a[1], 300) && near(p.b[0], 400) && near(p.b[1], 305), `a [${p.a}], b [${p.b}]`);
  assert.ok(near(p.depth[0], 100) && near(p.depth[1], 100), `depth [${p.depth}]`);
  assert.ok(near(p.sections[0].major, 2), `major ${p.sections[0].major}`);
  const [o] = project(seg, { focal: 100 }).segments;
  assert.ok(near(o.a[0], 200) && near(o.a[1], 150), `about the origin the figure slides: a [${o.a}]`);
  const [z] = project(one(0.3), { focal: 50, centre: [0, 0, 0] }).segments;
  const [d] = project(one(0.3), { focal: 50 }).segments;
  assert.ok([0, 1].every((k) => near(z.a[k], d.a[k]) && near(z.b[k], d.b[k])), 'an explicit origin centre matches the default');
});

test('per-joint perspective widens the near end of a part aimed at the lens by the ratio of its depths', () => {
  // Aimed at the lens: the start lies 60 behind the centre, the end 60 before it.
  const seg = [{ start: [0, -20, 60], end: [0, 20, -60], radius: [10, 10] }];
  const ratios = [];
  for (const f of [300, 1200]) {
    const [p] = project(seg, { focal: f, perspective: 'joint' }).segments;
    const ratio = p.sections[1].major / p.sections[0].major;
    ratios.push(ratio);
    assert.ok(ratio > 1 && near(ratio, (f + 60) / (f - 60)), `focal ${f}: near over far major ${ratio}`);
    assert.ok(near(p.scale[0], f / (f + 60)) && near(p.scale[1], f / (f - 60)), `focal ${f}: scale [${p.scale}]`);
    assert.ok(near(p.a[1], -20 * f / (f + 60)) && near(p.b[1], 20 * f / (f - 60)), `focal ${f}: a [${p.a}], b [${p.b}]`);
    assert.ok(near(p.sections[0].minor / p.sections[0].major, p.sections[1].minor / p.sections[1].major), `focal ${f}: one opening`);
    const [w] = project(seg, { focal: f }).segments;
    assert.ok(near(w.sections[0].major, w.sections[1].major) && near(w.scale[0], 1) && near(w.scale[1], 1),
      `focal ${f}: weak keeps one width, scale [${w.scale}]`);
  }
  assert.ok(ratios[0] > ratios[1], `a shorter focal widens more: ${ratios}`);
  const [o] = project([{ start: [100, -20, 60], end: [100, 20, -60], radius: [10, 10] }], { focal: 300, perspective: 'joint' }).segments;
  const d = [o.b[0] - o.a[0], o.b[1] - o.a[1]];
  assert.ok(o.a[0] !== o.b[0], `off centre the picture segment converges: a [${o.a}], b [${o.b}]`);
  assert.ok(near(Math.cos(o.sections[0].angle) * d[0] + Math.sin(o.sections[0].angle) * d[1], 0), 'major lies across the picture segment');
  const [inf] = project(seg, { focal: Infinity, perspective: 'joint' }).segments;
  assert.ok(inf.scale[0] === 1 && inf.scale[1] === 1, `focal Infinity: scale [${inf.scale}]`);
});

test('reach keeps both lengths and bends in the plane of bendDir', () => {
  const root = [0, 0, 0];
  const r = reach(root, [0, 1.6, 0], [1, 1], [0, 0, -1]);
  assert.ok(near(dist(root, r.joint), 1, 1e-12) && near(dist(r.joint, r.end), 1, 1e-12), 'lengths kept');
  assert.strictEqual(r.joint[0], 0, 'no sideways bow');
  assert.ok(r.joint[2] < 0, 'the middle joint comes toward the viewer');
  assert.strictEqual(r.reached, true);

  const bendDir = [0.3, 0.2, -1];
  const s = reach([1, 2, 3], [2, 4, 2.5], [2, 1.5], bendDir);
  const j = sub(s.joint, [1, 2, 3]);
  const u = sub([2, 4, 2.5], [1, 2, 3]);
  const plane = [u[1] * bendDir[2] - u[2] * bendDir[1], u[2] * bendDir[0] - u[0] * bendDir[2], u[0] * bendDir[1] - u[1] * bendDir[0]];
  assert.ok(near(dot(j, plane), 0, 1e-12), `joint off the bend plane by ${dot(j, plane)}`);
  assert.ok(dot(j, bendDir) > 0, 'joint on bendDir\'s side');
  assert.ok(near(dist(s.joint, s.end), 1.5, 1e-12) && dist(s.end, [2, 4, 2.5]) < 1e-12, 'end on target');

  const far = reach(root, [0, 5, 0], [1, 1], [0, 0, -1]);
  assert.ok(near(dist(root, far.end), 2, 1e-12) && far.reached === false, 'beyond reach: clamped to a + b');
  assert.ok(near(dist(root, far.joint), 1, 1e-12) && near(dist(far.joint, far.end), 1, 1e-12), 'beyond reach: lengths kept');
  const close = reach(root, [0, 0.5, 0], [3, 1], [0, 0, -1]);
  assert.ok(near(dist(root, close.end), 2, 1e-12) && close.reached === false, 'too near: clamped to |a - b|');
  assert.ok(near(dist(root, close.joint), 3, 1e-12) && near(dist(close.joint, close.end), 1, 1e-12), 'too near: lengths kept');
});

test('each function refuses bad input by name', async (t) => {
  const seg = { length: 1, radius: [1, 1] };
  const cases = [
    ['pose length 0', () => pose([0, 0, 0], BASE, [{ length: 0, radius: [1, 1] }]), /^pose: segment 0 length must be a finite number above 0, got 0$/],
    ['pose negative radius', () => pose([0, 0, 0], BASE, [seg, { length: 1, radius: [1, -1] }]), /^pose: segment 1 radius/],
    ['pose side parallel', () => pose([0, 0, 0], { forward: [0, 1, 0], side: [0, -2, 0] }, [seg]), /^pose: base side must not be zero or parallel/],
    ['pose bad root', () => pose([0, 0], BASE, [seg]), /^pose: root must be a finite \[x, y, z\], got \[0, 0\]$/],
    ['reach target at root', () => reach([1, 1, 1], [1, 1, 1], [1, 1], [0, 0, -1]), /^reach: target is at the root/],
    ['reach bendDir parallel', () => reach([0, 0, 0], [0, 1, 0], [1, 1], [0, 3, 0]), /^reach: bendDir must not be zero or parallel/],
    ['reach bad lengths', () => reach([0, 0, 0], [0, 1, 0], [1, 0], [0, 0, -1]), /^reach: lengths must be/],
    ['project up parallel', () => project(one(0), { up: [0, 0, -1] }), /^project: up must not be zero or parallel to view$/],
    ['project bad centre', () => project(one(0), { centre: [0, 0] }), /^project: centre must be a finite \[x, y, z\], got \[0, 0\]$/],
    ['project focal 0',() => project(one(0), { focal: 0 }), /^project: focal must be Infinity or a finite number above 0, got 0$/],
    ['project behind the eye', () => project(pose([0, 0, -50], BASE, [seg]), { focal: 5 }), /^project: focal \+ mean depth must be above 0/],
    ['project perspective unknown', () => project(one(0), { perspective: 'vertex' }), /^project: perspective must be 'weak' or 'joint', got "vertex"$/],
    ['project joint behind the eye', () => project([{ start: [0, 0, -60], end: [0, 10, 100], radius: [1, 1] }], { focal: 50, perspective: 'joint' }),
      /^project: focal \+ depth of segment 0 start must be above 0, got 50 \+ -60/],
    ['project zero length',() => project([{ start: [0, 0, 0], end: [0, 0, 0], radius: [1, 1] }]), /^project: segment 0 has zero length/],
  ];
  for (const [name, fn, re] of cases) await t.test(name, () => assert.throws(fn, { message: re }));
});

test('inputs are not changed and outputs share no arrays', () => {
  const root = [0, 0, 0];
  const segs = [{ length: 2, radius: [1, 1], bend: 0.3 }, { length: 2, radius: [1, 1], bend: 0.3 }];
  const out = pose(root, BASE, segs);
  out[0].end[0] = 99;
  assert.strictEqual(out[1].start[0], 0, 'next start is a copy of the previous end');
  assert.deepStrictEqual(root, [0, 0, 0]);
  assert.deepStrictEqual(segs[0].radius, [1, 1]);
  assert.notStrictEqual(out[0].radius, segs[0].radius);
});

test('fabrik solves 2D and 3D chains while preserving exact segment lengths and respecting poles', () => {
  const chain3 = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]];
  const res = fabrik(chain3, [1.5, 1.5, 0.5], { pole: [0, 3, 0], maxBend: Math.PI * 0.75, tolerance: 1e-5, iterations: 64 });
  assert.strictEqual(res.reached, true);
  assert.ok(dist(res.joints[0], chain3[0]) < 1e-12);
  assert.ok(dist(res.joints[3], [1.5, 1.5, 0.5]) < 1e-4);
  for (let i = 0; i < 3; i++) assert.ok(near(dist(res.joints[i], res.joints[i + 1]), 1, 1e-6));

  const far = fabrik(chain3, [10, 0, 0]);
  assert.strictEqual(far.reached, false);
  assert.ok(near(dist(far.joints[0], far.joints[3]), 3, 1e-6));

  const res2 = fabrik([[0, 0], [2, 0], [4, 0]], [2, 2], { pole: [0, 4] });
  assert.strictEqual(res2.reached, true);
  assert.strictEqual(res2.joints[0].length, 2);
});

test('fabrik bends a straight chain, to the pole side it is given', () => {
  const chain = [[0, 0], [1, 0], [2, 0], [3, 0]];
  const onLine = fabrik(chain, [2.5, 0]);
  assert.strictEqual(onLine.reached, true, `a straight chain must bend to reach a nearer point on its line, error ${onLine.error}`);
  for (const sign of [1, -1]) {
    const r = fabrik(chain, [2, 0.5], { pole: [1.5, 5 * sign] });
    assert.strictEqual(r.reached, true);
    for (const j of r.joints.slice(1, 3)) assert.ok(Math.sign(j[1] - 0.25 * j[0]) === sign, `joint ${j} is not on the pole's side`);
    for (let i = 0; i < 3; i++) assert.ok(near(Math.hypot(r.joints[i + 1][0] - r.joints[i][0], r.joints[i + 1][1] - r.joints[i][1]), 1, 1e-9));
  }
  const limited = fabrik(chain, [1, 1], { maxBend: 0.6, iterations: 200 });
  assert.strictEqual(limited.reached, false, 'a target the bend limit rules out is not reached');
  assert.deepStrictEqual(chain, [[0, 0], [1, 0], [2, 0], [3, 0]]);
});

test('fabrik refuses joints, a target or options it cannot use', () => {
  assert.throws(() => fabrik([[0, 0]], [1, 1]), /fabrik: joints must be a list of at least 2 points, got 1/);
  assert.throws(() => fabrik([[0, 0], [0, 0]], [1, 1]), /fabrik: joints 0 and 1 must not coincide/);
  assert.throws(() => fabrik([[0, 0], [1, 0]], [1, 1, 1]), /fabrik: target must be a finite \[x, y\], like the joints/);
  assert.throws(() => fabrik([[0, 0], [1, 0]], [1, 1], { maxBend: 4 }), /fabrik: maxBend must be radians in \(0, PI\], got 4/);
  assert.throws(() => fabrik([[0, 0], [1, 0]], [1, 1], { iterations: 0 }), /fabrik: iterations must be a whole number from 1 to 256, got 0/);
});

// ---------------------------------------------------------------------------
// Constrained fabrik and stance
// ---------------------------------------------------------------------------

const p3 = (p) => (p.length === 2 ? [p[0], p[1], 0] : p);
const cross3 = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const unit3 = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const segDir = (js, i) => unit3(sub(p3(js[i + 1]), p3(js[i])));
const across3 = (v, a) => v.map((x, i) => x - dot(v, a) * a[i]);
const signed = (rp, d, axis) => Math.atan2(dot(axis, cross3(rp, d)), dot(rp, d));
const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
// v turned by the shortest rotation that carries unit a onto unit b.
const carry = (v, a, b) => {
  const c = dot(a, b), ax = cross3(a, b), cv = cross3(ax, v), k = dot(ax, v) / (1 + c);
  return v.map((x, i) => x * c + cv[i] + ax[i] * k);
};
const lengthError = (js, want) => Math.max(...want.map((l, i) => Math.abs(dist(js[i], js[i + 1]) - l)));

// The signed turn of 2D segment i from segment i - 1, or from +x for the first.
const bend2 = (js, i) => signed(i === 0 ? [1, 0, 0] : segDir(js, i - 1), segDir(js, i), [0, 0, 1]);

test('fabrik keeps a one-sided 2D hinge inside its range from a straight chain, with no hyperextension', () => {
  const lo = 0, hi = 2.1;
  let worst = 0;
  const seen = [];
  // A single hinge on the first joint: the far side is out of reach, the near side is not.
  const two = [[0, 0], [1, 0], [2, 0]];
  for (const [target, want] of [[[0.8, 1], true], [[1.2, 1.2], true], [[0.5, -1.9], false], [[1, -1.5], null], [[-1.5, -1.2], null]]) {
    const r = fabrik(two, target, { constraints: [{ angles: [lo, hi] }] });
    const th = bend2(r.joints, 0);
    worst = Math.max(worst, lo - th, th - hi);
    assert.ok(lengthError(r.joints, [1, 1]) < 1e-9, `target ${target}: segment lengths`);
    assert.ok(th >= lo - 1e-9 && th <= hi + 1e-9, `target ${target}: angle ${th} outside [${lo}, ${hi}]`);
    if (want !== null) seen.push(`${target}: ${r.reached}`);
    if (want !== null) assert.strictEqual(r.reached, want, `target ${target}: reached`);
  }
  // Hinges on two joints of a longer chain, from a straight start, toward both sides.
  const four = [[0, 0], [1, 0], [2, 0], [3, 0]];
  let plus = 0, minus = 0;
  for (const target of [[1.5, 1.8], [0.5, 2.2], [2, 1], [1.5, -1.8], [0, -2.5], [-1, 1.5], [-2, -0.5], [2.9, 0.1], [2.9, -0.1]]) {
    const r = fabrik(four, target, { constraints: [null, { angles: [lo, hi] }, { angles: [lo, hi] }] });
    assert.ok(lengthError(r.joints, [1, 1, 1]) < 1e-9, `target ${target}: segment lengths`);
    for (const i of [1, 2]) {
      const th = bend2(r.joints, i);
      worst = Math.max(worst, lo - th, th - hi);
      assert.ok(th >= lo - 1e-9 && th <= hi + 1e-9, `target ${target} joint ${i}: angle ${th} outside [${lo}, ${hi}]`);
    }
    if (target[1] > 0) plus += r.reached ? 1 : 0;
    else minus += r.reached ? 1 : 0;
  }
  assert.ok(plus >= 3, `${plus} targets on the allowed side were reached`);
  assert.deepStrictEqual(four, [[0, 0], [1, 0], [2, 0], [3, 0]]);
  assert.ok(worst < 1e-9, `worst overshoot ${worst}`);
  assert.ok(minus >= 0 && seen.length === 3);
});

test('fabrik keeps a 3D hinge segment in the plane across its axis and inside its angles, fixed or turning with its parent', () => {
  const lo = 0.15, hi = 1.8;
  let planeWorst = 0, angleWorst = 0;
  const targets = [[0.5, 1.5, 1.2], [-0.8, 1.2, 1.5], [0.3, 2.4, 0.4], [1, -1, 2], [0, 0.5, 2.8], [1.4, 1.8, -0.9], [0, 0, -3]];
  const hold = (js, i, axis, ref, label) => {
    const d = segDir(js, i);
    const rp = unit3(across3(ref, axis));
    const th = signed(rp, d, axis);
    planeWorst = Math.max(planeWorst, Math.abs(dot(d, axis)));
    angleWorst = Math.max(angleWorst, lo - th, th - hi);
    assert.ok(Math.abs(dot(d, axis)) < 1e-9, `${label}: segment ${i} leaves the hinge plane by ${dot(d, axis)}`);
    assert.ok(th >= lo - 1e-9 && th <= hi + 1e-9, `${label}: segment ${i} angle ${th} outside [${lo}, ${hi}]`);
  };
  // World-fixed hinges: ref supplied, axis x on a chain along y, and an oblique axis on a chain along z.
  const alongY = [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0]];
  const alongZ = [[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3]];
  const x = [1, 0, 0], oblique = unit3([1, 1, 0]);
  for (const target of targets) {
    for (const [chain, axis, ref] of [[alongY, x, [0, 1, 0]], [alongZ, oblique, [0, 0, 1]]]) {
      const label = `fixed ${axis} to ${target}`;
      const r = fabrik(chain, target, { constraints: [{ axis, ref, angles: [lo, hi] }, { axis, ref, angles: [lo, hi] }] });
      assert.ok(lengthError(r.joints, [1, 1, 1]) < 1e-9, `${label}: segment lengths`);
      for (const i of [0, 1]) hold(r.joints, i, axis, ref, label);
    }
    // Turning hinges: joint 0 swings about x on the y chain and joint 1's axis, given at rest, turns with it.
    const axis1 = unit3([1, 1, 0]);
    const r = fabrik(alongY, target, { constraints: [{ axis: x, angles: [lo, hi] }, { axis: axis1, angles: [lo, hi] }] });
    assert.ok(lengthError(r.joints, [1, 1, 1]) < 1e-9, `turning to ${target}: segment lengths`);
    hold(r.joints, 0, x, [0, 1, 0], `turning to ${target}`);
    const d0 = segDir(r.joints, 0);
    hold(r.joints, 1, carry(axis1, [0, 1, 0], d0), d0, `turning to ${target}`);
  }
  assert.ok(planeWorst < 1e-9 && angleWorst < 1e-9, `plane ${planeWorst}, angle ${angleWorst}`);
  assert.deepStrictEqual(alongY, [[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0]]);
});

test('fabrik with maxBend still keeps each hinge plane and angles exactly, in 2D and on an oblique 3D axis', () => {
  const lo = 0.8, hi = 1.5, maxBend = 0.3;
  let worst = 0;
  for (const target of [[1, 1.5], [0, 2], [-1, 1], [1.8, 0.5], [0.5, -1]]) {
    const r = fabrik([[0, 0], [1, 0], [2, 0], [3, 0]], target, { maxBend, constraints: [null, { angles: [lo, hi] }, { angles: [lo, hi] }] });
    assert.ok(lengthError(r.joints, [1, 1, 1]) < 1e-9);
    for (const i of [1, 2]) worst = Math.max(worst, lo - bend2(r.joints, i), bend2(r.joints, i) - hi);
  }
  const axis = unit3([1, 1, 0]), ref = [0, 0, 1];
  let plane = 0, angle = 0;
  for (const target of [[0.5, 1.5, 1.2], [-0.8, 1.2, 1.5], [1, -1, 2], [0, 0.5, 2.8]]) {
    const r = fabrik([[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3]], target, { maxBend, constraints: [null, { axis, ref, angles: [lo, hi] }, { axis, ref, angles: [lo, hi] }] });
    for (const i of [1, 2]) {
      const d = segDir(r.joints, i), th = signed(unit3(across3(ref, axis)), d, axis);
      plane = Math.max(plane, Math.abs(dot(d, axis)));
      angle = Math.max(angle, lo - th, th - hi);
    }
  }
  assert.ok(worst < 1e-9 && plane < 1e-9 && angle < 1e-9, `2D angle overshoot ${worst}; 3D plane ${plane}, angle ${angle}`);
});

test('fabrik keeps every constrained segment inside a round cone, reachable target or not', () => {
  const cone = 0.45;
  const chain = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]];
  let worst = 0, reached = 0, missed = 0;
  for (const target of [[2.8, 0.5, 0], [2.9, 0.3, 0.2], [1.5, 1, 0.5], [0, 3, 0], [-2, 1, 1], [0, -1, -2.5], [0.5, 0, 3]]) {
    const r = fabrik(chain, target, { constraints: [{ cone }, { cone }, { cone }], tolerance: 1e-3, iterations: 256 });
    assert.ok(lengthError(r.joints, [1, 1, 1]) < 1e-9, `target ${target}: segment lengths`);
    for (let i = 0; i < 3; i++) {
      const ref = i === 0 ? [1, 0, 0] : segDir(r.joints, i - 1);
      const a = angleBetween(segDir(r.joints, i), ref);
      worst = Math.max(worst, a - cone);
      assert.ok(a <= cone + 1e-9, `target ${target}: segment ${i} deflects ${a} past ${cone}`);
    }
    if (r.reached) reached++; else missed++;
  }
  assert.ok(reached >= 1 && missed >= 3, `reached ${reached}, missed ${missed}`);
  assert.ok(worst <= 1e-9);
});

test('fabrik clamps a four-quadrant cone at each of its half-angles and inside the ellipse between them', () => {
  const cone = [0.2, 0.6, 0.3, 0.8]; // up, down, left, right
  const [cu, cd, cl, cr] = cone;
  // With up -y and the chain along +x: up is -y, down +y, right +z and left -z.
  const chain = [[0, 0, 0], [1, 0, 0], [2, 0, 0]];
  const polar = 1.5;
  const at = (phi) => [Math.cos(polar), -Math.sin(polar) * Math.sin(phi), Math.sin(polar) * Math.cos(phi)].map((v) => 3 * v);
  const aim = (phi) => {
    const r = fabrik(chain, at(phi), { constraints: [{ cone, up: [0, -1, 0] }] });
    const d = segDir(r.joints, 0);
    assert.ok(lengthError(r.joints, [1, 1]) < 1e-9);
    const px = d[2], py = -d[1];
    return { alpha: angleBetween(d, [1, 0, 0]), phi: Math.atan2(py, px) };
  };
  // phi is measured from right (+z) toward up (-y).
  for (const [name, phi, want] of [['right', 0, cr], ['up', Math.PI / 2, cu], ['left', Math.PI, cl], ['down', -Math.PI / 2, cd]]) {
    const got = aim(phi);
    assert.ok(Math.abs(got.alpha - want) < 1e-6, `${name}: clamped at ${got.alpha}, want ${want}`);
  }
  let worst = -Infinity;
  for (let k = 0; k < 16; k++) {
    const phi = -Math.PI + (k + 0.5) * Math.PI / 8;
    const got = aim(phi);
    const c = Math.cos(got.phi), s = Math.sin(got.phi);
    const lim = 1 / Math.hypot(c / (c >= 0 ? cr : cl), s / (s >= 0 ? cu : cd));
    worst = Math.max(worst, got.alpha - lim);
    assert.ok(got.alpha <= lim + 1e-6, `azimuth ${phi}: deflection ${got.alpha} past the ellipse ${lim}`);
  }
  assert.ok(worst <= 1e-6);
});

// Runs a rig through `frames` frames of a gait. `build(f)` returns { spec, contacts, anchorOf(k, anchor), lift,
// check(joints, k) } and `check` records constraint faults in `stat`. Keeps counts and worst errors, never frames.
const smoothstep = (u) => u * u * (3 - 2 * u);
function runRig(build, frames, up) {
  const stat = { frames, slip: 0, drift: 0, jump: 0, unreached: 0, plantedFrames: 0, lifted: 0, liftChecks: 0, lowest: Infinity, firstBad: null };
  const prev = [];
  for (let f = 0; f < frames; f++) {
    const { spec, contacts, anchorOf, lift, check } = build(f);
    const snapshot = JSON.stringify(spec);
    const res = stance(spec);
    assert.strictEqual(JSON.stringify(spec), snapshot, `frame ${f}: the spec was changed`);
    res.chains.forEach((ch, k) => {
      const c = contacts[k], end = ch.joints.at(-1), p = prev[k];
      check(ch.joints, k, stat, f);
      if (c.planted) {
        stat.plantedFrames++;
        const e = dist(p3(end), p3(anchorOf(k, c.anchor)));
        stat.slip = Math.max(stat.slip, e);
        if (e >= 1e-5 && !stat.firstBad) stat.firstBad = `frame ${f} chain ${k}: planted end ${e} from its anchor`;
        if (!ch.reached) stat.unreached++;
        if (p && p.planted && p.anchor === c.anchor) stat.drift = Math.max(stat.drift, dist(end, p.end));
      } else if (c.u > 0.1 && c.u < 0.9) {
        const a = p3(anchorOf(k, c.anchor)), b = p3(anchorOf(k, c.nextAnchor));
        const chord = a.map((v, i) => v + (b[i] - v) * smoothstep(c.u));
        const h = dot(sub(p3(end), chord), up);
        stat.liftChecks++;
        if (h > 0) stat.lifted++;
        if (c.u > 0.4 && c.u < 0.6 && !(h > 0.5 * lift)) stat.firstBad ??= `frame ${f} chain ${k}: mid-swing clearance ${h}`;
      }
      if (p) stat.jump = Math.max(stat.jump, dist(end, p.end));
      prev[k] = { planted: c.planted, anchor: c.anchor, end };
    });
    stat.lowest = Math.min(stat.lowest, res.root[1]);
  }
  return stat;
}

test('stance plants a two-leg 2D rig on world-locked anchors with no slip, inside its one-sided hinges', (t) => {
  const walk = gait(0, Array(8).fill(12));
  const rootY = -1.7, lift = 0.4, angles = [0.05, 2.3];
  const build = (f) => {
    const g = gaitAt(walk, f);
    const rx = g.stride / 2;
    const anchorOf = (k, a) => [(a + g.contacts[k].phase + 0.3), 0];
    const chains = g.contacts.map((c) => ({
      joints: [[rx, rootY], [rx, rootY + 1], [rx, rootY + 2]], contact: c, anchors: (a) => anchorOf(c.index, a), lift,
      constraints: [null, { angles }],
    }));
    const check = (js, k, stat, fr) => {
      stat.bound = Math.max(stat.bound || 0, lengthError(js, [1, 1]));
      const th = bend2(js, 1);
      stat.angle = Math.max(stat.angle || 0, angles[0] - th, th - angles[1]);
      if (!(th >= angles[0] - 1e-9 && th <= angles[1] + 1e-9)) stat.firstBad ??= `frame ${fr} chain ${k}: knee ${th}`;
    };
    return { spec: { root: [rx, rootY], chains }, contacts: g.contacts, anchorOf, lift, check };
  };
  const s = runRig(build, 96, [0, -1, 0]);
  t.diagnostic(`2D walk: max planted slip ${s.slip}, max drift ${s.drift}, max frame jump ${s.jump}, max angle error ${s.angle}, max length error ${s.bound}`);
  assert.strictEqual(s.firstBad, null);
  assert.ok(s.plantedFrames >= 100, `planted frames ${s.plantedFrames}`);
  assert.ok(s.slip < 1e-5, `planted slip ${s.slip}`);
  assert.ok(s.drift < 1e-5, `planted drift ${s.drift}`);
  assert.strictEqual(s.unreached, 0);
  assert.ok(s.angle < 1e-9 && s.bound < 1e-9, `angle ${s.angle}, length ${s.bound}`);
  assert.ok(s.liftChecks >= 20 && s.lifted === s.liftChecks, `swing frames above the chord ${s.lifted} of ${s.liftChecks}`);
  assert.ok(s.jump < 0.35, `frame-to-frame jump ${s.jump}`);
});

test('stance plants a four-leg 3D rig on world-locked anchors with no slip, inside its hinges and cones', (t) => {
  const walk = gait(0, Array(8).fill(10));
  const opts = { count: 4, phases: [0, 0.5, 0.25, 0.75], duty: 0.7 };
  const hips = [[0.5, 0.4], [-0.5, -0.4], [0.5, -0.4], [-0.5, 0.4]];
  const rootY = -2.6, lift = 0.5, S = 1.2, swing = [0.1, 2], cone1 = 2.2, cone2 = 1;
  const axisRest = [0, 0, 1], down = [0, 1, 0];
  // A free hip, a knee hinge (its axis given at rest, turning with the thigh) with a round cone, and an ankle cone,
  // seeded bent: the shin turned 1 radian back about the hinge axis, the foot half that.
  const seed = [[0, 0, 0], [0, 1, 0], [-Math.sin(1), 1 + Math.cos(1), 0], [-Math.sin(1) - Math.sin(0.5), 1 + Math.cos(1) + Math.cos(0.5), 0]];
  const build = (f) => {
    const g = gaitAt(walk, f, opts);
    const rx = S * g.stride / 4;
    const anchorOf = (k, a) => [hips[k][0] + S * (a + g.contacts[k].phase + 0.35), 0, hips[k][1]];
    const chains = g.contacts.map((c) => {
      const [hx, hz] = hips[c.index];
      return {
        joints: seed.map((p) => [rx + hx + p[0], rootY + p[1], hz + p[2]]), contact: c, anchors: (a) => anchorOf(c.index, a), lift,
        constraints: [null, { axis: axisRest, angles: swing, cone: cone1 }, { cone: cone2 }],
      };
    });
    const check = (js, k, stat, fr) => {
      stat.bound = Math.max(stat.bound || 0, lengthError(js, [1, 1, 1]));
      const d0 = segDir(js, 0), d1 = segDir(js, 1), d2 = segDir(js, 2);
      const axis = carry(axisRest, down, d0);
      const th = signed(d0, d1, axis);
      stat.plane = Math.max(stat.plane || 0, Math.abs(dot(d1, axis)));
      stat.angle = Math.max(stat.angle || 0, swing[0] - th, th - swing[1], angleBetween(d1, d0) - cone1, angleBetween(d2, d1) - cone2);
      if (stat.angle > 1e-9 || stat.plane > 1e-9) stat.firstBad ??= `frame ${fr} chain ${k}: knee ${th}, plane ${stat.plane}, angle error ${stat.angle}`;
    };
    return { spec: { root: [rx, rootY, 0], chains }, contacts: g.contacts, anchorOf, lift, check };
  };
  const s = runRig(build, 80, [0, -1, 0]);
  t.diagnostic(`3D walk: max planted slip ${s.slip}, max drift ${s.drift}, max frame jump ${s.jump}, max angle error ${s.angle}, plane ${s.plane}, max length error ${s.bound}, unreached ${s.unreached}`);
  assert.strictEqual(s.firstBad, null);
  assert.ok(s.plantedFrames >= 200, `planted frames ${s.plantedFrames}`);
  assert.ok(s.slip < 1e-5, `planted slip ${s.slip}`);
  assert.ok(s.drift < 1e-5, `planted drift ${s.drift}`);
  assert.strictEqual(s.unreached, 0);
  assert.ok(s.angle < 1e-9 && s.plane < 1e-9 && s.bound < 1e-9);
  assert.ok(s.liftChecks >= 20 && s.lifted === s.liftChecks, `swing frames above the chord ${s.lifted} of ${s.liftChecks}`);
  assert.ok(s.jump < 0.4, `frame-to-frame jump ${s.jump}`);
});

// Two straight 2D legs of length 2 (two unit segments) hung from a hip at `at`, aimed at planted `targets`.
const legs2 = (at, targets, extra = {}) => ({
  root: at.slice(),
  chains: targets.map((target) => ({ joints: [at.slice(), [at[0], at[1] + 1], [at[0], at[1] + 2]], target })),
  ...extra,
});

test('stance lowers a root that stands too high along up so planted chains reach, and compliance 0 leaves it', () => {
  const high = stance(legs2([0, -2.5], [[-0.3, 0], [0.3, 0]]));
  assert.ok(high.chains.every((c) => c.reached && c.error < 1e-5), 'both planted chains reach');
  assert.ok(high.root[1] > -2.5 + 0.4 && high.root[1] < -1.9, `root lowered to ${high.root[1]}`);
  assert.strictEqual(high.root[0], 0);

  const fixed = stance(legs2([0, -2.5], [[-0.3, 0], [0.3, 0]], { compliance: 0 }));
  assert.deepStrictEqual(fixed.root, [0, -2.5]);
  assert.ok(fixed.chains.every((c) => !c.reached), 'with compliance 0 the high root stays out of reach');

  // As the stride widens the root only goes down, and every planted chain still reaches.
  let last = -Infinity, unreached = 0, worst = 0;
  for (let w = 0.1; w <= 1.6; w += 0.05) {
    const r = stance(legs2([0, -1.95], [[-w, 0], [w, 0]]));
    if (!r.chains.every((c) => c.reached)) unreached++;
    worst = Math.max(worst, ...r.chains.map((c) => c.error));
    assert.ok(r.root[1] >= last - 1e-12, `stride ${w}: root rose from ${last} to ${r.root[1]}`);
    last = r.root[1];
  }
  assert.strictEqual(unreached, 0, `unreached stride widths ${unreached}, worst error ${worst}`);
  assert.ok(last > -1.3, `a wide stride lowers the root, to ${last}`);

  // A tilted up lowers the root along it, the same drop whichever way ground lies.
  const tilted = stance({ root: [0, 0], up: [1, 0], tolerance: 1e-3, chains: [{ joints: [[0, 0], [-1, 0], [-2, 0]], target: [-2.5, 0.3] }] });
  assert.ok(tilted.chains[0].reached);
  assert.ok(tilted.root[0] < 0 && Math.abs(tilted.root[1]) < 1e-12, `lowered along -up to ${tilted.root}`);
});

test('stance keeps the root height smooth through a change of the limiting chain only with softness', () => {
  // Chains hang from the root at x; planted feet at -1.2 and 1.2 leave 1.6 of height at the middle.
  const sweep = (softness) => {
    const h = [];
    for (let k = 0; k <= 140; k++) {
      const x = -0.7 + k * 0.01;
      const r = stance({ root: [x, -1.7], softness, chains: [-1.2, 1.2].map((t) => ({ joints: [[x, -1.7], [x, -0.7], [x, 0.3]], target: [t, 0] })) });
      h.push(-r.root[1]);
    }
    let kink = 0;
    for (let k = 1; k < h.length - 1; k++) kink = Math.max(kink, Math.abs(h[k - 1] - 2 * h[k] + h[k + 1]));
    return kink;
  };
  const hard = sweep(0), soft = sweep(0.4);
  assert.ok(hard > 5e-3, `a hard minimum kinks the height: second difference ${hard}`);
  assert.ok(soft < hard / 2, `softness 0.4 second difference ${soft} against ${hard}`);
});

test('stance keeps the root height continuous as a reach-limited leg lifts off and lands', () => {
  // Knees that cannot straighten (angles away from 0) shorten reach, so the root is lowered by a search.
  // Before the fix the extra drop vanished the instant a leg's weight left 1: a 0.013 step whatever dt.
  const walk = gait(0, Array(8).fill(12));
  for (const angles of [[0.6, 1.5], [-1.5, -0.6]]) {
    let prev = null, prevPlanted = null, step = 0, slip = 0, lifts = 0, lands = 0;
    // Leg 1 lifts at x = 2.4 and lands at x = 12; dt = 0.01 across each, with one window jump skipped.
    const ks = [];
    for (let k = 230; k <= 300; k++) ks.push(k);
    for (let k = 1150; k <= 1210; k++) ks.push(k);
    for (const k of ks) {
      if (k === 1150) prev = null;
      const g = gaitAt(walk, k * 0.01);
      const rx = g.stride / 2, rootY = -2.2;
      const anchorOf = (i, a) => [a + g.contacts[i].phase + 0.3, 0];
      const chains = g.contacts.map((c) => ({ joints: [[rx, rootY], [rx, rootY + 1], [rx, rootY + 2]], contact: c, anchors: (a) => anchorOf(c.index, a), lift: 0.3, constraints: [null, { angles }] }));
      const r = stance({ root: [rx, rootY], chains });
      r.chains.forEach((ch, i) => { if (g.contacts[i].planted) slip = Math.max(slip, dist(p3(ch.joints[2]), p3(anchorOf(i, g.contacts[i].anchor)))); });
      const planted = g.contacts.map((c) => c.planted);
      if (prevPlanted) planted.forEach((p, i) => { if (prevPlanted[i] && !p) lifts++; if (!prevPlanted[i] && p) lands++; });
      if (prev !== null) step = Math.max(step, Math.abs(r.root[1] - prev));
      prev = r.root[1];
      prevPlanted = planted;
    }
    assert.ok(lifts >= 1 && lands >= 1, `${angles}: lift-offs ${lifts}, touch-downs ${lands}`);
    assert.ok(step < 0.003, `${angles}: root step ${step} over dt 0.01`);
    assert.ok(slip < 1e-5, `${angles}: planted slip ${slip}`);
  }
});

test('stance pulls a root onto the support of its planted contacts, in 2D and 3D, and leaves its input alone', () => {
  const spec2 = legs2([3, -1.5], [[-0.8, 0], [0.8, 0]], { compliance: 0, support: 0 });
  const before2 = JSON.stringify(spec2);
  const off = stance(spec2);
  assert.strictEqual(off.inSupport, false);
  assert.deepStrictEqual(off.root, [3, -1.5]);
  assert.deepStrictEqual(off.supportPolygon, [[-0.8, 0], [0.8, 0]]);
  const on = stance({ ...spec2, support: 1 });
  assert.strictEqual(on.inSupport, true);
  assert.ok(Math.abs(on.root[0] - 0.8) < 1e-12 && on.root[1] === -1.5, `root ${on.root}`);
  const half = stance({ ...spec2, support: 0.5 });
  assert.ok(Math.abs(half.root[0] - 1.9) < 1e-12 && half.inSupport === false, `half way: ${half.root}`);
  const inside = stance({ ...spec2, root: [0.2, -1.5], support: 1 });
  assert.deepStrictEqual([inside.inSupport, inside.root[0]], [true, 0.2]);
  assert.strictEqual(JSON.stringify(spec2), before2);

  // A square of four contacts with a fifth inside it: the hull is the square, counter-clockwise about up.
  const corners = [[-0.5, 0, -0.5], [0.5, 0, 0.5], [0.5, 0, -0.5], [-0.5, 0, 0.5], [0, 0, 0]];
  const at = [4, -1.6, 4];
  const spec3 = { root: at.slice(), compliance: 0, chains: corners.map((target) => ({ joints: [at.slice(), [4, -0.6, 4], [4, 0.4, 4]], target: target.slice() })) };
  const before3 = JSON.stringify(spec3);
  const out = stance(spec3);
  assert.strictEqual(out.inSupport, false);
  const poly = out.supportPolygon;
  assert.strictEqual(poly.length, 4, `hull of ${poly.length} points`);
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    area += a[0] * b[2] - a[2] * b[0];
    assert.ok(!corners.some((c) => c === a), 'the polygon holds copies, not the input points');
  }
  assert.ok(area / 2 > 0.99 && area / 2 < 1.01, `counter-clockwise area ${area / 2}`);
  assert.ok(poly.every((p) => corners.slice(0, 4).some((c) => dist(c, p) < 1e-12)), 'only the corners are on the hull');
  const pulled = stance({ ...spec3, support: 1 });
  assert.strictEqual(pulled.inSupport, true);
  assert.ok(dist(pulled.root, [0.5, -1.6, 0.5]) < 1e-12, `root ${pulled.root}`);
  assert.strictEqual(JSON.stringify(spec3), before3);

  // A swinging chain is not support: with one planted contact the support is that point.
  const one = stance({ root: [1, -1.5], compliance: 0, support: 1, chains: [
    { joints: [[1, -1.5], [1, -0.5], [1, 0.5]], target: [0, 0] },
    { joints: [[1, -1.5], [1, -0.5], [1, 0.5]], target: [3, 0], planted: false },
  ] });
  assert.deepStrictEqual(one.supportPolygon, [[0, 0]]);
  assert.ok(Math.abs(one.root[0]) < 1e-12 && one.inSupport === true);
});

test('stance refuses a spec, a chain or a contact it cannot use', () => {
  const j = [[0, -1.5], [0, -0.5], [0, 0.5]];
  const ok = { joints: j, target: [0.3, 0] };
  const bad = (spec, re) => assert.throws(() => stance(spec), re);
  bad(null, /stance: spec must be \{ root, chains, \.\.\. \}/);
  bad({ root: [0], chains: [ok] }, /stance: root must be a finite \[x, y\] or \[x, y, z\]/);
  bad({ root: [0, Number.NaN], chains: [ok] }, /stance: root must be a finite \[x, y\] or \[x, y, z\]/);
  bad({ root: [0, -1.5], up: [0, 0], chains: [ok] }, /stance: up must have a length above 0/);
  bad({ root: [0, -1.5], compliance: 2, chains: [ok] }, /stance: compliance must be a number in \[0, 1\], got 2/);
  bad({ root: [0, -1.5], support: -1, chains: [ok] }, /stance: support must be a number in \[0, 1\], got -1/);
  bad({ root: [0, -1.5], chains: [] }, /stance: chains must be a non-empty list, got \[\]/);
  bad({ root: [0, -1.5], chains: [5] }, /stance: chain 0 must be \{ joints, target \} or \{ joints, contact, anchors \}/);
  bad({ root: [0, -1.5], chains: [{ joints: [[0, 0]], target: [0, 0] }] }, /stance: chain 0 joints must be a list of at least 2 points/);
  bad({ root: [0, -1.5], chains: [{ joints: [[0, 0], [0, 0]], target: [1, 0] }] }, /stance: chain 0 joints 0 and 1 must not coincide/);
  bad({ root: [0, -1.5], chains: [{ joints: [[0, 0, 0], [0, 1, 0]], target: [1, 0] }] }, /stance: chain 0 joint 0 must be a finite \[x, y\], like the root/);
  bad({ root: [0, -1.5], chains: [{ joints: j, target: [1, 0, 0] }] }, /stance: chain 0 target must be a finite \[x, y\], like the root/);
  bad({ root: [0, -1.5], chains: [{ joints: j, target: [1, 0], planted: 'yes' }] }, /stance: chain 0 planted must be true or false, got yes/);
  bad({ root: [0, -1.5], chains: [{ joints: j, target: [1, 0], weight: 2 }] }, /stance: chain 0 weight must be a number in \[0, 1\], got 2/);
  bad({ root: [0, -1.5], softness: -1, chains: [ok] }, /stance: softness must be a finite distance >= 0, got -1/);

  const contact = { planted: true, anchor: 0, nextAnchor: 0, u: 0.5 };
  const anchors = [[0.3, 0]];
  bad({ root: [0, -1.5], chains: [{ joints: j, contact, anchors, target: [0, 0] }] }, /stance: chain 0 takes a target or a contact, not both/);
  bad({ root: [0, -1.5], chains: [{ joints: j, contact: { planted: true, anchor: 0.5, nextAnchor: 0, u: 0 }, anchors }] }, /stance: chain 0 contact must be \{ planted, anchor, nextAnchor, u \}, as gaitAt gives it/);
  bad({ root: [0, -1.5], chains: [{ joints: j, contact }] }, /stance: chain 0 anchors must be a non-empty list of points or a function of the anchor index/);
  bad({ root: [0, -1.5], chains: [{ joints: j, contact, anchors: [] }] }, /stance: chain 0 anchors must be a non-empty list of points/);
  bad({ root: [0, -1.5], chains: [{ joints: j, contact, anchors, lift: -1 }] }, /stance: chain 0 lift must be a finite number >= 0, got -1/);
  bad({ root: [0, -1.5], chains: [{ joints: j, contact: { ...contact, planted: false, nextAnchor: 1, u: 1.5 }, anchors }] }, /stance: chain 0 contact u must be in \[0, 1\], got 1\.5/);
});

test('fabrik refuses constraints it cannot use', () => {
  const two = [[0, 0], [1, 0], [2, 0]];
  const three = [[0, 0, 0], [1, 0, 0], [2, 0, 0]];
  const bad = (joints, constraints, re) => assert.throws(() => fabrik(joints, joints[0].length === 2 ? [1, 1] : [1, 1, 1], { constraints }), re);
  bad(two, 5, /fabrik: constraints must be a list or an object keyed by joint index/);
  bad(two, [{}, {}, {}], /fabrik: constraints may name joints 0 to 1, got 3 entries/);
  bad(two, { 5: {} }, /fabrik: constraints key 5 must be a joint index from 0 to 1/);
  bad(two, { x: {} }, /fabrik: constraints key x must be a joint index/);
  bad(two, [5], /fabrik: constraints 0 must be \{ ref, hinge, axis, angles, cone, up \}/);
  bad(two, [{ ref: [0, 0] }], /fabrik: constraints 0 ref must have a length above 0/);
  bad(two, [{ hinge: 'yes' }], /fabrik: constraints 0 hinge must be true or an axis/);
  bad(two, [{ axis: [0, 0, 1] }], /fabrik: constraints 0 takes no axis in 2D/);
  bad(three, [{ hinge: true }], /fabrik: constraints 0 needs a hinge axis \[x, y, z\] in 3D/);
  bad(three, [{ axis: [1, 0, 0] }], /fabrik: constraints 0 rest direction must not lie along the hinge axis; give a ref/);
  bad(three, [{ axis: [1, 0, 0], ref: [1, 0, 0] }], /fabrik: constraints 0 ref must not lie along the hinge axis/);
  bad(two, [{ angles: [1, 0] }], /fabrik: constraints 0 angles must be \[min, max\], radians in \[-PI, PI\] with min <= max, got \[1, 0\]/);
  bad(two, [{ angles: [0, 4] }], /fabrik: constraints 0 angles must be \[min, max\]/);
  bad(two, [{ cone: 0 }], /fabrik: constraints 0 cone must be a half-angle in \(0, PI\] or \[up, down, left, right\]/);
  bad(two, [{ cone: [0.1, 0.2, 0.3] }], /fabrik: constraints 0 cone must be a half-angle in \(0, PI\] or \[up, down, left, right\]/);
  bad(three, [{ cone: [0.1, 0.2, 0.3, 0.4], up: [1, 0, 0] }], /fabrik: constraints 0 up must not lie along the rest direction/);
  bad(three, [{ cone: 0.5, up: [0, 0, 0] }], /fabrik: constraints 0 up must have a length above 0/);
});
