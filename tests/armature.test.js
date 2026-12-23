'use strict';

// Contracts of the depth armature: foreshortening, section ellipses, the rim
// half nearer the viewer, twist against bend, weak and per-joint perspective,
// the reach, constrained chains and stance; and closed volumes: their outline,
// what shows of a curve and of a ball in a recess, each against the tests' own
// closed form and dense sight lines.

const test = require('node:test');
const assert = require('node:assert');

const { pose, reach, project, fabrik, stance, volumeOutline, trace, recess, chainOutline } = require('../core/armature.js');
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

test('fabrik holds maxBend and the pole when the end already touches the target', () => {
  // An arm of 100 and 90 with its hand `d` from its shoulder, its elbow on one side.
  const arm = (d, side) => {
    const x = (100 ** 2 + d ** 2 - 90 ** 2) / (2 * d);
    return [[0, 0], [x, side * Math.sqrt(100 ** 2 - x ** 2)], [d, 0]];
  };
  const bend = ([a, b, c]) => Math.acos(((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / 9000);
  const pole = [50, 500], maxBend = 2.5;
  for (let d = 20; d <= 180; d += 10) {
    const free = bend(arm(d, 1)) <= maxBend;
    for (const side of [1, -1]) {
      const r = fabrik(arm(d, side), [d, 0], { pole, maxBend });
      assert.ok(bend(r.joints) <= maxBend + 1e-9, `hand at ${d}: the elbow bends ${bend(r.joints)}, past ${maxBend}`);
      assert.ok(r.joints[1][1] > 0, `hand at ${d}: the elbow is off the pole's side`);
      assert.strictEqual(r.reached, free, `hand at ${d}: a target is reached only inside the limit`);
      // The elbow does not jump when the target leaves the hand.
      if (free) assert.ok(dist(r.joints[1], fabrik(arm(d, side), [d + 1e-4, 0], { pole, maxBend }).joints[1]) < 1e-2, `hand at ${d}: the elbow jumps`);
    }
  }
  assert.ok(dist(fabrik([[0, 0, 0], [60, 0, 80], [120, 0, 0]], [120, 0, 0], { pole: [60, 500, 0] }).joints[1], [60, 80, 0]) < 1e-9, 'in 3D the elbow turns to the pole');
  const planted = stance({ root: [0, 0], chains: [{ joints: [[0, 0], [60, -80], [120, 0]], target: [120, 0], pole: [60, 500] }], compliance: 0 });
  assert.ok(planted.chains[0].joints[1][1] > 0, 'the knee of a foot planted where it stands is on the pole\'s side');
  // A pose that breaks no limit is its own answer, straight at any angle or folded back on its line.
  const poses = Array.from({ length: 24 }, (_, k) => [0, 100, 190].map((r) => [r * Math.cos(k * 0.26), r * Math.sin(k * 0.26)]));
  for (const pose of [...poses, [[0, 0], [60, 80], [120, 0]], [[0, 0], [100, 0], [10, 0]]]) {
    const r = fabrik(pose, pose[2], { pole, maxBend: pose[2][0] === 10 ? null : maxBend });
    assert.ok(r.reached && r.iterations === 0, `${pose[2]}: ${r.iterations} passes, error ${r.error}`);
    r.joints.forEach((j, i) => assert.ok(dist(j, pose[i]) < 1e-9, `${pose[2]}: joint ${i} moved to ${j}`));
  }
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

// ---------------------------------------------------------------------------
// Closed volumes
// ---------------------------------------------------------------------------
// The oracle below shares no code with core/armature.js: its own rotation
// matrices, its own closed form (two sections, so the profile is a smoothstep),
// points found by bisection, normals by differences, and dense sight lines.

const DEG = Math.PI / 180;
const times = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const apply = (A, v) => A.map((row) => dot(row, v));
const flip = (A) => [0, 1, 2].map((j) => A.map((row) => row[j]));
const plus = (p, q, k = 1) => p.map((v, i) => v + k * q[i]);

/** The matrix of a turn: pitch first, then roll, then yaw. */
function turnMatrix({ yaw = 0, pitch = 0, roll = 0 } = {}) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll), cy = Math.cos(yaw), sy = Math.sin(yaw);
  return times([[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]], times([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], [[1, 0, 0], [0, cp, sp], [0, -sp, cp]]));
}

/** The oracle's own closed form of a volume of two sections, in the world. */
function model({ sections: [a, b], round, swells = [], at = [0, 0, 0], turn = {} }) {
  const M = turnMatrix(turn), back = flip(M);
  const mix = (y) => {
    const t = Math.min(1, Math.max(0, (y - a.y) / (b.y - a.y)));
    const e = 3 * t ** 2 - 2 * t ** 3;
    const blend = (p, q) => (1 - e) * p + e * q;
    const [sa, sb] = [a.shift || [0, 0], b.shift || [0, 0]];
    const W0 = blend(a.half[0], b.half[0]), D0 = blend(a.half[1], b.half[1]);
    let Wn = W0, Wp = W0, Dn = D0, Dp = D0;
    for (const s of swells) {
      const t2 = Math.min(1, ((y - s.y) / s.spread) ** 2);
      const side = s.side || [0, 0];
      const f = 1 - 2 * t2 + t2 * t2;
      if (side[0] <= 0) Wn += s.by[0] * f;
      if (side[0] >= 0) Wp += s.by[0] * f;
      if (side[1] <= 0) Dn += s.by[1] * f;
      if (side[1] >= 0) Dp += s.by[1] * f;
    }
    return { Wn, Wp, Dn, Dp, p: blend(a.power || 2, b.power || 2), x: blend(sa[0], sb[0]), z: blend(sa[1], sb[1]) };
  };
  // Below 0 inside and 0 on the surface.
  const value = ([x, y, z]) => {
    const s = mix(y);
    const W = x < s.x ? s.Wn : s.Wp, D = z < s.z ? s.Dn : s.Dp;
    const cap = Math.max(0, (a.y - y) / round[0], (y - b.y) / round[1]);
    return (Math.abs((x - s.x) / W) ** s.p + Math.abs((z - s.z) / D) ** s.p) ** (2 / s.p) + cap ** 2 - 1;
  };
  const toLocal = (w) => apply(back, plus(w, at, -1));
  const toWorld = (p) => plus(apply(M, p), at);
  const gradient = (p) => {
    const h = 1e-5;
    return unit3([0, 1, 2].map((k) => {
      const e = [0, 0, 0];
      e[k] = h;
      return value(plus(p, e)) - value(plus(p, e, -1));
    }));
  };
  // The surface point at an angle and height, found by bisection out from the section's middle.
  const spot = (around, y, out = 0) => {
    const s = mix(y);
    const sx = Math.sin(around), sz = -Math.cos(around);
    const W = sx < 0 ? s.Wn : s.Wp, D = sz < 0 ? s.Dn : s.Dp;
    const ray = (r) => [s.x + W * r * sx, y, s.z + D * r * sz];
    let lo = 0, hi = 2;
    for (let k = 0; k < 60; k++) {
      const r = (lo + hi) / 2;
      if (value(ray(r)) < 0) lo = r; else hi = r;
    }
    const p = ray(lo);
    const n = gradient(p);
    return { world: toWorld(plus(p, n, out)), normal: apply(M, n), local: plus(p, n, out) };
  };
  const size = Math.max(a.half[0], a.half[1], b.half[0], b.half[1]) + (b.y - a.y) / 2 + Math.max(...round);
  return { value: (w) => value(toLocal(w)), spot, toLocal, toWorld, size, low: a.y - round[0], high: b.y + round[1], M };
}

/** The oracle's own camera: the picture of a world point, and the sight line of a picture point. */
function camera({ view = [0, 0, 1], up = [0, -1, 0], focal = Infinity, centre = [0, 0, 0], perspective = 'weak' } = {}, at = [0, 0, 0]) {
  const V = unit3(view);
  const R = cross3(V, unit3(across3(up, V)));
  const D = cross3(V, R);
  const joint = focal !== Infinity && perspective === 'joint';
  const k0 = focal === Infinity ? 1 : focal / (focal + dot(sub(at, centre), V));
  const eye = joint ? plus(centre, V, -focal) : null;
  const c = [dot(centre, R), dot(centre, D)];
  const picture = (w) => {
    const depth = dot(sub(w, centre), V);
    const k = joint ? focal / (focal + depth) : k0;
    return { at: [c[0] + k * (dot(w, R) - c[0]), c[1] + k * (dot(w, D) - c[1])], depth, scale: k };
  };
  // The point of a sight line nearest the plane through \`centre\`, and the way it goes into the picture.
  const line = ([x, y]) => {
    if (joint) {
      const on = plus(plus(centre, R, x - c[0]), D, y - c[1]);
      return { from: on, dir: unit3(sub(on, eye)) };
    }
    const from = plus(plus(centre, R, (x - c[0]) / k0), D, (y - c[1]) / k0);
    return { from, dir: V };
  };
  const toEye = (w) => (joint ? { dir: unit3(sub(eye, w)), far: dist(eye, w) } : { dir: V.map((v) => -v), far: Infinity });
  return { picture, line, toEye };
}

/** The oracle's lowest value along a line: evenly dense samples, then thirds around the lowest dips. */
function dip(value, from, dir, t0, t1, n = 600) {
  const f = (t) => value(plus(from, dir, t));
  const step = (t1 - t0) / n;
  const v = Array.from({ length: n + 1 }, (_, i) => f(t0 + i * step));
  let best = Math.min(...v);
  for (let i = 0; i <= n; i++) {
    if (v[i] > 0.02 || (i > 0 && v[i - 1] < v[i]) || (i < n && v[i + 1] < v[i])) continue;
    let a = t0 + Math.max(0, i - 1) * step, b = t0 + Math.min(n, i + 1) * step;
    for (let k = 0; k < 40; k++) {
      const p = a + (b - a) / 3, q = b - (b - a) / 3;
      if (f(p) < f(q)) b = q; else a = p;
    }
    best = Math.min(best, f((a + b) / 2));
  }
  return best;
}

/** What the oracle says of a point standing \`out\` off the surface, and how close the call is. */
function stateOf(m, cam, around, y, out) {
  const s = m.spot(around, y, out);
  const { dir, far } = cam.toEye(s.world);
  const reachOut = Math.min(far, 4 * m.size);
  const near0 = out === 0 ? 1e-4 * m.size : 0; // a surface point starts just off itself
  const toward = dip(m.value, s.world, dir, near0, reachOut);
  const faces = dot(s.normal, dir);
  if (out === 0) return { state: faces <= 0 || toward < 0 ? 'hidden' : 'front', close: Math.min(Math.abs(faces), faces > 0 ? Math.abs(toward) : 1), at: cam.picture(s.world).at };
  const away = dip(m.value, s.world, dir, -4 * m.size, 0);
  return { state: toward < 0 ? 'hidden' : away < 0 ? 'front' : 'outside', close: Math.min(Math.abs(toward), toward < 0 ? 1 : Math.abs(away)), at: cam.picture(s.world).at };
}

const areaOf = (ring) => ring.reduce((sum, [x, y], i) => {
  const q = ring[(i + 1) % ring.length];
  return sum + (x * q[1] - q[0] * y) / 2;
}, 0);
const insideRing = (ring, [x, y]) => ring.reduce((odd, [x0, y0], i) => {
  const [x1, y1] = ring[(i + 1) % ring.length];
  return (y0 > y) !== (y1 > y) && x < x0 + ((y - y0) * (x1 - x0)) / (y1 - y0) ? !odd : odd;
}, false);
const toEdge = (ring, [x, y]) => {
  let best = Infinity;
  ring.forEach(([x0, y0], i) => {
    const [x1, y1] = ring[(i + 1) % ring.length];
    const ex = x1 - x0, ey = y1 - y0, l2 = ex * ex + ey * ey;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * ex + (y - y0) * ey) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - x0 - t * ex, y - y0 - t * ey));
  });
  return best;
};

/** Faults of an outline against the oracle's sight lines and surface samples; also how many lines were cast. */
function outlineFaults(volume, view, label) {
  const m = model(volume), cam = camera(view, volume.at);
  const ring = volumeOutline(volume, view);
  const faults = [];
  let lines = 0;
  const fine = 0.004 * m.size;
  if (!(areaOf(ring) > 0)) faults.push(`${label}: shoelace sum ${areaOf(ring)}`);
  for (let i = 0; i < ring.length; i += 9) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    for (const side of [1, -1]) {
      // With a positive sum the inside is at [-dy, dx].
      const at = [(p[0] + q[0]) / 2 - (side * fine * (q[1] - p[1])) / len, (p[1] + q[1]) / 2 + (side * fine * (q[0] - p[0])) / len];
      const inside = insideRing(ring, at);
      if (inside !== (side === 1) || toEdge(ring, at) < 0.9 * fine) continue; // beyond a corner of the outline
      const { from, dir } = cam.line(at);
      lines++;
      const low = dip(m.value, from, dir, -4 * m.size, 4 * m.size, 300);
      if ((low < 0) !== inside) faults.push(`${label}: a sight line ${inside ? 'inside' : 'outside'} edge ${i} at [${at}] has lowest value ${low}`);
    }
  }
  for (let j = 0; j <= 24; j++) {
    for (let i = 0; i < 24; i++) {
      const w = m.spot((i * Math.PI) / 12, m.low + ((m.high - m.low) * j) / 24).world;
      const { at } = cam.picture(w);
      if (!insideRing(ring, at) && toEdge(ring, at) > 0.002 * m.size) faults.push(`${label}: the surface reaches ${toEdge(ring, at)} outside the outline at [${at}]`);
    }
  }
  return { faults, lines, ring, m, cam };
}

const TURNS = [[0, 0, 0], [35, 25, 0], [70, -35, 20], [90, 0, 0], [125, 50, -30], [160, -60, 45], [180, 0, 15], [215, 30, 30], [250, -20, -50], [270, 0, 0], [300, 75, 10], [335, -80, 0]]
  .map(([yaw, pitch, roll]) => ({ yaw: yaw * DEG, pitch: pitch * DEG, roll: roll * DEG }));
const TAPER = { sections: [{ y: -20, half: [16, 22], power: 1.4, shift: [2, -5] }, { y: 25, half: [26, 14], power: 5, shift: [-3, 4] }], round: [14, 8] };
// A concave waist between two swells, seen past its own contour from above.
const WAIST = { sections: [{ y: -30, half: [9, 8] }, { y: 30, half: [9, 8] }], round: [10, 10], swells: [{ y: -26, spread: 24, by: [14, 16] }, { y: 26, spread: 22, by: [18, 12] }] };
const SEAM = { sections: [{ y: -25, half: [20, 24], power: 2.6 }, { y: 25, half: [17, 19], power: 2, shift: [0, 4] }], round: [16, 10], swells: [{ y: 6, spread: 12, by: [7, 2] }] };

test('an ellipsoid outline matches its closed-form ellipse through yaw, pitch and roll', () => {
  const axes = [30, 20, 12];
  const sections = [{ y: -1e-6, half: [30, 12] }, { y: 1e-6, half: [30, 12] }];
  let worst = 0, area = 0, first = null;
  for (let yaw = -180; yaw < 180; yaw += 30) {
    for (const [pitch, roll] of [[0, 0], [40, 0], [-40, 0], [0, 35], [0, -35], [25, -60], [-70, 20]]) {
      const turn = { yaw: yaw * DEG, pitch: pitch * DEG, roll: roll * DEG };
      const ring = volumeOutline({ sections, round: [20, 20], at: [5, -7, 3], turn });
      // The outline of the ellipsoid M diag(axes) is q . inv(K) q = 1, K the picture block of M diag(axes^2) M^T.
      const M = turnMatrix(turn);
      const K = (i, j) => axes.reduce((sum, a, k) => sum + M[i][k] * a * a * M[j][k], 0);
      const det = K(0, 0) * K(1, 1) - K(0, 1) ** 2;
      for (const [x, y] of ring) {
        const u = x - 5, v = y + 7;
        const e = Math.abs((K(1, 1) * u * u - 2 * K(0, 1) * u * v + K(0, 0) * v * v) / det - 1);
        if (e > worst) { worst = e; first = `yaw ${yaw} pitch ${pitch} roll ${roll}: [${x}, ${y}]`; }
      }
      area = Math.max(area, Math.abs(areaOf(ring) / (Math.PI * Math.sqrt(det)) - 1));
    }
  }
  assert.ok(worst < 1e-5, `off the ellipse by ${worst} at ${first}`);
  assert.ok(area < 2e-3, `area off by ${area}`);
});

test('the outline is the outer edge of dense superellipse surfaces through the whole turn', () => {
  const faults = [];
  let lines = 0;
  for (const [name, volume] of Object.entries({ TAPER, WAIST, SEAM })) {
    TURNS.forEach((turn, k) => {
      const view = k % 4 === 3 ? { focal: 150, perspective: 'joint', centre: [2, 1, 0], view: [0.2, 0.1, 1], up: [0.1, -1, 0] } : {};
      const r = outlineFaults({ ...volume, at: [4, -3, 6], turn }, view, `${name} turn ${k}`);
      faults.push(...r.faults);
      lines += r.lines;
    });
  }
  // Along each axis exactly: walls, contours and their crossings all seen edge-on.
  for (const volume of [WAIST, { sections: [{ y: -20, half: [12, 12], power: 8 }, { y: 20, half: [12, 12], power: 8 }], round: [4, 4] }]) {
    for (const turn of [{ pitch: Math.PI / 2 }, { pitch: -Math.PI / 2 }, { yaw: Math.PI / 2 }, { roll: Math.PI / 2 }]) {
      const r = outlineFaults({ ...volume, turn }, {}, `axis ${JSON.stringify(turn)}`);
      faults.push(...r.faults);
      lines += r.lines;
    }
  }
  assert.strictEqual(faults.length, 0, `${faults.length} faults in ${lines} sight lines, first: ${faults[0]}`);
  assert.ok(lines > 1500, `${lines} sight lines`);

  // This view has several contour loops: the surface falls into at least 4 regions by the way it faces.
  const volume = { ...WAIST, turn: { yaw: 0.4, pitch: 58 * DEG, roll: 0.2 } };
  const { faults: more, ring, m, cam } = outlineFaults(volume, {}, 'crossing');
  assert.strictEqual(more.length, 0, `${more.length} faults, first: ${more[0]}`);
  const N = 48, seen = new Set();
  const front = (i, j) => dot(m.spot((i * 2 * Math.PI) / N, m.low + ((m.high - m.low) * (j + 0.5)) / N).normal, cam.toEye([0, 0, 0]).dir) > 0;
  let regions = 0;
  for (let k = 0; k < N * N; k++) {
    if (seen.has(k)) continue;
    regions++;
    const stack = [k], want = front(k % N, Math.floor(k / N));
    seen.add(k);
    while (stack.length) {
      const c = stack.pop(), i = c % N, j = Math.floor(c / N);
      for (const [a, b] of [[(i + 1) % N, j], [(i + N - 1) % N, j], [i, j + 1], [i, j - 1]]) {
        const id = b * N + a;
        if (b >= 0 && b < N && !seen.has(id) && front(a, b) === want) { seen.add(id); stack.push(id); }
      }
    }
  }
  assert.ok(regions >= 4, `${regions} facing regions`);
  // A smooth solid's outline has a sharp inward corner only where two contours cross.
  const bends = ring.map((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length];
    const u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]];
    return Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
  });
  assert.ok(Math.min(...bends) < -0.4, `sharpest inward corner ${Math.min(...bends)}`);
});

test('a swell whose edge rounds to just past an end section keeps the steps beside it', () => {
  // 0.3 - 0.1 falls just below 0.2, and the mirrored 1.1 + 0.1 at or just past 1.2.
  assert.ok(0.3 - 0.1 < 0.2);
  for (const [y, a, b] of [[0.3, 0.2, 0.3], [1.1, 1.1, 1.2]]) {
    const run = (spread) => volumeOutline({ sections: [{ y: 0.2, half: [1, 1] }, { y: 1.2, half: [1, 1] }], round: [0.3, 0.3], swells: [{ y, spread, by: [0.3, 0.3] }] });
    const [edge, off] = [run(0.1), run(0.1000001)];
    const between = edge.filter((p) => p[0] > 0 && p[1] > a + 1e-4 && p[1] < b - 1e-4).length;
    assert.ok(between >= 15, `swell at ${y}: ${between} points between ${a} and ${b}`);
    assert.ok(Math.abs(areaOf(edge) - areaOf(off)) < 1e-5, `swell at ${y}: area ${areaOf(edge)} against ${areaOf(off)} for a spread 1e-7 wider`);
  }
});

test('an outline keeps its shape with ends far thinner, or a stack far longer, than its width', () => {
  // Seen from the front, ends this thin add nothing: the outline is the two profiles, a smoothstep
  // from 10 to 40 over 100, so its area is 100 * (10 + 40).
  for (const round of [1e-3, 1e-6, 1e-8]) {
    const ring = volumeOutline({ sections: [{ y: -50, half: [10, 10] }, { y: 50, half: [40, 10] }], round: [round, round] });
    assert.ok(Math.abs(areaOf(ring) / 5000 - 1) < 1e-3, `round ${round}: area ${areaOf(ring)}`);
    // At its end section the wall still faces straight out, so a point 5 off it keeps its height.
    const { points: [p] } = trace({ sections: [{ y: -50, half: [10, 10] }, { y: 50, half: [40, 10] }], round: [round, round] }, [[0, 50, 5]]);
    assert.ok(near(p.at[1], 50, 1e-6) && near(p.depth, -15, 1e-6), `round ${round}: 5 off the end section at [${p.at}], depth ${p.depth}`);
  }
  // Seen along its axis, a rod is a circle of radius 1 whatever its length.
  for (const length of [2, 1000, 50000, 200000]) {
    for (const pitch of [Math.PI / 2, -Math.PI / 2]) {
      const ring = volumeOutline({ sections: [{ y: -length / 2, half: [1, 1] }, { y: length / 2, half: [1, 1] }], turn: { pitch } });
      const far = Math.max(...ring.map((p) => Math.abs(Math.hypot(...p) - 1)));
      assert.ok(ring.length > 80 && far < 1e-3, `length ${length}: ${ring.length} points, off the circle by ${far}`);
    }
  }
});

test('a swell widens its chosen height in its chosen direction and stops at its spread', () => {
  const base = { sections: [{ y: -20, half: [10, 14] }, { y: 20, half: [10, 14] }], round: [10, 10] };
  for (const [by, y0, spread] of [[[6, 0], 4, 8], [[0, 5], -6, 10], [[3, 2], 17, 9]]) {
    for (const t of [0, 0.5, -0.5, 1, -1, 1.2]) {
      const y = y0 + t * spread;
      const cap = Math.max(0, (Math.abs(y) - 20) / 10);
      if (cap >= 1) continue;
      const add = Math.abs(t) < 1 ? (1 - t * t) ** 2 : 0, k = Math.sqrt(1 - cap * cap);
      const { points: [sideways, front] } = trace({ ...base, swells: [{ y: y0, spread, by }] }, [[Math.PI / 2, y], [0, y]]);
      assert.ok(near(sideways.at[0], (10 + by[0] * add) * k) && near(sideways.at[1], y), `by ${by} at ${t}: across ${sideways.at}`);
      assert.ok(near(front.depth, -(14 + by[1] * add) * k), `by ${by} at ${t}: depth ${front.depth}`);
    }
  }
});

test('a one-sided swell widens only its chosen half and leaves the opposite half unchanged', () => {
  const base = { sections: [{ y: -20, half: [10, 14], shift: [1, -2] }, { y: 20, half: [10, 14], shift: [1, -2] }], round: [10, 10] };
  const by = [5, 4], y0 = 2, spread = 9;
  for (const side of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, 1], [1, -1], [0, 0]]) {
    for (const t of [0, 0.5, -0.5, 1, -1, 1.2]) {
      const y = y0 + t * spread;
      const cap = Math.max(0, (Math.abs(y) - 20) / 10);
      if (cap >= 1) continue;
      const add = Math.abs(t) < 1 ? (1 - t * t) ** 2 : 0, k = Math.sqrt(1 - cap * cap);
      const { points: [negX, posX, negZ, posZ] } = trace(
        { ...base, swells: [{ y: y0, spread, by, side }] },
        [[-Math.PI / 2, y], [Math.PI / 2, y], [0, y], [Math.PI, y]],
      );
      const wantNegX = 1 - (10 + (side[0] <= 0 ? by[0] * add : 0)) * k;
      const wantPosX = 1 + (10 + (side[0] >= 0 ? by[0] * add : 0)) * k;
      const wantNegZ = -2 - (14 + (side[1] <= 0 ? by[1] * add : 0)) * k;
      const wantPosZ = -2 + (14 + (side[1] >= 0 ? by[1] * add : 0)) * k;
      assert.ok(near(negX.at[0], wantNegX, 1e-12), `side ${side} t ${t}: -x ${negX.at[0]}, want ${wantNegX}`);
      assert.ok(near(posX.at[0], wantPosX, 1e-12), `side ${side} t ${t}: +x ${posX.at[0]}, want ${wantPosX}`);
      assert.ok(near(negZ.depth, wantNegZ, 1e-12), `side ${side} t ${t}: -z ${negZ.depth}, want ${wantNegZ}`);
      assert.ok(near(posZ.depth, wantPosZ, 1e-12), `side ${side} t ${t}: +z ${posZ.depth}, want ${wantPosZ}`);
    }
  }
  // Omitted side matches explicit [0, 0] bit-for-bit.
  const omitted = volumeOutline({ ...base, swells: [{ y: y0, spread, by }], turn: { yaw: 0.7, pitch: -0.2 } });
  const both = volumeOutline({ ...base, swells: [{ y: y0, spread, by, side: [0, 0] }], turn: { yaw: 0.7, pitch: -0.2 } });
  assert.deepStrictEqual(omitted, both);

  // Normal stays continuous across the shift planes x = shift[0] and z = shift[1].
  for (const power of [2, 2.6]) {
    const smooth = {
      sections: [{ y: -20, half: [12, 14], power, shift: [1, -2] }, { y: 20, half: [14, 12], power, shift: [-1, 3] }],
      round: [8, 8],
      swells: [{ y: -4, spread: 10, by: [4, 5], side: [-1, -1] }, { y: 6, spread: 10, by: [3, 4], side: [1, 1] }],
    };
    const normalAt = (around, y) => {
      const { points: [a, b] } = trace(smooth, [[around, y, 0], [around, y, 1]]);
      return [b.at[0] - a.at[0], b.at[1] - a.at[1], b.depth - a.depth];
    };
    for (const seam of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      for (const y of [-4, 6]) {
        const a = normalAt(seam - 1e-5, y), b = normalAt(seam + 1e-5, y);
        assert.ok(near(Math.hypot(...a), 1, 1e-9) && dist(a, b) < 1e-3, `power ${power} around ${seam} y ${y}: normal jump ${dist(a, b)}`);
      }
    }
  }

  // Dense sight-line oracle agreement for outline, trace and recess on one-sided swells.
  const oneSided = {
    sections: [{ y: -25, half: [18, 22], power: 2.4, shift: [0, 3] }, { y: 25, half: [16, 18], power: 2, shift: [0, -2] }],
    round: [14, 10],
    swells: [{ y: -6, spread: 12, by: [5, 7], side: [0, -1] }, { y: 8, spread: 12, by: [6, 5], side: [-1, 1] }],
  };
  const faults = [];
  let traceWrong = 0, traceFirst = null;
  for (const [k, turn] of [TURNS[0], TURNS[1], TURNS[2], TURNS[3], TURNS[5], TURNS[9]].entries()) {
    const view = k === 3 ? { focal: 150, perspective: 'joint', centre: [2, 1, 0] } : {};
    const volume = { ...oneSided, at: [3, -2, 4], turn };
    faults.push(...outlineFaults(volume, view, `oneSided turn ${k}`).faults);
    const m = model(volume), cam = camera(view, volume.at);
    for (const out of [0, 4]) {
      for (const [around, y] of [[0, -6], [Math.PI, -6], [-Math.PI / 2, 8], [Math.PI / 2, 8], [0.9, 2]]) {
        const want = stateOf(m, cam, around, y, out);
        if (want.close <= 1e-5) continue;
        const got = trace(volume, [[around, y, out]], view).points[0].state;
        if (got !== want.state) { traceWrong++; traceFirst ??= `turn ${k} [${around},${y},${out}]: ${got}, want ${want.state}`; }
      }
    }
  }
  assert.strictEqual(faults.length, 0, `${faults.length} outline faults, first: ${faults[0]}`);
  assert.strictEqual(traceWrong, 0, `${traceWrong} trace mismatches, first: ${traceFirst}`);
  const spec = { centre: [8, -4, -14], radius: 7, lip: 0.6, rim: ALMOND };
  for (const turn of [{}, { yaw: 45 * DEG, pitch: -0.25 }]) {
    const r = recessFaults({ ...oneSided, turn }, spec, {}, `oneSided recess ${JSON.stringify(turn)}`);
    assert.strictEqual(r.wrong, 0, `${r.wrong} recess points differ, first ${r.first}`);
    assert.ok(Math.abs(r.area - r.oracleArea) < 0.02 * r.full, `area ${r.area}, oracle ${r.oracleArea}`);
  }
});

test('sections keep their sizes without overshoot and join their rounded ends smoothly', () => {
  const sections = [
    { y: -30, half: [10, 20], power: 2, shift: [0, 5] },
    { y: -10, half: [10, 8], power: 6, shift: [4, 5] },
    { y: 5, half: [25, 9], power: 1.3, shift: [4, -2] },
    { y: 40, half: [12, 30], power: 3, shift: [-6, -2] },
  ];
  const volume = { sections, round: [12, 7] };
  // [across, depth, power, shift x, shift z] read off four public surface points and one at 45 degrees.
  const read = (y) => {
    const { points: [r, l, f, b, d] } = trace(volume, [Math.PI / 2, -Math.PI / 2, 0, Math.PI, Math.PI / 4].map((a) => [a, y]));
    const across = (r.at[0] - l.at[0]) / 2, x = (r.at[0] + l.at[0]) / 2;
    const depth = (b.depth - f.depth) / 2, z = (b.depth + f.depth) / 2;
    return [across, depth, -Math.LN2 / Math.log((d.at[0] - x) / across), x, z];
  };
  const want = sections.map((s) => [...s.half, s.power, ...s.shift]);
  sections.forEach((s, i) => read(s.y).forEach((v, k) => assert.ok(near(v, want[i][k], 1e-7), `section ${i} channel ${k}: ${v}, want ${want[i][k]}`)));
  let over = 0, kink = 0;
  for (let i = 0; i < 3; i++) {
    let last = null, slope = null;
    for (let j = 0; j <= 40; j++) {
      const v = read(sections[i].y + ((sections[i + 1].y - sections[i].y) * j) / 40);
      v.forEach((x, k) => { over = Math.max(over, x - Math.max(want[i][k], want[i + 1][k]), Math.min(want[i][k], want[i + 1][k]) - x); });
      if (last) {
        const d = v.map((x, k) => x - last[k]);
        if (slope) d.forEach((x, k) => { kink = Math.max(kink, Math.abs(x - slope[k])); });
        slope = d;
      }
      last = v;
    }
  }
  assert.ok(over < 1e-6, `overshoot ${over}`);
  assert.ok(kink < 0.35, `largest second difference ${kink}`);

  const normalAt = (around, y) => {
    const { points: [a, b] } = trace(volume, [[around, y, 0], [around, y, 1]]);
    return [b.at[0] - a.at[0], b.at[1] - a.at[1], b.depth - a.depth];
  };
  for (const around of [0.3, 1.4, 2.9, -2]) {
    for (const y of [-30, 40, -10, 5]) {
      const a = normalAt(around, y - 1e-5), b = normalAt(around, y + 1e-5);
      assert.ok(near(Math.hypot(...a), 1, 1e-9) && dist(a, b) < 1e-3, `around ${around}, y ${y}: normal jumps by ${dist(a, b)}`);
    }
    assert.ok(Math.abs(normalAt(around, -30 - 1e-6)[1]) < 1e-3, 'the rounded end starts along the stack');
  }
  for (const [pole, y, shift] of [[-1, -42, [0, 5]], [1, 47, [-6, -2]]]) {
    const { points: [p] } = trace(volume, [[0.7, y]]);
    assert.ok(near(p.at[0], shift[0]) && near(p.at[1], y) && near(p.depth, shift[1]), `pole at [${p.at}], depth ${p.depth}`);
    assert.ok(dist(normalAt(0.7, y), [0, pole, 0]) < 1e-9, `pole normal [${normalAt(0.7, y)}]`);
  }
  // Half way up the first rounded end the section keeps sqrt(1 - 1/4) of its halves.
  assert.ok(near(read(-36)[0], 10 * Math.sqrt(0.75), 1e-7) && near(read(-36)[1], 20 * Math.sqrt(0.75), 1e-7));
  const round = trace({ sections }, [[0, -40], [0, 52]]).points;
  assert.ok(near(round[0].at[1], -40) && near(round[1].at[1], 52), 'a round left out is the smaller half of its end section');
});

test('a volume turns by pitch, then roll, then yaw about its pivot', () => {
  const ball = { sections: [{ y: -1e-6, half: [10, 10] }, { y: 1e-6, half: [10, 10] }], round: [10, 10] };
  const at = [100, 50, 7];
  const front = (turn, around = 0, y = 0) => {
    const { points: [p] } = trace({ ...ball, at, turn }, [[around, y]]);
    return [p.at[0] - 100, p.at[1] - 50, p.depth - 7];
  };
  const a = 0.3, b = 0.5, c = 0.7;
  const close = (got, want, what) => assert.ok(dist(got, want) < 1e-7, `${what}: [${got}], want [${want}]`);
  close(front({}), [0, 0, -10], 'at rest the front faces the viewer');
  close(front({}, Math.PI / 2), [10, 0, 0], 'a quarter turn around is toward +x');
  close(front({ pitch: a }), [0, -10 * Math.sin(a), -10 * Math.cos(a)], 'positive pitch turns the front up');
  close(front({ yaw: c }), [10 * Math.sin(c), 0, -10 * Math.cos(c)], 'positive yaw turns the front toward +x');
  close(front({ roll: b }, Math.PI / 2), [10 * Math.cos(b), 10 * Math.sin(b), 0], 'positive roll is clockwise on a canvas');
  // Pitch, then roll, then yaw, worked out by hand for the front point.
  const x = 10 * Math.sin(a) * Math.sin(b), y = -10 * Math.sin(a) * Math.cos(b), z = -10 * Math.cos(a);
  close(front({ pitch: a, roll: b, yaw: c }), [x * Math.cos(c) - z * Math.sin(c), y, x * Math.sin(c) + z * Math.cos(c)], 'all three');
});

test('trace matches dense sight lines for surface and standing-out points through the whole turn', () => {
  let wrong = 0, checked = 0, edges = 0, first = null;
  const count = {};
  const compare = (volume, view, q, want) => {
    const got = trace(volume, [q], view).points[0].state;
    checked++;
    count[`${q[2] > 0} ${want}`] = (count[`${q[2] > 0} ${want}`] || 0) + 1;
    if (got !== want) { wrong++; first ??= `[${q}] turn ${JSON.stringify(volume.turn)}: ${got}, want ${want}`; }
  };
  for (const [v, shape] of [TAPER, WAIST, SEAM].entries()) {
    TURNS.forEach((turn, k) => {
      const volume = { ...shape, turn, at: [1, 2, 3] };
      const view = (k + v) % 3 === 2 ? { focal: 160, perspective: 'joint' } : {};
      const m = model(volume), cam = camera(view, volume.at);
      for (const out of [0, 5]) {
        const y = shape.sections[0].y + ((k * 7 + v) % 11) * 4.3;
        const at = (around) => stateOf(m, cam, around, y, out);
        let last = null;
        for (let i = 0; i <= 8; i++) {
          const around = i * 0.79 + k;
          const here = at(around);
          if (here.close > 1e-5) compare(volume, view, [around, y, out], here.state);
          if (last && last.state !== here.state && i % 3 === 0) {
            // The oracle's own boundary, and the points just to either side of it.
            let lo = around - 0.79, hi = around;
            for (let s = 0; s < 30; s++) {
              const mid = (lo + hi) / 2;
              if (at(mid).state === last.state) lo = mid; else hi = mid;
            }
            for (const q of [lo - 1e-3, hi + 1e-3]) {
              const s = at(q);
              if (s.close > 1e-6) { compare(volume, view, [q, y, out], s.state); edges++; }
            }
          }
          last = here;
        }
      }
    });
  }
  assert.strictEqual(wrong, 0, `${wrong} of ${checked} points differ, first ${first}`);
  assert.ok(edges > 60, `${edges} points beside a boundary`);
  for (const key of ['false front', 'false hidden', 'true front', 'true hidden', 'true outside']) assert.ok(count[key] > 15, `${key}: ${count[key]}`);

  // Seams seen almost along the wall, where a sight line's samples are about 0.3 apart. The second
  // is narrower than that gap, so only samples across the swell itself find it.
  for (const spread of [0.9, 0.04]) {
    const volume = { sections: [{ y: -60, half: [20, 20] }, { y: 60, half: [20, 20] }], round: [20, 20], swells: [{ y: 0, spread, by: [2, 2] }], turn: { pitch: -1.5 } };
    const m = model(volume), cam = camera({});
    let found = 0;
    for (let i = 0; i < 40; i++) {
      const q = [0, 0.6 + spread + i, 0];
      const s = m.spot(...q);
      const { dir } = cam.toEye(s.world);
      const oracle = dip(m.value, s.world, dir, 1e-3, 200, 8000) < -1e-4;
      if (oracle) found++;
      assert.strictEqual(trace(volume, [q]).points[0].state, oracle ? 'hidden' : 'front', `spread ${spread}, point [${q}]`);
    }
    assert.ok(found > 5 && found < 35, `spread ${spread}: ${found} of 40 points behind the seam`);
  }
});

test('a thin part made by close sections hides what its sight lines cross', () => {
  // A rod of half 5 with a collar of half 50 at y 0, flat from -h to h or only a peak.
  // Seen from above, the sight line of a point on the front wall crosses y 0 at a known place.
  const collar = (h, flat) => [
    { y: -100, half: [5, 5] }, { y: -2 * h, half: [5, 5] },
    ...(flat ? [-h, h] : [0]).map((y) => ({ y, half: [50, 50] })),
    { y: 2 * h, half: [5, 5] }, { y: 100, half: [5, 5] },
  ];
  let points = 0, wrong = 0, covered = 0, shown = 0, first = null;
  for (const h of [1e-4, 0.02, 0.1, 0.3, 2]) {
    for (const flat of [true, false]) {
      for (const pitch of [-1.4, -1.2, -0.8]) {
        const volume = { sections: collar(h, flat), round: [5, 5], turn: { pitch } };
        for (let y = 5; y < 95; y += 3) {
          const z = 5 + y / Math.tan(-pitch); // how far in front of the axis the sight line crosses y 0
          if (Math.abs(z - 50) < 2) continue;
          const want = z < 50 ? 'hidden' : 'front';
          const got = trace(volume, [[0, y]]).points[0].state;
          points++;
          if (got !== want) { wrong++; first ??= `h ${h} flat ${flat} pitch ${pitch} y ${y}: ${got}, want ${want}`; }
        }
        // A ball set in the wall with every sight line through the collar, and steeper than its opening is tall.
        for (let y = 10; y < 30; y += 5) {
          const { rings } = recess(volume, { centre: [0, y, -5], radius: 2, rim: [[-0.8, -0.6], [0.8, -0.6], [0.8, 0.6], [-0.8, 0.6]] });
          covered++;
          if (rings.length) { shown++; first ??= `h ${h} flat ${flat} pitch ${pitch}: the ball at y ${y} shows`; }
        }
      }
    }
  }
  assert.ok(wrong === 0 && shown === 0, `${wrong} of ${points} points differ and ${shown} of ${covered} covered balls show, first ${first}`);
  assert.ok(points > 700 && covered === 120, `${points} points, ${covered} balls`);
});

test('a swell hides a surface point whose normal faces the viewer', () => {
  // A straight wall seen from steeply above, and a point of it under a swell.
  const volume = { sections: [{ y: -40, half: [12, 12] }, { y: 40, half: [12, 12] }], round: [6, 6], swells: [{ y: 0, spread: 8, by: [6, 6] }], turn: { pitch: -70 * DEG } };
  const q = [0, 10];
  for (const view of [{}, { focal: 200, perspective: 'joint' }]) {
    const m = model(volume), cam = camera(view);
    const s = m.spot(...q), { dir } = cam.toEye(s.world);
    assert.ok(dot(s.normal, dir) > 0.2, `the point faces the viewer, ${dot(s.normal, dir)}`);
    assert.ok(dip(m.value, s.world, dir, 1, 100) < -0.05, 'the swell is in the way');
    assert.strictEqual(trace(volume, [q], view).points[0].state, 'hidden');
    assert.strictEqual(trace({ ...volume, swells: [] }, [q], view).points[0].state, 'front', 'without the swell it shows');
    assert.strictEqual(trace(volume, [[0, 34]], view).points[0].state, 'front', 'clear of the swell it shows');
  }
});

test('a standing-out curve breaks the outline, then hides behind it at exact crossings', () => {
  const pairs = new Set();
  let worst = 0, where = null, crossings = 0;
  const sides = new Set();
  for (let yaw = -180; yaw < 180; yaw += 20) {
    for (const [shape, pitch] of [[SEAM, 10], [WAIST, 35]]) {
      const volume = { ...shape, turn: { yaw: yaw * DEG, pitch: pitch * DEG, roll: 0.1 } };
      const m = model(volume), cam = camera({});
      for (const out of [0, 6]) {
        const curve = [[2.2, -20, out], [3.4, -4, out], [5.1, 14, out]];
        const r = trace(volume, curve);
        const at = (u) => {
          const i = u < 1 ? 0 : 1, t = u - i;
          return stateOf(m, cam, ...curve[i].map((v, k) => v + (curve[i + 1][k] - v) * t));
        };
        assert.deepStrictEqual(r.runs[0].points[0], r.points[0].at);
        assert.deepStrictEqual(r.runs.at(-1).points.at(-1), r.points.at(-1).at);
        let u = 0;
        for (let k = 0; k < r.runs.length; k++) {
          const run = r.runs[k];
          sides.add(run.state);
          assert.ok(out > 0 || run.state !== 'outside', 'a curve on the surface is never outside');
          if (k === 0) continue;
          assert.notStrictEqual(run.state, r.runs[k - 1].state);
          assert.deepStrictEqual(run.points[0], r.runs[k - 1].points.at(-1), 'neighbouring runs meet');
          assert.notStrictEqual(run.points[0], r.runs[k - 1].points.at(-1), 'and share no array');
          pairs.add([r.runs[k - 1].state, run.state].sort().join('/'));
          crossings++;
          // The oracle's next boundary along the curve, found on its own.
          const from = at(u).state;
          let lo = u, hi = u;
          while (hi < 2 && at(hi).state === from) { lo = hi; hi = Math.min(2, hi + 1 / 64); }
          for (let s = 0; s < 34; s++) {
            const mid = (lo + hi) / 2;
            if (at(mid).state === from) lo = mid; else hi = mid;
          }
          const want = at(hi);
          const e = Math.hypot(want.at[0] - run.points[0][0], want.at[1] - run.points[0][1]) / m.size;
          if (e > worst || want.state !== run.state) { worst = Math.max(worst, e, want.state === run.state ? 0 : 1); where = `yaw ${yaw} pitch ${pitch} out ${out} run ${k}: ${run.state} at [${run.points[0]}], oracle ${want.state} at [${want.at}]`; }
          u = hi + 1e-6;
        }
      }
    }
  }
  assert.ok(worst < 1e-5, `a crossing is ${worst} of the size off: ${where}`);
  assert.ok(crossings > 60, `${crossings} crossings`);
  assert.deepStrictEqual([...sides].sort(), ['front', 'hidden', 'outside']);
  assert.deepStrictEqual([...pairs].sort(), ['front/hidden', 'front/outside', 'hidden/outside']);

  // Three states within one eighth of a span: the curve is outside only from 79 to 101 and from 259 to 281
  // degrees, and the eighths, 45 degrees apart from 20, step over both stretches.
  const ball = { sections: [{ y: -1e-6, half: [10, 10] }, { y: 1e-6, half: [10, 10] }], round: [10, 10] };
  const one = trace(ball, [[20 * DEG, 0, 0.2], [380 * DEG, 0, 0.2]]);
  assert.deepStrictEqual(one.runs.map((r) => r.state), ['front', 'outside', 'hidden', 'outside', 'front']);
  for (const [k, x] of [[1, 10], [2, 10], [3, -10], [4, -10]]) assert.ok(near(one.runs[k].points[0][0], x, 1e-4), `crossing ${k} at x ${one.runs[k].points[0][0]}`);
  const single = trace(ball, [[0, 0, 2]]);
  assert.deepStrictEqual(single.runs, [{ state: 'front', points: [[0, 0]].map(() => single.points[0].at) }]);
  const far = trace(ball, [[0.4 + 4 * Math.PI, 0]]).points[0], same = trace(ball, [[0.4, 0]]).points[0];
  assert.ok(near(far.at[0], same.at[0]) && near(far.depth, same.depth), 'an angle past PI wraps');
});

// The oracle's own answer at one picture point: does the ball show there through the opening?
function ballShows(volume, spec, view) {
  const m = model(volume), cam = camera(view, volume.at);
  const c = m.toWorld(spec.centre), r = spec.radius, S = r + (spec.lip || 0);
  const F = unit3(spec.facing || [0, 0, -1]);
  const side = unit3(cross3([0, -1, 0], F)), up = cross3(F, side);
  // Whether the world direction from the ball's centre passes through the opening.
  const open = (w) => {
    const d = sub(m.toLocal(w), spec.centre);
    const l = Math.hypot(...d);
    return insideRing(spec.rim, [Math.atan2(dot(d, side), dot(d, F)), Math.asin(Math.max(-1, Math.min(1, dot(d, up) / l)))]);
  };
  return (at) => {
    const { from, dir } = cam.line(at);
    const b = dot(sub(c, from), dir);
    const miss2 = dist(from, c) ** 2 - b * b;
    if (miss2 >= r * r) return false;                       // past the ball
    const entry = plus(from, dir, b - Math.sqrt(S * S - miss2));
    if (!open(entry)) return false;
    const { dir: back, far } = cam.toEye(entry);
    const end = Math.min(far, 4 * m.size);
    for (let i = 1; i <= 240; i++) {
      const w = plus(entry, back, (end * i) / 240);
      if (m.value(w) < -1e-9 && !open(w)) return false;     // a wall of the recess, or the rest of the volume
    }
    return true;
  };
}

/** Compares a recess with the oracle on a grid of picture points; \`skip\` is how near a ring's edge is too close to call. */
function recessFaults(volume, spec, view, label, N = 36, skip = 0.03) {
  const got = recess(volume, spec, view);
  const shows = ballShows(volume, spec, view);
  const cam = camera(view, volume.at);
  const c = cam.picture(model(volume).toWorld(spec.centre));
  const R = spec.radius * c.scale * 1.1, cell = (2 * R) / N;
  let wrong = 0, first = null, hits = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const at = [c.at[0] - R + (i + 0.5) * cell, c.at[1] - R + (j + 0.5) * cell];
      const want = shows(at);
      if (want) hits++;
      const inside = got.rings.filter((ring) => insideRing(ring, at)).length % 2 === 1;
      if (inside !== want && !got.rings.some((ring) => toEdge(ring, at) < skip * R)) { wrong++; first ??= `${label}: [${at}] is ${want ? 'visible' : 'hidden'} to the oracle`; }
    }
  }
  const area = got.rings.reduce((sum, ring) => sum + areaOf(ring), 0);
  return { got, wrong, first, area, oracleArea: hits * cell * cell, full: Math.PI * (spec.radius * c.scale) ** 2 };
}

const ALMOND = [[-0.8, 0], [-0.4, 0.28], [0, 0.4], [0.4, 0.28], [0.8, 0], [0.4, -0.28], [0, -0.4], [-0.4, -0.28]];
// A small core well behind the ball, so nothing but the ball and its opening decides what shows.
const SPECK = { sections: [{ y: -0.5, half: [1, 1] }, { y: 0.5, half: [1, 1] }], round: [1, 1] };
const PROUD = { centre: [0, 0, -30], radius: 10, rim: ALMOND };
const HOUSING = { sections: [{ y: -30, half: [34, 30], power: 2.4 }, { y: 30, half: [30, 26], power: 2 }], round: [20, 18] };

test('a recess shows its whole rim from the front and a wedge edge-on', () => {
  const w = 0.8;
  const front = recess(SPECK, PROUD);
  assert.strictEqual(front.rings.length, 1);
  assert.strictEqual(front.rim.length, 1);
  assert.ok(areaOf(front.rings[0]) > 0);
  assert.deepStrictEqual(front.rim[0][0], front.rim[0].at(-1), 'the whole rim is one closed stretch');
  const xs = (rings) => rings.flat().map((p) => p[0]);
  assert.ok(near(Math.max(...xs(front.rings)), 10 * Math.sin(w)) && near(Math.min(...xs(front.rings)), -10 * Math.sin(w)));
  assert.ok(near(Math.max(...front.rings[0].map((p) => p[1])), 10 * Math.sin(0.4)));
  const flat = recessFaults(SPECK, PROUD, {}, 'front', 60);
  assert.strictEqual(flat.wrong, 0, flat.first);
  assert.ok(Math.abs(flat.area - flat.oracleArea) < 0.02 * flat.full, `front area ${flat.area}, oracle ${flat.oracleArea}`);

  for (const sign of [1, -1]) {
    const volume = { ...SPECK, turn: { yaw: (sign * Math.PI) / 2 } };
    const edge = recess(volume, PROUD);
    // The ball's centre is at x 30 now; the wedge runs from the rim's corner to the ball's edge.
    const x = xs(edge.rings).map((v) => sign * v - 30);
    assert.ok(near(Math.min(...x), 10 * Math.cos(w), 1e-6), `the corner is at ${Math.min(...x)}`);
    assert.ok(near(Math.max(...x), 10, 2e-3), `the ball's edge is at ${Math.max(...x)}`);
    const onBall = edge.rings[0].filter((p) => near(Math.hypot(sign * p[0] - 30, p[1]), 10, 1e-6));
    assert.ok(onBall.length >= 3, `${onBall.length} ring points on the ball's edge`);
    assert.strictEqual(edge.rim.length, 1);
    const ends = [edge.rim[0][0], edge.rim[0].at(-1)];
    const along = edge.rim[0].filter((p) => near(Math.hypot(sign * p[0] - 30, p[1]), 10, 1e-6) && ends.every((e) => dist([...e, 0], [...p, 0]) > 1e-6));
    assert.strictEqual(along.length, 0, 'the rim only ends on the ball\'s edge');
    assert.ok(dist([...ends[0], 0], [...ends[1], 0]) > 5, 'the stretch is open');
    const e = recessFaults(volume, PROUD, {}, `edge-on ${sign}`, 60, 0.02);
    assert.strictEqual(e.wrong, 0, e.first);
    assert.ok(Math.abs(e.area - e.oracleArea) < 0.01 * e.full, `edge-on area ${e.area}, oracle ${e.oracleArea}`);
  }
  const away = recess({ ...SPECK, turn: { yaw: Math.PI } }, PROUD);
  assert.deepStrictEqual([away.rings, away.rim], [[], []]);

  const { frame } = recess({ ...SPECK, at: [7, 8, 9], turn: { yaw: Math.PI / 2 } }, PROUD);
  for (const [key, want] of Object.entries({ centre: [37, 8, 9], forward: [1, 0, 0], side: [0, 0, 1], normal: [0, -1, 0] })) {
    assert.ok(dist(frame[key], want) < 1e-9, `${key} [${frame[key]}], want [${want}]`);
  }
});

test('a facing sets the opening\'s forward, side and normal axes', () => {
  // Uneven in both angles, so a swapped or mirrored axis moves the opening.
  const rim = [[-0.9, -0.2], [-0.3, 0.6], [0.5, 0.3], [0.7, -0.1], [0.1, -0.4]];
  for (const facing of [[2, 0, -1], [0.4, -0.6, -1], [-0.8, 0.5, 0.3]]) {
    const F = unit3(facing), side = unit3(cross3([0, -1, 0], F));
    const want = { forward: F, side, normal: cross3(F, side) };
    const centre = F.map((c) => 30 * c); // clear of the small core
    const { frame } = recess(SPECK, { centre, radius: 10, facing, rim });
    for (const key of Object.keys(want)) assert.ok(dist(frame[key], want[key]) < 1e-9, `facing [${facing}]: ${key} [${frame[key]}], want [${want[key]}]`);
    for (const turn of [{}, { yaw: 0.6, pitch: -0.4, roll: 0.3 }, { yaw: -1.1, pitch: 0.5 }]) {
      const label = `facing [${facing}] at ${JSON.stringify(turn)}`;
      const r = recessFaults({ ...SPECK, turn }, { centre, radius: 10, lip: 1, facing, rim }, {}, label, 48);
      assert.strictEqual(r.wrong, 0, `${r.wrong} picture points differ, first ${r.first}`);
      assert.ok(Math.abs(r.area - r.oracleArea) < 0.02 * r.full, `${label}: area ${r.area}, oracle ${r.oracleArea}`);
    }
  }
  // Set into the housing's side, the opening shows once the volume turns that side to the viewer.
  const spec = { centre: [20, -4, 0], radius: 8, lip: 0.8, facing: [1, -0.3, 0], rim };
  let seen = 0;
  for (const yaw of [0, -0.6, -1.2, -1.6, -2.2]) {
    const r = recessFaults({ ...HOUSING, turn: { yaw, pitch: -0.2 } }, spec, {}, `side opening at ${yaw}`);
    assert.strictEqual(r.wrong, 0, `${r.wrong} picture points differ, first ${r.first}`);
    if (r.area > 0.1 * r.full) seen++;
  }
  assert.ok(seen >= 2 && seen < 5, `the side opening shows at ${seen} of 5 turns`);
});

test('a recess opening changes without a jump from its front shape to edge-on and away', () => {
  const sunk = { centre: [8, -4, -20], radius: 8, lip: 0.5, rim: ALMOND };
  const cases = [
    ['proud', SPECK, PROUD, {}],
    ['lip', SPECK, { ...PROUD, lip: 1.5 }, { pitch: 0.35, roll: -0.3 }],
    ['sunk', HOUSING, sunk, { pitch: -0.3, roll: 0.25 }],
  ];
  const step = 0.5;
  for (const [name, volume, spec, turn] of cases) {
    const list = [];
    for (let yaw = -180; yaw <= 180; yaw += step) {
      const { rings } = recess({ ...volume, turn: { ...turn, yaw: yaw * DEG } }, spec);
      const c = model({ ...volume, turn: { ...turn, yaw: yaw * DEG } }).toWorld(spec.centre);
      const xs = rings.flat().map((p) => p[0] - c[0]), ys = rings.flat().map((p) => p[1] - c[1]);
      list.push({ yaw, area: rings.reduce((sum, ring) => sum + areaOf(ring), 0), box: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] });
    }
    const front = Math.max(...list.map((s) => s.area));
    let bend = [0, 0], jump = 0, stretch = [0, 0], last = 0;
    for (let i = 1; i + 1 < list.length; i++) {
      const [a, b, c] = [list[i - 1], list[i], list[i + 1]];
      const d = Math.abs(a.area - 2 * b.area + c.area) / front;
      if (d > bend[0]) bend = [d, b.yaw];
      jump = Math.max(jump, Math.abs(b.area - a.area) / front);
      if ([a, b, c].every((s) => s.area > 0.05 * front)) {
        b.box.forEach((v, k) => { const e = Math.abs(a.box[k] - 2 * v + c.box[k]) / spec.radius; if (e > stretch[0]) stretch = [e, b.yaw]; });
      }
      if (b.area > 0 && (a.area === 0 || c.area === 0)) last = Math.max(last, b.area / front);
    }
    assert.ok(bend[0] < 0.01, `${name}: the area bends by ${bend[0]} of its front value at yaw ${bend[1]}`);
    assert.ok(stretch[0] < 0.02, `${name}: an extent bends by ${stretch[0]} of the radius at yaw ${stretch[1]}`);
    // A flat opening loses at most sin(step) of its area in a step; a sunk one's walls close it faster.
    assert.ok(jump < 0.05 * step, `${name}: the area steps by ${jump}`);
    assert.ok(last < 0.02 * step, `${name}: the last sliver is ${last} of the front area`);
    assert.ok(list[0].area === 0 && list.at(-1).area === 0, `${name}: nothing shows facing away`);
  }
});

test('the volume and recess walls hide the far opening as dense sight lines do', () => {
  const pair = [1, -1].map((s) => ({ centre: [s * 12, -4, -14], radius: 8, lip: 0.8, rim: ALMOND }));
  const areas = (yaw) => pair.map((spec) => recess({ ...HOUSING, turn: { yaw } }, spec).rings.reduce((sum, ring) => sum + areaOf(ring), 0));
  const [a0, b0] = areas(0);
  assert.ok(near(a0, b0, 1e-6 * a0) && recess(HOUSING, pair[0]).rim[0].length > 60, 'both openings show whole from the front');
  for (const sign of [1, -1]) {
    let gone = [null, null], last = [Infinity, Infinity];
    for (let yaw = 0; yaw <= 110; yaw += 5) {
      const now = areas(sign * yaw * DEG);
      // Turning toward +x carries the opening at +x to the far side.
      const [farSide, nearSide] = sign === 1 ? now : [now[1], now[0]];
      if (yaw >= 15) assert.ok(farSide <= last[0] + 1e-9, `yaw ${sign * yaw}: the far opening grew`);
      if (yaw >= 50) assert.ok(farSide === 0 || farSide < nearSide, `yaw ${sign * yaw}: far ${farSide}, near ${nearSide}`);
      last = [farSide, nearSide];
      gone = gone.map((g, k) => g ?? (last[k] === 0 ? yaw : null));
    }
    assert.ok(gone[0] !== null && (gone[1] === null || gone[0] < gone[1]), `gone at ${gone}`);
  }
  let walls = 0;
  for (const turn of [{}, { yaw: 25 * DEG }, { yaw: -40 * DEG, pitch: 0.2 }, { yaw: 50 * DEG, pitch: -0.35, roll: 0.3 }, { yaw: 60 * DEG }, { pitch: 0.7 }]) {
    for (const [k, spec] of pair.entries()) {
      const label = `opening ${k} at ${JSON.stringify(turn)}`;
      const r = recessFaults({ ...HOUSING, turn }, spec, {}, label);
      assert.strictEqual(r.wrong, 0, `${r.wrong} picture points differ, first ${r.first}`);
      assert.ok(Math.abs(r.area - r.oracleArea) < 0.02 * r.full, `${label}: area ${r.area}, oracle ${r.oracleArea}`);
      // The same opening with nothing around it shows more wherever the walls or the volume hide some of it.
      const bare = recess({ ...SPECK, at: [0, 0, 400], turn }, spec).rings.reduce((sum, ring) => sum + areaOf(ring), 0);
      if (r.area < 0.8 * bare) walls++;
    }
  }
  assert.ok(walls >= 4, `the solid hides part of ${walls} openings`);
});

test('a notched recess keeps every separate visible area', () => {
  // A rim with a notch in its top edge; seen from above and a little behind, only the two corners beside the notch show.
  const rim = [[-0.95, -0.5], [-0.95, 0.75], [0, 0.1], [0.95, 0.75], [0.95, -0.5]];
  const spec = { ...PROUD, rim };
  const volume = { ...SPECK, turn: { pitch: -110 * DEG } };
  const r = recessFaults(volume, spec, {}, 'notched', 120, 0.012);
  assert.strictEqual(r.wrong, 0, `${r.wrong} differ, first ${r.first}`);
  // The oracle's visible picture points fall into two groups.
  const shows = ballShows(volume, spec, {});
  const c = model(volume).toWorld(spec.centre), N = 160, cell = 20 / N;
  const on = new Set();
  for (let k = 0; k < N * N; k++) if (shows([c[0] - 10 + ((k % N) + 0.5) * cell, c[1] - 10 + (Math.floor(k / N) + 0.5) * cell])) on.add(k);
  const sizes = [];
  while (on.size) {
    const stack = [on.values().next().value];
    on.delete(stack[0]);
    let size = 0;
    while (stack.length) {
      const k = stack.pop();
      size++;
      for (const q of [k - 1, k + 1, k - N, k + N, k - N - 1, k - N + 1, k + N - 1, k + N + 1]) if (on.delete(q)) stack.push(q);
    }
    if (size > 4) sizes.push(size * cell * cell); // fewer are broken pixels at an area's thin tip
  }
  assert.strictEqual(sizes.length, 2, `the oracle sees ${sizes.length} areas: ${sizes}`);
  assert.strictEqual(r.got.rings.length, 2, `${r.got.rings.length} rings`);
  const got = r.got.rings.map(areaOf).sort((a, b) => a - b);
  sizes.sort((a, b) => a - b).forEach((s, k) => assert.ok(got[k] > 0 && Math.abs(got[k] - s) < 0.01 * r.full, `area ${got[k]}, oracle ${s}`));
  assert.strictEqual(r.got.rim.length, 2, 'one stretch of rim for each area');
  for (const stretch of r.got.rim) assert.ok(stretch.length > 3 && dist([...stretch[0], 0], [...stretch.at(-1), 0]) > 0.5);
});

test('a lip hides more of a recessed ball at an angle and keeps its radius', () => {
  for (const view of [{}, { focal: 130, perspective: 'joint' }]) {
    const open = recess(SPECK, { ...PROUD, lip: 2, rim: ALMOND.map(([a, e]) => [a * 0.8, e]) }, view);
    assert.strictEqual(open.rim.length, 1);
    assert.deepStrictEqual(open.rim[0][0], open.rim[0].at(-1), 'from the front the whole rim shows');
    // The same rim angles on a larger shell open wider from the front.
    const wide = [0, 1, 2].map((lip) => areaOf(recess(SPECK, { ...PROUD, lip }, view).rings[0]));
    assert.ok(wide[1] > 1.1 * wide[0] && wide[2] > 1.1 * wide[1], `the front opening grows with the lip: ${wide}`);
    const seen = [];
    for (const lip of [0, 1, 2.5]) {
      const volume = { ...SPECK, turn: { yaw: 70 * DEG } };
      const r = recessFaults(volume, { ...PROUD, lip }, view, `lip ${lip} ${JSON.stringify(view)}`, 60, 0.02);
      assert.strictEqual(r.wrong, 0, `${r.wrong} differ, first ${r.first}`);
      assert.ok(Math.abs(r.area - r.oracleArea) < 0.01 * r.full, `lip ${lip}: area ${r.area}, oracle ${r.oracleArea}`);
      seen.push(r.area / r.full);
    }
    assert.ok(seen[0] > seen[1] + 0.005 && seen[1] > seen[2] + 0.01, `the visible share falls with the lip: ${seen}`);
  }
  const wide = { ...PROUD, lip: 2, rim: ALMOND.map(([a, e]) => [a * 1.6, e]) };
  const x = recess({ ...SPECK, turn: { yaw: Math.PI / 2 } }, wide).rings.flat().map((p) => p[0] - 30);
  assert.ok(near(Math.max(...x), 10, 5e-3), `edge-on the far limit is the radius, got ${Math.max(...x)}`);
  // Looking straight down the opening from a finite distance, the whole cap shows up to the tangent cone.
  const D = 25, focal = 20, S = 12, r = 10;
  const square = [[-1.4, -1.4], [1.4, -1.4], [1.4, 1.4], [-1.4, 1.4]];
  const ring = recess({ ...SPECK, at: [0, 0, 25] }, { ...PROUD, lip: S - r, rim: square }, { focal, perspective: 'joint', centre: [0, 0, -10] }).rings[0];
  for (const p of ring) assert.ok(near(Math.hypot(...p), (focal * r) / Math.sqrt(D * D - r * r), 1e-6), `the ball's edge at ${Math.hypot(...p)}`);
});

test('volumes follow project for orthographic and joint views and keep one weak scale as they turn', () => {
  const options = { view: [0.3, -0.2, 1], up: [0.2, -1, 0.1], centre: [12, 8, -5] };
  const volume = { ...SEAM, at: [15, 4, 9], turn: { yaw: 0.6, pitch: -0.4, roll: 0.3 } };
  const m = model(volume);
  const curve = [[0.2, -10, 0], [1.9, 12, 3], [4, 22, 1]];
  for (const view of [options, { ...options, focal: 120, perspective: 'joint' }]) {
    const { points } = trace(volume, curve, view);
    curve.forEach((q, i) => {
      const w = m.spot(...q).world;
      const [g] = project([{ start: w, end: plus(w, [0, 1, 0]), radius: [0, 0] }], view).segments;
      const p = points[i];
      assert.ok(dist([...p.at, p.depth], [...g.a, g.depth[0]]) < 1e-6 && near(p.scale, g.scale[0], 1e-8), `point ${i}: [${p.at}] depth ${p.depth}, project [${g.a}] depth ${g.depth[0]}`);
    });
  }
  const weak = { ...options, focal: 90 };
  const V = unit3(options.view);
  const want = 90 / (90 + dot(sub(volume.at, options.centre), V));
  for (const turn of TURNS) {
    const { points } = trace({ ...volume, turn }, curve, weak);
    for (const p of points) assert.ok(near(p.scale, want, 1e-12), `weak scale ${p.scale}, want ${want}`);
    const w = model({ ...volume, turn }).spot(...curve[1]).world;
    assert.ok(dist([...points[1].at, 0], [...camera(weak, volume.at).picture(w).at, 0]) < 1e-6);
  }
  // A sphere on the sight axis: the sight lines meet at the eye, so its outline is wider than focal R / D.
  const R = 10, focal = 40, D = focal + 15;
  const ball = { sections: [{ y: -1e-6, half: [R, R] }, { y: 1e-6, half: [R, R] }], round: [R, R], at: [0, 0, 15] };
  for (const p of volumeOutline(ball, { focal, perspective: 'joint' })) {
    assert.ok(near(Math.hypot(...p), (focal * R) / Math.sqrt(D * D - R * R), 1e-5), `joint radius ${Math.hypot(...p)}`);
  }
  for (const p of volumeOutline(ball, { focal })) assert.ok(near(Math.hypot(...p), (focal * R) / D, 1e-5), `weak radius ${Math.hypot(...p)}`);
  const spec = { centre: [12, -4, -17], radius: 8, lip: 0.8, rim: ALMOND };
  for (const turn of [{ yaw: -0.5 }, { yaw: 0.6, pitch: 0.3 }]) {
    const r = recessFaults({ ...HOUSING, at: [10, 0, 0], turn }, spec, { focal: 90, perspective: 'joint' }, `joint ${JSON.stringify(turn)}`, 40, 0.03);
    assert.strictEqual(r.wrong, 0, `${r.wrong} differ, first ${r.first}`);
    assert.ok(r.area > 0 && Math.abs(r.area - r.oracleArea) < 0.02 * r.full, `area ${r.area}, oracle ${r.oracleArea}`);
  }
});

test('volume functions refuse bad input by name', async (t) => {
  const s = HOUSING.sections;
  const ok = { centre: [0, 0, -20], radius: 8, rim: ALMOND };
  const out = (change, view) => () => volumeOutline(change === undefined ? undefined : change && { ...HOUSING, ...change }, view);
  const section = (change) => out({ sections: [s[0], { ...s[1], ...change }] });
  const swell = (change) => out({ swells: [{ y: 0, spread: 5, by: [1, 1] }, { y: 0, spread: 5, by: [1, 1], ...change }] });
  const line = (curve, view, change = {}) => () => trace({ ...HOUSING, ...change }, curve, view);
  const hole = (change, view) => () => recess(HOUSING, change && { ...ok, ...change }, view);
  const T = TypeError, R = RangeError;
  const cases = [
    ['no volume', out(undefined), T, /^volumeOutline: volume must be \{ sections, round, swells, at, turn \}, got undefined$/],
    ['null volume', out(null), T, /^volumeOutline: volume must be .* got null$/],
    ['a volume list', () => trace([], [[0, 0]]), T, /^trace: volume must be \{ sections/],
    ['null volume for recess', () => recess(null, ok), T, /^recess: volume must be .* got null$/],
    ['null view', out({}, null), T, /^volumeOutline: view must be \{ view, up, focal, centre, perspective \}, got null$/],
    ['a number for view', line([[0, 0]], 5), T, /^trace: view must be .* got 5$/],
    ['null view for recess', hole({}, null), T, /^recess: view must be .* got null$/],
    ['view direction', out({}, { view: [0, 1] }), T, /^volumeOutline: view must be a finite \[x, y, z\], got \[0, 1\]$/],
    ['zero view', out({}, { view: [0, 0, 0] }), R, /^volumeOutline: view must have a length above 0$/],
    ['up', out({}, { up: 'y' }), T, /^volumeOutline: up must be a finite \[x, y, z\], got y$/],
    ['up along view', out({}, { up: [0, 0, 2] }), R, /^volumeOutline: up must not be zero or parallel to view$/],
    ['focal', out({}, { focal: 0 }), R, /^volumeOutline: focal must be Infinity or a finite number above 0, got 0$/],
    ['centre', out({}, { centre: [0, 0, NaN] }), T, /^volumeOutline: centre must be a finite \[x, y, z\], got \[0, 0, NaN\]$/],
    ['perspective', out({}, { perspective: 'vertex' }), R, /^volumeOutline: perspective must be 'weak' or 'joint', got "vertex"$/],
    ['one section', out({ sections: [s[0]] }), T, /^volumeOutline: sections must be a list of at least 2 sections, got 1$/],
    ['null section', out({ sections: [s[0], null] }), T, /^volumeOutline: section 1 must be \{ y, half, power, shift \}, got null$/],
    ['section y form', section({ y: '3' }), T, /^volumeOutline: section 1 y must be a finite number, got 3$/],
    ['section y order', section({ y: -30 }), R, /^volumeOutline: section 1 y must be above the y of section 0, -30, got -30$/],
    ['half form', section({ half: 5 }), T, /^volumeOutline: section 1 half must be \[across, depth\], 2 finite numbers, got 5$/],
    ['half 0', section({ half: [5, 0] }), R, /^volumeOutline: section 1 half must hold numbers above 0, got \[5, 0\]$/],
    ['power form', section({ power: NaN }), T, /^volumeOutline: section 1 power must be a finite number, got NaN$/],
    ['power 1', section({ power: 1 }), R, /^volumeOutline: section 1 power must be in \[1\.2, 8\], got 1$/],
    ['shift', section({ shift: [1] }), T, /^volumeOutline: section 1 shift must be \[x, z\], 2 finite numbers, got \[1\]$/],
    ['round form', out({ round: 4 }), T, /^volumeOutline: round must be \[first, last\], 2 finite numbers, got 4$/],
    ['round 0', out({ round: [4, 0] }), R, /^volumeOutline: round must hold heights above 0, got \[4, 0\]$/],
    ['round lost to rounding', out({ round: [4, 1e-12] }), R, /^volumeOutline: round must hold heights above 3e-11, 1e-12 of the farthest section y, got \[4, 1e-12\]$/],
    ['swells form', out({ swells: {} }), T, /^volumeOutline: swells must be a list, got/],
    ['swell form', out({ swells: [5] }), T, /^volumeOutline: swell 0 must be \{ y, spread, by, side \}, got 5$/],
    ['swell y form', swell({ y: undefined }), T, /^volumeOutline: swell 1 y must be a finite number, got undefined$/],
    ['swell y outside', swell({ y: 31 }), R, /^volumeOutline: swell 1 y must be within the sections, -30 to 30, got 31$/],
    ['swell spread form', swell({ spread: Infinity }), T, /^volumeOutline: swell 1 spread must be a finite number, got Infinity$/],
    ['swell spread', swell({ spread: 0 }), R, /^volumeOutline: swell 1 spread must be above 0, got 0$/],
    ['swell by form', swell({ by: 3 }), T, /^volumeOutline: swell 1 by must be \[across, depth\], 2 finite numbers, got 3$/],
    ['swell by below 0', swell({ by: [-1, 2] }), R, /^volumeOutline: swell 1 by must hold numbers not below 0, at least one above 0, got \[-1, 2\]$/],
    ['swell by 0', swell({ by: [0, 0] }), R, /^volumeOutline: swell 1 by must hold numbers not below 0, at least one above 0/],
    ['swell side form', swell({ side: 1 }), T, /^volumeOutline: swell 1 side must be \[across, depth\], 2 finite numbers, got 1$/],
    ['swell side length', swell({ side: [-1] }), T, /^volumeOutline: swell 1 side must be \[across, depth\], 2 finite numbers, got \[-1\]$/],
    ['swell side value', swell({ side: [0, 2] }), R, /^volumeOutline: swell 1 side must hold -1, 0 or 1, got \[0, 2\]$/],
    ['swell side fraction', swell({ side: [-0.5, 0] }), R, /^volumeOutline: swell 1 side must hold -1, 0 or 1, got \[-0\.5, 0\]$/],
    ['at', out({ at: [1, 2] }), T, /^volumeOutline: at must be a finite \[x, y, z\], got \[1, 2\]$/],
    ['turn form', out({ turn: null }), T, /^volumeOutline: turn must be \{ yaw, pitch, roll \}, got null$/],
    ['turn angle', out({ turn: { pitch: NaN } }), T, /^volumeOutline: turn pitch must be a finite angle in radians, got NaN$/],
    ['weak at behind the eye', out({ at: [0, 0, -60] }, { focal: 60 }), R, /^volumeOutline: focal \+ depth of at must be above 0, got 60 \+ -60/],
    ['joint surface behind the eye', out({}, { focal: 20, perspective: 'joint' }), R, /^volumeOutline: focal \+ depth of the surface must be above 0, got 20 \+ -/],
    ['joint eye almost on the surface', () => volumeOutline({ sections: [{ y: -10.3, half: [100, 100] }, { y: 9.1, half: [100, 100] }], round: [100, 100], turn: { yaw: 0.03 } }, { focal: 100.02, perspective: 'joint' }),
      R, /^volumeOutline: no outline found between the sampled positions: .*got focal 100\.02; move the volume away from the eye$/],
    ['no curve', line(undefined), T, /^trace: curve must be a non-empty list of \[around, y, out\], got undefined$/],
    ['empty curve', line([]), T, /^trace: curve must be a non-empty list of \[around, y, out\], got \[\]$/],
    ['curve point form', line([[0, 0], [1]]), T, /^trace: curve point 1 must be a finite \[around, y\] or \[around, y, out\], got \[1\]$/],
    ['curve point value', line([[0, 0, Infinity]]), T, /^trace: curve point 0 must be a finite/],
    ['curve y above the first end', line([[0, -50.5]]), R, /^trace: curve point 0 y must be from -50 to 48, the ends of the volume, got -50\.5$/],
    ['curve y past the last end', line([[0, 0], [0, 49]]), R, /^trace: curve point 1 y must be from -50 to 48, the ends of the volume, got 49$/],
    ['curve out', line([[0, 0, -1]]), R, /^trace: curve point 0 out must not be below 0, got -1$/],
    ['joint curve behind the eye', line([[Math.PI, 0], [0, 0, 100]], { focal: 90, perspective: 'joint' }), R, /^trace: focal \+ depth of curve point 1 must be above 0/],
    ['no spec', () => recess(HOUSING), T, /^recess: spec must be \{ centre, radius, lip, facing, rim \}, got undefined$/],
    ['null spec', hole(null), T, /^recess: spec must be .* got null$/],
    ['spec centre', hole({ centre: [0] }), T, /^recess: centre must be a finite \[x, y, z\], got \[0\]$/],
    ['radius form', hole({ radius: undefined }), T, /^recess: radius must be a finite number, got undefined$/],
    ['radius 0', hole({ radius: 0 }), R, /^recess: radius must be above 0, got 0$/],
    ['lip form', hole({ lip: null }), T, /^recess: lip must be a finite number, got null$/],
    ['lip below 0', hole({ lip: -1 }), R, /^recess: lip must not be below 0, got -1$/],
    ['facing form', hole({ facing: 1 }), T, /^recess: facing must be a finite \[x, y, z\], got 1$/],
    ['facing zero', hole({ facing: [0, 0, 0] }), R, /^recess: facing must have a length above 0$/],
    ['facing along y', hole({ facing: [0, -3, 0] }), R, /^recess: facing must not be along the y axis of the volume$/],
    ['rim form', hole({ rim: null }), T, /^recess: rim must be a list of at least 3 \[azimuth, elevation\] points, got null$/],
    ['empty rim', hole({ rim: [] }), T, /^recess: rim must be a list of at least 3 .* got 0$/],
    ['rim point form', hole({ rim: [[0, 0], [1, 0], 5] }), T, /^recess: rim point 2 must be \[azimuth, elevation\], 2 finite numbers, got 5$/],
    ['rim angle', hole({ rim: [[0, 0], [1.6, 0], [0, 1]] }), R, /^recess: rim point 1 must hold angles in \[-1\.5, 1\.5\] radians, got \[1\.6, 0\]$/],
    ['rim repeats its first point', hole({ rim: [[0, 0], [1, 0], [0, 1], [0, 0]] }), R, /^recess: rim point 3 must not repeat rim point 0, got \[0, 0\]$/],
    ['rim on one line', hole({ rim: [[0, 0], [0.5, 0.5], [1, 1]] }), R, /^recess: rim must enclose an area/],
    ['rim crosses itself', hole({ rim: [[-1, -1], [1, 1], [1, -0.5], [-1, 1]] }), R, /^recess: rim must turn once around its area centroid/],
    ['rim turns twice', hole({ rim: [0, 2, 4, 1, 3].map((k) => [Math.sin(k * 1.2566), Math.cos(k * 1.2566)]) }), R, /^recess: rim must turn once/],
    ['rim hidden from its centroid', hole({ rim: [[-1, -1], [1, -1], [1, 1], [0.8, 1], [0.8, -0.8], [-0.8, -0.8], [-0.8, 1], [-1, 1]] }), R, /^recess: rim must turn once/],
    ['joint opening behind the eye', hole({ centre: [0, 0, -80] }, { focal: 70, perspective: 'joint' }), R, /^recess: (focal \+ depth of the opening must be above 0|the eye must be outside)/],
    ['eye inside the shell', hole({ lip: 60 }, { focal: 70, perspective: 'joint' }), R, /^recess: the eye must be outside the rim's shell, farther than 68 from the ball's centre, got 50$/],
  ];
  for (const [name, fn, type, message] of cases) {
    await t.test(name, () => assert.throws(fn, (e) => {
      assert.ok(e instanceof type, `${e.constructor.name}, want ${type.name}: ${e.message}`);
      assert.match(e.message, message);
      return true;
    }));
  }
});

test('volume functions leave inputs alone and share no arrays with their results', () => {
  const volume = { ...SEAM, at: [1, 2, 3], turn: { yaw: 0.5 } };
  const curve = [[-1, -5, 0], [1, 4, 4], [3, 10, 4]];
  const spec = { centre: [0, 0, -17], radius: 7, facing: [0, 0, -1], rim: ALMOND };
  const view = { centre: [1, 1, 1], view: [0, 0, 1], up: [0, -1, 0] };
  const given = [volume, curve, spec, view];
  const before = JSON.stringify(given);
  const arrays = (v, list = []) => {
    if (Array.isArray(v)) list.push(v);
    if (v && typeof v === 'object') for (const x of Object.values(v)) arrays(x, list);
    return list;
  };
  const inputs = new Set(arrays(given));
  for (const [name, run] of [['volumeOutline', () => volumeOutline(volume, view)], ['trace', () => trace(volume, curve, view)], ['recess', () => recess(volume, spec, view)]]) {
    const a = run(), b = run();
    assert.ok(JSON.stringify(a) === JSON.stringify(b), `${name}: a second call differs`);
    const list = arrays(a);
    assert.strictEqual(new Set(list).size, list.length, `${name}: one array appears twice in the result`);
    assert.strictEqual(list.filter((x) => inputs.has(x)).length, 0, `${name}: the result holds an input array`);
    structuredClone(a);
  }
  assert.strictEqual(JSON.stringify(given), before);
});

// ---------------------------------------------------------------------------
// Articulated chain outline: continuous closed contour, inner creases & frames
// ---------------------------------------------------------------------------

function chainSignedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function chainPointInRing(pt, ring) {
  let inside = false;
  const x = pt[0], y = pt[1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function chainSegCross(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1];
  const sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  const lr = Math.hypot(rx, ry), ls = Math.hypot(sx, sy);
  if (Math.abs(den) <= 1e-12 * lr * ls) return false;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  return t > 1e-7 && t < 1 - 1e-7 && u > 1e-7 && u < 1 - 1e-7;
}

function chainCrossings(ring) {
  let hits = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (chainSegCross(a, b, ring[j], ring[(j + 1) % n])) hits++;
    }
  }
  return hits;
}

function chainDistToRing(pt, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / l2)) : 0;
    const d = Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
    if (d < best) best = d;
  }
  return best;
}

function assertCleanChain(res, label, { minCreases = 0, maxCreases = Infinity } = {}) {
  const { outline, creases, frames } = res;
  assert.ok(Array.isArray(outline) && outline.length >= 3, `${label}: outline needs >= 3 points, got ${outline.length}`);
  assert.ok(outline.every((p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])), `${label}: non-finite outline coordinate`);
  const area = chainSignedArea(outline);
  assert.ok(area > 0, `${label}: signed area must be positive, got ${area}`);
  assert.strictEqual(chainCrossings(outline), 0, `${label}: outline has non-adjacent self-intersections`);
  // Ensure the closed outline has no duplicate / self-touching vertices.
  for (let i = 0; i < outline.length; i++) {
    for (let j = i + 1; j < outline.length; j++) {
      assert.ok(Math.hypot(outline[i][0] - outline[j][0], outline[i][1] - outline[j][1]) > 1e-6, `${label}: duplicate/self-touching vertex at ${i} and ${j}`);
    }
  }
  assert.ok(creases.length >= minCreases && creases.length <= maxCreases, `${label}: creases count ${creases.length} outside [${minCreases}, ${maxCreases}]`);
  for (let ci = 0; ci < creases.length; ci++) {
    const c = creases[ci];
    assert.ok(c.length >= 2, `${label}: crease ${ci} needs >= 2 points`);
    assert.ok(chainDistToRing(c[0], outline) < 1e-2, `${label}: crease ${ci} start does not lie on outline`);
    for (let s = 1; s <= 8; s++) {
      const f = s / 8;
      const p = [c[0][0] + (c[1][0] - c[0][0]) * f, c[0][1] + (c[1][1] - c[0][1]) * f];
      assert.ok(chainPointInRing(p, outline), `${label}: crease ${ci} sample at ${f} escaped outline`);
    }
    for (let ei = 0; ei < outline.length; ei++) {
      assert.ok(!chainSegCross(c[0], c[1], outline[ei], outline[(ei + 1) % outline.length]), `${label}: crease ${ci} crosses outline edge ${ei}`);
    }
  }
  for (let fi = 0; fi < frames.length; fi++) {
    const f = frames[fi];
    assert.ok(near(Math.hypot(f.tangent[0], f.tangent[1]), 1, 1e-9), `${label}: frame ${fi} tangent not unit`);
    assert.ok(near(Math.hypot(f.normal[0], f.normal[1]), 1, 1e-9), `${label}: frame ${fi} normal not unit`);
    assert.ok(near(f.normal[0], -f.tangent[1], 1e-9) && near(f.normal[1], f.tangent[0], 1e-9), `${label}: frame ${fi} normal mismatch`);
  }
}

test('chainOutline wraps straight chains with exact butt and round caps, asymmetric radii and joint frames', () => {
  const straight = [[0, 0], [50, 0], [100, 0]];
  const butt = chainOutline(straight, [16, 12, 8], { cap: 'butt' });
  assertCleanChain(butt, 'straight butt', { minCreases: 0, maxCreases: 0 });
  // Exact trapezoid area: 50 * (16 + 12) + 50 * (12 + 8) = 2400.
  assert.ok(near(chainSignedArea(butt.outline), 2400, 1e-6), `straight butt area ${chainSignedArea(butt.outline)}`);
  assert.strictEqual(butt.frames.length, 3);
  assert.ok(near(butt.frames[0].u, 0) && near(butt.frames[1].u, 0.5) && near(butt.frames[2].u, 1));
  assert.ok(near(butt.frames[1].length, 50) && near(butt.frames[1].bend, 0));
  assert.ok(near(butt.frames[0].normal[0], 0) && near(butt.frames[0].normal[1], 1));

  const round = chainOutline([[0, 0], [80, 0]], [14, 6], { cap: 'round', arcSteps: 32 });
  assertCleanChain(round, 'straight round', { minCreases: 0, maxCreases: 0 });
  const alpha = Math.asin((14 - 6) / 80);
  const wantRound = 80 * Math.cos(alpha) * (14 + 6) + (Math.PI / 2 + alpha) * 14 * 14 + (Math.PI / 2 - alpha) * 6 * 6;
  assert.ok(Math.abs(chainSignedArea(round.outline) - wantRound) < 2, `round area ${chainSignedArea(round.outline)}, want ~${wantRound}`);

  // When |r1 - r0| >= segment length under cap: 'round', the larger end disk stays fully enclosed,
  // and asymmetric single-side swallows still enclose the non-swallowing end joint and its section.
  const swallowed2d = chainOutline([[0, 0], [5, 0]], [10, 0], { cap: 'round', arcSteps: 32 });
  assertCleanChain(swallowed2d, 'swallowed 2D disk', { minCreases: 0, maxCreases: 0 });
  assert.ok(chainPointInRing([8.5, 0], swallowed2d.outline), 'swallowed 2D disk must contain [8.5, 0]');
  assert.ok(Math.abs(chainSignedArea(swallowed2d.outline) - Math.PI * 100) < 3, `swallowed disk area ${chainSignedArea(swallowed2d.outline)}`);

  const asymSwallow = chainOutline([[0, 0], [19.5, 0]], [[4.57, 21.7], [5.2, 1.18]], { cap: 'round' });
  assertCleanChain(asymSwallow, 'asymmetric single-side swallow', { minCreases: 0, maxCreases: 0 });
  assert.ok(chainPointInRing([19.5, 0], asymSwallow.outline), 'far joint must lie inside outline');
  assert.ok(chainPointInRing([19.5, -1.06], asymSwallow.outline), 'far joint swallowed-side section must lie inside outline');
  const asymSwallowRot = chainOutline([[0, 0], [-3.95, 19.1]], [[4.568, 21.735], [5.197, 1.177]], { cap: 'round' });
  assertCleanChain(asymSwallowRot, 'asymmetric single-side swallow rotated', { minCreases: 0, maxCreases: 0 });
  assert.ok(chainPointInRing([-3.95, 19.1], asymSwallowRot.outline), 'rotated far joint must lie inside outline');

  // Straight bulging and pinching chains under bitangent round caps.
  const bulge = chainOutline([[0, 0], [50, 0], [100, 0]], [6, 16, 6], { cap: 'round' });
  assertCleanChain(bulge, 'straight bulge', { minCreases: 0, maxCreases: 0 });
  assert.ok(chainPointInRing([50, 15.5], bulge.outline) && chainPointInRing([50, -15.5], bulge.outline));
  const waist = chainOutline([[0, 0], [50, 0], [100, 0]], [16, 6, 16], { cap: 'round' });
  assertCleanChain(waist, 'straight waist', { minCreases: 0, maxCreases: 0 });

  const asym = chainOutline(straight, { left: [20, 16, 12], right: [6, 4, 2] }, { cap: 'butt' });
  assertCleanChain(asym, 'straight asym', { minCreases: 0, maxCreases: 0 });
  const ys = asym.outline.map((p) => p[1]);
  assert.ok(near(Math.max(...ys), 20, 1e-6) && near(Math.min(...ys), -6, 1e-6), `asym extents [${Math.min(...ys)}, ${Math.max(...ys)}]`);

  const byFn = chainOutline(straight, (u) => [16 - 8 * u, 8 - 4 * u], { cap: 'butt' });
  assertCleanChain(byFn, 'straight fn', { minCreases: 0, maxCreases: 0 });
  assert.ok(near(byFn.frames[1].radius[0], 12) && near(byFn.frames[1].radius[1], 6));
});

test('chainOutline stays simple with zero crossings and valid interior creases across 0 to 165 degree bends and asymmetric radii', () => {
  for (const deg of [0, 15, 45, 90, 120, 145, 150, 155, 165]) {
    for (const sign of [1, -1]) {
      if (deg === 0 && sign === -1) continue;
      const rad = (sign * deg * Math.PI) / 180;
      const j = [[0, 0], [80, 0], [80 + 80 * Math.cos(rad), 80 * Math.sin(rad)]];
      const expectC = deg >= 15 ? 1 : 0;
      const sym = chainOutline(j, [18, 14, 8]);
      assertCleanChain(sym, `sym ${sign * deg}deg`, { minCreases: expectC, maxCreases: expectC });
      assert.ok(near(sym.frames[1].bend, rad, 1e-9), `frame bend ${sym.frames[1].bend}, want ${rad}`);

      const asym = chainOutline(j, [[20, 9], [16, 10], [8, 4]]);
      assertCleanChain(asym, `asym ${sign * deg}deg`, { minCreases: deg >= 15 && deg <= 155 ? 1 : 0, maxCreases: 1 });
      if (deg === 90 && sign > 0) {
        // Outer elbow arc must reach radius 14 along the outer bisector (80 + 14/sqrt(2), -14/sqrt(2)).
        const bisector = [80 + 14 * Math.SQRT1_2, -14 * Math.SQRT1_2];
        assert.ok(chainDistToRing(bisector, sym.outline) < 0.25, `90deg outer elbow arc missed bisector by ${chainDistToRing(bisector, sym.outline)}`);
      }
      if (deg === 155 && sign > 0) {
        // Inner crease must start at the exact analytical intersection of the two bitangent inner edges,
        // and the asymmetric inner corner must not poke past the outer elbow (rOut = 10).
        const n1 = [-Math.sin(rad), Math.cos(rad)], t1 = [Math.cos(rad), Math.sin(rad)];
        const s0 = (20 - 16) / 80, c0 = Math.sqrt(1 - s0 * s0);
        const u0 = [s0, c0];
        const s1 = (16 - 8) / 80, c1 = Math.sqrt(1 - s1 * s1);
        const u1 = [s1 * t1[0] + c1 * n1[0], s1 * t1[1] + c1 * n1[1]];
        const a0 = [20 * u0[0], 20 * u0[1]], a1 = [80 + 16 * u0[0], 16 * u0[1]];
        const b0 = [80 + 16 * u1[0], 16 * u1[1]], b1 = [j[2][0] + 8 * u1[0], j[2][1] + 8 * u1[1]];
        const rx = a1[0] - a0[0], ry = a1[1] - a0[1], sx = b1[0] - b0[0], sy = b1[1] - b0[1];
        const t = ((b0[0] - a0[0]) * sy - (b0[1] - a0[1]) * sx) / (rx * sy - ry * sx);
        const wantPinch = [a0[0] + t * rx, a0[1] + t * ry];
        assert.ok(dist(asym.creases[0][0], wantPinch) < 1e-2, `155deg asym pinch [${asym.creases[0][0]}] != [${wantPinch}]`);
        const elbow = asym.outline.filter((p) => p[0] > 65 && p[1] < 0);
        assert.ok(elbow.every((p) => p[1] >= -10.2), `asymmetric inner corner poked past outer elbow: min y ${Math.min(...elbow.map((p) => p[1]))}`);
      }
    }
  }
  // Steep asymmetric bend where inner edges miss each other (rIn > rOut at 160 deg): must not carve a bite into J or overhang either outer edge.
  const rad160 = (-160 * Math.PI) / 180;
  const n160 = [-Math.sin(rad160), Math.cos(rad160)];
  const tightAsym = chainOutline([[0, 0], [80, 0], [80 + 80 * Math.cos(rad160), 80 * Math.sin(rad160)]], [[8, 18], [10, 16], [4, 10]]);
  assertCleanChain(tightAsym, 'tight asym -160deg', { minCreases: 0, maxCreases: 1 });
  assert.ok(chainPointInRing([78, -2], tightAsym.outline), 'tight asymmetric bend must not carve a bite into the joint center');
  const lowerEdge = tightAsym.outline.filter((p) => p[0] > 65 && p[1] > 0);
  assert.ok(lowerEdge.every((p) => p[1] <= 10.2), `tight asymmetric bend overhung outer radius 10: max y ${Math.max(...lowerEdge.map((p) => p[1]))}`);
  const nearJ = tightAsym.outline.filter((p) => Math.hypot(p[0] - 80, p[1]) < 30);
  const maxNextOut = Math.max(...nearJ.map((p) => (p[0] - 80) * n160[0] + p[1] * n160[1]));
  assert.ok(maxNextOut <= 10.2, `tight asymmetric bend overhung next outer edge: max projection ${maxNextOut}`);
  const tightAsymButt = chainOutline([[0, 0], [80, 0], [80 + 80 * Math.cos(rad160), 80 * Math.sin(rad160)]], [[8, 18], [10, 16], [4, 10]], { cap: 'butt' });
  assertCleanChain(tightAsymButt, 'tight asym -160deg butt', { minCreases: 0, maxCreases: 1 });
  const nearJButt = tightAsymButt.outline.filter((p) => Math.hypot(p[0] - 80, p[1]) < 30);
  const maxNextOutButt = Math.max(...nearJButt.map((p) => (p[0] - 80) * n160[0] + p[1] * n160[1]));
  assert.ok(maxNextOutButt <= 10.2, `tight asymmetric butt bend overhung next outer edge: max projection ${maxNextOutButt}`);

  // Crease options: creaseDepth: 0 suppresses creases, high creaseAngle suppresses gentle bends.
  const bent90 = [[0, 0], [60, 0], [60, 60]];
  assertCleanChain(chainOutline(bent90, 12, { creaseDepth: 0 }), 'creaseDepth 0', { minCreases: 0, maxCreases: 0 });
  assertCleanChain(chainOutline(bent90, 12, { creaseAngle: 2.0 }), 'high creaseAngle', { minCreases: 0, maxCreases: 0 });
  const deep = chainOutline(bent90, 12, { creaseDepth: 0.9 });
  const shallow = chainOutline(bent90, 12, { creaseDepth: 0.25 });
  assertCleanChain(deep, 'deep crease', { minCreases: 1, maxCreases: 1 });
  assertCleanChain(shallow, 'shallow crease', { minCreases: 1, maxCreases: 1 });
  assert.ok(dist(deep.creases[0][0], deep.creases[0][1]) > dist(shallow.creases[0][0], shallow.creases[0][1]) * 2);
});

test('chainOutline resolves multi-joint S-bends, overlapping C-curls, short segments and zero-radius tapers', () => {
  const sBend = [[0, 0], [70, 0], [30, 60], [100, 75]];
  assertCleanChain(chainOutline(sBend, [16, 14, 11, 6]), 'S-bend sym', { minCreases: 2, maxCreases: 2 });
  assertCleanChain(chainOutline(sBend, [[18, 10], [14, 12], [11, 8], [6, 4]]), 'S-bend asym', { minCreases: 2, maxCreases: 2 });

  // Tight overlapping C-curl where non-adjacent segments collide: merges into one simple outline.
  const cCurl = [[0, 0], [90, 0], [98, 26], [20, 18]];
  assertCleanChain(chainOutline(cCurl, [16, 15, 14, 10]), 'overlapping C-curl');

  // Short middle segment where two same-side inner pinches cross.
  const shortMid = [[0, 0], [70, 0], [70, 16], [0, 16]];
  assertCleanChain(chainOutline(shortMid, 14), 'short middle C-bend');

  // Tapered zero-radius tips, double-tapered spindle, one-sided zero radius, and 180-deg fold.
  assertCleanChain(chainOutline([[0, 0], [60, 0], [60, 60]], [16, 10, 0]), 'zero tip end', { minCreases: 1, maxCreases: 1 });
  assertCleanChain(chainOutline([[0, 0], [60, 0], [60, 60]], [0, 10, 16]), 'zero tip start', { minCreases: 1, maxCreases: 1 });
  assertCleanChain(chainOutline([[0, 0], [60, 0], [120, 0]], [0, 14, 0]), 'double zero tips', { minCreases: 0, maxCreases: 0 });
  assertCleanChain(chainOutline([[0, 0], [60, 0], [60, 60]], { left: [16, 12, 6], right: 0 }), 'one-sided zero', { minCreases: 1, maxCreases: 1 });
  assertCleanChain(chainOutline([[0, 0], [80, 0], [10, 0]], [14, 12, 8]), '180-deg fold');
});

test('chainOutline accepts armature.project() output directly, including joint perspective and end-on segments', () => {
  const chain3 = pose([0, 0, 30], { forward: [1, 0, 0], side: [0, 0, 1] }, [
    { length: 65, radius: [16, 12], bend: 0.3, twist: 0.4 },
    { length: 60, radius: [12, 9], bend: 1.4, twist: 0.8 },
    { length: 50, radius: [9, 5], bend: -1.1, twist: 0.3 },
  ]);
  const weak = project(chain3, { focal: 260, centre: [80, 40, 0] });
  const joint = project(chain3, { focal: 260, centre: [80, 40, 0], perspective: 'joint' });
  const rWeak = chainOutline(weak);
  const rJoint = chainOutline(joint);
  const rSegs = chainOutline(weak.segments, { cap: 'butt' });
  assertCleanChain(rWeak, 'project weak');
  assertCleanChain(rJoint, 'project joint');
  assertCleanChain(rSegs, 'project segments array');
  assert.strictEqual(rWeak.frames.length, 4);
  assert.ok(near(rJoint.frames[0].radius[0], joint.segments[0].sections[0].major, 1e-9));
  assert.ok(near(rJoint.frames[3].radius[0], joint.segments[2].sections[1].major, 1e-9));

  // Explicit asymmetric radii override on projected output.
  const rOverride = chainOutline(weak, [[18, 8], [14, 6], [10, 4], [6, 2]]);
  assertCleanChain(rOverride, 'project override');
  assert.ok(near(rOverride.frames[0].radius[0], 18) && near(rOverride.frames[0].radius[1], 8));

  // Single segment seen dead end-on collapses to a disk of its max section major radius.
  const endOn = project(pose([20, 30, 40], BASE, [{ length: 50, radius: [14, 10], bend: Math.PI / 2 }]));
  const rEndOn = chainOutline(endOn);
  assertCleanChain(rEndOn, 'project end-on single', { minCreases: 0, maxCreases: 0 });
  assert.strictEqual(rEndOn.frames.length, 2);
  assert.ok(Math.abs(chainSignedArea(rEndOn.outline) - Math.PI * 14 * 14) < 8, `end-on disk area ${chainSignedArea(rEndOn.outline)}`);

  // Viewer-aimed foreshortened 3D limb under joint perspective where |r1 - r0| > projected segment length:
  // the outline must enclose the full end section disk without slicing it in half.
  for (const bend of [1.45, 1.5, 1.53]) {
    const aimed = project(pose([0, 0, 0], BASE, [
      { length: 40, radius: [6, 6], bend: 0 },
      { length: 60, radius: [6, 14], bend },
    ]), { focal: 80, centre: [0, 40, 0], perspective: 'joint' });
    const rAimed = chainOutline(aimed);
    assertCleanChain(rAimed, `project aimed bend ${bend}`);
    const endSeg = aimed.segments[1];
    const endC = endSeg.b, endR = endSeg.sections[1].major;
    for (let s = 0; s < 24; s++) {
      const ang = (s * 2 * Math.PI) / 24;
      const sample = [endC[0] + 0.9 * endR * Math.cos(ang), endC[1] + 0.9 * endR * Math.sin(ang)];
      assert.ok(chainPointInRing(sample, rAimed.outline), `aimed bend ${bend}: end disk sample ${s} fell outside outline`);
    }
  }

  // Chain whose middle segment points dead end-on stays continuous and simple.
  const midEndOn = project(pose([0, 0, 40], { forward: [1, 0, 0], side: [0, 1, 0] }, [
    { length: 50, radius: [14, 12], bend: 0 },
    { length: 40, radius: [12, 10], bend: Math.PI / 2 },
    { length: 50, radius: [10, 6], bend: -Math.PI / 2 },
  ]));
  const rMidEndOn = chainOutline(midEndOn);
  assertCleanChain(rMidEndOn, 'project end-on middle');
  assert.strictEqual(rMidEndOn.frames.length, 4);
});

test('chainOutline refuses invalid chains, radii and options by name', async (t) => {
  const T = TypeError, R = RangeError;
  const line = [[0, 0], [40, 0], [80, 0]];
  const disc = [
    { a: [0, 0], b: [40, 0], sections: [{ major: 8 }, { major: 8 }] },
    { a: [60, 0], b: [100, 0], sections: [{ major: 8 }, { major: 8 }] },
  ];
  const proj1 = project(pose([0, 0, 0], { forward: [1, 0, 0], side: [0, 0, 1] }, [{ length: 40, radius: [6, 6] }]));
  const cases = [
    ['non-chain', () => chainOutline(42, 10), T, /^chainOutline: chain must be/],
    ['one joint', () => chainOutline([[0, 0]], 10), T, /^chainOutline: joints must be a list of at least 2/],
    ['bad joint', () => chainOutline([[0, 0], [1, NaN]], 10), T, /^chainOutline: joint 1 must be a finite \[x, y\]/],
    ['coinciding joints', () => chainOutline([[5, 5], [5, 5]], 10), R, /^chainOutline: joints 0 and 1 must not coincide, got \[5, 5\]$/],
    ['empty projected segments', () => chainOutline({ segments: [] }), T, /^chainOutline: projected chain must have a non-empty segments array/],
    ['disconnected projected segments', () => chainOutline(disc), R, /^chainOutline: projected segment 1 start .* must meet segment 0 end/],
    ['missing 2D radii', () => chainOutline(line), T, /^chainOutline: radii must be given for 2D joints/],
    ['string radii quotes type', () => chainOutline(line, '5'), T, /^chainOutline: radii must be .*, got "5"$/],
    ['negative radius', () => chainOutline(line, -2), R, /^chainOutline: radii must be a finite number not below 0, got -2$/],
    ['wrong radii length', () => chainOutline(line, [10, 10]), R, /^chainOutline: radii must have 3 entries \(one per joint\), got 2$/],
    ['wrong side radii length', () => chainOutline(line, { left: [10, 10], right: 10 }), R, /^chainOutline: radii\.left must have 3 entries \(one per joint\), got 2$/],
    ['bad radii pair', () => chainOutline(line, [[10, 10], [10, -1], [10, 10]]), R, /^chainOutline: radii\[1\]\[1\] must be/],
    ['all zero radii', () => chainOutline(line, [0, 0, 0]), R, /^chainOutline: at least one joint must have a radius above 0, got all 0$/],
    ['interior zero-radius pinch', () => chainOutline(line, [10, 0, 10]), R, /^chainOutline: interior joint 1 must have positive width/],
    ['disconnected zero-radius middle segment', () => chainOutline([[0, 0], [50, 0], [80, 0], [130, 0]], [10, 0, 0, 10]), R, /^chainOutline: interior joint 1 must have positive width/],
    ['disconnected asymmetric zero-radius segment', () => chainOutline([[0, 0], [60, 0], [60, 60], [120, 60]], { left: [10, 0, 0, 10], right: 0 }), R, /^chainOutline: interior joint 1 must have positive width/],
    ['unknown radii key', () => chainOutline(line, { left: 10, right: 10, extra: 1 }), R, /^chainOutline: unknown radii key "extra"; it takes left, right$/],
    ['projected mixed radii/options hint', () => chainOutline(proj1, { cap: 'butt', left: 1 }), R, /^chainOutline: unknown radii key "cap"; pass radii \{ left, right \} as the second argument and options as the third$/],
    ['incomplete radii object', () => chainOutline(line, { left: 10 }), T, /^chainOutline: radii object must define both left and right/],
    ['unknown option', () => chainOutline(line, 10, { bogus: 1 }), R, /^chainOutline: unknown option "bogus"; it takes cap, arcSteps, creaseDepth, creaseAngle$/],
    ['bad cap', () => chainOutline(line, 10, { cap: 'square' }), R, /^chainOutline: cap must be 'round' or 'butt', got "square"$/],
    ['bad arcSteps', () => chainOutline(line, 10, { arcSteps: 1 }), R, /^chainOutline: arcSteps must be a whole number from 2 to 64/],
    ['bad creaseDepth', () => chainOutline(line, 10, { creaseDepth: 1 }), R, /^chainOutline: creaseDepth must be a finite number in \[0, 0\.95\]/],
    ['bad creaseAngle', () => chainOutline(line, 10, { creaseAngle: 0 }), R, /^chainOutline: creaseAngle must be a finite angle in \(0, PI\)/],
  ];
  for (const [name, fn, type, message] of cases) {
    await t.test(name, () => assert.throws(fn, (e) => {
      assert.ok(e instanceof type, `${e.constructor.name}, want ${type.name}: ${e.message}`);
      assert.match(e.message, message);
      return true;
    }));
  }
});

test('chainOutline leaves inputs alone and returns unshared cloneable arrays', () => {
  const joints = [[0, 0], [60, 0], [60, 60]];
  const rads = [[14, 10], [12, 8], [8, 4]];
  const opt = { cap: 'round', arcSteps: 12 };
  const before = JSON.stringify([joints, rads, opt]);
  const a = chainOutline(joints, rads, opt);
  const b = chainOutline(joints, rads, opt);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
  assert.strictEqual(JSON.stringify([joints, rads, opt]), before);
  const seen = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) {
      assert.ok(!seen.has(v), 'shared array in chainOutline result');
      seen.add(v);
    }
    if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
  };
  walk(a);
  for (const p of joints) assert.ok(!seen.has(p), 'input joint shared with result');
  for (const r of rads) assert.ok(!seen.has(r), 'input radius shared with result');
  structuredClone(a);
});

test('stance.contacts extracts deterministic touchdown impacts and planted slides, and refuses bad inputs', () => {
  const { stance } = require('../core/armature.js');
  const frames = [
    [{ id: 'left', point: [10, -12, 0], planted: false, mass: 1.2 }],
    [{ id: 'left', point: [12, 0, 0], planted: true, mass: 1.2, distance: 0.5 }],
    [{ id: 'left', point: [22, 0, 0], planted: true, mass: 1.2, distance: 0.8 }],
    [{ id: 'left', point: [22.1, 0, 0], planted: true, mass: 1.2, distance: 0.8 }],
  ];
  const run = stance.contacts(frames, { hz: 20, surface: 'stone', slipFloor: 50 });
  assert.strictEqual(run.hz, 20);
  assert.strictEqual(run.events.length, 2);
  assert.strictEqual(run.events[0].kind, 'impact');
  assert.strictEqual(run.events[0].frame, 1);
  assert.strictEqual(run.events[0].a, 'left');
  assert.strictEqual(run.events[0].b, 'stone');
  assert.strictEqual(run.events[0].mass, 1.2);
  assert.strictEqual(run.events[0].distance, 0.5);
  assert.ok(run.events[0].normalImpulse > 240, `touchdown approach speed scales impulse: ${run.events[0].normalImpulse}`);
  assert.strictEqual(run.events[1].kind, 'slip');
  assert.strictEqual(run.events[1].frame, 2);
  assert.ok(Math.abs(run.events[1].slipSpeed - 200) < 1e-9);

  assert.throws(() => stance.contacts('bad', { hz: 24 }), /TypeError: stanceContacts: frames must be a list/);
  assert.throws(() => stance.contacts([], { hz: 0 }), /RangeError: stanceContacts: hz must be a positive finite frame rate/);
  assert.throws(() => stance.contacts([], { hz: 24, extra: 1 }), /RangeError: stanceContacts: unknown key\(s\) in opts: extra/);
  assert.throws(() => stance.contacts([[{ point: [0, 0], planted: 'yes' }]], { hz: 24 }), /TypeError: stanceContacts: frame 0 contact 0 planted must be true or false/);
  assert.throws(() => stance.contacts([[{ point: [0, NaN], planted: true }]], { hz: 24 }), /TypeError: stanceContacts: frame 0 contact 0 point must be a finite/);
});
