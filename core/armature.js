// Depth armature: jointed segments posed in 3D and projected to the picture.
// Any jointed thing fits, such as a limb, a crane arm, a tail or a branch:
// segments with a length and a radius at each end, joints that bend and twist,
// a two-segment reach with a bend direction, and a projection that returns each
// segment's ends, foreshortening and section ellipses. And closed volumes of
// stacked sections, turned in yaw, pitch and roll: their outline, which part of
// a curve on or off the surface shows, and what shows of a ball in a recess.
// Pure functions, no canvas.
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
 * Solves a chain of any number of joints toward `target` by FABRIK: each pass pulls the chain from its end to the target and
 * back to its root, keeping every segment's length. Joints are all `[x, y]` or
 * all `[x, y, z]`; the result has the same form. A target beyond the chain's
 * length straightens it toward the target. `pole` turns each middle joint, about
 * the line through its neighbours, to the pole's side; `maxBend` (radians, in
 * `(0, PI]`) caps the turn at each middle joint, so a target it rules out is not
 * reached. Both hold for a chain whose end already touches the target; without
 * `constraints`, one that keeps them comes back as given. Returns
 * `{ joints, reached, iterations, error }`.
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
  // Whether every middle joint bends within maxBend and lies on the pole's side.
  const settled = () => {
    for (let i = 1; i < n - 1; i++) {
      const p = out[i], d = dir(p, out[i + 1], along);
      if (limit(i, d) !== d) return false;
      if (pole) toPole(i);
      const moved = len(sub(out[i], p));
      out[i] = p;
      if (moved > tolerance) return false;
    }
    return true;
  };
  if (!cons && len(sub(out[n - 1], goal)) <= tolerance && settled()) return done(0);
  const straight = out.every((p, i) => i === 0 || len(across(sub(p, root), dir(root, out[n - 1], along))) <= 1e-9 * total);
  if (straight) for (let i = 1; i < n - 1; i++) out[i] = comb(out[i], 1, side, total * 1e-3);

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
  // At least one pass, so the limits hold even where the end already touches the target.
  do {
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
  } while (len(sub(out[n - 1], goal)) > tolerance && iterations < cap);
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

// ---------------------------------------------------------------------------
// Closed volumes: stacked superellipse sections between two rounded ends
// ---------------------------------------------------------------------------

// A sight line counts as blocked once the solid field falls below -BLOCK. The
// field is 0 on the surface and -1 on a volume's middle line.
const BLOCK = 1e-7;
// Samples along the part of a sight line that crosses a volume's bounding box.
const SIGHT = 96;
// A stretch between two marks shorter than this many of those steps gets this many of its own.
const THIN = 4;

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const shown = (v) => (Array.isArray(v) ? `[${v.join(', ')}]` : `${v}`);

function finiteNumbers(name, what, v, n, form) {
  if (!Array.isArray(v) || v.length !== n || !v.every(Number.isFinite)) {
    throw new TypeError(`${name}: ${what} must be ${form}, ${n} finite numbers, got ${shown(v)}`);
  }
  return v;
}

/** The picture basis and eye that `project`'s options set, checked for `name`. */
function lens(name, options) {
  if (!isRecord(options)) throw new TypeError(`${name}: view must be { view, up, focal, centre, perspective }, got ${shown(options)}`);
  const { view = [0, 0, 1], up = [0, -1, 0], focal = Infinity, centre = [0, 0, 0], perspective = 'weak' } = options;
  finite3(name, 'view', view);
  finite3(name, 'up', up);
  finite3(name, 'centre', centre);
  const V = unit(name, 'view', view);
  const rise = comb(up, 1, V, -dot(up, V));
  if (Math.hypot(...rise) <= EPS * Math.hypot(...up)) throw new RangeError(`${name}: up must not be zero or parallel to view`);
  if (focal !== Infinity && !(Number.isFinite(focal) && focal > 0)) {
    throw new RangeError(`${name}: focal must be Infinity or a finite number above 0, got ${focal}`);
  }
  if (perspective !== 'weak' && perspective !== 'joint') {
    throw new RangeError(`${name}: perspective must be 'weak' or 'joint', got ${JSON.stringify(perspective)}`);
  }
  const right = cross(V, unit(name, 'up', rise));
  return { V, right, down: cross(V, right), focal, centre, joint: perspective === 'joint' && focal !== Infinity };
}

/** A copy of `volume` with its defaults filled in, checked for `name`. */
function checkVolume(name, volume) {
  if (!isRecord(volume)) throw new TypeError(`${name}: volume must be { sections, round, swells, at, turn }, got ${shown(volume)}`);
  const { sections: list, swells: swellList = [], at = [0, 0, 0], turn = {} } = volume;
  if (!Array.isArray(list) || list.length < 2) {
    throw new TypeError(`${name}: sections must be a list of at least 2 sections, got ${Array.isArray(list) ? list.length : list}`);
  }
  const sections = list.map((s, i) => {
    const where = `section ${i}`;
    if (!isRecord(s)) throw new TypeError(`${name}: ${where} must be { y, half, power, shift }, got ${shown(s)}`);
    const { y, half, power = 2, shift = [0, 0] } = s;
    if (!Number.isFinite(y)) throw new TypeError(`${name}: ${where} y must be a finite number, got ${shown(y)}`);
    if (i > 0 && !(y > list[i - 1].y)) throw new RangeError(`${name}: ${where} y must be above the y of section ${i - 1}, ${list[i - 1].y}, got ${y}`);
    finiteNumbers(name, `${where} half`, half, 2, '[across, depth]');
    if (!half.every((v) => v > 0)) throw new RangeError(`${name}: ${where} half must hold numbers above 0, got ${shown(half)}`);
    if (!Number.isFinite(power)) throw new TypeError(`${name}: ${where} power must be a finite number, got ${shown(power)}`);
    if (power < 1.2 || power > 8) throw new RangeError(`${name}: ${where} power must be in [1.2, 8], got ${power}`);
    finiteNumbers(name, `${where} shift`, shift, 2, '[x, z]');
    return { y, half, power, shift };
  });
  const last = sections[sections.length - 1];
  const { round = [Math.min(...sections[0].half), Math.min(...last.half)] } = volume;
  finiteNumbers(name, 'round', round, 2, '[first, last]');
  if (!round.every((v) => v > 0)) throw new RangeError(`${name}: round must hold heights above 0, got ${shown(round)}`);
  // Thinner than this, an end's height is lost to rounding and the end is left open.
  const least = 1e-12 * Math.max(Math.abs(sections[0].y), Math.abs(last.y));
  if (!round.every((v) => v > least)) throw new RangeError(`${name}: round must hold heights above ${least}, 1e-12 of the farthest section y, got ${shown(round)}`);
  if (!Array.isArray(swellList)) throw new TypeError(`${name}: swells must be a list, got ${shown(swellList)}`);
  const swells = swellList.map((s, i) => {
    const where = `swell ${i}`;
    if (!isRecord(s)) throw new TypeError(`${name}: ${where} must be { y, spread, by, side }, got ${shown(s)}`);
    const { y, spread, by, side = [0, 0] } = s;
    if (!Number.isFinite(y)) throw new TypeError(`${name}: ${where} y must be a finite number, got ${shown(y)}`);
    if (y < sections[0].y || y > last.y) throw new RangeError(`${name}: ${where} y must be within the sections, ${sections[0].y} to ${last.y}, got ${y}`);
    if (!Number.isFinite(spread)) throw new TypeError(`${name}: ${where} spread must be a finite number, got ${shown(spread)}`);
    if (!(spread > 0)) throw new RangeError(`${name}: ${where} spread must be above 0, got ${spread}`);
    finiteNumbers(name, `${where} by`, by, 2, '[across, depth]');
    if (!by.every((v) => v >= 0) || !by.some((v) => v > 0)) {
      throw new RangeError(`${name}: ${where} by must hold numbers not below 0, at least one above 0, got ${shown(by)}`);
    }
    finiteNumbers(name, `${where} side`, side, 2, '[across, depth]');
    if (!side.every((v) => v === -1 || v === 0 || v === 1)) {
      throw new RangeError(`${name}: ${where} side must hold -1, 0 or 1, got ${shown(side)}`);
    }
    return { y, spread, by, side };
  });
  finite3(name, 'at', at);
  if (!isRecord(turn)) throw new TypeError(`${name}: turn must be { yaw, pitch, roll }, got ${shown(turn)}`);
  const { yaw = 0, pitch = 0, roll = 0 } = turn;
  for (const [key, v] of Object.entries({ yaw, pitch, roll })) {
    if (!Number.isFinite(v)) throw new TypeError(`${name}: turn ${key} must be a finite angle in radians, got ${shown(v)}`);
  }
  return { sections, round, swells, at, turn: { yaw, pitch, roll } };
}

/**
 * The surface of a checked volume in its own frame: `field(x, y, z)` (below 0
 * inside, 0 on the surface), `normal(x, y, z)`, `point([around, y, out])`, the
 * bounds, and `marks`: the heights, in order, where its formula changes.
 */
function surface({ sections, round, swells }) {
  const n = sections.length;
  const ys = sections.map((s) => s.y);
  const first = ys[0], last = ys[n - 1], low = first - round[0], high = last + round[1];
  const rows = sections.map((s) => [s.half[0], s.half[1], s.power, s.shift[0], s.shift[1]]);
  // Monotone cubic slopes: level at both ends and at each turn, the weighted
  // harmonic mean of the two secants elsewhere, so no value overshoots.
  const slopes = rows.map((row, i) => row.map((v, k) => {
    if (i === 0 || i === n - 1) return 0;
    const h0 = ys[i] - ys[i - 1], h1 = ys[i + 1] - ys[i];
    const d0 = (v - rows[i - 1][k]) / h0, d1 = (rows[i + 1][k] - v) / h1;
    if (!(d0 * d1 > 0)) return 0;
    const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
    return (w0 + w1) / (w0 / d0 + w1 / d1);
  }));
  // Halves (-x, -z), power, shifts and halves (+x, +z) at height y, written into one scratch array.
  const now = [0, 0, 0, 0, 0, 0, 0];
  const shapeAt = (y) => {
    let i = 0;
    while (i < n - 2 && y > ys[i + 1]) i++;
    const t = Math.min(1, Math.max(0, (y - ys[i]) / (ys[i + 1] - ys[i])));
    const h = ys[i + 1] - ys[i], u = 1 - t, s = t * t * (3 - 2 * t);
    const p = rows[i], q = rows[i + 1], mp = slopes[i], mq = slopes[i + 1];
    const a = h * t * u * u, b = h * t * t * u;
    for (let k = 0; k < 5; k++) now[k] = p[k] + (q[k] - p[k]) * s + a * mp[k] - b * mq[k];
    now[5] = now[0];
    now[6] = now[1];
    for (let k = 0; k < swells.length; k++) {
      const w = swells[k], r = (y - w.y) / w.spread;
      if (Math.abs(r) >= 1) continue;
      const fall = 1 - r * r;
      const d0 = w.by[0] * fall * fall, d1 = w.by[1] * fall * fall;
      if (w.side[0] <= 0) now[0] += d0;
      if (w.side[0] >= 0) now[5] += d0;
      if (w.side[1] <= 0) now[1] += d1;
      if (w.side[1] >= 0) now[6] += d1;
    }
  };
  const powerNorm = (a, b, p) => {
    if (p === 2) return Math.sqrt(a * a + b * b);
    const hi = a > b ? a : b;
    // exp and log run several times faster than ** here, and this is the hot path.
    return hi === 0 ? 0 : hi * Math.exp(Math.log(1 + Math.exp(p * Math.log((a > b ? b : a) / hi))) / p);
  };
  const capAt = (y) => (y < first ? (first - y) / round[0] : y > last ? (y - last) / round[1] : 0);
  // 1 on the section's own curve at height y, before an end rounds it.
  const level = (x, y, z) => {
    shapeAt(y);
    const dx = x - now[3], dz = z - now[4];
    return powerNorm(Math.abs(dx) / (dx < 0 ? now[0] : now[5]), Math.abs(dz) / (dz < 0 ? now[1] : now[6]), now[2]);
  };
  const field = (x, y, z) => {
    const m = level(x, y, z), d = capAt(y);
    return (d === 0 ? m : Math.sqrt(m * m + d * d)) - 1;
  };
  const step = (high - low) * 1e-6;
  const normal = (x, y, z) => {
    shapeAt(y);
    const [a0, b0, p, sx, sz, a1, b1] = now;
    const dx = x - sx, dz = z - sz;
    const a = dx < 0 ? a0 : a1, b = dz < 0 ? b0 : b1;
    const X = dx / a, Z = dz / b;
    const m = powerNorm(Math.abs(X), Math.abs(Z), p);
    const d = capAt(y), whole = Math.hypot(m, d);
    const part = (v, half) => (m === 0 ? 0 : Math.sign(v) * (Math.abs(v) / m) ** (p - 1) * m / (whole * half));
    // Only the section's part is a difference: an end may be thinner than the step.
    const rise = (level(x, y + step, z) - level(x, y - step, z)) / (2 * step);
    const g = [part(X, a), (m * rise + (y < first ? -d / round[0] : d / round[1])) / whole, part(Z, b)];
    const len = Math.hypot(...g);
    return g.map((v) => v / len);
  };
  const point = ([around, y, out = 0]) => {
    shapeAt(y);
    const [a0, b0, p, sx, sz, a1, b1] = now;
    const d = capAt(y);
    const left = 1 - d * d;
    const s = Math.sin(around), c = -Math.cos(around);
    const a = s < 0 ? a0 : a1, b = c < 0 ? b0 : b1;
    const k = left > 1e-14 ? Math.sqrt(left) / powerNorm(Math.abs(s), Math.abs(c), p) : 0;
    const q = [sx + a * k * s, y, sz + b * k * c];
    return out === 0 ? q : comb(q, 1, normal(...q), out);
  };
  const reachOf = (half, shift) => Math.max(...rows.map((r) => r[half])) + swells.reduce((sum, w) => sum + w.by[half], 0)
    + Math.max(...rows.map((r) => Math.abs(r[shift])));
  const box = [reachOf(0, 3), reachOf(1, 4)];
  const marks = [low, ...ys, high, ...swells.flatMap((w) => [w.y - w.spread, w.y, w.y + w.spread])]
    .filter((y) => y >= low && y <= high).sort((a, b) => a - b);
  return { field, normal, point, first, last, low, high, round, marks, box };
}

/** A checked volume placed by its turn and seen through `options`, in its own frame. */
function place(name, volume, options) {
  const v = checkVolume(name, volume);
  const eye = lens(name, options);
  const { V, right, down, focal, centre, joint } = eye;
  const { yaw, pitch, roll } = v.turn;
  const turned = ([x, y, z]) => {
    const y1 = y * Math.cos(pitch) + z * Math.sin(pitch), z1 = z * Math.cos(pitch) - y * Math.sin(pitch);
    const x2 = x * Math.cos(roll) - y1 * Math.sin(roll), y2 = x * Math.sin(roll) + y1 * Math.cos(roll);
    return [x2 * Math.cos(yaw) - z1 * Math.sin(yaw), y2, x2 * Math.sin(yaw) + z1 * Math.cos(yaw)];
  };
  const axes = [turned([1, 0, 0]), turned([0, 1, 0]), turned([0, 0, 1])];
  const local = (w) => axes.map((a) => dot(w, a));
  const from = comb(v.at, 1, centre, -1);
  const R = local(right), D = local(down), F = local(V);
  const x0 = dot(from, right), y0 = dot(from, down), z0 = dot(from, V);
  const cx = dot(centre, right), cy = dot(centre, down);
  if (focal !== Infinity && !joint && !(focal + z0 > 0)) {
    throw new RangeError(`${name}: focal + depth of at must be above 0, got ${focal} + ${z0}; move the volume in front of the eye`);
  }
  const flat = focal === Infinity ? 1 : focal / (focal + z0);
  const back = F.map((c) => -c);
  const eyePoint = joint ? local(comb(comb(centre, 1, V, -focal), 1, v.at, -1)) : null;
  return {
    ...surface(v),
    turned,
    world: (p) => comb(turned(p), 1, v.at, 1),
    eyePoint,
    /** The picture point, depth and scale of a local point; `what` names it when it is not in front of the eye. */
    picture(p, what) {
      const depth = dot(p, F) + z0;
      if (joint && !(focal + depth > 0)) {
        throw new RangeError(`${name}: focal + depth of ${what} must be above 0, got ${focal} + ${depth}; move it in front of the eye`);
      }
      const scale = joint ? focal / (focal + depth) : flat;
      return { at: [cx + scale * (dot(p, R) + x0), cy + scale * (dot(p, D) + y0)], depth, scale };
    },
    /** The unit direction from a local point to the eye, and how far the eye is. */
    sight(p) {
      if (!joint) return { dir: back, far: Infinity };
      const e = comb(eyePoint, 1, p, -1), far = Math.hypot(...e);
      return { dir: e.map((c) => c / far), far };
    },
  };
}

/**
 * The lowest value of `field` on the line p + t dir, for t from 0 to `far`,
 * inside the volume's bounding box; Infinity when the line misses the box. It
 * samples the line evenly, and again across each stretch between two marks too
 * thin for those samples, then closes in on every low sample by golden section.
 * It stops at the first value below `enough`.
 */
function lowest(solid, field, p, dir, far, enough) {
  let t0 = 0, t1 = far;
  const bounds = [[-solid.box[0], solid.box[0]], [solid.low, solid.high], [-solid.box[1], solid.box[1]]];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(dir[k]) < EPS) {
      if (p[k] < bounds[k][0] || p[k] > bounds[k][1]) return Infinity;
      continue;
    }
    const a = (bounds[k][0] - p[k]) / dir[k], b = (bounds[k][1] - p[k]) / dir[k];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  if (!(t1 >= t0)) return Infinity;
  const along = (t) => field(p[0] + t * dir[0], p[1] + t * dir[1], p[2] + t * dir[2]);
  let best = Infinity;
  const golden = (a, b) => {
    const g = (Math.sqrt(5) - 1) / 2;
    let l = b - g * (b - a), r = a + g * (b - a), fl = along(l), fr = along(r);
    for (let k = 0; k < 18; k++) {
      if (fl < fr) { b = r; r = l; fr = fl; l = b - g * (b - a); fl = along(l); }
      else { a = l; l = r; fl = fr; r = a + g * (b - a); fr = along(r); }
    }
    return Math.min(fl, fr);
  };
  const gap = (t1 - t0) / SIGHT;
  const times = [], values = [];
  const sample = (t) => {
    times.push(t);
    values.push(along(t));
    best = Math.min(best, values[values.length - 1]);
    return best < enough;
  };
  for (let i = 0; i <= SIGHT; i++) if (sample(t0 + i * gap)) return best;
  if (Math.abs(dir[1]) >= EPS) {
    for (let k = 0; k + 1 < solid.marks.length; k++) {
      const u = (solid.marks[k] - p[1]) / dir[1], v = (solid.marks[k + 1] - p[1]) / dir[1];
      const a = Math.max(t0, Math.min(u, v)), b = Math.min(t1, Math.max(u, v));
      if (!(b > a && b - a < THIN * gap)) continue;
      for (let j = 0; j <= THIN; j++) if (sample(a + ((b - a) * j) / THIN)) return best;
    }
  }
  // The samples in order, each place once, so every low one lies between two others.
  let order = [...times.keys()];
  if (order.length > SIGHT + 1) {
    order.sort((i, j) => times[i] - times[j]);
    order = order.filter((i, k) => k === 0 || times[i] - times[order[k - 1]] > EPS * (t1 - t0));
  }
  const n = order.length - 1;
  for (let i = 0; i <= n; i++) {
    const f = values[order[i]];
    if ((i > 0 && !(f < values[order[i - 1]])) || (i < n && !(f <= values[order[i + 1]]))) continue;
    const t = times[order[i]], a = i > 0 ? times[order[i - 1]] : t, b = i < n ? times[order[i + 1]] : t;
    const short = Math.min(t - a, b - t), long = Math.max(t - a, b - t);
    // Very uneven steps are searched apart, so the long one cannot hide the short one.
    best = Math.min(best, ...(short > 0 && long > 8 * short ? [golden(a, t), golden(t, b)] : [golden(a, b)]));
    if (best < enough) return best;
  }
  return best;
}

/** Where `f`, with fa and fb on either side of 0 at a and b, changes sign (Ridders' method). */
function signChange(f, a, fa, b, fb) {
  const tol = 1e-10 * Math.abs(b - a);
  let x = a;
  for (let k = 0; k < 60; k++) {
    const m = (a + b) / 2, fm = f(m);
    const before = x;
    const s = Math.sqrt(fm * fm - fa * fb);
    x = s > 0 ? m + (m - a) * Math.sign(fa - fb) * fm / s : m;
    if (Math.abs(x - before) <= tol) return x;
    const fx = f(x);
    // The four points in order along the edge; keep the pair where the sign changes.
    const list = (x - m) * (b - a) < 0 ? [[a, fa], [x, fx], [m, fm], [b, fb]] : [[a, fa], [m, fm], [x, fx], [b, fb]];
    const i = list.findIndex((q, j) => j < 3 && (q[1] >= 0) !== (list[j + 1][1] >= 0));
    [[a, fa], [b, fb]] = [list[i], list[i + 1]];
    if (Math.abs(b - a) <= tol) return (a + b) / 2;
  }
  return x;
}

/**
 * The closed loops where a field changes sign on a grid that wraps around its
 * `n` columns. `rows` holds each row's n values and `valueAt(column, row)` the
 * field at fractional grid positions. Every crossing is a root on its grid edge,
 * so no loop point is tied to the grid's spacing. A value of exactly 0 counts
 * as positive, and the positive side stays on one hand of every loop. With
 * `rim`, all beyond the last row is negative and loops run along that row.
 */
function levelLoops(n, rows, valueAt, rim) {
  const list = rim ? [...rows, new Array(n).fill(-1)] : rows;
  const next = new Map();
  // Edge 2 * (j * n + i) runs along row j from column i, the next id down column i from row j.
  for (let j = 0; j + 1 < list.length; j++) {
    for (let i = 0; i < n; i++) {
      const i1 = (i + 1) % n;
      const v = [list[j][i], list[j][i1], list[j + 1][i1], list[j + 1][i]].map((f) => f >= 0);
      if (v[0] === v[1] && v[1] === v[2] && v[2] === v[3]) continue;
      const ids = [2 * (j * n + i), 2 * (j * n + i1) + 1, 2 * ((j + 1) * n + i), 2 * (j * n + i) + 1];
      const falls = [0, 1, 2, 3].filter((k) => v[k] && !v[(k + 1) % 4]);
      const rises = [0, 1, 2, 3].filter((k) => !v[k] && v[(k + 1) % 4]);
      // Two crossings each way: the cell's centre says which corners join.
      const side = falls.length === 2 ? (valueAt(i + 0.5, j + 0.5) >= 0 ? 1 : 3) : 0;
      for (const k of falls) next.set(ids[k], ids[side ? (k + side) % 4 : rises[0]]);
    }
  }
  const cross01 = (id) => {
    const i = (id >> 1) % n, j = Math.floor((id >> 1) / n);
    if (id % 2 === 0) return [signChange((t) => valueAt(t, j), i, rows[j][i], i + 1, rows[j][(i + 1) % n]), j];
    if (j === rows.length - 1) return [i, j];
    return [i, signChange((t) => valueAt(i, t), j, rows[j][i], j + 1, rows[j + 1][i])];
  };
  const loops = [];
  while (next.size) {
    const loop = [];
    let id = next.keys().next().value;
    while (next.has(id)) {
      loop.push(cross01(id));
      const to = next.get(id);
      next.delete(id);
      id = to;
    }
    loops.push(loop);
  }
  return loops;
}

const signedArea = (ring) => ring.reduce((sum, [x, y], i) => {
  const [u, v] = ring[(i + 1) % ring.length];
  return sum + x * v - u * y;
}, 0) / 2;

/** `ring` without points within `near` of the last one kept, so no edge has zero length. */
function withoutRepeats(ring, near = 0) {
  const out = [];
  const apart = ([x, y], [u, v]) => Math.hypot(x - u, y - v) > near;
  for (const p of ring) if (!out.length || apart(p, out[out.length - 1])) out.push(p);
  while (out.length > 1 && !apart(out[0], out[out.length - 1])) out.pop();
  return out;
}

/**
 * The outer boundary of closed picture loops that may cross: from the point
 * with the lowest x, and the lowest y among those, it takes the outermost
 * branch wherever loops meet.
 */
function outerRing(loops) {
  const points = [], segments = [];
  for (const loop of loops) {
    const base = points.length;
    loop.forEach((p, i) => { points.push(p); segments.push([base + i, base + (i + 1) % loop.length]); });
  }
  // Crossings that fall on a point join that point, so nodes are kept as sets.
  const joined = points.map((_, i) => i);
  const node = (i) => { while (joined[i] !== i) i = joined[i]; return i; };
  const cuts = segments.map(() => []);
  const spans = segments.map(([a, b], k) => ({ k, a, b, lo: Math.min(points[a][0], points[b][0]), hi: Math.max(points[a][0], points[b][0]) }));
  spans.sort((s, t) => s.lo - t.lo || s.k - t.k);
  let crossings = 0;
  const NEAR = 1e-9;
  for (let m = 0; m < spans.length; m++) {
    const s = spans[m], p = points[s.a], rx = points[s.b][0] - p[0], ry = points[s.b][1] - p[1];
    for (let o = m + 1; o < spans.length && spans[o].lo <= s.hi; o++) {
      const t = spans[o];
      if (s.a === t.a || s.a === t.b || s.b === t.a || s.b === t.b) continue;
      const q = points[t.a], e = points[t.b];
      if (Math.max(q[1], e[1]) < Math.min(p[1], p[1] + ry) || Math.min(q[1], e[1]) > Math.max(p[1], p[1] + ry)) continue;
      const ux = e[0] - q[0], uy = e[1] - q[1], den = rx * uy - ry * ux;
      if (Math.abs(den) <= EPS * Math.hypot(rx, ry) * Math.hypot(ux, uy)) continue;
      const along = ((q[0] - p[0]) * uy - (q[1] - p[1]) * ux) / den;
      const other = ((q[0] - p[0]) * ry - (q[1] - p[1]) * rx) / den;
      if (along < -NEAR || along > 1 + NEAR || other < -NEAR || other > 1 + NEAR) continue;
      crossings++;
      const onS = along < NEAR ? s.a : along > 1 - NEAR ? s.b : -1;
      const onT = other < NEAR ? t.a : other > 1 - NEAR ? t.b : -1;
      if (onS >= 0 && onT >= 0) {
        joined[node(onS)] = node(onT);
        continue;
      }
      let at = Math.max(onS, onT);
      if (at < 0) {
        at = points.length;
        points.push([p[0] + along * rx, p[1] + along * ry]);
        joined.push(at);
      }
      if (onS < 0) cuts[s.k].push([along, at]);
      if (onT < 0) cuts[t.k].push([other, at]);
    }
  }
  if (loops.length === 1 && crossings === 0) return loops[0];
  const links = new Map();
  const link = (a, b) => { if (!links.has(a)) links.set(a, new Set()); links.get(a).add(b); };
  segments.forEach(([a, b], k) => {
    const chain = [a, ...cuts[k].sort((s, t) => s[0] - t[0]).map((c) => c[1]), b].map(node);
    for (let i = 0; i + 1 < chain.length; i++) if (chain[i] !== chain[i + 1]) { link(chain[i], chain[i + 1]); link(chain[i + 1], chain[i]); }
  });
  // Each node's branches in order of direction, so every step has one next branch.
  const branches = new Map();
  for (const [a, set] of links) {
    const turn = (b) => Math.atan2(points[b][1] - points[a][1], points[b][0] - points[a][0]);
    branches.set(a, [...set].sort((b, c) => turn(b) - turn(c) || b - c));
  }
  let start = -1;
  for (const a of branches.keys()) {
    if (start < 0 || points[a][0] < points[start][0] || (points[a][0] === points[start][0] && points[a][1] < points[start][1])) start = a;
  }
  const ring = [];
  const lead = branches.get(start)[0];
  let a = start, b = lead;
  do {
    ring.push(points[a]);
    const list = branches.get(b);
    const c = list[(list.indexOf(a) + 1) % list.length];
    [a, b] = [b, c];
  } while (a !== start || b !== lead);
  return ring;
}

/**
 * The outline of a closed volume: one closed ring of [x, y], its first point not
 * repeated, with a positive shoelace sum. It is the outer boundary of the whole
 * projected solid, not its convex hull, and leaves out any hole.
 *
 * `volume` is `{ sections, round, swells, at, turn }`. `sections` stacks at
 * least two `{ y, half: [across, depth], power, shift: [x, z] }`, y increasing:
 * the superellipse |x / across|^power + |z / depth|^power = 1 (power in [1.2, 8],
 * default 2) about its shift (default [0, 0]). Halves, powers and shifts follow
 * one monotone cubic from section to section. `round` is the height of each
 * rounded end, the smaller half of its end section by default. A swell
 * `{ y, spread, by: [across, depth], side: [across, depth] }` adds
 * by * (1 - t^2)^2 to the halves, t = (its distance from y) / spread, and
 * nothing from `spread` on; each `side` entry is -1 (negative half), 0 (both,
 * default) or 1 (positive half) about the section's shift.
 *
 * At rest the stack runs down +y and its front faces -z. `turn` (radians)
 * turns it about its own origin by `pitch` (positive turns the front up), then
 * `roll` (positive is clockwise on a canvas), then `yaw` (positive turns the
 * front toward +x), and `at` places that origin. `view` takes the options of
 * `project`, with one difference: the weak scale comes from the depth of `at`,
 * so it stays the same as the volume turns.
 */
function volumeOutline(volume, view = {}) {
  const solid = place('volumeOutline', volume, view);
  const { first, last, low, high, round } = solid;
  const n = 96;
  // Rows at every section and swell, with even steps between them and even
  // angles in the rounded ends.
  const marks = solid.marks.slice();
  for (let k = 1; k < 24; k++) {
    const s = Math.sin((k * Math.PI) / 48);
    marks.push(first - round[0] * s, last + round[1] * s);
  }
  marks.sort((a, b) => a - b);
  const heights = [low];
  const same = 1e-9 * Math.min(last - first, ...round);
  for (const y of marks) {
    const from = heights[heights.length - 1];
    if (y - from <= same && y !== high) continue;
    // The middle decides: a mark that rounds to just past an end section can stand in for it.
    const middle = (from + y) / 2;
    const steps = middle > first && middle < last ? 16 : 1;
    for (let k = 1; k <= steps; k++) heights.push(k === steps ? y : from + ((y - from) * k) / steps);
  }
  const heightAt = (row) => {
    const j = Math.min(Math.floor(row), heights.length - 2);
    return heights[j] + (heights[j + 1] - heights[j]) * (row - j);
  };
  const spot = (column, row) => solid.point([(column * 2 * Math.PI) / n, heightAt(row)]);
  // The small lead keeps a wall seen exactly edge-on on one side of zero.
  const facing = (column, row) => {
    const p = spot(column, row);
    return dot(solid.normal(...p), solid.sight(p).dir) + BLOCK;
  };
  const rows = heights.map((_, j) => {
    const row = [];
    const pole = j === 0 || j === heights.length - 1;
    for (let i = 0; i < n; i++) {
      solid.picture(spot(i, j), 'the surface');
      row.push(pole && i > 0 ? row[0] : facing(i, j));
    }
    return row;
  });
  const seen = levelLoops(n, rows, facing, false)
    .map((loop) => loop.map(([column, row]) => solid.picture(spot(column, row), 'the surface').at));
  // Steps far shorter than the grid's own error only tangle the outline. They are judged by the
  // size in the picture, which a long volume seen along its axis keeps small.
  const reach = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of seen.flat()) {
    reach[0] = Math.min(reach[0], x);
    reach[1] = Math.min(reach[1], y);
    reach[2] = Math.max(reach[2], x);
    reach[3] = Math.max(reach[3], y);
  }
  const fine = 1e-5 * (reach[2] - reach[0] + reach[3] - reach[1]);
  const loops = seen.map((loop) => withoutRepeats(loop, fine)).filter((loop) => loop.length > 2);
  if (!loops.length) {
    throw new RangeError(`volumeOutline: no outline found between the sampled positions: too little of the surface faces the eye, got focal ${view.focal}; move the volume away from the eye`);
  }
  const ring = withoutRepeats(outerRing(loops)).map((p) => p.slice());
  return signedArea(ring) < 0 ? ring.reverse() : ring;
}

/**
 * Where a curve on a volume, or standing out from it, can be seen. `curve` is a
 * list of addresses [around, y, out]: `around` is the angle in the section's
 * normalised coordinates, 0 at the front and PI / 2 toward +x, `y` a height from
 * one end of the volume to the other, and `out` (default 0) a distance along the
 * outward normal. `volume` and `view` are those of `volumeOutline`.
 *
 * Returns `{ points, runs }`. `points` holds `{ at, depth, scale, state }` for
 * each address. `runs` holds `{ state, points }` along the curve, straight in
 * (around, y, out) between addresses, and neighbouring runs meet at the same
 * crossing point. A point is 'hidden' when the volume is between it and the eye,
 * 'front' when the volume is behind it, and 'outside' when its sight line misses
 * the volume, past the outline. A point on the surface is never 'outside'. The
 * curve is a thin line and hides nothing. Eight even steps between neighbouring
 * addresses look for a change of state.
 */
function trace(volume, curve, view = {}) {
  const solid = place('trace', volume, view);
  if (!Array.isArray(curve) || curve.length === 0) {
    throw new TypeError(`trace: curve must be a non-empty list of [around, y, out], got ${Array.isArray(curve) ? '[]' : curve}`);
  }
  const addresses = curve.map((q, i) => {
    const what = `curve point ${i}`;
    if (!Array.isArray(q) || (q.length !== 2 && q.length !== 3) || !q.every(Number.isFinite)) {
      throw new TypeError(`trace: ${what} must be a finite [around, y] or [around, y, out], got ${shown(q)}`);
    }
    const [around, y, out = 0] = q;
    if (y < solid.low || y > solid.high) throw new RangeError(`trace: ${what} y must be from ${solid.low} to ${solid.high}, the ends of the volume, got ${y}`);
    if (out < 0) throw new RangeError(`trace: ${what} out must not be below 0, got ${out}`);
    return [around, y, out];
  });
  const blocked = (p, dir, far) => lowest(solid, solid.field, p, dir, far, -BLOCK) < -BLOCK;
  const look = (q, what) => {
    const p = solid.point(q);
    const seen = solid.picture(p, what);
    const { dir, far } = solid.sight(p);
    const out = q[2];
    const turnedAway = out === 0 && dot(solid.normal(...p), dir) <= 0;
    if (turnedAway || blocked(p, dir, far)) return { ...seen, state: 'hidden' };
    const behind = out === 0 || blocked(p, dir.map((c) => -c), Infinity);
    return { ...seen, state: behind ? 'front' : 'outside' };
  };
  const points = addresses.map((q, i) => look(q, `curve point ${i}`));
  const runs = [{ state: points[0].state, points: [points[0].at.slice()] }];
  const add = (at) => runs[runs.length - 1].points.push(at.slice());
  for (let i = 0; i + 1 < addresses.length; i++) {
    const what = `the curve between points ${i} and ${i + 1}`;
    const between = (t) => look(comb(addresses[i], 1 - t, addresses[i + 1], t), what);
    let t = 0, here = points[i];
    for (let k = 1; k <= 8; k++) {
      const end = k / 8, there = k === 8 ? points[i + 1] : between(end);
      // Each pass ends the state it starts in; another state before `there` takes one more pass.
      for (let pass = 0; pass < 8 && here.state !== there.state; pass++) {
        let lo = t, hi = end, after = there;
        for (let s = 0; s < 36; s++) {
          const mid = (lo + hi) / 2, m = between(mid);
          if (m.state === here.state) lo = mid;
          else { hi = mid; after = m; }
        }
        add(after.at);
        runs.push({ state: after.state, points: [after.at.slice()] });
        [t, here] = [hi, after];
      }
      add(there.at);
      [t, here] = [end, there];
    }
  }
  return { points, runs };
}

/** The opening's rim as a counter-clockwise ring about its area centroid, checked. */
function checkRim(rim) {
  if (!Array.isArray(rim) || rim.length < 3) {
    throw new TypeError(`recess: rim must be a list of at least 3 [azimuth, elevation] points, got ${Array.isArray(rim) ? rim.length : rim}`);
  }
  rim.forEach((p, i) => {
    finiteNumbers('recess', `rim point ${i}`, p, 2, '[azimuth, elevation]');
    if (!p.every((a) => Math.abs(a) <= 1.5)) throw new RangeError(`recess: rim point ${i} must hold angles in [-1.5, 1.5] radians, got ${shown(p)}`);
    const same = rim.findIndex((q) => q[0] === p[0] && q[1] === p[1]);
    if (same < i) throw new RangeError(`recess: rim point ${i} must not repeat rim point ${same}, got ${shown(p)}`);
  });
  const area = signedArea(rim);
  const extent = Math.max(...rim.map((p) => Math.hypot(p[0] - rim[0][0], p[1] - rim[0][1])));
  if (Math.abs(area) <= 1e-9 * extent * extent) throw new RangeError('recess: rim must enclose an area, got points on one line or a ring whose areas cancel');
  const ring = area > 0 ? rim : rim.slice().reverse();
  const origin = ring[0];
  let mx = 0, my = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const ax = p[0] - origin[0], ay = p[1] - origin[1], bx = q[0] - origin[0], by = q[1] - origin[1];
    const w = ax * by - bx * ay;
    mx += (ax + bx) * w;
    my += (ay + by) * w;
  });
  const middle = [origin[0] + mx / (6 * Math.abs(area)), origin[1] + my / (6 * Math.abs(area))];
  const spokes = ring.map((p) => [p[0] - middle[0], p[1] - middle[1]]);
  let around = 0;
  const starry = spokes.every((p, i) => {
    const q = spokes[(i + 1) % spokes.length];
    const area2 = p[0] * q[1] - p[1] * q[0];
    around += Math.atan2(area2, p[0] * q[0] + p[1] * q[1]);
    return area2 > 1e-12 * extent * extent;
  });
  if (!starry || Math.abs(around - 2 * Math.PI) > 1e-6) {
    throw new RangeError('recess: rim must turn once around its area centroid and every point of it must be reached by a straight line from there, with no crossing');
  }
  return { middle, spokes };
}

/**
 * What shows of a ball set in a recess of a volume, through an opening. `spec`
 * is `{ centre, radius, lip, facing, rim }`, with `centre` and `facing` in the
 * volume's frame before its turn. The rim lies on a shell around the ball of
 * radius `radius + lip`: `lip` (default 0) is the gap between the ball and the
 * opening, and nothing inside the shell hides the ball; the same rim angles on
 * a larger shell open wider. `facing` (default [0, 0, -1], the front) is the opening's forward
 * axis, side = [0, -1, 0] x forward and normal = forward x side. `rim` lists at
 * least three [azimuth, elevation] points in [-1.5, 1.5] radians, positive
 * azimuth toward side and positive elevation toward normal, joined by straight
 * lines in those angles. `volume` and `view` are those of `volumeOutline`.
 *
 * Every direction from `centre` through the opening is cut out of the volume as
 * a cone; that opens the way out from `centre`, though past the shell the
 * cone's walls and the rest of the volume can still hide part of a sunk ball,
 * even from the front when the rim is notched or uneven around `forward`, and
 * at an angle. A point of the opening shows when its sight line meets the ball
 * and nothing solid is between that point and the eye.
 *
 * Returns `{ rings, rim, frame }`. `rings` holds each visible area with a
 * positive shoelace sum, any hole in one with a negative sum, none repeating its
 * first point. `rim` holds the visible stretches of the rim itself, not the
 * ball's edge; a rim seen whole is one stretch that ends on its first point.
 * `frame` is `{ centre, forward, side, normal }` in world coordinates.
 */
function recess(volume, spec, view = {}) {
  const solid = place('recess', volume, view);
  if (!isRecord(spec)) throw new TypeError(`recess: spec must be { centre, radius, lip, facing, rim }, got ${shown(spec)}`);
  const { centre, radius, lip = 0, facing = [0, 0, -1] } = spec;
  finite3('recess', 'centre', centre);
  if (!Number.isFinite(radius)) throw new TypeError(`recess: radius must be a finite number, got ${shown(radius)}`);
  if (!(radius > 0)) throw new RangeError(`recess: radius must be above 0, got ${radius}`);
  if (!Number.isFinite(lip)) throw new TypeError(`recess: lip must be a finite number, got ${shown(lip)}`);
  if (lip < 0) throw new RangeError(`recess: lip must not be below 0, got ${lip}`);
  finite3('recess', 'facing', facing);
  const forward = unit('recess', 'facing', facing);
  const across = cross([0, -1, 0], forward);
  if (Math.hypot(...across) <= EPS) throw new RangeError('recess: facing must not be along the y axis of the volume');
  const side = unit('recess', 'facing', across);
  const normal = cross(forward, side);
  const { middle, spokes } = checkRim(spec.rim);
  const shell = radius + lip;

  // How far out a direction lies in the opening: 0 at its centroid, 1 on the rim.
  const openness = (x, y, z) => {
    const px = x - centre[0], py = y - centre[1], pz = z - centre[2];
    const f = px * forward[0] + py * forward[1] + pz * forward[2];
    const s = px * side[0] + py * side[1] + pz * side[2];
    const u = px * normal[0] + py * normal[1] + pz * normal[2];
    const a = Math.atan2(s, f) - middle[0], e = Math.atan2(u, Math.sqrt(f * f + s * s)) - middle[1];
    for (let i = 0; i < spokes.length; i++) {
      const p = spokes[i], q = spokes[i + 1 === spokes.length ? 0 : i + 1];
      const onQ = p[0] * e - p[1] * a, onP = a * q[1] - e * q[0];
      if (onP >= 0 && onQ >= 0) return (onP + onQ) / (p[0] * q[1] - p[1] * q[0]);
    }
    return 0;
  };
  // The volume with the opening's cone cut out. The cone's part is capped at a
  // small positive value, so a point well outside the volume needs no cone test.
  const CAP = 0.05;
  const walls = (x, y, z) => {
    const f = solid.field(x, y, z);
    return f >= CAP ? f : Math.max(f, Math.min(CAP, 1 - openness(x, y, z)));
  };

  // A shell direction's sight line meets the ball when its cosine to the eye is at least `edge`.
  const { eyePoint } = solid;
  const sunk = Math.sqrt(shell * shell - radius * radius);
  const { dir: toEye, far: away } = solid.sight(centre);
  let edge = sunk / shell;
  if (eyePoint) {
    if (!(away > shell)) throw new RangeError(`recess: the eye must be outside the rim's shell, farther than ${shell} from the ball's centre, got ${away}`);
    const beta = Math.asin(radius / away);
    edge = (away - (away * Math.cos(beta) - sunk) * Math.cos(beta)) / shell;
  }

  // Columns at every rim point, and evenly along each rim edge, at least 64 in all.
  const edges = spokes.map((p, i) => {
    const q = spokes[(i + 1) % spokes.length];
    return { p, q, length: Math.hypot(q[0] - p[0], q[1] - p[1]) };
  });
  const whole = edges.reduce((sum, g) => sum + g.length, 0);
  const columns = edges.flatMap(({ p, q, length }) => {
    const parts = Math.ceil((64 * length) / whole);
    return Array.from({ length: parts }, (_, k) => [p[0] + ((q[0] - p[0]) * k) / parts, p[1] + ((q[1] - p[1]) * k) / parts]);
  });
  const n = columns.length, ROWS = 16;
  const direction = (column, row) => {
    const i = Math.min(Math.floor(column), n - 1), t = column - i;
    const p = columns[i], q = columns[(i + 1) % n];
    const a = middle[0] + ((p[0] + (q[0] - p[0]) * t) * row) / ROWS;
    const e = middle[1] + ((p[1] + (q[1] - p[1]) * t) * row) / ROWS;
    return comb(comb(forward, Math.cos(e) * Math.cos(a), side, Math.cos(e) * Math.sin(a)), 1, normal, Math.sin(e));
  };
  const spot = (column, row) => comb(centre, 1, direction(column, row), shell);
  // Not below 0 where the opening shows: the lower of its margin over the ball's edge and over the solid.
  const clear = (column, row) => {
    const d = direction(column, row);
    const margin = (dot(d, toEye) - edge) / (1 - edge);
    if (margin < 0) return margin;
    const p = comb(centre, 1, d, shell);
    const { dir, far } = solid.sight(p);
    return Math.min(margin, lowest(solid, walls, p, dir, far, -10 * BLOCK) + 10 * BLOCK);
  };
  const rows = Array.from({ length: ROWS + 1 }, (_, j) => {
    const row = [];
    for (let i = 0; i < n; i++) {
      solid.picture(spot(i, j), 'the opening');
      row.push(j === 0 && i > 0 ? row[0] : clear(i, j));
    }
    return row;
  });
  const pictureAt = (column, row) => solid.picture(spot(column, row), 'the opening').at;
  const rings = levelLoops(n, rows, clear, true)
    .map((loop) => withoutRepeats(loop.map(([column, row]) => pictureAt(column, row))))
    .filter((ring) => ring.length > 2);

  const rim = [];
  const outer = rows[ROWS], shows = outer.map((f) => f >= 0);
  if (shows.every(Boolean)) {
    rim.push([...outer.keys(), 0].map((i) => pictureAt(i, ROWS)));
  } else {
    const ends = (i) => pictureAt(signChange((t) => clear(t, ROWS), i, outer[i], i + 1, outer[(i + 1) % n]), ROWS);
    for (let i = 0; i < n; i++) {
      if (shows[i] || !shows[(i + 1) % n]) continue;
      const stretch = [ends(i)];
      let k = (i + 1) % n;
      for (; shows[k]; k = (k + 1) % n) {
        stretch.push(pictureAt(k, ROWS));
        if (!shows[(k + 1) % n]) stretch.push(ends(k));
      }
      rim.push(stretch);
    }
  }
  const { turned, world } = solid;
  return { rings, rim, frame: { centre: world(centre), forward: turned(forward), side: turned(side), normal: turned(normal) } };
}

// ---------------------------------------------------------------------------
// Articulated chain outline: continuous closed contour, inner creases & frames
// ---------------------------------------------------------------------------

function pointInRing(pt, ring) {
  let inside = false;
  const x = pt[0], y = pt[1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointOnSegDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  const cx = a[0] + t * dx, cy = a[1] + t * dy;
  return { dist: Math.hypot(p[0] - cx, p[1] - cy), point: [cx, cy] };
}

/**
 * Outer boundary of a connected set of overlapping closed 2D loops. Splits
 * crossing and collinearly overlapping segments, welds near-coincident nodes,
 * prunes zero-area spurs and walks the outer face with positive signed area.
 */
function chainOuterBoundary(rawLoops, scale) {
  const snap = 1e-8 * Math.max(1, scale);
  const loops = rawLoops
    .map((loop) => withoutRepeats(loop, snap))
    .filter((loop) => loop.length >= 3 && Math.abs(signedArea(loop)) > 1e-12 * scale * scale);
  if (loops.length === 0) return [];
  const points = [], segments = [];
  for (const loop of loops) {
    const base = points.length;
    for (let i = 0; i < loop.length; i++) {
      points.push([loop[i][0], loop[i][1]]);
      segments.push([base + i, base + (i + 1) % loop.length]);
    }
  }
  const parent = points.map((_, i) => i);
  const find = (i) => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) { const nx = parent[i]; parent[i] = r; i = nx; }
    return r;
  };
  const unite = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const cuts = segments.map(() => []);
  const spans = segments.map(([a, b], k) => ({
    k, a, b,
    lo: Math.min(points[a][0], points[b][0]),
    hi: Math.max(points[a][0], points[b][0]),
  }));
  spans.sort((s, t) => s.lo - t.lo || s.k - t.k);
  const NEAR = 1e-9;
  for (let m = 0; m < spans.length; m++) {
    const s = spans[m], p = points[s.a], p2 = points[s.b];
    const rx = p2[0] - p[0], ry = p2[1] - p[1];
    const ls = Math.hypot(rx, ry);
    if (!(ls > 0)) continue;
    const sMinY = Math.min(p[1], p2[1]) - snap, sMaxY = Math.max(p[1], p2[1]) + snap;
    for (let o = m + 1; o < spans.length && spans[o].lo <= s.hi + snap; o++) {
      const t = spans[o], q = points[t.a], e = points[t.b];
      if (Math.max(q[1], e[1]) < sMinY || Math.min(q[1], e[1]) > sMaxY) continue;
      const ux = e[0] - q[0], uy = e[1] - q[1];
      const lt = Math.hypot(ux, uy);
      if (!(lt > 0)) continue;
      const den = rx * uy - ry * ux;
      if (Math.abs(den) <= EPS * ls * lt) {
        // Collinear overlap: split each segment at any interior endpoint of the other.
        const perp = Math.abs((q[0] - p[0]) * ry - (q[1] - p[1]) * rx) / ls;
        if (perp > snap) continue;
        const projOnS = (pt) => ((pt[0] - p[0]) * rx + (pt[1] - p[1]) * ry) / (ls * ls);
        const projOnT = (pt) => ((pt[0] - q[0]) * ux + (pt[1] - q[1]) * uy) / (lt * lt);
        for (const vIdx of [t.a, t.b]) {
          if (vIdx === s.a || vIdx === s.b) continue;
          const u = projOnS(points[vIdx]);
          if (u < -NEAR || u > 1 + NEAR) continue;
          if (u < NEAR) unite(s.a, vIdx);
          else if (u > 1 - NEAR) unite(s.b, vIdx);
          else cuts[s.k].push([u, vIdx]);
        }
        for (const vIdx of [s.a, s.b]) {
          if (vIdx === t.a || vIdx === t.b) continue;
          const u = projOnT(points[vIdx]);
          if (u < -NEAR || u > 1 + NEAR) continue;
          if (u < NEAR) unite(t.a, vIdx);
          else if (u > 1 - NEAR) unite(t.b, vIdx);
          else cuts[t.k].push([u, vIdx]);
        }
        continue;
      }
      if (s.a === t.a || s.a === t.b || s.b === t.a || s.b === t.b) continue;
      const along = ((q[0] - p[0]) * uy - (q[1] - p[1]) * ux) / den;
      const other = ((q[0] - p[0]) * ry - (q[1] - p[1]) * rx) / den;
      if (along < -NEAR || along > 1 + NEAR || other < -NEAR || other > 1 + NEAR) continue;
      const onS = along < NEAR ? s.a : along > 1 - NEAR ? s.b : -1;
      const onT = other < NEAR ? t.a : other > 1 - NEAR ? t.b : -1;
      if (onS >= 0 && onT >= 0) {
        unite(onS, onT);
        continue;
      }
      let at = Math.max(onS, onT);
      if (at < 0) {
        at = points.length;
        points.push([p[0] + along * rx, p[1] + along * ry]);
        parent.push(at);
      }
      if (onS < 0) cuts[s.k].push([along, at]);
      if (onT < 0) cuts[t.k].push([other, at]);
    }
  }
  // Weld vertices within `snap` so near-triple crossings stay planar.
  const order = points.map((_, i) => i).sort((a, b) => points[a][0] - points[b][0] || points[a][1] - points[b][1]);
  for (let i = 0; i < order.length; i++) {
    const a = order[i], pa = points[a];
    for (let j = i + 1; j < order.length && points[order[j]][0] - pa[0] <= snap; j++) {
      const b = order[j];
      if (Math.hypot(points[b][0] - pa[0], points[b][1] - pa[1]) <= snap) unite(a, b);
    }
  }
  const links = new Map();
  const addLink = (a, b) => {
    if (a === b) return;
    if (!links.has(a)) links.set(a, new Set());
    links.get(a).add(b);
  };
  for (let k = 0; k < segments.length; k++) {
    const [a, b] = segments[k];
    const chain = [a, ...cuts[k].sort((u, v) => u[0] - v[0]).map((c) => c[1]), b].map(find);
    for (let i = 0; i + 1 < chain.length; i++) {
      if (chain[i] !== chain[i + 1]) {
        addLink(chain[i], chain[i + 1]);
        addLink(chain[i + 1], chain[i]);
      }
    }
  }
  // Prune any dangling degree-1 spurs from collapsed slivers.
  let pruned = true;
  while (pruned) {
    pruned = false;
    for (const [v, set] of [...links]) {
      if (set.size <= 1) {
        for (const u of set) {
          const us = links.get(u);
          if (us) us.delete(v);
        }
        links.delete(v);
        pruned = true;
      }
    }
  }
  if (links.size < 3) return [];
  const branches = new Map();
  let halfEdges = 0;
  for (const [a, set] of links) {
    halfEdges += set.size;
    const angle = (b) => Math.atan2(points[b][1] - points[a][1], points[b][0] - points[a][0]);
    branches.set(a, [...set].sort((b, c) => angle(b) - angle(c) || b - c));
  }
  let start = -1;
  for (const a of branches.keys()) {
    if (start < 0 || points[a][0] < points[start][0] || (points[a][0] === points[start][0] && points[a][1] < points[start][1])) start = a;
  }
  const lead = branches.get(start)[0];
  const ring = [];
  let prev = start, cur = lead;
  for (let step = 0; step <= halfEdges + 2; step++) {
    ring.push(points[prev].slice());
    const nbrs = branches.get(cur);
    const next = nbrs[(nbrs.indexOf(prev) + 1) % nbrs.length];
    prev = cur;
    cur = next;
    if (prev === start && cur === lead) break;
  }
  const clean = withoutRepeats(ring, snap);
  return signedArea(clean) < 0 ? clean.reverse() : clean;
}

/**
 * Wraps an articulated 2D chain or the output of `project()` into one simple
 * closed outline, inner bend creases and per-joint frames.
 *
 * `chain` is either a list of at least two finite `[x, y]` joints (consecutive
 * joints distinct) or the `{ segments }` result (or `segments` array) of
 * `project()`. `radii` sets symmetric or asymmetric `[left, right]` offsets
 * (`left` on `+normal = [-ty, tx]`, `right` on `-normal`, matching
 * `core/path.js`): a finite number `>= 0`, an array of one number or
 * `[left, right]` pair per joint, a function `(u, i) => r | [left, right]`, or
 * `{ left, right }` (each a number, per-joint array or function of `(u, i)`).
 * For projected 3D chains `radii` is optional and defaults to each segment's
 * section `major` radii; passing an options object as the second argument uses
 * those section radii. End joints may taper to `0`, while every interior joint
 * must have positive total width (`left + right > 0`) so the outline stays one
 * connected simple ring without self-touching pinches.
 *
 * `options` takes `{ cap = 'round', arcSteps = 16, creaseDepth = 0.7,
 * creaseAngle = 0.2 }`. With `cap: 'round'` (the default), each segment uses
 * the external bitangents of its end joint circles/half-disks (falling back to
 * the enclosing disk whenever `|r1 - r0| >= segment length`, so foreshortened
 * 3D section disks stay fully enclosed) with smooth round caps and outer joint
 * arcs. With `cap: 'butt'`, segment edges run as perpendicular offsets from
 * the centerline with flat perpendicular end cuts. `arcSteps` (integer in
 * `2..64`) sets arc subdivisions per `PI` radians; `creaseDepth` (in
 * `[0, 0.95]`, `0` disables creases) sets how far each inner crease reaches
 * from its concave pinch toward the joint; `creaseAngle` (in `(0, PI)`) sets
 * the minimum bend angle in radians that emits a crease.
 *
 * Returns `{ outline, creases, frames }`: `outline` is one non-self-crossing
 * closed ring of `[x, y]` (first point not repeated, positive shoelace sum);
 * `creases` is a list of open polylines `[[x0, y0], [x1, y1]]` starting at
 * each exposed concave pinch on `outline` and staying inside it; `frames` holds
 * one `{ point, tangent, normal, radius: [left, right], bend, u, length }` per
 * joint.
 */
function chainOutline(chain, radiiSpec, options) {
  const showVal = (v) => (typeof v === 'string' ? JSON.stringify(v) : shown(v));
  const finite2 = (what, p) => {
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new TypeError(`chainOutline: ${what} must be a finite [x, y], got ${showVal(p)}`);
    }
    return [p[0], p[1]];
  };
  const nonNeg = (what, v) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new RangeError(`chainOutline: ${what} must be a finite number not below 0, got ${showVal(v)}`);
    }
    return v;
  };

  let isProjected = false;
  let projectedSegs = null;
  let joints = null;
  if (isRecord(chain)) {
    if (!Array.isArray(chain.segments) || chain.segments.length === 0) {
      throw new TypeError(`chainOutline: projected chain must have a non-empty segments array, got ${showVal(chain.segments)}`);
    }
    isProjected = true;
    projectedSegs = chain.segments;
  } else if (Array.isArray(chain) && chain.length > 0 && isRecord(chain[0])) {
    isProjected = true;
    projectedSegs = chain;
  } else if (Array.isArray(chain)) {
    if (chain.length < 2) {
      throw new TypeError(`chainOutline: joints must be a list of at least 2 [x, y] points, got ${chain.length}`);
    }
    joints = chain.map((p, i) => finite2(`joint ${i}`, p));
    for (let i = 0; i < joints.length - 1; i++) {
      if (!(Math.hypot(joints[i + 1][0] - joints[i][0], joints[i + 1][1] - joints[i][1]) > 0)) {
        throw new RangeError(`chainOutline: joints ${i} and ${i + 1} must not coincide, got ${showVal(joints[i])}`);
      }
    }
  } else {
    throw new TypeError(`chainOutline: chain must be a list of at least 2 [x, y] joints or the output of project(), got ${showVal(chain)}`);
  }

  let rawSegRadii = null;
  if (isProjected) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const checked = projectedSegs.map((seg, i) => {
      const at = `segment ${i}`;
      if (!isRecord(seg)) throw new TypeError(`chainOutline: ${at} must be a projected segment { a, b, sections }, got ${showVal(seg)}`);
      const a = finite2(`${at} a`, seg.a);
      const b = finite2(`${at} b`, seg.b);
      if (!Array.isArray(seg.sections) || seg.sections.length !== 2 || !seg.sections.every((s) => isRecord(s))) {
        throw new TypeError(`chainOutline: ${at} sections must be two section objects with finite major radii, got ${showVal(seg.sections)}`);
      }
      const r0 = nonNeg(`${at} sections[0].major`, seg.sections[0].major);
      const r1 = nonNeg(`${at} sections[1].major`, seg.sections[1].major);
      for (const p of [a, b]) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      return { a, b, r0, r1 };
    });
    const span = Math.max(1, maxX - minX, maxY - minY);
    for (let i = 1; i < checked.length; i++) {
      const gap = Math.hypot(checked[i].a[0] - checked[i - 1].b[0], checked[i].a[1] - checked[i - 1].b[1]);
      if (gap > 1e-6 * span) {
        throw new RangeError(`chainOutline: projected segment ${i} start ${showVal(checked[i].a)} must meet segment ${i - 1} end ${showVal(checked[i - 1].b)}`);
      }
    }
    joints = [checked[0].a.slice(), ...checked.map((s) => s.b.slice())];
    rawSegRadii = checked.map((s) => ({ l0: s.r0, r0: s.r0, l1: s.r1, r1: s.r1 }));
  }

  const OPT_KEYS = new Set(['cap', 'arcSteps', 'creaseDepth', 'creaseAngle']);
  let rSpec = radiiSpec;
  let opt = options;
  if (isProjected && opt === undefined && isRecord(rSpec) && !Object.hasOwn(rSpec, 'left') && !Object.hasOwn(rSpec, 'right')) {
    opt = rSpec;
    rSpec = undefined;
  }
  if (!isProjected && rSpec === undefined) {
    throw new TypeError('chainOutline: radii must be given for 2D joints (number, array, function, or { left, right }), got undefined');
  }
  if (opt === undefined) opt = {};
  if (!isRecord(opt)) throw new TypeError(`chainOutline: options must be an object, got ${showVal(opt)}`);
  for (const key of Object.keys(opt)) {
    if (!OPT_KEYS.has(key)) {
      throw new RangeError(`chainOutline: unknown option ${showVal(key)}; it takes cap, arcSteps, creaseDepth, creaseAngle`);
    }
  }
  const { cap = 'round', arcSteps = 16, creaseDepth = 0.7, creaseAngle = 0.2 } = opt;
  if (cap !== 'round' && cap !== 'butt') {
    throw new RangeError(`chainOutline: cap must be 'round' or 'butt', got ${showVal(cap)}`);
  }
  if (!Number.isInteger(arcSteps) || arcSteps < 2 || arcSteps > 64) {
    throw new RangeError(`chainOutline: arcSteps must be a whole number from 2 to 64, got ${showVal(arcSteps)}`);
  }
  if (typeof creaseDepth !== 'number' || !Number.isFinite(creaseDepth) || creaseDepth < 0 || creaseDepth > 0.95) {
    throw new RangeError(`chainOutline: creaseDepth must be a finite number in [0, 0.95], got ${showVal(creaseDepth)}`);
  }
  if (typeof creaseAngle !== 'number' || !Number.isFinite(creaseAngle) || creaseAngle <= 0 || creaseAngle >= Math.PI) {
    throw new RangeError(`chainOutline: creaseAngle must be a finite angle in (0, PI), got ${showVal(creaseAngle)}`);
  }

  const n = joints.length;
  const m = n - 1;
  const run = [0];
  for (let i = 0; i < m; i++) {
    run.push(run[i] + Math.hypot(joints[i + 1][0] - joints[i][0], joints[i + 1][1] - joints[i][1]));
  }
  const totalLen = run[m];
  const us = run.map((s, i) => (totalLen > 0 ? s / totalLen : (m > 0 ? i / m : 0)));

  let segRadii = rawSegRadii;
  let jointRadii;
  if (rSpec !== undefined) {
    const parsePair = (val, what) => {
      if (typeof val === 'number') { const r = nonNeg(what, val); return [r, r]; }
      if (Array.isArray(val) && val.length === 2) return [nonNeg(`${what}[0]`, val[0]), nonNeg(`${what}[1]`, val[1])];
      throw new RangeError(`chainOutline: ${what} must be a non-negative number or [left, right], got ${showVal(val)}`);
    };
    const parseSide = (val, sideName) => {
      if (typeof val === 'number') { const r = nonNeg(`radii.${sideName}`, val); return Array(n).fill(r); }
      if (Array.isArray(val)) {
        if (val.length !== n) throw new RangeError(`chainOutline: radii.${sideName} must have ${n} entries (one per joint), got ${val.length}`);
        return val.map((v, i) => nonNeg(`radii.${sideName}[${i}]`, v));
      }
      if (typeof val === 'function') return us.map((u, i) => nonNeg(`radii.${sideName}(${u}, ${i})`, val(u, i)));
      throw new TypeError(`chainOutline: radii.${sideName} must be a number, an array of length ${n}, or a function, got ${showVal(val)}`);
    };
    if (typeof rSpec === 'number') {
      const r = nonNeg('radii', rSpec);
      jointRadii = Array.from({ length: n }, () => [r, r]);
    } else if (Array.isArray(rSpec)) {
      if (rSpec.length !== n) throw new RangeError(`chainOutline: radii must have ${n} entries (one per joint), got ${rSpec.length}`);
      jointRadii = rSpec.map((v, i) => parsePair(v, `radii[${i}]`));
    } else if (typeof rSpec === 'function') {
      jointRadii = us.map((u, i) => parsePair(rSpec(u, i), `radii(${u}, ${i})`));
    } else if (isRecord(rSpec)) {
      for (const key of Object.keys(rSpec)) {
        if (key !== 'left' && key !== 'right') {
          const hint = isProjected && options === undefined && OPT_KEYS.has(key)
            ? '; pass radii { left, right } as the second argument and options as the third'
            : '; it takes left, right';
          throw new RangeError(`chainOutline: unknown radii key ${showVal(key)}${hint}`);
        }
      }
      if (rSpec.left === undefined || rSpec.right === undefined) {
        throw new TypeError(`chainOutline: radii object must define both left and right, got keys [${Object.keys(rSpec).join(', ')}]`);
      }
      const ls = parseSide(rSpec.left, 'left');
      const rs = parseSide(rSpec.right, 'right');
      jointRadii = ls.map((l, i) => [l, rs[i]]);
    } else {
      throw new TypeError(`chainOutline: radii must be a number, array, function, or { left, right }, got ${showVal(rSpec)}`);
    }
    segRadii = Array.from({ length: m }, (_, i) => ({
      l0: jointRadii[i][0], r0: jointRadii[i][1],
      l1: jointRadii[i + 1][0], r1: jointRadii[i + 1][1],
    }));
  } else {
    jointRadii = Array.from({ length: n }, (_, i) => {
      if (i === 0) return [segRadii[0].l0, segRadii[0].r0];
      if (i === m) return [segRadii[m - 1].l1, segRadii[m - 1].r1];
      return [Math.max(segRadii[i - 1].l1, segRadii[i].l0), Math.max(segRadii[i - 1].r1, segRadii[i].r0)];
    });
  }

  let maxR = 0;
  for (const s of segRadii) maxR = Math.max(maxR, s.l0, s.r0, s.l1, s.r1);
  if (!(maxR > 0)) throw new RangeError('chainOutline: at least one joint must have a radius above 0, got all 0');
  // Every interior joint must have positive total width so the outline stays one connected simple ring.
  for (let i = 1; i < n - 1; i++) {
    if (!(jointRadii[i][0] + jointRadii[i][1] > 0)) {
      throw new RangeError(`chainOutline: interior joint ${i} must have positive width (left + right > 0) so the outline stays one connected simple ring, got [0, 0]`);
    }
  }
  for (let i = 0; i < m; i++) {
    const sr = segRadii[i];
    if (!(sr.l0 + sr.r0 + sr.l1 + sr.r1 > 0)) {
      throw new RangeError(`chainOutline: segment ${i} must have positive width so the outline stays connected, got all 0`);
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of joints) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const extent = Math.max(1, maxX - minX, maxY - minY, maxR * 2);
  const segTol = EPS * extent;

  const circleLoop = (c, r) => {
    const steps = 2 * arcSteps;
    const pts = [];
    for (let k = 0; k < steps; k++) {
      const a = (k * 2 * Math.PI) / steps;
      pts.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
    }
    return pts;
  };
  const polarDisk = (c, t, nrm, rL, rR) => {
    if (Math.abs(rL - rR) <= 1e-12 * Math.max(1, rL, rR)) return circleLoop(c, rL);
    const steps = 2 * arcSteps;
    const pts = [];
    for (let k = 0; k < steps; k++) {
      const phi = (k * 2 * Math.PI) / steps;
      const rad = 0.5 * (rL + rR) + 0.5 * (rL - rR) * Math.sin(phi);
      const cp = Math.cos(phi), sp = Math.sin(phi);
      pts.push([c[0] + rad * (cp * t[0] + sp * nrm[0]), c[1] + rad * (cp * t[1] + sp * nrm[1])]);
    }
    return pts;
  };

  // Build active non-zero segments (bitangent hulls for 'round', perpendicular offsets for 'butt')
  // and record any collapsed end-on 3D disks.
  const active = [];
  const disks = [];
  const segToActive = new Array(m).fill(-1);
  for (let i = 0; i < m; i++) {
    const a = joints[i], b = joints[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    const sr = segRadii[i];
    if (len <= segTol) {
      const rDisk = Math.max(sr.l0, sr.r0, sr.l1, sr.r1);
      if (rDisk > 0) disks.push({ c: a.slice(), r: rDisk });
      continue;
    }
    const tx = dx / len, ty = dy / len;
    const nx = -ty, ny = tx;
    let alphaL = 0, alphaR = 0;
    let uL = [nx, ny], uR = [-nx, -ny];
    let leftSwallow = 0, rightSwallow = 0;
    if (cap === 'round') {
      const dL = sr.l0 - sr.l1;
      if (len > Math.abs(dL) + 1e-12 * len) {
        const sinL = dL / len;
        const cosL = Math.sqrt(Math.max(0, 1 - sinL * sinL));
        alphaL = Math.asin(Math.max(-1, Math.min(1, sinL)));
        uL = [sinL * tx + cosL * nx, sinL * ty + cosL * ny];
      } else {
        leftSwallow = sr.l0 >= sr.l1 ? 1 : 2;
        alphaL = leftSwallow === 1 ? Math.PI / 2 : -Math.PI / 2;
        uL = leftSwallow === 1 ? [tx, ty] : [-tx, -ty];
      }
      const dR = sr.r0 - sr.r1;
      if (len > Math.abs(dR) + 1e-12 * len) {
        const sinR = dR / len;
        const cosR = Math.sqrt(Math.max(0, 1 - sinR * sinR));
        alphaR = Math.asin(Math.max(-1, Math.min(1, sinR)));
        uR = [sinR * tx - cosR * nx, sinR * ty - cosR * ny];
      } else {
        rightSwallow = sr.r0 >= sr.r1 ? 1 : 2;
        alphaR = rightSwallow === 1 ? Math.PI / 2 : -Math.PI / 2;
        uR = rightSwallow === 1 ? [tx, ty] : [-tx, -ty];
      }
    }
    segToActive[i] = active.length;
    active.push({
      segIdx: i,
      a: a.slice(), b: b.slice(), len,
      t: [tx, ty], n: [nx, ny],
      l0: sr.l0, r0: sr.r0, l1: sr.l1, r1: sr.r1,
      alphaL, alphaR, uL, uR, leftSwallow, rightSwallow,
      L0: [a[0] + sr.l0 * uL[0], a[1] + sr.l0 * uL[1]],
      L1: [b[0] + sr.l1 * uL[0], b[1] + sr.l1 * uL[1]],
      R0: [a[0] + sr.r0 * uR[0], a[1] + sr.r0 * uR[1]],
      R1: [b[0] + sr.r1 * uR[0], b[1] + sr.r1 * uR[1]],
    });
  }

  // All segments collapsed end-on (e.g. a 3D chain pointing directly at the camera).
  if (active.length === 0) {
    const c = joints[0];
    const frames = joints.map((p, i) => ({
      point: p.slice(),
      tangent: [1, 0],
      normal: [0, 1],
      radius: jointRadii[i].slice(),
      bend: 0,
      u: us[i],
      length: run[i],
    }));
    return { outline: circleLoop(c, maxR), creases: [], frames };
  }

  // Per-joint frames (always one per input joint, matching pathFrames naming).
  const segTangent = (i) => {
    if (segToActive[i] >= 0) return active[segToActive[i]].t;
    for (let d = 1; d < m; d++) {
      if (i - d >= 0 && segToActive[i - d] >= 0) return active[segToActive[i - d]].t;
      if (i + d < m && segToActive[i + d] >= 0) return active[segToActive[i + d]].t;
    }
    return [1, 0];
  };
  const frames = joints.map((p, i) => {
    let t, bend = 0;
    if (i === 0) {
      t = segTangent(0).slice();
    } else if (i === m) {
      t = segTangent(m - 1).slice();
    } else {
      const tp = segTangent(i - 1), tn = segTangent(i);
      const cr = tp[0] * tn[1] - tp[1] * tn[0];
      const dt = tp[0] * tn[0] + tp[1] * tn[1];
      bend = Math.atan2(cr, dt);
      const sx = tp[0] + tn[0], sy = tp[1] + tn[1], sl = Math.hypot(sx, sy);
      t = sl > 1e-12 ? [sx / sl, sy / sl] : [-tp[1], tp[0]];
    }
    return {
      point: p.slice(),
      tangent: t,
      normal: [-t[1], t[0]],
      radius: jointRadii[i].slice(),
      bend,
      u: us[i],
      length: run[i],
    };
  });

  // Interior joins between consecutive active segments.
  const K = active.length;
  const joins = new Array(K + 1).fill(null);
  const loops = [];
  for (const d of disks) loops.push(circleLoop(d.c, d.r));

  const pushArcFan = (J, p0, p1, u0, r0, r1, sweep) => {
    if (!(Math.max(r0, r1) > 0) || Math.abs(sweep) <= 1e-9) return;
    const a0 = Math.atan2(u0[1], u0[0]);
    const steps = Math.max(2, Math.round((arcSteps * Math.abs(sweep)) / Math.PI));
    const fan = [J.slice(), p0.slice()];
    for (let s = 1; s < steps; s++) {
      const f = s / steps;
      const ang = a0 + f * sweep;
      const rad = r0 + (r1 - r0) * f;
      fan.push([J[0] + Math.cos(ang) * rad, J[1] + Math.sin(ang) * rad]);
    }
    fan.push(p1.slice());
    loops.push(fan);
  };

  const intersectInner = (a0, a1, b0, b1) => {
    const rx = a1[0] - a0[0], ry = a1[1] - a0[1];
    const sx = b1[0] - b0[0], sy = b1[1] - b0[1];
    const den = rx * sy - ry * sx;
    if (Math.abs(den) <= EPS * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return null;
    const tPrev = ((b0[0] - a0[0]) * sy - (b0[1] - a0[1]) * sx) / den;
    const uNext = ((b0[0] - a0[0]) * ry - (b0[1] - a0[1]) * rx) / den;
    if (tPrev >= -1e-9 && tPrev <= 1 + 1e-9 && uNext >= -1e-9 && uNext <= 1 + 1e-9) {
      const tc = Math.max(0, Math.min(1, tPrev));
      const uc = Math.max(0, Math.min(1, uNext));
      return { point: [a0[0] + tc * rx, a0[1] + tc * ry], tPrev: tc, uNext: uc };
    }
    return null;
  };

  // Cap an untrimmed inner endpoint flush with the neighbouring segment's outer boundary on acute asymmetric bends.
  const capOverhang = (J, pt, rIn, uIn, rOutNbr, uOutNbr) => {
    if (!(rIn > 0)) return null;
    const proj = (pt[0] - J[0]) * uOutNbr[0] + (pt[1] - J[1]) * uOutNbr[1];
    if (proj <= rOutNbr + 1e-9 * extent) return null;
    const scale = rOutNbr / proj;
    return [J[0] + scale * rIn * uIn[0], J[1] + scale * rIn * uIn[1]];
  };

  for (let k = 1; k < K; k++) {
    const prev = active[k - 1], next = active[k];
    const J = next.a;
    const cr = prev.t[0] * next.t[1] - prev.t[1] * next.t[0];
    const dt = prev.t[0] * next.t[0] + prev.t[1] * next.t[1];
    let theta = Math.atan2(cr, dt);
    if (Math.abs(cr) <= 1e-12 && dt < 0) theta = Math.PI;

    const anySwallow = prev.leftSwallow || prev.rightSwallow || next.leftSwallow || next.rightSwallow;
    if (anySwallow && cap === 'round') {
      const rLJ = Math.max(prev.l1, next.l0);
      const rRJ = Math.max(prev.r1, next.r0);
      const avgX = prev.t[0] + next.t[0], avgY = prev.t[1] + next.t[1], al = Math.hypot(avgX, avgY);
      const avgT = al > 1e-12 ? [avgX / al, avgY / al] : prev.t;
      const avgN = [-avgT[1], avgT[0]];
      if (rLJ + rRJ > 0) loops.push(polarDisk(J, avgT, avgN, rLJ, rRJ));
      joins[k] = { theta, joint: J, cutL: null, cutR: null, capPrevL: null, capNextL: null, capPrevR: null, capNextR: null };
      continue;
    }

    // Side-by-side convex arc vs concave cut:
    // Left (+1) turns convexly when sweepL < 0, concavely when sweepL > 0.
    // Right (-1) turns convexly when sweepR > 0, concavely when sweepR < 0.
    const sweepL = theta - (next.alphaL - prev.alphaL);
    const sweepR = theta + (next.alphaR - prev.alphaR);
    let cutL = null, cutR = null;
    let capPrevL = null, capNextL = null, capPrevR = null, capNextR = null;

    if (sweepL < -1e-9) {
      pushArcFan(J, prev.L1, next.L0, prev.uL, prev.l1, next.l0, sweepL);
    } else if (sweepL > 1e-9) {
      cutL = intersectInner(prev.L0, prev.L1, next.L0, next.L1);
      if (!cutL && dt < 0) {
        capPrevL = capOverhang(J, prev.L1, prev.l1, prev.uL, next.r0, next.uR);
        capNextL = capOverhang(J, next.L0, next.l0, next.uL, prev.r1, prev.uR);
      }
    }

    if (sweepR > 1e-9) {
      pushArcFan(J, prev.R1, next.R0, prev.uR, prev.r1, next.r0, sweepR);
    } else if (sweepR < -1e-9) {
      cutR = intersectInner(prev.R0, prev.R1, next.R0, next.R1);
      if (!cutR && dt < 0) {
        capPrevR = capOverhang(J, prev.R1, prev.r1, prev.uR, next.l0, next.uL);
        capNextR = capOverhang(J, next.R0, next.r0, next.uR, prev.l1, prev.uL);
      }
    }

    joins[k] = { theta, joint: J, cutL, cutR, capPrevL, capNextL, capPrevR, capNextR };
  }

  // Build segment hulls (or full enclosing disks when |r1 - r0| >= segment length under 'round').
  for (let k = 0; k < K; k++) {
    const seg = active[k];
    if (cap === 'round' && (seg.leftSwallow || seg.rightSwallow)) {
      if (seg.leftSwallow === 1 || seg.rightSwallow === 1) {
        if (seg.l0 + seg.r0 > 0) loops.push(polarDisk(seg.a, seg.t, seg.n, seg.l0, seg.r0));
      }
      if (seg.leftSwallow === 2 || seg.rightSwallow === 2) {
        if (seg.l1 + seg.r1 > 0) loops.push(polarDisk(seg.b, seg.t, seg.n, seg.l1, seg.r1));
      }
      // If only one side was swallowed (or ends are asymmetric), keep both end disks and the bridging hull.
      if (!seg.leftSwallow || !seg.rightSwallow || seg.l0 !== seg.r0 || seg.l1 !== seg.r1) {
        if (!(seg.leftSwallow === 1 || seg.rightSwallow === 1) && seg.l0 + seg.r0 > 0) {
          loops.push(polarDisk(seg.a, seg.t, seg.n, seg.l0, seg.r0));
        }
        if (!(seg.leftSwallow === 2 || seg.rightSwallow === 2) && seg.l1 + seg.r1 > 0) {
          loops.push(polarDisk(seg.b, seg.t, seg.n, seg.l1, seg.r1));
        }
        const pL0 = seg.leftSwallow ? [seg.a[0] + seg.l0 * seg.n[0], seg.a[1] + seg.l0 * seg.n[1]] : seg.L0;
        const pL1 = seg.leftSwallow ? [seg.b[0] + seg.l1 * seg.n[0], seg.b[1] + seg.l1 * seg.n[1]] : seg.L1;
        const pR0 = seg.rightSwallow ? [seg.a[0] - seg.r0 * seg.n[0], seg.a[1] - seg.r0 * seg.n[1]] : seg.R0;
        const pR1 = seg.rightSwallow ? [seg.b[0] - seg.r1 * seg.n[0], seg.b[1] - seg.r1 * seg.n[1]] : seg.R1;
        loops.push([pL0.slice(), pL1.slice(), pR1.slice(), pR0.slice()]);
      }
      continue;
    }

    const jStart = joins[k], jEnd = joins[k + 1];
    let l0 = seg.L0, l1 = seg.L1, r0 = seg.R0, r1 = seg.R1;
    let lStartTrim = false, lEndTrim = false, rStartTrim = false, rEndTrim = false;

    const lStartCut = jStart && jStart.cutL;
    const lEndCut = jEnd && jEnd.cutL;
    if (lStartCut && lEndCut && lStartCut.uNext > lEndCut.tPrev + 1e-9) {
      l0 = seg.a; l1 = seg.b;
    } else {
      if (lStartCut) { l0 = lStartCut.point; lStartTrim = true; }
      else if (jStart && jStart.capNextL) { l0 = jStart.capNextL; }
      if (lEndCut) { l1 = lEndCut.point; lEndTrim = true; }
      else if (jEnd && jEnd.capPrevL) { l1 = jEnd.capPrevL; }
    }

    const rStartCut = jStart && jStart.cutR;
    const rEndCut = jEnd && jEnd.cutR;
    if (rStartCut && rEndCut && rStartCut.uNext > rEndCut.tPrev + 1e-9) {
      r0 = seg.a; r1 = seg.b;
    } else {
      if (rStartCut) { r0 = rStartCut.point; rStartTrim = true; }
      else if (jStart && jStart.capNextR) { r0 = jStart.capNextR; }
      if (rEndCut) { r1 = rEndCut.point; rEndTrim = true; }
      else if (jEnd && jEnd.capPrevR) { r1 = jEnd.capPrevR; }
    }

    const poly = [];
    if (lStartTrim || (cap === 'round' && (seg.alphaL !== 0 || seg.alphaR !== 0))) poly.push(seg.a.slice());
    poly.push(l0.slice(), l1.slice());
    if (lEndTrim || rEndTrim || (cap === 'round' && (seg.alphaL !== 0 || seg.alphaR !== 0))) poly.push(seg.b.slice());
    poly.push(r1.slice(), r0.slice());
    if (rStartTrim && !lStartTrim && !(cap === 'round' && (seg.alphaL !== 0 || seg.alphaR !== 0))) poly.push(seg.a.slice());
    loops.push(poly);
  }

  // Round end caps: tangent circular arcs (smooth polar ease when left != right) enclosing the end disks.
  if (cap === 'round') {
    const first = active[0];
    if (first.l0 + first.r0 > 0 && !(first.leftSwallow === 1 && first.rightSwallow === 1)) {
      if (first.leftSwallow === 1 || first.rightSwallow === 1) {
        loops.push(polarDisk(first.a, first.t, first.n, first.l0, first.r0));
      } else {
        const phiL = Math.PI / 2 - first.alphaL;
        const phiR = 1.5 * Math.PI + first.alphaR;
        const spanPhi = phiR - phiL;
        const steps = Math.max(2, Math.round((arcSteps * spanPhi) / Math.PI));
        const capLoop = [first.a.slice(), first.L0.slice()];
        for (let s = 1; s < steps; s++) {
          const f = s / steps;
          const phi = phiL + f * spanPhi;
          const rad = first.l0 === first.r0 ? first.l0 : first.l0 + (first.r0 - first.l0) * 0.5 * (1 - Math.cos(Math.PI * f));
          const cp = Math.cos(phi), sp = Math.sin(phi);
          capLoop.push([
            first.a[0] + rad * (cp * first.t[0] + sp * first.n[0]),
            first.a[1] + rad * (cp * first.t[1] + sp * first.n[1]),
          ]);
        }
        capLoop.push(first.R0.slice());
        loops.push(capLoop);
      }
    }
    const last = active[K - 1];
    if (last.l1 + last.r1 > 0 && !(last.leftSwallow === 2 && last.rightSwallow === 2)) {
      if (last.leftSwallow === 2 || last.rightSwallow === 2) {
        loops.push(polarDisk(last.b, last.t, last.n, last.l1, last.r1));
      } else {
        const phiL = Math.PI / 2 - last.alphaL;
        const phiR = -Math.PI / 2 + last.alphaR;
        const spanPhi = phiL - phiR;
        const steps = Math.max(2, Math.round((arcSteps * spanPhi) / Math.PI));
        const capLoop = [last.b.slice(), last.L1.slice()];
        for (let s = 1; s < steps; s++) {
          const f = s / steps;
          const phi = phiL - f * spanPhi;
          const rad = last.l1 === last.r1 ? last.l1 : last.l1 + (last.r1 - last.l1) * 0.5 * (1 - Math.cos(Math.PI * f));
          const cp = Math.cos(phi), sp = Math.sin(phi);
          capLoop.push([
            last.b[0] + rad * (cp * last.t[0] + sp * last.n[0]),
            last.b[1] + rad * (cp * last.t[1] + sp * last.n[1]),
          ]);
        }
        capLoop.push(last.R1.slice());
        loops.push(capLoop);
      }
    }
  }

  const outline = chainOuterBoundary(loops, extent);

  // Extract inner bend creases starting at each exposed concave pinch on `outline`.
  const creases = [];
  if (creaseDepth > 0 && outline.length >= 3) {
    const matchTol = 1e-4 * extent;
    for (let k = 1; k < K; k++) {
      const j = joins[k];
      if (!j || Math.abs(j.theta) < creaseAngle) continue;
      const bendCut = j.theta > 0 ? j.cutL : j.cutR;
      let pinch = null;
      if (bendCut) {
        // Snap pinch to the exact boundary of `outline` if it was not swallowed.
        let bestD = Infinity, bestP = null;
        for (let i = 0; i < outline.length; i++) {
          const hit = pointOnSegDist(bendCut.point, outline[i], outline[(i + 1) % outline.length]);
          if (hit.dist < bestD) { bestD = hit.dist; bestP = hit.point; }
        }
        if (bestD <= matchTol) pinch = bestP;
      } else {
        // Short-segment acute bend fallback: locate the concave pinch vertex on `outline` nearest the joint.
        const prev = active[k - 1], next = active[k];
        const maxReach = Math.max(prev.len, next.len) + maxR * 2;
        const bx = next.t[0] - prev.t[0], by = next.t[1] - prev.t[1];
        let bestD = Infinity;
        for (let i = 0; i < outline.length; i++) {
          const p0 = outline[(i + outline.length - 1) % outline.length];
          const p1 = outline[i];
          const p2 = outline[(i + 1) % outline.length];
          const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1];
          const e2x = p2[0] - p1[0], e2y = p2[1] - p1[1];
          // Positive-area outline: negative cross product marks a concave (reflex) vertex.
          if (e1x * e2y - e1y * e2x >= -1e-7 * Math.hypot(e1x, e1y) * Math.hypot(e2x, e2y)) continue;
          const dx = p1[0] - j.joint[0], dy = p1[1] - j.joint[1];
          if (dx * bx + dy * by <= 0) continue;
          const d = Math.hypot(dx, dy);
          if (d < bestD && d <= maxReach) { bestD = d; pinch = p1.slice(); }
        }
      }
      if (!pinch) continue;
      const dx = j.joint[0] - pinch[0], dy = j.joint[1] - pinch[1];
      const distToJ = Math.hypot(dx, dy);
      if (!(distToJ > 1e-6 * extent)) continue;
      const frac = creaseDepth * Math.sin(Math.abs(j.theta) / 2);
      let maxS = frac;
      // Clip the crease ray against every non-incident edge of `outline`.
      for (let i = 0; i < outline.length; i++) {
        const a = outline[i], b = outline[(i + 1) % outline.length];
        if (Math.hypot(a[0] - pinch[0], a[1] - pinch[1]) <= matchTol
          || Math.hypot(b[0] - pinch[0], b[1] - pinch[1]) <= matchTol) continue;
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const den = dx * ey - dy * ex;
        if (Math.abs(den) <= EPS * distToJ * Math.hypot(ex, ey)) continue;
        const s = ((a[0] - pinch[0]) * ey - (a[1] - pinch[1]) * ex) / den;
        const u = ((a[0] - pinch[0]) * dy - (a[1] - pinch[1]) * dx) / den;
        if (s > 1e-9 && s <= maxS && u >= -1e-9 && u <= 1 + 1e-9) {
          maxS = Math.min(maxS, s * 0.9);
        }
      }
      const end = [pinch[0] + dx * maxS, pinch[1] + dy * maxS];
      const mid = [pinch[0] + dx * maxS * 0.5, pinch[1] + dy * maxS * 0.5];
      if (Math.hypot(end[0] - pinch[0], end[1] - pinch[1]) > 1e-6 * extent
        && pointInRing(mid, outline) && pointInRing(end, outline)) {
        creases.push([pinch, end]);
      }
    }
  }

  return { outline, creases, frames };
}

/**
 * Extracts deterministic touchdown (`impact`) and planted-slide (`slip`)
 * contact events from per-frame `stance()` snapshots (`{ chains }`) or per-frame
 * contact lists `[[{ id?, point | target | joints, planted, mass?, distance? }, ...], ...]`,
 * returning `{ hz, events }` compatible with `core/sim.js` `contactCues`.
 */
function stanceContacts(frames, opts = {}) {
  const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!Array.isArray(frames)) {
    throw new TypeError(`stanceContacts: frames must be a list of per-frame stance snapshots or contact lists, got ${frames}`);
  }
  if (!plain(opts)) {
    throw new TypeError(`stanceContacts: opts must be an options object, got ${Array.isArray(opts) ? '[...]' : opts}`);
  }
  const KNOWN = ['hz', 'up', 'surface', 'ids', 'mass', 'impulseScale', 'slipFloor', 'impulseFloor'];
  const extra = Object.keys(opts).filter((k) => !KNOWN.includes(k));
  if (extra.length) throw new RangeError(`stanceContacts: unknown key(s) in opts: ${extra.join(', ')}`);
  const {
    hz,
    up: rawUp = [0, -1, 0],
    surface: surfName = 'surface',
    ids,
    mass: defMass,
    impulseScale = 1,
    slipFloor = 12,
    impulseFloor = 20,
  } = opts;
  if (!(typeof hz === 'number' && Number.isFinite(hz) && hz > 0)) {
    throw new RangeError(`stanceContacts: hz must be a positive finite frame rate, got ${String(hz)}`);
  }
  if (!Array.isArray(rawUp) || (rawUp.length !== 2 && rawUp.length !== 3) || !rawUp.every(Number.isFinite)) {
    throw new TypeError(`stanceContacts: up must be a finite [x, y] or [x, y, z], got ${Array.isArray(rawUp) ? `[${rawUp.join(', ')}]` : rawUp}`);
  }
  const up3 = rawUp.length === 2 ? [rawUp[0], rawUp[1], 0] : rawUp;
  const upAxis = unit('stanceContacts', 'up', up3);
  if (typeof surfName !== 'string' || !surfName.length) {
    throw new RangeError(`stanceContacts: surface must be a non-empty string, got ${JSON.stringify(surfName)}`);
  }
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((s) => typeof s !== 'string' || !s.length))) {
    throw new TypeError('stanceContacts: ids must be a list of non-empty string identifiers');
  }
  if (defMass !== undefined && !(typeof defMass === 'number' && Number.isFinite(defMass) && defMass > 0)) {
    throw new RangeError(`stanceContacts: mass must be a positive finite number, got ${String(defMass)}`);
  }
  if (!(typeof impulseScale === 'number' && Number.isFinite(impulseScale) && impulseScale > 0)) {
    throw new RangeError(`stanceContacts: impulseScale must be a positive finite number, got ${String(impulseScale)}`);
  }
  if (!(typeof slipFloor === 'number' && Number.isFinite(slipFloor) && slipFloor >= 0)) {
    throw new RangeError(`stanceContacts: slipFloor must be a finite speed 0 or more, got ${String(slipFloor)}`);
  }
  if (!(typeof impulseFloor === 'number' && Number.isFinite(impulseFloor) && impulseFloor >= 0)) {
    throw new RangeError(`stanceContacts: impulseFloor must be a finite impulse 0 or more, got ${String(impulseFloor)}`);
  }

  const readPoint = (rawPt, where) => {
    if (!Array.isArray(rawPt) || (rawPt.length !== 2 && rawPt.length !== 3) || !rawPt.every(Number.isFinite)) {
      throw new TypeError(`stanceContacts: ${where} must be a finite [x, y] or [x, y, z]`);
    }
    return rawPt.length === 2 ? [rawPt[0], rawPt[1], 0] : [rawPt[0], rawPt[1], rawPt[2]];
  };

  const events = [];
  const prevById = new Map();

  for (let f = 0; f < frames.length; f++) {
    const snap = frames[f];
    const rows = Array.isArray(snap) ? snap : (plain(snap) && Array.isArray(snap.chains) ? snap.chains : null);
    if (!rows) {
      throw new TypeError(`stanceContacts: frame ${f} must be a stance() result { chains } or a list of contacts`);
    }
    const t = f / hz;
    for (let k = 0; k < rows.length; k++) {
      const item = rows[k];
      const where = `frame ${f} contact ${k}`;
      if (!plain(item)) throw new TypeError(`stanceContacts: ${where} must be an object`);
      if (typeof item.planted !== 'boolean') {
        throw new TypeError(`stanceContacts: ${where} planted must be true or false, got ${String(item.planted)}`);
      }
      const id = item.id !== undefined ? item.id : (ids && ids[k] !== undefined ? ids[k] : `chain:${k}`);
      if (typeof id !== 'string' || !id.length) {
        throw new RangeError(`stanceContacts: ${where} id must be a non-empty string`);
      }
      const rawPt = item.point !== undefined
        ? item.point
        : (item.target !== undefined
          ? item.target
          : (Array.isArray(item.joints) && item.joints.length > 0 ? item.joints[item.joints.length - 1] : null));
      const pt3 = readPoint(rawPt, `${where} point`);
      const outPt = Object.freeze(Array.isArray(rawPt) && rawPt.length === 2 ? [pt3[0], pt3[1]] : pt3);
      const m = item.mass !== undefined ? item.mass : defMass;
      if (m !== undefined && !(typeof m === 'number' && Number.isFinite(m) && m > 0)) {
        throw new RangeError(`stanceContacts: ${where} mass must be a positive finite number, got ${String(m)}`);
      }
      const dist = item.distance;
      if (dist !== undefined && !(typeof dist === 'number' && Number.isFinite(dist) && dist >= 0)) {
        throw new RangeError(`stanceContacts: ${where} distance must be a finite number 0 or more, got ${String(dist)}`);
      }

      const prev = prevById.get(id);
      if (prev) {
        const vx = (pt3[0] - prev.pt3[0]) * hz;
        const vy = (pt3[1] - prev.pt3[1]) * hz;
        const vz = (pt3[2] - prev.pt3[2]) * hz;
        const vUp = vx * upAxis[0] + vy * upAxis[1] + vz * upAxis[2];
        const tx = vx - vUp * upAxis[0];
        const ty = vy - vUp * upAxis[1];
        const tz = vz - vUp * upAxis[2];
        const vTang = Math.hypot(tx, ty, tz);
        const weight = (m ?? 1) * impulseScale;

        if (item.planted && !prev.planted) {
          const vNormal = Math.max(0, -vUp);
          const normalImpulse = Math.max(impulseFloor, vNormal + 0.35 * vTang) * weight;
          events.push(Object.freeze({
            t,
            frame: f,
            a: id,
            b: surfName,
            point: outPt,
            normalImpulse,
            slipSpeed: vTang,
            kind: 'impact',
            ...(m !== undefined ? { mass: m } : {}),
            ...(dist !== undefined ? { distance: dist } : {}),
          }));
        } else if (item.planted && prev.planted && vTang >= slipFloor) {
          events.push(Object.freeze({
            t,
            frame: f,
            a: id,
            b: surfName,
            point: outPt,
            normalImpulse: Math.max(impulseFloor, 60) * weight,
            slipSpeed: vTang,
            kind: 'slip',
            ...(m !== undefined ? { mass: m } : {}),
            ...(dist !== undefined ? { distance: dist } : {}),
          }));
        }
      }
      prevById.set(id, { pt3, planted: item.planted });
    }
  }

  return Object.freeze({ hz, events: Object.freeze(events) });
}

stance.contacts = stanceContacts;

module.exports = { pose, reach, project, fabrik, stance, volumeOutline, trace, recess, chainOutline };
