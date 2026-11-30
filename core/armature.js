// Depth armature: jointed segments posed in 3D and projected to the picture.
// Any jointed thing fits, such as a limb, a crane arm, a tail or a branch:
// segments with a length and a radius at each end, joints that bend and twist,
// a two-segment reach with a bend direction, and a projection that returns each
// segment's ends, foreshortening and section ellipses. Pure functions, no canvas.
//
// World points are [x, y, z]. With the default view, picture x is world x,
// picture y is world y (growing down, as on a canvas), and z is depth, growing
// away from the viewer, so -z points toward the viewer.
//
// Nothing here knows what a piece depicts.

'use strict';

// Below this, a projected direction or a depth component counts as zero.
const EPS = 1e-12;

function finite3(name, what, p) {
  if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) {
    throw new TypeError(`${name}: ${what} must be a finite [x, y, z], got ${Array.isArray(p) ? `[${p.join(', ')}]` : p}`);
  }
}

function dot(p, q) { return p[0] * q[0] + p[1] * q[1] + p[2] * q[2]; }

function cross(p, q) {
  return [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
}

/** p * kp + q * kq. */
function comb(p, kp, q, kq) { return p.map((v, i) => v * kp + q[i] * kq); }

function unit(name, what, v) {
  const len = Math.hypot(...v);
  if (!(len > 0)) throw new RangeError(`${name}: ${what} must have a length above 0`);
  return v.map((x) => x / len);
}

/** Two numbers, each finite and not below 0. */
function radii(name, what, r) {
  if (!Array.isArray(r) || r.length !== 2 || !r.every((x) => Number.isFinite(x) && x >= 0)) {
    throw new RangeError(`${name}: ${what} radius must be [r0, r1], two finite numbers not below 0, got ${Array.isArray(r) ? `[${r.join(', ')}]` : r}`);
  }
  return [r[0], r[1]];
}

/**
 * Poses a chain of segments from `root`. `base` is the frame before the first
 * joint: `forward` is normalised, `side` made perpendicular to it, and the
 * normal is forward x side. Each joint first twists the parent frame about its
 * forward axis by `twist`, then bends forward toward the normal by `bend`.
 */
function pose(root, base, segments) {
  finite3('pose', 'root', root);
  if (!base || typeof base !== 'object') throw new TypeError(`pose: base must be { forward, side }, got ${base}`);
  finite3('pose', 'base forward', base.forward);
  finite3('pose', 'base side', base.side);
  let f = unit('pose', 'base forward', base.forward);
  const side = comb(base.side, 1, f, -dot(base.side, f));
  if (Math.hypot(...side) <= EPS * Math.hypot(...base.side)) {
    throw new RangeError('pose: base side must not be zero or parallel to forward');
  }
  let s = unit('pose', 'base side', side);
  let n = cross(f, s);
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new TypeError(`pose: segments must be a non-empty array, got ${Array.isArray(segments) ? '[]' : segments}`);
  }
  let start = root.slice();
  return segments.map((g, i) => {
    const at = `segment ${i}`;
    if (!g || typeof g !== 'object') throw new TypeError(`pose: ${at} must be { length, radius, bend, twist }, got ${g}`);
    const { length, bend = 0, twist = 0 } = g;
    if (!Number.isFinite(length) || length <= 0) throw new RangeError(`pose: ${at} length must be a finite number above 0, got ${length}`);
    const radius = radii('pose', at, g.radius);
    if (!Number.isFinite(bend)) throw new RangeError(`pose: ${at} bend must be a finite angle in radians, got ${bend}`);
    if (!Number.isFinite(twist)) throw new RangeError(`pose: ${at} twist must be a finite angle in radians, got ${twist}`);
    const ct = Math.cos(twist), st = Math.sin(twist);
    const s1 = comb(s, ct, n, st);
    const n1 = comb(n, ct, s, -st);
    const cb = Math.cos(bend), sb = Math.sin(bend);
    const f2 = comb(f, cb, n1, sb);
    n = comb(n1, cb, f, -sb);
    f = f2;
    s = s1;
    const end = comb(start, 1, f, length);
    const out = { start, end, forward: f, side: s, normal: n, length, radius };
    start = end.slice();
    return out;
  });
}

/**
 * Two segments of `lengths` [a, b] from `root` toward `target`. The middle
 * joint lies in the plane through the root spanned by the root-target line and
 * `bendDir`, on bendDir's side. A target out of reach is clamped to the nearest
 * reachable distance on the same line, and `reached` is false.
 */
function reach(root, target, lengths, bendDir) {
  finite3('reach', 'root', root);
  finite3('reach', 'target', target);
  finite3('reach', 'bendDir', bendDir);
  if (!Array.isArray(lengths) || lengths.length !== 2 || !lengths.every((x) => Number.isFinite(x) && x > 0)) {
    throw new RangeError(`reach: lengths must be [a, b], two finite numbers above 0, got ${Array.isArray(lengths) ? `[${lengths.join(', ')}]` : lengths}`);
  }
  const [a, b] = lengths;
  const d = comb(target, 1, root, -1);
  const D0 = Math.hypot(...d);
  if (D0 === 0) throw new RangeError('reach: target is at the root; give a target apart from it');
  const u = d.map((x) => x / D0);
  const D = Math.min(a + b, Math.max(Math.abs(a - b), D0));
  const w = comb(bendDir, 1, u, -dot(bendDir, u));
  if (Math.hypot(...w) <= EPS * Math.hypot(...bendDir)) {
    throw new RangeError('reach: bendDir must not be zero or parallel to the line from root to target');
  }
  const x = (a * a - b * b + D * D) / (2 * D);
  const h = Math.sqrt(Math.max(0, a * a - x * x));
  const joint = comb(comb(root, 1, u, x), 1, unit('reach', 'bendDir', w), h);
  return { joint, end: comb(root, 1, u, D), reached: D === D0 };
}

/**
 * Projects segments { start, end, radius: [r0, r1] } to the picture. `view` is
 * the direction the viewer looks; `up` is made perpendicular to it and points
 * up the picture. `focal` Infinity is orthographic; a finite focal scales the
 * whole picture about `centre` (default the world origin) by
 * focal / (focal + mean depth) (weak perspective), with the eye focal before
 * the centre along view. `centre` keeps its own picture point, and depth is
 * measured from it along view.
 *
 * `perspective: 'joint'` instead divides each start and end by its own depth,
 * focal / (focal + depth), so a part aimed at the eye widens at its near end
 * and narrows at its far one; every end must then sit in front of the eye.
 * Each segment's `scale` is its two ends' factors, [k, k] under the default
 * 'weak'; `sections` already carry them in `major`, and the caller multiplies
 * them into any other width drawn at that end. In joint mode a section's angle
 * and near side follow the picture segment, and its opening (minor over major)
 * stays the view's. With focal Infinity both modes are orthographic.
 */
function project(segments, { view = [0, 0, 1], up = [0, -1, 0], focal = Infinity, centre = [0, 0, 0], perspective = 'weak' } = {}) {
  finite3('project', 'view', view);
  finite3('project', 'up', up);
  finite3('project', 'centre', centre);
  const V = unit('project', 'view', view);
  const upIn = comb(up, 1, V, -dot(up, V));
  if (Math.hypot(...upIn) <= EPS * Math.hypot(...up)) throw new RangeError('project: up must not be zero or parallel to view');
  const R = cross(V, unit('project', 'up', upIn));
  const Dn = cross(V, R);
  if (focal !== Infinity && !(Number.isFinite(focal) && focal > 0)) {
    throw new RangeError(`project: focal must be Infinity or a finite number above 0, got ${focal}`);
  }
  if (perspective !== 'weak' && perspective !== 'joint') {
    throw new RangeError(`project: perspective must be 'weak' or 'joint', got ${JSON.stringify(perspective)}`);
  }
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new TypeError(`project: segments must be a non-empty array, got ${Array.isArray(segments) ? '[]' : segments}`);
  }
  const joint = perspective === 'joint' && focal !== Infinity;
  const cz = dot(centre, V), cx = dot(centre, R), cy = dot(centre, Dn);
  let zSum = 0;
  for (const [i, g] of segments.entries()) {
    if (!g || typeof g !== 'object') throw new TypeError(`project: segment ${i} must be { start, end, radius }, got ${g}`);
    finite3('project', `segment ${i} start`, g.start);
    finite3('project', `segment ${i} end`, g.end);
    radii('project', `segment ${i}`, g.radius);
    zSum += dot(g.start, V) + dot(g.end, V);
    for (const [which, p] of [['start', g.start], ['end', g.end]]) {
      const z = dot(p, V) - cz;
      if (joint && !(focal + z > 0)) {
        throw new RangeError(`project: focal + depth of segment ${i} ${which} must be above 0, got ${focal} + ${z}; move the segments in front of the eye`);
      }
    }
  }
  const zRef = zSum / (2 * segments.length) - cz;
  if (focal !== Infinity && !(focal + zRef > 0)) {
    throw new RangeError(`project: focal + mean depth must be above 0, got ${focal} + ${zRef}; move the segments in front of the eye`);
  }
  const k = focal === Infinity ? 1 : focal / (focal + zRef);
  const kAt = (p) => (joint ? focal / (focal + dot(p, V) - cz) : k);
  const picture = (p, kp) => [cx + kp * (dot(p, R) - cx), cy + kp * (dot(p, Dn) - cy)];
  return {
    scale: k,
    segments: segments.map((g, i) => {
      const e = comb(g.end, 1, g.start, -1);
      const len = Math.hypot(...e);
      if (len === 0) throw new RangeError(`project: segment ${i} has zero length; give it an end apart from its start`);
      const f = e.map((x) => x / len);
      const fz = dot(f, V), px = dot(f, R), py = dot(f, Dn);
      const flat = Math.hypot(px, py);
      const ka = kAt(g.start), kb = kAt(g.end);
      const a = picture(g.start, ka), b = picture(g.end, kb);
      // Per-joint division can turn the picture segment away from the projected
      // direction, so in joint mode the section lies across the picture segment.
      const d0 = b[0] - a[0], d1 = b[1] - a[1], dl = Math.hypot(d0, d1);
      const [qx, qy, ql] = joint && dl > 0 ? [d0, d1, dl] : [px, py, flat];
      // The section's major axis lies across the projected segment; atan2 into [0, PI).
      const a0 = Math.atan2(qx, -qy);
      const a1 = a0 < 0 ? a0 + Math.PI : a0;
      const angle = flat <= EPS || a1 >= Math.PI ? 0 : a1 || 0;
      // The rim point nearest the viewer sits along sign(fz) times the projected direction.
      const near = flat <= EPS || Math.abs(fz) <= EPS ? [0, 0] : [Math.sign(fz) * qx / ql, Math.sign(fz) * qy / ql];
      const section = (c, r, kp) => ({ centre: c.slice(), major: r * kp, minor: r * kp * Math.abs(fz), angle, near: near.slice() });
      return {
        a, b,
        depth: [dot(g.start, V) - cz, dot(g.end, V) - cz],
        foreshortening: flat,
        scale: [ka, kb],
        sections: [section(a, g.radius[0], ka), section(b, g.radius[1], kb)],
      };
    }),
  };
}

/**
 * Solves a chain of any number of joints toward `target` by FABRIK (Aristidou
 * and Lasenby, 2011): each pass pulls the chain from its end to the target and
 * back to its root, keeping every segment's length. Joints are all `[x, y]` or
 * all `[x, y, z]`; the result has the same form. A target beyond the chain's
 * length straightens it toward the target. `pole` turns each middle joint, about
 * the line through its neighbours, to the pole's side; `maxBend` (radians, in
 * `(0, PI]`) caps the turn at each middle joint, so a target it rules out is not
 * reached. Returns `{ joints, reached, iterations, error }`.
 *
 * `constraints` limits the segment leaving each joint 0 to n - 2, as a list or
 * an object keyed by joint index; a missing or null entry is free. An entry is
 * `{ ref, hinge, axis, angles, cone, up }`. `ref` is a fixed reference
 * direction; without it joint 0 uses its first segment's starting direction and
 * a later joint the segment before it. A hinge (`hinge: true` or `angles` in 2D,
 * `axis` or `hinge: [x, y, z]` in 3D) keeps the segment in the plane across its
 * axis, `angles: [min, max]` measured from the reference by the right-hand
 * rule (in 2D, positive turns +x toward +y). `cone` keeps it within a half-angle
 * of the reference, or `[up, down, left, right]` half-angles of an elliptic cone
 * whose up side is `up` (default -y, or +x when that is along the reference).
 * Without `ref`, a later joint's axis and up are given at rest and turn with
 * the segment before it. maxBend caps the turn first, then the hinge and the
 * cone apply, so a joint's own limits always hold exactly.
 * With constraints the seed is first brought inside the limits (a hinge
 * straight on the edge of its range bent to the middle, a free first joint
 * aimed at the target), at least one pass runs, and the pass ending closest to
 * the target is returned. Every pass ends root to end, so the joints always
 * keep the lengths and the limits even when the target is out of reach.
 */
function fabrik(joints, target, opt = {}) {
  if (!Array.isArray(joints) || joints.length < 2) {
    throw new TypeError(`fabrik: joints must be a list of at least 2 points, got ${Array.isArray(joints) ? joints.length : joints}`);
  }
  const dim = Array.isArray(joints[0]) ? joints[0].length : 0;
  if (dim !== 2 && dim !== 3) throw new TypeError('fabrik: joints must be finite [x, y] or [x, y, z] points');
  const to3 = (p, what) => {
    if (!Array.isArray(p) || p.length !== dim || !p.every(Number.isFinite)) {
      throw new TypeError(`fabrik: ${what} must be a finite ${dim === 2 ? '[x, y]' : '[x, y, z]'}, like the joints`);
    }
    return dim === 2 ? [p[0], p[1], 0] : p.slice();
  };
  const { pole: poleIn = null, maxBend = null, constraints = null, tolerance = 1e-5, iterations: cap = 32 } = opt;
  const out = joints.map((p, i) => to3(p, `joint ${i}`));
  const goal = to3(target, 'target');
  const pole = poleIn === null ? null : to3(poleIn, 'pole');
  if (!(Number.isFinite(tolerance) && tolerance > 0)) throw new RangeError(`fabrik: tolerance must be a distance over 0, got ${tolerance}`);
  if (!Number.isInteger(cap) || cap < 1 || cap > 256) throw new RangeError(`fabrik: iterations must be a whole number from 1 to 256, got ${cap}`);
  if (maxBend !== null && !(Number.isFinite(maxBend) && maxBend > 0 && maxBend <= Math.PI)) {
    throw new RangeError(`fabrik: maxBend must be radians in (0, PI], got ${maxBend}`);
  }

  const n = out.length;
  const sub = (p, q) => comb(p, 1, q, -1);
  const len = (v) => Math.hypot(v[0], v[1], v[2]);
  const dir = (from, to, fallback) => { const v = sub(to, from), l = len(v); return l > EPS ? v.map((x) => x / l) : fallback; };
  const lengths = [];
  for (let i = 0; i < n - 1; i++) {
    lengths.push(len(sub(out[i + 1], out[i])));
    if (!(lengths[i] > 0)) throw new RangeError(`fabrik: joints ${i} and ${i + 1} must not coincide`);
  }
  const total = lengths.reduce((a, b) => a + b, 0);
  const root = out[0].slice();
  const along = dir(root, goal, [0, 1, 0]);
  const done = (iterations) => {
    const error = len(sub(out[n - 1], goal));
    return { joints: out.map((p) => p.slice(0, dim)), reached: error <= tolerance, iterations, error };
  };

  // The part of `v` across the line with direction `axis`.
  const across = (v, axis) => comb(v, 1, axis, -dot(v, axis));
  const norm = (v) => { const l = len(v); return v.map((x) => x / l); };
  // A fixed unit direction across `v`, in the picture plane for a 2D chain.
  const ortho = (v) => norm(dim === 2 ? [-v[1], v[0], 0] : across(Math.abs(v[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], v));
  const cons = constraints === null ? null : limits(constraints);

  function limits(spec) {
    const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!Array.isArray(spec) && !plain(spec)) throw new TypeError(`fabrik: constraints must be a list or an object keyed by joint index, got ${spec}`);
    if (Array.isArray(spec) && spec.length > n - 1) {
      throw new RangeError(`fabrik: constraints may name joints 0 to ${n - 2}, got ${spec.length} entries; the last joint is the end and has no segment after it`);
    }
    const list = Array(n - 1).fill(null);
    for (const [key, c] of Array.isArray(spec) ? spec.entries() : Object.entries(spec)) {
      if (!(typeof key === 'number' || /^(0|[1-9]\d*)$/.test(key)) || Number(key) > n - 2) {
        throw new RangeError(`fabrik: constraints key ${key} must be a joint index from 0 to ${n - 2}; the last joint is the end and has no segment after it`);
      }
      const i = Number(key);
      if (c == null) continue;
      const at = `constraints ${i}`;
      if (!plain(c)) throw new TypeError(`fabrik: ${at} must be { ref, hinge, axis, angles, cone, up }, got ${c}`);
      const vec = (v, what) => {
        const p = to3(v, `${at} ${what}`);
        if (!(len(p) > 0)) throw new RangeError(`fabrik: ${at} ${what} must have a length above 0`);
        return norm(p);
      };
      const ref = c.ref == null ? null : vec(c.ref, 'ref');
      const rest = ref || (i === 0 ? dir(out[0], out[1], [1, 0, 0]) : dir(out[i - 1], out[i], [1, 0, 0]));
      if (c.hinge != null && typeof c.hinge !== 'boolean' && !Array.isArray(c.hinge)) {
        throw new TypeError(`fabrik: ${at} hinge must be true or an axis, got ${c.hinge}`);
      }
      const axisIn = c.axis ?? (Array.isArray(c.hinge) ? c.hinge : null);
      let axis = null;
      if (axisIn !== null || c.hinge === true || c.angles != null) {
        if (dim === 2) {
          if (axisIn !== null) throw new RangeError(`fabrik: ${at} takes no axis in 2D, where a hinge turns in the picture; give hinge: true or angles`);
          axis = [0, 0, 1];
        } else {
          if (axisIn === null) throw new RangeError(`fabrik: ${at} needs a hinge axis [x, y, z] in 3D`);
          axis = vec(axisIn, 'axis');
        }
        if (len(across(rest, axis)) <= 1e-9) {
          throw new RangeError(`fabrik: ${at} ${ref ? 'ref' : 'rest direction'} must not lie along the hinge axis${ref ? '' : '; give a ref'}`);
        }
      }
      let angles = null;
      if (c.angles != null) {
        const a = c.angles;
        if (!Array.isArray(a) || a.length !== 2 || !a.every((x) => Number.isFinite(x) && Math.abs(x) <= Math.PI) || a[0] > a[1]) {
          throw new RangeError(`fabrik: ${at} angles must be [min, max], radians in [-PI, PI] with min <= max, got ${Array.isArray(a) ? `[${a.join(', ')}]` : a}`);
        }
        angles = [a[0], a[1]];
      }
      let cone = null;
      if (c.cone != null) {
        const ok = (x) => Number.isFinite(x) && x > 0 && x <= Math.PI;
        if (typeof c.cone === 'number' ? !ok(c.cone) : !(Array.isArray(c.cone) && c.cone.length === 4 && c.cone.every(ok))) {
          throw new RangeError(`fabrik: ${at} cone must be a half-angle in (0, PI] or [up, down, left, right], each in (0, PI], got ${Array.isArray(c.cone) ? `[${c.cone.join(', ')}]` : c.cone}`);
        }
        cone = typeof c.cone === 'number' ? c.cone : c.cone.slice();
      }
      let up = null;
      if (c.up != null || Array.isArray(cone)) {
        const given = c.up == null ? null : vec(c.up, 'up');
        let u = across(given || [0, -1, 0], rest);
        if (len(u) <= 1e-9) {
          if (given) throw new RangeError(`fabrik: ${at} up must not lie along the ${ref ? 'ref' : 'rest direction'}`);
          u = across([1, 0, 0], rest);
        }
        up = norm(u);
      }
      list[i] = { fixed: ref || (i === 0 ? rest : null), rest, axis, angles, cone, up };
    }
    return list;
  }

  // Joint i's reference direction now, with its axis and up turned from rest by
  // the shortest rotation that carries the rest direction onto it.
  const frame = (i, k) => {
    const r = k.fixed || dir(out[i - 1], out[i], k.rest);
    const c = dot(k.rest, r);
    const half = dim === 2 ? [0, 0, 1] : ortho(k.rest);
    const ax = cross(k.rest, r);
    const turn = (v) => {
      if (!v || k.fixed) return v;
      if (1 + c <= 1e-9) return comb(half, 2 * dot(half, v), v, -1);
      return comb(comb(v, c, cross(ax, v), 1), 1, ax, dot(ax, v) / (1 + c));
    };
    return { r, axis: turn(k.axis), up: turn(k.up) };
  };
  const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  // The direction d from joint i, held inside the joint's hinge and cone.
  const bound = (i, d) => {
    const k = cons && cons[i];
    if (!k) return d;
    const { r, axis, up } = frame(i, k);
    if (axis) {
      const rp0 = across(r, axis), dp0 = across(d, axis);
      const rp = len(rp0) > EPS ? norm(rp0) : ortho(axis);
      d = len(dp0) > EPS ? norm(dp0) : rp;
      if (k.angles) {
        const th = Math.atan2(dot(axis, cross(rp, d)), dot(rp, d));
        const [lo, hi] = k.angles;
        if (th < lo || th > hi) {
          const t = Math.abs(wrap(th - lo)) <= Math.abs(wrap(th - hi)) ? lo : hi;
          d = comb(rp, Math.cos(t), cross(axis, rp), Math.sin(t));
        }
      }
    }
    if (k.cone !== null) {
      const alpha = Math.acos(Math.max(-1, Math.min(1, dot(d, r))));
      if (typeof k.cone === 'number') {
        if (alpha > k.cone) {
          const u = across(d, r);
          d = comb(r, Math.cos(k.cone), len(u) > EPS ? norm(u) : ortho(r), Math.sin(k.cone));
        }
      } else {
        const y0 = across(up, r);
        const y = len(y0) > EPS ? norm(y0) : ortho(r);
        const x = cross(y, r);
        const dx = dot(d, x), dy = dot(d, y), m = Math.hypot(dx, dy);
        const cp = m > 0 ? dx / m : 0, sp = m > 0 ? dy / m : 1;
        const [cu, cd, cl, cr] = k.cone;
        const lim = 1 / Math.hypot(cp / (cp >= 0 ? cr : cl), sp / (sp >= 0 ? cu : cd));
        if (alpha > lim) d = comb(r, Math.cos(lim), comb(x, cp, y, sp), Math.sin(lim));
      }
    }
    return d;
  };

  if (!cons && len(sub(goal, root)) >= total) {
    for (let i = 0; i < n - 1; i++) out[i + 1] = comb(out[i], 1, along, lengths[i]);
    return done(0);
  }

  // A straight chain has no side to bend to, so it is nudged toward the pole,
  // or toward one fixed side of the line to the target.
  let side = pole ? across(sub(pole, root), along) : [0, 0, 0];
  if (len(side) <= EPS) side = across(dim === 2 ? [-along[1], along[0], 0] : cross(along, Math.abs(along[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]), along);
  // A 3D hinge's plane holds the nudge, so a planar chain stays planar.
  const hingeAxis = !pole && dim === 3 && cons && cons.find((k) => k && k.axis);
  if (hingeAxis && len(cross(hingeAxis.axis, along)) > 1e-9) side = cross(hingeAxis.axis, along);
  side = side.map((x) => x / len(side));
  const straight = out.every((p, i) => i === 0 || len(across(sub(p, root), dir(root, out[n - 1], along))) <= 1e-9 * total);
  if (straight) for (let i = 1; i < n - 1; i++) out[i] = comb(out[i], 1, side, total * 1e-3);

  // Turns middle joint i about the line through its neighbours to the pole's side;
  // the turn keeps both of its segment lengths.
  const toPole = (i) => {
    const a = out[i - 1], axis = dir(a, out[i + 1], null);
    if (!axis) return;
    const offset = across(sub(out[i], a), axis), towards = across(sub(pole, a), axis);
    const r = len(offset), t = len(towards);
    if (r > EPS && t > EPS) out[i] = comb(comb(a, 1, axis, dot(sub(out[i], a), axis)), 1, towards, r / t);
  };
  // The direction from joint i, limited to maxBend from the segment before it.
  const limit = (i, d) => {
    if (maxBend === null || i === 0) return d;
    const prev = dir(out[i - 1], out[i], d);
    const c = Math.max(-1, Math.min(1, dot(prev, d)));
    if (Math.acos(c) <= maxBend) return d;
    const perp = across(d, prev), l = len(perp);
    const u = l > EPS ? perp.map((x) => x / l) : side;
    return comb(prev, Math.cos(maxBend), u, Math.sin(maxBend));
  };

  // On the way back a 3D hinge's segment is laid across its axis, so the passes
  // agree on the hinge plane instead of fighting over it.
  const flatten = (i) => {
    const k = cons && cons[i];
    if (dim === 2 || i === 0 || !k || !k.axis) return;
    const d = across(dir(out[i], out[i + 1], along), frame(i, k).axis);
    if (len(d) > EPS) out[i] = comb(out[i + 1], 1, norm(d), -lengths[i]);
  };
  // On the way back, segment i is turned to sit within joint i + 1's hinge
  // angles or round cone as seen from the segment after it, which the backward
  // pass has already placed.
  const unbend = (i) => {
    const k = cons && i + 1 < n - 1 && cons[i + 1];
    const hinge = k && k.angles;
    if (!k || k.fixed || !(hinge || typeof k.cone === 'number')) return;
    const next = dir(out[i + 1], out[i + 2], along);
    let d = dir(out[i], out[i + 1], along);
    if (hinge) {
      const axis = frame(i + 1, k).axis;
      const dp = across(d, axis), np = across(next, axis);
      if (len(dp) <= EPS || len(np) <= EPS) return;
      const a = norm(dp), b = norm(np);
      const th = Math.atan2(dot(axis, cross(a, b)), dot(a, b));
      const [lo, hi] = k.angles;
      if (th >= lo && th <= hi) return;
      const t = Math.abs(wrap(th - lo)) <= Math.abs(wrap(th - hi)) ? lo : hi;
      d = norm(comb(comb(b, Math.cos(t), cross(axis, b), -Math.sin(t)), len(dp), axis, dot(d, axis)));
    } else {
      if (Math.acos(Math.max(-1, Math.min(1, dot(d, next)))) <= k.cone) return;
      const u = across(d, next);
      d = comb(next, Math.cos(k.cone), len(u) > EPS ? norm(u) : ortho(next), Math.sin(k.cone));
    }
    out[i] = comb(out[i + 1], 1, d, -lengths[i]);
  };

  let iterations = 0;
  if (cons) {
    // A constrained seed starts inside its limits, each hinge whose range has a
    // straight joint on its edge (or outside it) bent to the middle of its range,
    // so the chain is not held straight against a one-sided hinge.
    const seed = out.map((p) => p.slice());
    for (let i = 0; i < n - 1; i++) {
      let d = bound(i, dir(seed[i], seed[i + 1], along));
      const k = cons[i];
      if (k && k.angles && i > 0) {
        const { r, axis } = frame(i, k);
        const rp = norm(across(r, axis)), dp = across(d, axis);
        const th = len(dp) > EPS ? Math.atan2(dot(axis, cross(rp, d)), dot(rp, d)) : 0;
        const [lo, hi] = k.angles;
        if (!(th > lo + 1e-9 && th < hi - 1e-9)) {
          const t = (lo + hi) / 2;
          d = bound(i, comb(rp, Math.cos(t), cross(axis, rp), Math.sin(t)));
        }
      }
      out[i + 1] = comb(out[i], 1, d, lengths[i]);
    }
    // A free first joint aims the seed's end at the goal.
    const from = dir(root, out[n - 1], null);
    if (!cons[0] && from) {
      const c = dot(from, along), ax = cross(from, along);
      const half = dim === 2 ? [0, 0, 1] : ortho(from);
      const turn = (v) => (1 + c <= 1e-9 ? comb(half, 2 * dot(half, v), v, -1) : comb(comb(v, c, cross(ax, v), 1), 1, ax, dot(ax, v) / (1 + c)));
      for (let i = 1; i < n; i++) out[i] = comb(root, 1, turn(sub(out[i], root)), 1);
    }
  }
  let best = null;
  // A constrained chain takes at least one pass, so its limits always hold.
  while ((cons && iterations === 0) || (len(sub(out[n - 1], goal)) > tolerance && iterations < cap)) {
    iterations++;
    out[n - 1] = goal.slice();
    for (let i = n - 2; i >= 0; i--) {
      out[i] = comb(out[i + 1], 1, dir(out[i + 1], out[i], along.map((x) => -x)), lengths[i]);
      unbend(i);
      flatten(i);
    }
    if (pole) for (let i = 1; i < n - 1; i++) toPole(i);
    out[0] = root.slice();
    for (let i = 0; i < n - 1; i++) out[i + 1] = comb(out[i], 1, bound(i, limit(i, dir(out[i], out[i + 1], along))), lengths[i]);
    // Every constrained forward pass keeps the limits; the closest one is kept.
    if (cons && (!best || len(sub(out[n - 1], goal)) < best.error)) best = { error: len(sub(out[n - 1], goal)), joints: out.map((p) => p.slice()) };
  }
  if (best) best.joints.forEach((p, i) => { out[i] = p; });
  return done(iterations);
}

/**
 * Solves several chains hung from one root toward world-locked contacts. `spec`
 * is `{ root, chains, up, compliance, softness, support, tolerance, iterations }`.
 * `root` is the nominal root, [x, y] or [x, y, z]; each chain's `joints` are
 * placed with it, so moving the root carries every chain's first joint (and
 * `pole`) along before `fabrik` solves it.
 *
 * A chain aims at `target` (`planted` default true, `weight` in [0, 1], default
 * 1 when planted, else 0) or at a gait contact: `contact` as `gaitAt` gives it,
 * `anchors` a list of points (indices clamped to it) or a function of the
 * index, and `lift`, the clearance along `up` at mid-swing. A planted contact
 * aims exactly at its anchor; a swinging one travels from anchor to next
 * anchor on a smoothstep and an arc, its weight easing to 0 across the middle
 * half of the swing. `pole`, `maxBend`, `constraints`, `tolerance` (default
 * 1e-6) and `iterations` (default 64) pass to `fabrik`.
 *
 * `up` (default -y, away from the support surface on a canvas) sets height.
 * `support` in [0, 1] (default 0) first moves the root across the ground toward
 * the hull of the weighted contacts. `compliance` in [0, 1] (default 1) then
 * moves the root across the ground as far as a contact beyond a chain's length
 * needs, and lowers it until every weighted chain can reach, a smooth minimum
 * of `softness` (distance, default 0.02 of the mean chain length) keeping the
 * height free of kinks. A chain limited by constraints or maxBend that still
 * misses lowers the root further by a short search.
 *
 * Returns `{ root, chains, inSupport, supportPolygon }`: each chain
 * `{ joints, target, planted, reached, iterations, error }`; the planted
 * contacts' support (a ground interval in 2D, a convex hull counter-clockwise
 * about `up` in 3D, laid on their mean height); and whether the root lies
 * over it.
 */
function stance(spec) {
  const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!plain(spec)) throw new TypeError(`stance: spec must be { root, chains, ... }, got ${spec}`);
  const dim = Array.isArray(spec.root) ? spec.root.length : 0;
  if ((dim !== 2 && dim !== 3) || !spec.root.every(Number.isFinite)) throw new TypeError('stance: root must be a finite [x, y] or [x, y, z]');
  const to3 = (p, what) => {
    if (!Array.isArray(p) || p.length !== dim || !p.every(Number.isFinite)) {
      throw new TypeError(`stance: ${what} must be a finite ${dim === 2 ? '[x, y]' : '[x, y, z]'}, like the root`);
    }
    return dim === 2 ? [p[0], p[1], 0] : p.slice();
  };
  const back = (p) => p.slice(0, dim);
  const sub = (p, q) => comb(p, 1, q, -1);
  const len = (v) => Math.hypot(v[0], v[1], v[2]);
  const norm = (v) => { const l = len(v); return v.map((x) => x / l); };
  const across = (v, axis) => comb(v, 1, axis, -dot(v, axis));
  const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const smin = (a, b, k) => (k === 0 ? Math.min(a, b) : 0.5 * (a + b - Math.sqrt((a - b) * (a - b) + k * k)));
  const fraction = (v, what) => {
    if (!(Number.isFinite(v) && v >= 0 && v <= 1)) throw new RangeError(`stance: ${what} must be a number in [0, 1], got ${v}`);
    return v;
  };

  const root = to3(spec.root, 'root');
  const up0 = to3(spec.up ?? (dim === 2 ? [0, -1] : [0, -1, 0]), 'up');
  if (!(len(up0) > 0)) throw new RangeError('stance: up must have a length above 0');
  const up = norm(up0);
  const compliance = fraction(spec.compliance ?? 1, 'compliance');
  const support = fraction(spec.support ?? 0, 'support');
  if (!Array.isArray(spec.chains) || spec.chains.length === 0) {
    throw new TypeError(`stance: chains must be a non-empty list, got ${Array.isArray(spec.chains) ? '[]' : spec.chains}`);
  }

  const chains = spec.chains.map((c, k) => {
    const at = `chain ${k}`;
    if (!plain(c)) throw new TypeError(`stance: ${at} must be { joints, target } or { joints, contact, anchors }, got ${c}`);
    if (!Array.isArray(c.joints) || c.joints.length < 2) throw new TypeError(`stance: ${at} joints must be a list of at least 2 points`);
    const joints = c.joints.map((p, i) => to3(p, `${at} joint ${i}`));
    let L = 0;
    for (let i = 0; i < joints.length - 1; i++) {
      const s = len(sub(joints[i + 1], joints[i]));
      if (!(s > 0)) throw new RangeError(`stance: ${at} joints ${i} and ${i + 1} must not coincide`);
      L += s;
    }
    let target, planted, weight;
    if (c.contact !== undefined) {
      if (c.target !== undefined) throw new TypeError(`stance: ${at} takes a target or a contact, not both`);
      const ct = c.contact;
      if (!plain(ct) || typeof ct.planted !== 'boolean' || !Number.isInteger(ct.anchor) || !Number.isInteger(ct.nextAnchor) || !Number.isFinite(ct.u)) {
        throw new TypeError(`stance: ${at} contact must be { planted, anchor, nextAnchor, u }, as gaitAt gives it`);
      }
      const { anchors } = c;
      if (typeof anchors !== 'function' && !(Array.isArray(anchors) && anchors.length > 0)) {
        throw new TypeError(`stance: ${at} anchors must be a non-empty list of points or a function of the anchor index`);
      }
      const anchorAt = (i) => to3(typeof anchors === 'function' ? anchors(i) : anchors[Math.min(Math.max(i, 0), anchors.length - 1)], `${at} anchor ${i}`);
      const lift = c.lift ?? 0;
      if (!(Number.isFinite(lift) && lift >= 0)) throw new RangeError(`stance: ${at} lift must be a finite number >= 0, got ${lift}`);
      planted = ct.planted;
      if (planted) {
        target = anchorAt(ct.anchor);
        weight = 1;
      } else {
        const u = ct.u;
        if (u < 0 || u > 1) throw new RangeError(`stance: ${at} contact u must be in [0, 1], got ${u}`);
        const s = smooth(u), arc = 1 - Math.abs(2 * u - 1);
        target = comb(comb(anchorAt(ct.anchor), 1 - s, anchorAt(ct.nextAnchor), s), 1, up, lift * arc * arc * (3 - 2 * arc));
        weight = Math.max(1 - smooth(u / 0.25), smooth((u - 0.75) / 0.25));
      }
    } else {
      target = to3(c.target, `${at} target`);
      planted = c.planted ?? true;
      if (typeof planted !== 'boolean') throw new TypeError(`stance: ${at} planted must be true or false, got ${planted}`);
      weight = fraction(c.weight ?? (planted ? 1 : 0), `${at} weight`);
    }
    const pole = c.pole == null ? null : to3(c.pole, `${at} pole`);
    const tol = c.tolerance ?? spec.tolerance ?? 1e-6;
    const opt = { maxBend: c.maxBend ?? null, constraints: c.constraints ?? null, tolerance: tol, iterations: c.iterations ?? spec.iterations ?? 64 };
    return { joints, L, target, planted, weight, pole, opt, offset: sub(joints[0], root) };
  });
  const softness = spec.softness ?? 0.02 * chains.reduce((a, c) => a + c.L, 0) / chains.length;
  if (!(Number.isFinite(softness) && softness >= 0)) throw new RangeError(`stance: softness must be a finite distance >= 0, got ${softness}`);

  // Ground coordinates across `up`: one in 2D, two in 3D (e1, e2, up right-handed).
  const e1 = dim === 2 ? [-up[1], up[0], 0] : norm(across(Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], up));
  const e2 = cross(up, e1);
  const ground = (p) => (dim === 2 ? [dot(p, e1)] : [dot(p, e1), dot(p, e2)]);
  // Indices of the convex hull of ground points: [low, high] in 1D, counter-clockwise in 2D.
  const hullOf = (g) => {
    if (dim === 2) {
      let lo = 0, hi = 0;
      g.forEach((p, i) => { if (p[0] < g[lo][0]) lo = i; if (p[0] > g[hi][0]) hi = i; });
      return g.length === 1 ? [0] : [lo, hi];
    }
    const turn = (o, a, b) => (g[a][0] - g[o][0]) * (g[b][1] - g[o][1]) - (g[a][1] - g[o][1]) * (g[b][0] - g[o][0]);
    const half = (list) => {
      const h = [];
      for (const i of list) {
        while (h.length >= 2 && turn(h[h.length - 2], h[h.length - 1], i) <= 0) h.pop();
        h.push(i);
      }
      h.pop();
      return h;
    };
    const idx = g.map((_, i) => i).sort((a, b) => g[a][0] - g[b][0] || g[a][1] - g[b][1]);
    const h = half(idx).concat(half(idx.slice().reverse()));
    return h.length ? h : [idx[0]];
  };
  // The point of a hull (ground points, as hullOf orders them) nearest q.
  const nearest = (h, q) => {
    if (dim === 2) return [Math.min(Math.max(q[0], h[0][0]), h[h.length - 1][0])];
    if (h.length >= 3 && h.every((a, i) => {
      const b = h[(i + 1) % h.length];
      return (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) >= 0;
    })) return q;
    let best = h[0];
    for (let i = 0; i < (h.length === 2 ? 1 : h.length) && h.length > 1; i++) {
      const a = h[i], b = h[(i + 1) % h.length];
      const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / l2)) : 0;
      const p = [a[0] + t * ex, a[1] + t * ey];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.hypot(best[0] - q[0], best[1] - q[1])) best = p;
    }
    return best;
  };
  const shiftGround = (p, g) => comb(comb(p, 1, e1, g[0]), 1, e2, g[1] || 0);

  let R = root.slice();
  const active = chains.filter((c) => c.weight > 0);
  const W = active.reduce((a, c) => a + c.weight, 0);
  if (support > 0 && W > 0) {
    // A contact with less weight sits nearer the weighted centroid, so the hull
    // changes smoothly as contacts lift and land.
    const gs = active.map((c) => ground(c.target));
    const mid = gs[0].map((_, j) => gs.reduce((a, g, i) => a + active[i].weight * g[j], 0) / W);
    const pts = gs.map((g, i) => g.map((x, j) => mid[j] + (x - mid[j]) * active[i].weight));
    const q = ground(R), p = nearest(hullOf(pts).map((i) => pts[i]), q);
    const k = support * Math.min(1, W);
    R = shiftGround(R, p.map((x, j) => k * (x - q[j])));
  }
  if (compliance > 0) {
    // Across the ground, no farther from a contact than leaves `softness` of height.
    for (const c of active) {
      const h = across(sub(comb(R, 1, c.offset, 1), c.target), up), d = len(h);
      const room = Math.sqrt(Math.max(0, c.L * c.L - softness * softness));
      if (d > room) R = comb(R, 1, h, -compliance * c.weight * (d - room) / d);
    }
    let dh = 0;
    for (const c of active) {
      const v = sub(comb(R, 1, c.offset, 1), c.target);
      const d = len(across(v, up));
      const m = smin(dh, Math.sqrt(Math.max(0, c.L * c.L - d * d)) - dot(v, up), softness);
      dh += c.weight * (m - dh);
    }
    R = comb(R, 1, up, compliance * dh);
  }

  const solveChain = (c, shift) => {
    const opt = { ...c.opt, pole: c.pole && back(comb(c.pole, 1, shift, 1)) };
    let r = fabrik(c.joints.map((p) => back(comb(p, 1, shift, 1))), back(c.target), opt);
    // FABRIK creeps toward a target near full reach from a straight seed; a
    // free chain resumes from where it stopped. A constrained one does not,
    // since its rest directions come from its seed.
    for (let k = 0; k < 3 && !r.reached && opt.constraints === null; k++) {
      const again = fabrik(r.joints, back(c.target), opt);
      if (!(again.error < r.error)) break;
      r = { ...again, iterations: r.iterations + again.iterations };
    }
    return r;
  };
  const solve = (at) => chains.map((c) => solveChain(c, sub(at, root)));
  if (compliance > 0) {
    // A limited chain that still misses lowers the root by the drop it needs,
    // scaled by its weight, so the height eases as a contact lifts or lands.
    // Lighter chains go first, so a fully planted chain gets all it needs last.
    const limited = active.filter((c) => c.opt.constraints !== null || c.opt.maxBend !== null).sort((a, b) => a.weight - b.weight);
    for (const c of limited) {
      const err = (t) => solveChain(c, sub(comb(R, 1, up, -t), root)).error;
      let lo = 0, e0 = err(0), hit = null, best = { t: 0, e: e0 };
      if (e0 <= c.opt.tolerance) continue;
      for (let j = 1; j <= 8 && hit === null; j++) {
        const t = (c.L * j) / 8, e = err(t);
        if (e <= c.opt.tolerance) hit = t;
        else { lo = t; if (e < best.e) best = { t, e }; }
      }
      if (hit !== null) {
        for (let j = 0; j < 12; j++) {
          const t = (lo + hit) / 2;
          if (err(t) <= c.opt.tolerance) hit = t;
          else lo = t;
        }
      }
      R = comb(R, 1, up, -compliance * c.weight * (hit ?? best.t));
    }
  }
  let solved = solve(R);
  // How far the worst fully planted chain misses beyond its tolerance.
  const miss = (s) => Math.max(...chains.map((c, k) => (c.weight === 1 ? s[k].error - c.opt.tolerance : -Infinity)));
  if (compliance > 0 && miss(solved) > 0 && chains.some((c) => c.weight === 1 && (c.opt.constraints !== null || c.opt.maxBend !== null))) {
    const top = Math.max(...chains.filter((c) => c.weight === 1).map((c) => c.L));
    const lowered = (t) => solve(comb(R, 1, up, -t));
    let best = { t: 0, s: solved, e: miss(solved) }, lo = 0, hit = null;
    for (let k = 1; k <= 8 && hit === null; k++) {
      const t = (top * k) / 8, s = lowered(t), e = miss(s);
      if (e <= 0) hit = { t, s };
      else { lo = t; if (e < best.e) best = { t, s, e }; }
    }
    if (hit) {
      for (let k = 0; k < 12; k++) {
        const t = (lo + hit.t) / 2, s = lowered(t);
        if (miss(s) <= 0) hit = { t, s };
        else lo = t;
      }
      best = hit;
    }
    R = comb(R, 1, up, -best.t);
    solved = best.s;
  }

  const down = chains.filter((c) => c.planted);
  let supportPolygon = [], inSupport = false;
  if (down.length) {
    const gs = down.map((c) => ground(c.target));
    const h = hullOf(gs);
    const q = ground(R), p = nearest(h.map((i) => gs[i]), q);
    inSupport = Math.hypot(...p.map((x, j) => x - q[j])) <= 1e-9;
    const meanH = down.reduce((a, c) => a + dot(c.target, up), 0) / down.length;
    supportPolygon = h.map((i) => back(dim === 3 && down.length > 1 ? comb(down[i].target, 1, up, meanH - dot(down[i].target, up)) : down[i].target));
  }
  return {
    root: back(R),
    chains: solved.map((s, k) => ({ joints: s.joints, target: back(chains[k].target), planted: chains[k].planted, reached: s.reached, iterations: s.iterations, error: s.error })),
    inSupport,
    supportPolygon,
  };
}

module.exports = { pose, reach, project, fabrik, stance };
