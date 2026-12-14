// Solids modelled once and drawn as lines from any angle: boxes, prisms,
// cylinders and lofts in a space where z is up, a camera that looks at them,
// and the edges a line drawing shows, with what hides behind a face left out;
// and the exact outline of ellipsoids and of the convex hull of several.
// The result is paths in the picture, for any style's marks to draw; and
// rays cast at the solids, for how much light or sky reaches a point.
//
// Nothing here knows what kind of art a piece makes.
'use strict';

const { triangulate } = require('./mesh.js');
const { chain } = require('./geom.js');
const { Delaunator } = require('./delaunator.js');
const { evenStreamlines } = require('./field.js');

const CAMERAS = new WeakMap();

function point3(who, what, p) {
  if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) throw new TypeError(`${who}: ${what} must be a finite [x, y, z] point`);
  return p;
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };

function ring2(who, ring) {
  if (!Array.isArray(ring) || ring.length < 3 || !ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) {
    throw new TypeError(`${who}: takes a ring of at least 3 finite [x, y] points, the closing point not repeated`);
  }
}

/**
 * A solid from sections: rings of [x, y, z] points, each with the same number
 * of points, joined in order by side faces, with the first and last ring as
 * its ends. Wind every ring counter-clockwise seen from the last ring's side.
 * `smooth: true` marks the sides as one curved surface, which shows where it
 * turns away from the eye and not along each facet.
 */
function loft(rings, opt = {}) {
  if (!Array.isArray(rings) || rings.length < 2) throw new TypeError('loft: takes two or more rings of [x, y, z] points');
  const n = rings[0].length;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length !== n || n < 3) throw new TypeError('loft: every ring must have the same number of points, 3 or more');
    for (const p of ring) point3('loft', 'a ring point', p);
  }
  const points = rings.flat().map((p) => [...p]), faces = [], soft = opt.smooth === true ? 1 : 0;
  for (let r = 0; r + 1 < rings.length; r++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      faces.push({ ring: [r * n + i, r * n + j, (r + 1) * n + j, (r + 1) * n + i], soft });
    }
  }
  faces.push({ ring: Array.from({ length: n }, (_, i) => n - 1 - i), soft: 0 });
  faces.push({ ring: Array.from({ length: n }, (_, i) => (rings.length - 1) * n + i), soft: 0 });
  return { points, faces };
}

/** A ring of [x, y] points, counter-clockwise, raised from `z0` to `z1` (default 0 to `z0`): a slab, a wall, any outline with a height. */
function prism(ring, z0, z1) {
  ring2('prism', ring);
  if (!Number.isFinite(z0) || (z1 !== undefined && !Number.isFinite(z1))) throw new RangeError('prism: takes a height, or a low and a high z');
  const [low, high] = z1 === undefined ? [0, z0] : [z0, z1];
  if (!(high > low)) throw new RangeError(`prism: the high z must lie above the low one, got ${low} and ${high}`);
  let area = 0;
  for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const ccw = area >= 0 ? ring : [...ring].reverse();
  return loft([ccw.map(([x, y]) => [x, y, low]), ccw.map(([x, y]) => [x, y, high])]);
}

/** A box of `size` [w, d, h] whose low corner is `at` (default the origin). */
function box(size, at = [0, 0, 0]) {
  point3('box', 'size', size);
  point3('box', 'at', at);
  if (!size.every((v) => v > 0)) throw new RangeError(`box: every side must be over 0, got ${size}`);
  const [x, y, z] = at, [w, d, h] = size;
  return prism([[x, y], [x + w, y], [x + w, y + d], [x, y + d]], z, z + h);
}

/**
 * A cylinder, or a cone cut short, standing on `at`: radius `r` at the foot,
 * `top` at the head (default `r`), height `h`, drawn as `sides` flat faces
 * (default 24) that count as one curved surface.
 */
function cylinder(r, h, opt = {}) {
  const { at = [0, 0, 0], top = r, sides = 24 } = opt;
  point3('cylinder', 'at', at);
  if (!(r > 0 && h > 0 && top > 0 && Number.isFinite(r + h + top))) throw new RangeError(`cylinder: r, h and top must be over 0, got ${r}, ${h}, ${top}`);
  if (!(Number.isInteger(sides) && sides >= 3 && sides <= 720)) throw new RangeError(`cylinder: sides must be a whole number from 3 to 720, got ${sides}`);
  const ring = (radius, z) => Array.from({ length: sides }, (_, i) => { const a = i / sides * Math.PI * 2; return [at[0] + radius * Math.cos(a), at[1] + radius * Math.sin(a), z]; });
  return loft([ring(r, at[2]), ring(top, at[2] + h)], { smooth: true });
}

// Parallel-transport unit normal `nVec` from unit tangent `tFrom` to `tTo` via minimal Rodrigues rotation.
function transportFrame(nVec, tFrom, tTo) {
  const c = Math.max(-1, Math.min(1, dot(tFrom, tTo)));
  const axis = cross(tFrom, tTo), sinA = Math.hypot(...axis);
  let rot = nVec;
  if (sinA > 1e-12) {
    const k = [axis[0] / sinA, axis[1] / sinA, axis[2] / sinA];
    const kv = dot(k, nVec), kxv = cross(k, nVec), omc = 1 - c;
    rot = [
      nVec[0] * c + kxv[0] * sinA + k[0] * kv * omc,
      nVec[1] * c + kxv[1] * sinA + k[1] * kv * omc,
      nVec[2] * c + kxv[2] * sinA + k[2] * kv * omc,
    ];
  }
  const proj = dot(rot, tTo);
  const ortho = [rot[0] - proj * tTo[0], rot[1] - proj * tTo[1], rot[2] - proj * tTo[2]];
  return Math.hypot(...ortho) > 1e-12 ? unit(ortho) : unit(cross(tTo, Math.abs(tTo[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
}

/**
 * A tubular solid swept along a 3D polyline `points` with scalar or
 * `(u, i) => r` radius using Bishop parallel transport. With `opt.closed: true`
 * the seam's accumulated holonomy is cancelled uniformly by arc length so
 * closed 3D curves (knots, rings) weld without twist or boundary edges.
 */
function tube(points, radius, opt = {}) {
  if (!Array.isArray(points)) throw new TypeError('tube: takes a list of finite [x, y, z] centerline points');
  const { sides = 16, closed = false, caps, smooth = true } = opt;
  if (!(Number.isInteger(sides) && sides >= 3 && sides <= 720)) throw new RangeError(`tube: sides must be a whole number from 3 to 720, got ${sides}`);
  if (typeof closed !== 'boolean') throw new TypeError('tube: closed must be true or false');
  const useCaps = caps === undefined ? !closed : caps;
  if (typeof useCaps !== 'boolean') throw new TypeError('tube: caps must be true or false');
  if (typeof smooth !== 'boolean') throw new TypeError('tube: smooth must be true or false');

  for (const p of points) point3('tube', 'a centerline point', p);
  let pts = points;
  if (closed && pts.length >= 2 && Math.hypot(...sub(pts[pts.length - 1], pts[0])) <= 1e-12) {
    pts = pts.slice(0, -1);
  }
  const n = pts.length;
  if (closed && n < 3) throw new TypeError('tube: a closed tube takes at least 3 finite [x, y, z] points');
  if (!closed && n < 2) throw new TypeError('tube: takes at least 2 finite [x, y, z] points');

  const segCount = closed ? n : n - 1;
  const segDir = new Array(segCount), arc = new Float64Array(segCount + 1);
  for (let i = 0; i < segCount; i++) {
    const d = sub(pts[(i + 1) % n], pts[i]), len = Math.hypot(...d);
    if (!(len > 1e-12)) throw new RangeError(`tube: adjacent centerline points must not coincide (segment ${i})`);
    segDir[i] = [d[0] / len, d[1] / len, d[2] / len];
    arc[i + 1] = arc[i] + len;
  }
  const totalLen = arc[segCount];

  const radii = new Float64Array(n);
  if (typeof radius === 'number') {
    if (!(radius > 0 && Number.isFinite(radius))) throw new RangeError(`tube: radius must be a positive finite number or a function, got ${radius}`);
    radii.fill(radius);
  } else if (typeof radius === 'function') {
    for (let i = 0; i < n; i++) {
      const r = radius(arc[i] / totalLen, i);
      if (!(typeof r === 'number' && r > 0 && Number.isFinite(r))) {
        throw new RangeError(`tube: radius(u, i) must return a positive finite number, got ${r} at index ${i}`);
      }
      radii[i] = r;
    }
  } else {
    throw new TypeError('tube: radius must be a positive finite number or a function');
  }

  const T = new Array(n);
  for (let i = 0; i < n; i++) {
    if (!closed && i === 0) T[i] = segDir[0];
    else if (!closed && i === n - 1) T[i] = segDir[segCount - 1];
    else {
      const prev = segDir[(i - 1 + segCount) % segCount], next = segDir[i];
      const sum = [prev[0] + next[0], prev[1] + next[1], prev[2] + next[2]];
      T[i] = Math.hypot(...sum) > 1e-12 ? unit(sum) : next;
    }
  }

  const N = new Array(n), B = new Array(n);
  const ref = Math.abs(T[0][2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  N[0] = unit(cross(T[0], ref));
  B[0] = cross(T[0], N[0]);
  for (let i = 1; i < n; i++) {
    N[i] = transportFrame(N[i - 1], T[i - 1], T[i]);
    B[i] = cross(T[i], N[i]);
  }

  if (closed) {
    const nEnd = transportFrame(N[n - 1], T[n - 1], T[0]);
    const theta = Math.atan2(dot(nEnd, B[0]), dot(nEnd, N[0]));
    for (let i = 1; i < n; i++) {
      const phi = -theta * (arc[i] / totalLen), cp = Math.cos(phi), sp = Math.sin(phi);
      const ni = N[i], bi = B[i];
      N[i] = [ni[0] * cp + bi[0] * sp, ni[1] * cp + bi[1] * sp, ni[2] * cp + bi[2] * sp];
      B[i] = [-ni[0] * sp + bi[0] * cp, -ni[1] * sp + bi[1] * cp, -ni[2] * sp + bi[2] * cp];
    }
  }

  const outPoints = [], faces = [], soft = smooth ? 1 : 0;
  for (let r = 0; r < n; r++) {
    const c = pts[r], rad = radii[r], nr = N[r], br = B[r];
    for (let i = 0; i < sides; i++) {
      const a = i / sides * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      outPoints.push([
        c[0] + rad * (ca * nr[0] + sa * br[0]),
        c[1] + rad * (ca * nr[1] + sa * br[1]),
        c[2] + rad * (ca * nr[2] + sa * br[2]),
      ]);
    }
  }
  for (let r = 0; r < segCount; r++) {
    const nextR = (r + 1) % n;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      faces.push({ ring: [r * sides + i, r * sides + j, nextR * sides + j, nextR * sides + i], soft });
    }
  }
  if (!closed && useCaps) {
    faces.push({ ring: Array.from({ length: sides }, (_, i) => sides - 1 - i), soft: 0 });
    faces.push({ ring: Array.from({ length: sides }, (_, i) => (n - 1) * sides + i), soft: 0 });
  }
  return { points: outPoints, faces };
}

/**
 * The solid moved by `move` [x, y, z] after a right-handed turn of `turn`
 * radians about `axis` (default the z axis) through `about` (default the
 * origin). A new solid sharing the faces, so a part built once can be posed
 * each frame; nest calls to turn about one axis, then another.
 */
function place(solid, opt = {}) {
  const { move = [0, 0, 0], turn = 0, about = [0, 0, 0], axis } = opt;
  point3('place', 'move', move);
  point3('place', 'about', about);
  if (!Number.isFinite(turn)) throw new RangeError(`place: turn must be a finite angle in radians, got ${turn}`);
  const c = Math.cos(turn), s = Math.sin(turn);
  if (axis !== undefined) {
    point3('place', 'axis', axis);
    if (!(Math.hypot(...axis) > 0)) throw new RangeError(`place: axis must be a direction of length over 0, got ${JSON.stringify(axis)}`);
    const [kx, ky, kz] = unit(axis), d = 1 - c;
    const m = [
      c + kx * kx * d, kx * ky * d - kz * s, kx * kz * d + ky * s,
      ky * kx * d + kz * s, c + ky * ky * d, ky * kz * d - kx * s,
      kz * kx * d - ky * s, kz * ky * d + kx * s, c + kz * kz * d,
    ];
    return {
      points: solid.points.map(([x, y, z]) => {
        const u = x - about[0], v = y - about[1], w = z - about[2];
        return [
          about[0] + m[0] * u + m[1] * v + m[2] * w + move[0],
          about[1] + m[3] * u + m[4] * v + m[5] * w + move[1],
          about[2] + m[6] * u + m[7] * v + m[8] * w + move[2],
        ];
      }),
      faces: solid.faces,
    };
  }
  return {
    points: solid.points.map(([x, y, z]) => { const u = x - about[0], v = y - about[1]; return [about[0] + u * c - v * s + move[0], about[1] + u * s + v * c + move[1], z + move[2]]; }),
    faces: solid.faces,
  };
}

function earcutRingIndices(ring, pts, normal) {
  const u = unit(Math.abs(normal[2]) < 0.9 ? cross(normal, [0, 0, 1]) : cross(normal, [1, 0, 0]));
  const v = cross(normal, u);
  const flat = ring.map((idx) => [dot(pts[idx], u), dot(pts[idx], v)]);
  const byCoord = new Map(flat.map((p, i) => [`${p[0]},${p[1]}`, ring[i]]));
  return triangulate(flat).map((tri) => {
    const idx = tri.map((p) => {
      const hit = byCoord.get(`${p[0]},${p[1]}`);
      if (hit !== undefined) return hit;
      const k = flat.findIndex((q) => q[0] === p[0] && q[1] === p[1]);
      return ring[k];
    });
    const fn = faceNormal([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
    return dot(fn, normal) < 0 ? [idx[0], idx[2], idx[1]] : idx;
  });
}

function area2(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function pointInRing2(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < a[0] + (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1])) {
      inside = !inside;
    }
  }
  return inside;
}

function isConvex2(poly) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -1e-12) return false;
  }
  return true;
}

/**
 * Clips `solid` to the half-space `dot(p, n) <= d0` defined by `plane`, either
 * `{ point, normal }` or `[nx, ny, nz, d]` (`dot(n, p) + d <= 0`), keeping the
 * side behind `normal`. With `opt.cap: true` (default) the cut is sealed with
 * outward-facing cap face(s) (`+unit(normal)`), welding vertices so the result
 * stays watertight; `opt.cap: false` leaves an open shell.
 */
function clipSolid(solid, plane, opt = {}) {
  if (!solid || !Array.isArray(solid.points) || !Array.isArray(solid.faces)) {
    throw new TypeError('clipSolid: solid must be a solid with points and faces');
  }
  let n, d0;
  if (Array.isArray(plane) && plane.length === 4 && plane.every(Number.isFinite)) {
    const nLen = Math.hypot(plane[0], plane[1], plane[2]);
    if (!(nLen > 0)) throw new RangeError('clipSolid: plane normal must not be [0, 0, 0]');
    n = [plane[0] / nLen, plane[1] / nLen, plane[2] / nLen];
    d0 = -plane[3] / nLen;
  } else if (plane && typeof plane === 'object' && !Array.isArray(plane) && plane.point !== undefined && plane.normal !== undefined) {
    point3('clipSolid', 'plane.point', plane.point);
    point3('clipSolid', 'plane.normal', plane.normal);
    const nLen = Math.hypot(...plane.normal);
    if (!(nLen > 0)) throw new RangeError('clipSolid: plane.normal must not be [0, 0, 0]');
    n = [plane.normal[0] / nLen, plane.normal[1] / nLen, plane.normal[2] / nLen];
    d0 = dot(n, plane.point);
  } else {
    throw new TypeError('clipSolid: plane must be { point, normal } or [nx, ny, nz, d]');
  }
  const { cap = true } = opt;
  if (typeof cap !== 'boolean') throw new TypeError('clipSolid: cap must be true or false');

  const pts = solid.points;
  if (pts.length === 0 || solid.faces.length === 0) return { points: [], faces: [] };

  const EPS = 1e-9;
  const sd = new Float64Array(pts.length);
  const cls = new Int8Array(pts.length);
  let hasIn = false, hasOut = false;
  for (let i = 0; i < pts.length; i++) {
    const v = dot(pts[i], n) - d0;
    sd[i] = v;
    if (v > EPS) { cls[i] = 1; hasOut = true; }
    else if (v < -EPS) { cls[i] = -1; hasIn = true; }
    else cls[i] = 0;
  }
  if (!hasOut) {
    return { points: pts.map((p) => [...p]), faces: solid.faces.map((f) => ({ ring: [...f.ring], soft: f.soft })) };
  }
  if (!hasIn) return { points: [], faces: [] };

  const outPoints = [], outFaces = [];
  const origMap = new Map(), splitMap = new Map(), onPlane = new Set();

  const keepVert = (origIdx) => {
    let idx = origMap.get(origIdx);
    if (idx === undefined) {
      idx = outPoints.length;
      outPoints.push([...pts[origIdx]]);
      origMap.set(origIdx, idx);
      if (cls[origIdx] === 0) onPlane.add(idx);
    }
    return idx;
  };

  const splitVert = (a, b) => {
    const u = a < b ? a : b, v = a < b ? b : a;
    const key = `${u},${v}`;
    let idx = splitMap.get(key);
    if (idx === undefined) {
      const t = sd[u] / (sd[u] - sd[v]);
      const pu = pts[u], pv = pts[v];
      idx = outPoints.length;
      outPoints.push([
        pu[0] + (pv[0] - pu[0]) * t,
        pu[1] + (pv[1] - pu[1]) * t,
        pu[2] + (pv[2] - pu[2]) * t,
      ]);
      splitMap.set(key, idx);
      onPlane.add(idx);
    }
    return idx;
  };

  const clipRing = (ring, soft) => {
    const out = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const ca = cls[a], cb = cls[b];
      if (ca <= 0) out.push(keepVert(a));
      if ((ca < 0 && cb > 0) || (ca > 0 && cb < 0)) out.push(splitVert(a, b));
    }
    const clean = [];
    for (const v of out) if (clean.length === 0 || clean[clean.length - 1] !== v) clean.push(v);
    if (clean.length > 1 && clean[0] === clean[clean.length - 1]) clean.pop();
    if (clean.length >= 3) outFaces.push({ ring: clean, soft });
  };

  for (const face of solid.faces) {
    const r = face.ring;
    let inC = 0, outC = 0;
    for (const idx of r) {
      if (cls[idx] < 0) inC++;
      else if (cls[idx] > 0) outC++;
    }
    if (inC === 0 && outC > 0) continue;
    if (inC === 0 && outC === 0) {
      const fn = faceNormal(r.map((idx) => pts[idx]));
      if (dot(fn, n) > 0) outFaces.push({ ring: r.map(keepVert), soft: face.soft });
      continue;
    }
    if (outC === 0) {
      outFaces.push({ ring: r.map(keepVert), soft: face.soft });
      continue;
    }
    let posRuns = 0, negRuns = 0;
    for (let i = 0; i < r.length; i++) {
      const a = cls[r[i]], b = cls[r[(i + 1) % r.length]];
      if (a <= 0 && b > 0) posRuns++;
      if (a >= 0 && b < 0) negRuns++;
    }
    if (r.length > 3 && (posRuns > 1 || negRuns > 1)) {
      const fn = faceNormal(r.map((idx) => pts[idx]));
      if (Math.hypot(...fn) === 0) continue;
      for (const tri of earcutRingIndices(r, pts, unit(fn))) {
        let tIn = 0, tOut = 0;
        for (const idx of tri) { if (cls[idx] < 0) tIn++; else if (cls[idx] > 0) tOut++; }
        if (tIn === 0) continue;
        if (tOut === 0) outFaces.push({ ring: tri.map(keepVert), soft: face.soft });
        else clipRing(tri, face.soft);
      }
    } else {
      clipRing(r, face.soft);
    }
  }

  if (cap && outFaces.length > 0) {
    // Collect unmatched directed on-plane half-edges from kept faces; reversing them gives outward (+n) cap loops.
    const edgeCount = new Map();
    for (const face of outFaces) {
      const r = face.ring;
      for (let i = 0; i < r.length; i++) {
        const u = r[i], v = r[(i + 1) % r.length];
        if (u === v || !onPlane.has(u) || !onPlane.has(v)) continue;
        const rev = `${v},${u}`, revC = edgeCount.get(rev) || 0;
        if (revC > 0) {
          if (revC === 1) edgeCount.delete(rev);
          else edgeCount.set(rev, revC - 1);
        } else {
          const fwd = `${u},${v}`;
          edgeCount.set(fwd, (edgeCount.get(fwd) || 0) + 1);
        }
      }
    }

    const [uAxis, vAxis] = across(n);
    const p2Cache = new Map();
    const p2 = (idx) => {
      let q = p2Cache.get(idx);
      if (!q) {
        const pt = outPoints[idx];
        q = [dot(pt, uAxis), dot(pt, vAxis)];
        p2Cache.set(idx, q);
      }
      return q;
    };

    const nextOf = new Map();
    for (const [key, count] of edgeCount) {
      const sep = key.indexOf(',');
      const u = Number(key.slice(0, sep)), v = Number(key.slice(sep + 1));
      // Reverse u -> v to v -> u for outward +n cap orientation.
      let list = nextOf.get(v);
      if (!list) { list = []; nextOf.set(v, list); }
      for (let c = 0; c < count; c++) list.push(u);
    }

    const loops = [];
    for (const [start, outs] of nextOf) {
      while (outs.length > 0) {
        const first = outs.pop();
        const loop = [start, first];
        let prev = start, curr = first;
        while (curr !== start) {
          const cands = nextOf.get(curr);
          if (!cands || cands.length === 0) break;
          let pick = 0;
          if (cands.length > 1) {
            const pc = p2(curr), pp = p2(prev);
            const dx0 = pc[0] - pp[0], dy0 = pc[1] - pp[1];
            let bestAng = Infinity;
            for (let i = 0; i < cands.length; i++) {
              const pn = p2(cands[i]);
              const dx1 = pn[0] - pc[0], dy1 = pn[1] - pc[1];
              const ang = Math.atan2(dx0 * dy1 - dy0 * dx1, dx0 * dx1 + dy0 * dy1);
              if (ang < bestAng) { bestAng = ang; pick = i; }
            }
          }
          const nxt = cands.splice(pick, 1)[0];
          if (nxt === start) { curr = start; break; }
          loop.push(nxt);
          prev = curr;
          curr = nxt;
        }
        if (loop.length >= 3 && curr === start) loops.push(loop);
      }
    }

    const outers = [], holes = [];
    for (const loop of loops) {
      const flat = loop.map(p2), a = area2(flat);
      if (a > 1e-12) outers.push({ loop, flat, area: a, holes: [] });
      else if (a < -1e-12) holes.push({ loop, flat, area: a });
    }
    for (const h of holes) {
      let best = null;
      for (const o of outers) {
        if (pointInRing2(h.flat[0], o.flat) && (!best || o.area < best.area)) best = o;
      }
      if (best) best.holes.push(h);
    }
    for (const o of outers) {
      if (o.holes.length === 0 && (o.loop.length !== 4 || isConvex2(o.flat))) {
        outFaces.push({ ring: o.loop, soft: 0 });
      } else {
        const byCoord = new Map();
        const addMap = (loop, flat) => {
          for (let i = 0; i < loop.length; i++) byCoord.set(`${flat[i][0]},${flat[i][1]}`, loop[i]);
        };
        addMap(o.loop, o.flat);
        for (const h of o.holes) addMap(h.loop, h.flat);
        const tris = triangulate(o.flat, o.holes.map((h) => h.flat));
        for (const t of tris) {
          const idx = t.map((pt) => byCoord.get(`${pt[0]},${pt[1]}`));
          if (idx.some((v) => v === undefined)) continue;
          const a = t[0], b = t[1], c = t[2];
          const cross2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
          outFaces.push({ ring: cross2 < 0 ? [idx[0], idx[2], idx[1]] : idx, soft: 0 });
        }
      }
    }
  }

  return { points: outPoints, faces: outFaces };
}

const CAMERA_PRESETS = {
  isometric: unit([1, -1, 1]),
  dimetric: [Math.sqrt(6) / 4, -Math.sqrt(6) / 4, 0.5],
};

function parseCameraFit(fit) {
  if (typeof fit === 'number') {
    if (!(Number.isFinite(fit) && fit > 0)) throw new RangeError(`camera: fit radius must be a finite number over 0, got ${fit}`);
    return { points: null, radius: fit, center: null };
  }
  const bad = 'camera: fit must be a solid, list of solids or points, { min, max } bounds, or positive radius';
  let pts;
  if (fit && typeof fit === 'object' && !Array.isArray(fit)) {
    if (Array.isArray(fit.points)) {
      pts = fit.points;
    } else if (fit.min !== undefined && fit.max !== undefined) {
      point3('camera', 'fit.min', fit.min);
      point3('camera', 'fit.max', fit.max);
      if (fit.min.some((v, k) => v > fit.max[k])) throw new RangeError('camera: fit bounds must have min <= max on every axis');
      const [x0, y0, z0] = fit.min, [x1, y1, z1] = fit.max;
      pts = [
        [x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x0, y1, z1], [x1, y1, z1],
      ];
    } else {
      throw new TypeError(bad);
    }
  } else if (Array.isArray(fit)) {
    if (fit.length === 0) throw new RangeError('camera: fit must not be empty');
    if (Array.isArray(fit[0])) {
      pts = fit;
    } else if (fit[0] && typeof fit[0] === 'object' && Array.isArray(fit[0].points)) {
      pts = [];
      for (const s of fit) {
        if (!s || typeof s !== 'object' || !Array.isArray(s.points)) throw new TypeError(bad);
        for (const p of s.points) pts.push(p);
      }
    } else {
      throw new TypeError(bad);
    }
  } else {
    throw new TypeError(bad);
  }
  if (pts.length === 0) throw new RangeError('camera: fit must contain at least one point');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    point3('camera', 'a fit point', p);
    for (let k = 0; k < 3; k++) {
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  }
  const center = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
  let radius = 0;
  for (const p of pts) radius = Math.max(radius, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
  return { points: pts, radius, center };
}

/**
 * A camera at `eye` looking at `target`, z up. `lens` (default 50, or
 * `Infinity` when `preset` is set) is the focal length for a frame 36 wide, or
 * `Infinity` / `'ortho'` for an orthographic projection. `preset` may be
 * `'isometric'` or `'dimetric'`. Orthographic cameras also accept `fit` (solid,
 * list of solids or points, `{ min, max }` bounds or radius) to frame the
 * subject inside `frame` with `margin` (default 0.1), and `scale` (design units
 * per world unit). Returns `{ eye, project, matrix }`.
 */
function camera(opt = {}) {
  const { eye, target, lens, frame, preset, fit, scale, margin = 0.1 } = opt;
  if (preset !== undefined && preset !== 'isometric' && preset !== 'dimetric') {
    throw new RangeError(`camera: preset must be 'isometric' or 'dimetric', got ${JSON.stringify(preset)}`);
  }
  const resolvedLens = lens === undefined ? (preset ? Infinity : 50) : lens;
  const ortho = resolvedLens === Infinity || resolvedLens === 'ortho';
  if (!ortho && !(typeof resolvedLens === 'number' && resolvedLens > 0 && Number.isFinite(resolvedLens))) {
    throw new RangeError(`camera: lens must be a focal length over 0, Infinity or 'ortho', got ${resolvedLens}`);
  }
  if (scale !== undefined) {
    if (!ortho) throw new RangeError("camera: scale applies only to orthographic cameras (lens: Infinity or 'ortho')");
    if (!(typeof scale === 'number' && scale > 0 && Number.isFinite(scale))) {
      throw new RangeError(`camera: scale must be a finite number over 0, got ${scale}`);
    }
  }
  if (fit !== undefined && !ortho) {
    throw new RangeError("camera: fit applies only to orthographic cameras (lens: Infinity or 'ortho')");
  }
  if (!(typeof margin === 'number' && Number.isFinite(margin) && margin >= 0 && margin < 0.5)) {
    throw new RangeError(`camera: margin must be a finite number from 0 to under 0.5, got ${margin}`);
  }
  const fitInfo = fit !== undefined ? parseCameraFit(fit) : null;

  let resolvedEye, resolvedTarget, fitR = 0;
  if (preset) {
    resolvedTarget = target !== undefined ? point3('camera', 'target', target) : (fitInfo && fitInfo.center ? fitInfo.center : [0, 0, 0]);
    if (fitInfo) {
      if (fitInfo.points) {
        for (const p of fitInfo.points) fitR = Math.max(fitR, Math.hypot(p[0] - resolvedTarget[0], p[1] - resolvedTarget[1], p[2] - resolvedTarget[2]));
      } else fitR = fitInfo.radius;
    }
    if (eye !== undefined) {
      resolvedEye = point3('camera', 'eye', eye);
    } else {
      const dist = fitR > 0 ? Math.max(10, fitR + Math.max(1, fitR * 0.25)) : 10;
      const dir = CAMERA_PRESETS[preset];
      resolvedEye = [resolvedTarget[0] + dir[0] * dist, resolvedTarget[1] + dir[1] * dist, resolvedTarget[2] + dir[2] * dist];
    }
  } else {
    resolvedEye = point3('camera', 'eye', eye);
    resolvedTarget = target !== undefined ? point3('camera', 'target', target) : (fitInfo && fitInfo.center ? fitInfo.center : point3('camera', 'target', target));
    if (fitInfo) {
      if (fitInfo.points) {
        for (const p of fitInfo.points) fitR = Math.max(fitR, Math.hypot(p[0] - resolvedTarget[0], p[1] - resolvedTarget[1], p[2] - resolvedTarget[2]));
      } else fitR = fitInfo.radius;
    }
  }
  if (!(Array.isArray(frame) && frame.length === 4 && frame.every(Number.isFinite) && frame[2] > 0 && frame[3] > 0)) {
    throw new RangeError('camera: frame must be [x, y, w, h] with a positive size');
  }
  const ahead = sub(resolvedTarget, resolvedEye), dist = Math.hypot(...ahead);
  if (dist === 0) throw new RangeError('camera: eye and target must be two different points');
  const fwd = unit(ahead), flat = cross(fwd, [0, 0, 1]);
  if (Math.hypot(...flat) < 1e-9) throw new RangeError('camera: the camera cannot look straight up or down; move the eye a little to one side');
  const right = unit(flat), up = cross(right, fwd), cx = frame[0] + frame[2] / 2, cy = frame[1] + frame[3] / 2;

  if (ortho) {
    let resolvedScale;
    if (scale !== undefined) {
      resolvedScale = scale;
    } else if (fitInfo) {
      const availW = frame[2] * (1 - 2 * margin), availH = frame[3] * (1 - 2 * margin);
      let halfW = 0, halfH = 0;
      if (fitInfo.points) {
        for (const p of fitInfo.points) {
          const v = sub(p, resolvedTarget);
          halfW = Math.max(halfW, Math.abs(dot(v, right)));
          halfH = Math.max(halfH, Math.abs(dot(v, up)));
        }
      } else {
        halfW = fitInfo.radius;
        halfH = fitInfo.radius;
      }
      if (halfW > 0 && halfH > 0) resolvedScale = Math.min(availW / (2 * halfW), availH / (2 * halfH));
      else if (halfW > 0) resolvedScale = availW / (2 * halfW);
      else if (halfH > 0) resolvedScale = availH / (2 * halfH);
      else throw new RangeError('camera: fit has zero extent in the view plane');
    } else {
      resolvedScale = (50 / 36 * frame[2]) / dist;
    }
    const project = (p) => {
      const v = sub(p, resolvedEye);
      return [cx + resolvedScale * dot(v, right), cy - resolvedScale * dot(v, up), dot(v, fwd)];
    };
    const matrix = [
      [resolvedScale * right[0], resolvedScale * right[1], resolvedScale * right[2], cx - resolvedScale * dot(right, resolvedEye)],
      [-resolvedScale * up[0], -resolvedScale * up[1], -resolvedScale * up[2], cy + resolvedScale * dot(up, resolvedEye)],
      [0, 0, 0, 1],
    ];
    const fitFar = fitR > 0 ? dist + fitR + Math.max(1, fitR * 0.25) : 0;
    const cam = { eye: [...resolvedEye], project, matrix };
    CAMERAS.set(cam, { eye: [...resolvedEye], fwd, right, up, focal: null, scale: resolvedScale, ortho: true, fitFar, cx, cy, frame: [...frame] });
    return cam;
  }

  const focal = resolvedLens / 36 * frame[2];
  const project = (p) => {
    const v = sub(p, resolvedEye), depth = dot(v, fwd);
    return [cx + focal * dot(v, right) / depth, cy - focal * dot(v, up) / depth, depth];
  };
  // The same projection as a 3x4 matrix: [x * depth, y * depth, depth] = matrix * [p, 1].
  const row = (axis, c, sign) => { const r = axis.map((v, i) => sign * focal * v + c * fwd[i]); return [...r, -dot(r, resolvedEye)]; };
  const cam = { eye: [...resolvedEye], project, matrix: [row(right, cx, 1), row(up, cy, -1), [...fwd, -dot(fwd, resolvedEye)]] };
  CAMERAS.set(cam, { eye: [...resolvedEye], fwd, right, up, focal, scale: null, ortho: false, fitFar: 0, cx, cy, frame: [...frame] });
  return cam;
}

/**
 * An ellipsoid: the points `at + A s` with |s| = 1, where A's columns are
 * `axes`, either three lengths [a, b, c] along x, y and z or three [x, y, z]
 * semi-axes, which need not be at right angles. A sphere is [r, r, r].
 * Plain data `{ at, axes }` for `hullOutline`; not a solid for `outlines`.
 */
function ellipsoid(at, axes) {
  point3('ellipsoid', 'at', at);
  const bad = 'ellipsoid: axes must be three lengths over 0, [a, b, c], or three finite [x, y, z] semi-axes';
  if (!Array.isArray(axes) || axes.length !== 3) throw new TypeError(bad);
  let cols;
  if (axes.every((v) => typeof v === 'number')) {
    if (!axes.every((v) => v > 0 && Number.isFinite(v))) throw new RangeError(`${bad}, got ${axes}`);
    cols = axes.map((v, i) => [0, 0, 0].map((_, j) => (i === j ? v : 0)));
  } else {
    if (!axes.every((a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite))) throw new TypeError(bad);
    cols = axes.map((a) => [...a]);
    if (!(Math.abs(dot(cols[0], cross(cols[1], cols[2]))) > 1e-12 * Math.hypot(...cols[0]) * Math.hypot(...cols[1]) * Math.hypot(...cols[2]))) {
      throw new RangeError('ellipsoid: the three axes must not lie in one plane');
    }
  }
  return { at: [...at], axes: cols };
}

// The outline of one ellipsoid in the picture: its dual conic, read as a
// centre and a shape, sampled no further apart than `step`. Null when part of
// it lies at or behind the eye's plane, where the outline is no closed curve.
function rim(e, m, step) {
  const b = [...e.axes.map((a) => m.map((r) => dot(r, a))), m.map((r) => dot(r, e.at) + r[3])];
  const w = b[3][2] ** 2 - b[0][2] ** 2 - b[1][2] ** 2 - b[2][2] ** 2;
  if (!(b[3][2] > NEAR && w > NEAR * NEAR)) return null;
  // C* = b0 b0' + b1 b1' + b2 b2' - b3 b3', scaled so its corner is -1.
  const c = (i, j) => (b[0][i] * b[0][j] + b[1][i] * b[1][j] + b[2][i] * b[2][j] - b[3][i] * b[3][j]) / w;
  const x0 = -c(0, 2), y0 = -c(1, 2), sxx = c(0, 0) + x0 * x0, sxy = c(0, 1) + x0 * y0, syy = c(1, 1) + y0 * y0;
  const l00 = Math.sqrt(sxx), l10 = sxy / l00, l11 = Math.sqrt(Math.max(0, syy - l10 * l10));
  const big = Math.sqrt((sxx + syy) / 2 + Math.hypot((sxx - syy) / 2, sxy));
  const n = Math.min(MAX_RIM, Math.max(16, Math.ceil(2 * Math.PI * big / step)));
  return Array.from({ length: n }, (_, k) => { const t = k / n * 2 * Math.PI, u = Math.cos(t), v = Math.sin(t); return [x0 + l00 * u, y0 + l10 * u + l11 * v]; });
}
const MAX_RIM = 4096;

/**
 * The outline in the picture from `cam` of the smallest convex body holding
 * every ellipsoid in `parts`: one ellipsoid's own outline, or for two spheres
 * the outline of both and the surface between them. Exact up to sampling:
 * points no further apart than `opt.step` design units (default 2) round each
 * ellipsoid, at most 4096 for one. Returns a ring of [x, y] points, the
 * closing point not repeated, wound as `union` winds its outer rings, so
 * rings from here unite without leaving holes; null when any part reaches the
 * eye's plane or behind it. Nothing here hides, or is hidden by, other parts.
 */
function hullOutline(parts, cam, opt = {}) {
  if (!Array.isArray(parts) || parts.length === 0) throw new TypeError('hullOutline: takes a list of one or more ellipsoids, such as [ellipsoid([0, 0, 0], [1, 1, 1])]');
  if (!cam || !Array.isArray(cam.matrix)) throw new TypeError('hullOutline: takes a camera made by camera()');
  const { step = 2 } = opt;
  if (!(step > 0 && Number.isFinite(step))) throw new RangeError(`hullOutline: step must be a spacing over 0, got ${step}`);
  const rims = [];
  for (const p of parts) {
    if (!p || typeof p !== 'object') throw new TypeError('hullOutline: each part must come from ellipsoid()');
    const r = rim(ellipsoid(p.at, p.axes), cam.matrix, step);
    if (!r) return null;
    rims.push(r);
  }
  if (rims.length === 1) return rims[0];
  const pts = rims.flat();
  return [...new Delaunator(pts.flat()).hull].reverse().map((i) => pts[i]);
}

// Nearer than this to the eye, in the model's units, nothing is drawn.
const NEAR = 1e-6;

// A face's normal by Newell's method, its length twice the face's area: zero for a face with no area.
function faceNormal(pts) {
  let n = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
  }
  return n;
}

// A face as triangles: a fan for a triangle or convex quad, an ear cut for a concave quad or larger face, laid flat on its own plane.
function faceTriangles(pts, normal) {
  if (pts.length <= 3) return pts.length === 3 ? [[pts[0], pts[1], pts[2]]] : [];
  if (pts.length === 4) {
    let convex = true;
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) & 3], c = pts[(i + 2) & 3];
      if (dot(cross(sub(b, a), sub(c, b)), normal) < -1e-12) { convex = false; break; }
    }
    if (convex) return [[pts[0], pts[1], pts[2]], [pts[0], pts[2], pts[3]]];
  }
  const u = unit(Math.abs(normal[2]) < 0.9 ? cross(normal, [0, 0, 1]) : cross(normal, [1, 0, 0])), v = cross(normal, u);
  const flat = pts.map((p) => [dot(p, u), dot(p, v)]), byKey = new Map();
  for (let i = 0; i < flat.length; i++) {
    const k = flat[i][0] + ',' + flat[i][1];
    if (!byKey.has(k)) byKey.set(k, pts[i]);
  }
  return triangulate(flat).map((t) => t.map((p) => byKey.get(p[0] + ',' + p[1]) || pts[flat.findIndex((q) => q[0] === p[0] && q[1] === p[1])]));
}

/**
 * The lines a drawing of `solids` shows from `cam`: where a surface turns
 * away from the eye ('silhouette'), where two faces meet at an angle
 * ('crease') and where a surface ends ('boundary'), each cut where a nearer
 * face hides it. Returns paths `{ kind, points, depth, hidden }`: `points`
 * are [x, y] in the picture, joined end to end where lines of one kind meet;
 * `depth` is the path's mean distance from the eye, so nearer lines can be
 * drawn heavier. `opt.crease` (default 20) is the angle in degrees two faces
 * must turn through to show a crease; `opt.step` (default 2) is the spacing
 * in design units at which a line is tested, and so the least a hidden part
 * can be; `opt.hidden: true` also returns the parts behind a face, marked
 * `hidden: true`, for a drawing that dashes them. Where two solids pass
 * through each other, the line they meet along is not found.
 */
function outlines(solids, cam, opt = {}) {
  if (!Array.isArray(solids)) throw new TypeError('outlines: takes a list of solids, such as [box([1, 1, 1])]');
  if (!cam || typeof cam.project !== 'function') throw new TypeError('outlines: takes a camera made by camera()');
  const { crease = 20, step = 2, hidden = false } = opt;
  if (!(crease >= 0 && crease <= 180)) throw new RangeError(`outlines: crease must be an angle from 0 to 180 degrees, got ${crease}`);
  if (!(step > 0 && Number.isFinite(step))) throw new RangeError(`outlines: step must be a spacing over 0, got ${step}`);
  const eye = cam.eye, bend = Math.cos(crease * Math.PI / 180);
  const cd = CAMERAS.get(cam), ortho = Boolean(cd && cd.ortho);
  const backRay = ortho ? [-cd.fwd[0], -cd.fwd[1], -cd.fwd[2]] : null;

  // Every face as triangles that can hide a point, and every edge with the faces on it.
  const tris = [], edges = [];
  solids.forEach((solid, s) => {
    if (!solid || !Array.isArray(solid.points) || !Array.isArray(solid.faces)) throw new TypeError('outlines: each solid must come from box, prism, cylinder, loft or place');
    const byEdge = new Map();
    solid.faces.forEach((face, f) => {
      const pts = face.ring.map((i) => solid.points[i]);
      let normal = faceNormal(pts);
      if (Math.hypot(...normal) === 0) return;
      normal = unit(normal);
      const info = { normal, front: ortho ? dot(normal, cd.fwd) < 0 : dot(normal, sub(eye, pts[0])) > 0, soft: face.soft, id: `${s}:${f}` };
      for (const t of faceTriangles(pts, normal)) {
        const q = t.map(cam.project);
        if (q.some((p) => p[2] <= NEAR)) continue;
        tris.push({
          a: t[0], ab: sub(t[1], t[0]), ac: sub(t[2], t[0]), face: info.id,
          x0: Math.min(q[0][0], q[1][0], q[2][0]), x1: Math.max(q[0][0], q[1][0], q[2][0]),
          y0: Math.min(q[0][1], q[1][1], q[2][1]), y1: Math.max(q[0][1], q[1][1], q[2][1]),
          z0: Math.min(q[0][2], q[1][2], q[2][2]),
        });
      }
      face.ring.forEach((a, i) => {
        const b = face.ring[(i + 1) % face.ring.length], key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!byEdge.has(key)) byEdge.set(key, { a: solid.points[a], b: solid.points[b], faces: [] });
        byEdge.get(key).faces.push(info);
      });
    });
    for (const e of byEdge.values()) {
      const [p, q] = e.faces;
      let kind = null;
      if (!q) kind = 'boundary';
      else if (p.front !== q.front) kind = 'silhouette';
      else if ((p.front || hidden) && !(p.soft && p.soft === q.soft) && dot(p.normal, q.normal) < bend) kind = 'crease';
      if (kind) edges.push({ a: e.a, b: e.b, kind, own: e.faces.map((f) => f.id) });
    }
  });

  // Spatial 2D screen-space bins + minimum depth bound so seen() only tests triangles at (x, y) nearer than depth.
  const GRID = 32;
  let gx0 = Infinity, gx1 = -Infinity, gy0 = Infinity, gy1 = -Infinity;
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    if (t.x0 < gx0) gx0 = t.x0;
    if (t.x1 > gx1) gx1 = t.x1;
    if (t.y0 < gy0) gy0 = t.y0;
    if (t.y1 > gy1) gy1 = t.y1;
  }
  let bins = null, invW = 0, invH = 0;
  if (tris.length > 16 && Number.isFinite(gx0)) {
    invW = gx1 > gx0 ? GRID / (gx1 - gx0) : 0;
    invH = gy1 > gy0 ? GRID / (gy1 - gy0) : 0;
    bins = Array.from({ length: GRID * GRID }, () => []);
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      const c0 = Math.max(0, Math.min(GRID - 1, Math.floor((t.x0 - gx0) * invW)));
      const c1 = Math.max(0, Math.min(GRID - 1, Math.floor((t.x1 - gx0) * invW)));
      const r0 = Math.max(0, Math.min(GRID - 1, Math.floor((t.y0 - gy0) * invH)));
      const r1 = Math.max(0, Math.min(GRID - 1, Math.floor((t.y1 - gy0) * invH)));
      for (let r = r0; r <= r1; r++) {
        const rowOff = r * GRID;
        for (let c = c0; c <= c1; c++) bins[rowOff + c].push(t);
      }
    }
  }

  // A point is hidden when a triangle of another face crosses the line from the eye to it.
  const seen = (p, x, y, own, depth) => {
    if (tris.length === 0 || x < gx0 || x > gx1 || y < gy0 || y > gy1) return true;
    const list = bins
      ? bins[Math.max(0, Math.min(GRID - 1, Math.floor((y - gy0) * invH))) * GRID + Math.max(0, Math.min(GRID - 1, Math.floor((x - gx0) * invW)))]
      : tris;
    if (list.length === 0) return true;
    const ray = ortho ? backRay : sub(p, eye);
    const origin = ortho ? p : eye;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.z0 >= depth || x < t.x0 || x > t.x1 || y < t.y0 || y > t.y1 || own.includes(t.face)) continue;
      const h = cross(ray, t.ac), det = dot(t.ab, h);
      if (Math.abs(det) < 1e-12) continue;
      const s = sub(origin, t.a), u = dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const q = cross(s, t.ab), v = dot(ray, q) / det;
      if (v < 0 || u + v > 1) continue;
      const along = dot(t.ac, q) / det;
      if (ortho ? (along > 1e-6 && along < depth - NEAR) : (along > 1e-9 && along < 1 - 1e-6)) return false;
    }
    return true;
  };

  const runs = { silhouette: [[], []], crease: [[], []], boundary: [[], []] }, depths = new Map();
  for (const e of edges) {
    const pa = cam.project(e.a), pb = cam.project(e.b);
    if (pa[2] <= NEAR || pb[2] <= NEAR) continue;
    const n = Math.max(1, Math.ceil(Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) / step));
    const at = (k) => { const t = k / n, p = [e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t, e.a[2] + (e.b[2] - e.a[2]) * t]; return { q: k === 0 ? pa : k === n ? pb : cam.project(p), p }; };
    // The middle of each piece decides whether the piece shows.
    let from = at(0), open = null, state = null;
    const close = (end) => { if (open) { const seg = [[open.q[0], open.q[1]], [end.q[0], end.q[1]]]; depths.set(seg, (open.q[2] + end.q[2]) / 2); runs[e.kind][state ? 0 : 1].push(seg); } };
    for (let k = 1; k <= n; k++) {
      const to = at(k), mid = at(k - 0.5), show = seen(mid.p, mid.q[0], mid.q[1], e.own, mid.q[2]);
      if (show !== state) { close(from); open = from; state = show; }
      from = to;
    }
    close(from);
  }

  const out = [];
  for (const kind of ['silhouette', 'boundary', 'crease']) {
    [false, true].forEach((behind, which) => {
      if (behind && !hidden) return;
      const segs = runs[kind][which], depthAt = new Map();
      for (const seg of segs) for (const p of seg) { const key = `${p[0]},${p[1]}`; depthAt.set(key, depths.get(seg)); }
      for (const path of chain(segs)) {
        const near = path.map((p) => depthAt.get(`${p[0]},${p[1]}`)).filter((d) => d !== undefined);
        out.push({ kind, points: path, depth: near.reduce((a, b) => a + b, 0) / (near.length || 1), hidden: behind });
      }
    });
  }
  return out;
}

function boxHit(lo, hi, o, inv, near, far) {
  for (let i = 0; i < 3; i++) {
    let t0 = (lo[i] - o[i]) * inv[i], t1 = (hi[i] - o[i]) * inv[i];
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    // 0 * Infinity on a slab the ray runs along is NaN: inside the slab it limits nothing.
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }
  return true;
}

function triHit(o, d, p, near, far) {
  const h = cross(d, p.ac), det = dot(p.ab, h);
  if (Math.abs(det) < 1e-12) return -1;
  const inv = 1 / det, s = sub(o, p.a), u = dot(s, h) * inv;
  if (u < 0 || u > 1) return -1;
  const q = cross(s, p.ab), v = dot(d, q) * inv;
  if (v < 0 || u + v > 1) return -1;
  const t = dot(p.ac, q) * inv;
  return t >= near && t <= far ? t : -1;
}

// Two unit vectors at right angles to `n` and to each other.
function across(n) {
  const t = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
  return [t, cross(n, t)];
}

/**
 * A tree of boxes over the faces of `solids` that answers ray questions fast:
 * the first face a ray meets, whether anything lies along it, how open the
 * sky is above a point and how much of a light reaches it. Returns
 * `{ bounds, intersect, occluded, ao, softShadow }`.
 */
function bvh(solids) {
  if (!Array.isArray(solids)) throw new TypeError('bvh: takes a list of solids, such as [box([1, 1, 1])]');
  const prims = [];
  solids.forEach((solid, s) => {
    if (!solid || !Array.isArray(solid.points) || !Array.isArray(solid.faces)) throw new TypeError('bvh: each solid must come from box, prism, cylinder, loft or place');
    solid.faces.forEach((face, f) => {
      const pts = face.ring.map((i) => solid.points[i]), n = faceNormal(pts);
      if (Math.hypot(...n) === 0) return;
      const normal = unit(n);
      for (const [a, b, c] of faceTriangles(pts, normal)) {
        if (Math.hypot(...cross(sub(b, a), sub(c, a))) < 1e-12) continue;
        prims.push({
          a, ab: sub(b, a), ac: sub(c, a), normal, solid: s, face: f,
          mid: [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3),
          lo: [0, 1, 2].map((k) => Math.min(a[k], b[k], c[k])), hi: [0, 1, 2].map((k) => Math.max(a[k], b[k], c[k])),
        });
      }
    });
  });

  // Split each node at the middle of its centres' widest spread, four triangles or fewer to a leaf.
  const nodes = [];
  const build = (start, end) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], cLo = [...lo], cHi = [...hi];
    for (let i = start; i < end; i++) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], prims[i].lo[k]); hi[k] = Math.max(hi[k], prims[i].hi[k]);
        cLo[k] = Math.min(cLo[k], prims[i].mid[k]); cHi[k] = Math.max(cHi[k], prims[i].mid[k]);
      }
    }
    const at = nodes.length;
    nodes.push({ lo, hi, start, end });
    if (end - start <= 4) return at;
    const ext = [0, 1, 2].map((k) => cHi[k] - cLo[k]);
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2, split = (cLo[axis] + cHi[axis]) / 2;
    let mid = start;
    for (let i = start; i < end; i++) if (prims[i].mid[axis] < split) { const p = prims[i]; prims[i] = prims[mid]; prims[mid] = p; mid++; }
    if (mid === start || mid === end) mid = (start + end) >> 1;
    nodes[at].left = build(start, mid);
    nodes[at].right = build(mid, end);
    return at;
  };
  if (prims.length) build(0, prims.length);

  const ray = (who, origin, dir, from = 'origin', along = 'dir') => {
    point3(who, from, origin);
    point3(who, along, dir);
    if (Math.hypot(...dir) === 0) throw new RangeError(`${who}: ${along} must not be [0, 0, 0]`);
    return unit(dir);
  };
  // Every triangle the ray meets between near and far, nearest first when `first`; stops at the first hit otherwise.
  const walk = (o, d, near, far, first) => {
    if (!nodes.length) return null;
    const inv = d.map((v) => 1 / v), stack = [0];
    let best = null;
    while (stack.length) {
      const node = nodes[stack.pop()];
      if (!boxHit(node.lo, node.hi, o, inv, near, far)) continue;
      if (node.left === undefined) {
        for (let i = node.start; i < node.end; i++) {
          const t = triHit(o, d, prims[i], near, far);
          if (t < 0) continue;
          if (!first) return prims[i];
          far = t;
          best = { t, p: prims[i] };
        }
      } else stack.push(node.right, node.left);
    }
    return best;
  };

  const intersect = (origin, dir, near = 1e-6, far = Infinity) => {
    const d = ray('intersect', origin, dir), hit = walk(origin, d, near, far, true);
    if (!hit) return null;
    const { t, p } = hit;
    return { t, point: [0, 1, 2].map((k) => origin[k] + d[k] * t), normal: [...p.normal], solid: p.solid, face: p.face };
  };
  const occluded = (origin, dir, near = 1e-6, far = Infinity) => walk(origin, ray('occluded', origin, dir), near, far, false) !== null;

  const sampling = (who, R, id, samples) => {
    if (typeof R !== 'function') throw new TypeError(`${who}: R must be the piece's random source, such as rng(seed)`);
    if (!(Number.isInteger(id) && id >= 0 && id < 2 ** 25)) throw new RangeError(`${who}: id must be a whole number from 0 to 2^25 - 1, got ${id}`);
    if (!(Number.isInteger(samples) && samples >= 1 && samples <= 64)) throw new RangeError(`${who}: samples must be a whole number from 1 to 64, got ${samples}`);
  };
  const ao = (point, normal, R, id = 0, opt = {}) => {
    const { samples = 16, radius = 1 } = opt;
    sampling('ao', R, id, samples);
    if (!(radius > 0)) throw new RangeError(`ao: radius must be a distance over 0, got ${radius}`);
    const n = ray('ao', point, normal, 'point', 'normal'), [t1, t2] = across(n), o = point.map((v, k) => v + n[k] * 1e-4);
    let open = 0;
    for (let i = 0; i < samples; i++) {
      // Cosine-weighted directions over the half sphere the normal faces.
      const u = R('bvh-ao', 'u', id * 64 + i), a = 2 * Math.PI * R('bvh-ao', 'a', id * 64 + i), r = Math.sqrt(u), z = Math.sqrt(1 - u);
      const d = [0, 1, 2].map((k) => t1[k] * r * Math.cos(a) + t2[k] * r * Math.sin(a) + n[k] * z);
      if (!occluded(o, d, 1e-6, radius)) open++;
    }
    return open / samples;
  };
  const softShadow = (point, normal, toLight, R, id = 0, opt = {}) => {
    const { samples = 8, spread = 0.05, far = Infinity } = opt;
    sampling('softShadow', R, id, samples);
    if (!(spread >= 0 && Number.isFinite(spread))) throw new RangeError(`softShadow: spread must be a finite number of 0 or more, got ${spread}`);
    const n = ray('softShadow', point, normal, 'point', 'normal'), l = ray('softShadow', point, toLight, 'point', 'toLight'), [t1, t2] = across(l), o = point.map((v, k) => v + n[k] * 1e-4);
    let lit = 0;
    for (let i = 0; i < samples; i++) {
      const r = spread * Math.sqrt(R('bvh-shadow', 'r', id * 64 + i)), a = 2 * Math.PI * R('bvh-shadow', 'a', id * 64 + i);
      const d = [0, 1, 2].map((k) => l[k] + t1[k] * r * Math.cos(a) + t2[k] * r * Math.sin(a));
      if (!occluded(o, d, 1e-6, far)) lit++;
    }
    return lit / samples;
  };

  return { bounds: nodes.length ? { min: [...nodes[0].lo], max: [...nodes[0].hi] } : null, intersect, occluded, ao, softShadow };
}

// --- Signed distance solids, Keeter interval pruning, and smooth-SDF 2D contours ---

const MAX_SDF_PIXELS = 2 ** 24;

function cameraData(who, cam) {
  const data = cam && CAMERAS.get(cam);
  if (!data) throw new TypeError(`${who}: takes a camera made by camera()`);
  return data;
}

function absRange(a, b) {
  const lo = a <= 0 && b >= 0 ? 0 : Math.min(Math.abs(a), Math.abs(b));
  return [lo, Math.max(Math.abs(a), Math.abs(b))];
}

function mulRange(a0, a1, b0, b1) {
  const p0 = a0 * b0, p1 = a0 * b1, p2 = a1 * b0, p3 = a1 * b1;
  return [Math.min(p0, p1, p2, p3), Math.max(p0, p1, p2, p3)];
}

function makeSdf(fn, interval, prune, size = 1) {
  fn.interval = interval;
  fn.prune = prune || (() => fn);
  fn.size = size;
  return fn;
}

function asSdf(who, field, lipschitz = 1) {
  if (typeof field !== 'function') throw new TypeError(`${who}: takes a signed distance function, such as sdfSphere(1)`);
  if (typeof field.interval === 'function' && typeof field.prune === 'function') return field;
  const fn = (x, y, z) => field(x, y, z);
  const interval = (x0, x1, y0, y1, z0, z1) => {
    const d = field((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
    const r = lipschitz * 0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    return [d - r, d + r];
  };
  return makeSdf(fn, interval, null, 1);
}

function negateSdf(s) {
  const fn = (x, y, z) => -s(x, y, z);
  return makeSdf(
    fn,
    (x0, x1, y0, y1, z0, z1) => { const [lo, hi] = s.interval(x0, x1, y0, y1, z0, z1); return [-hi, -lo]; },
    (x0, x1, y0, y1, z0, z1) => negateSdf(s.prune(x0, x1, y0, y1, z0, z1)),
    s.size || 1
  );
}

/** A sphere signed distance function of radius `r` centred at `at` (default the origin). */
function sdfSphere(r, at = [0, 0, 0]) {
  point3('sdfSphere', 'at', at);
  if (!(r > 0 && Number.isFinite(r))) throw new RangeError(`sdfSphere: r must be over 0, got ${r}`);
  const [cx, cy, cz] = at;
  const fn = (x, y, z) => Math.hypot(x - cx, y - cy, z - cz) - r;
  const interval = (x0, x1, y0, y1, z0, z1) => {
    const [dx0, dx1] = absRange(x0 - cx, x1 - cx);
    const [dy0, dy1] = absRange(y0 - cy, y1 - cy);
    const [dz0, dz1] = absRange(z0 - cz, z1 - cz);
    return [Math.hypot(dx0, dy0, dz0) - r, Math.hypot(dx1, dy1, dz1) - r];
  };
  return makeSdf(fn, interval);
}

function boxDist(qx, qy, qz) {
  const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
  const inside = Math.min(Math.max(qx, qy, qz), 0);
  return Math.hypot(ox, oy, oz) + inside;
}

/** A box signed distance function of `size` [w, d, h] with low corner `at` (default the origin) and optional edge radius `opt.round`. */
function sdfBox(size, at = [0, 0, 0], opt = {}) {
  point3('sdfBox', 'size', size);
  point3('sdfBox', 'at', at);
  if (!size.every((v) => v > 0)) throw new RangeError(`sdfBox: every side must be over 0, got ${size}`);
  const round = typeof opt === 'number' ? opt : (opt && opt.round !== undefined ? opt.round : 0);
  const lim = Math.min(size[0], size[1], size[2]) * 0.5;
  if (!(Number.isFinite(round) && round >= 0 && round <= lim)) throw new RangeError(`sdfBox: round must be from 0 to ${lim}, got ${round}`);
  const cx = at[0] + size[0] * 0.5, cy = at[1] + size[1] * 0.5, cz = at[2] + size[2] * 0.5;
  const ex = size[0] * 0.5 - round, ey = size[1] * 0.5 - round, ez = size[2] * 0.5 - round;
  const fn = (x, y, z) => boxDist(Math.abs(x - cx) - ex, Math.abs(y - cy) - ey, Math.abs(z - cz) - ez) - round;
  const interval = (x0, x1, y0, y1, z0, z1) => {
    const [dx0, dx1] = absRange(x0 - cx, x1 - cx);
    const [dy0, dy1] = absRange(y0 - cy, y1 - cy);
    const [dz0, dz1] = absRange(z0 - cz, z1 - cz);
    return [boxDist(dx0 - ex, dy0 - ey, dz0 - ez) - round, boxDist(dx1 - ex, dy1 - ey, dz1 - ez) - round];
  };
  return makeSdf(fn, interval);
}

/** A capsule or tapered round-cone signed distance function from `a` to `b` with end radii `r0` and `r1` (default `r0`). */
function sdfCapsule(a, b, r0, r1 = r0) {
  point3('sdfCapsule', 'a', a);
  point3('sdfCapsule', 'b', b);
  if (!(Number.isFinite(r0) && r0 >= 0 && Number.isFinite(r1) && r1 >= 0 && r0 + r1 > 0)) {
    throw new RangeError(`sdfCapsule: radii must be finite, not below 0, and not both 0, got ${r0} and ${r1}`);
  }
  const [ax, ay, az] = a, [bx, by, bz] = b;
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const l2 = bax * bax + bay * bay + baz * baz;
  if (l2 === 0) return sdfSphere(Math.max(r0, r1), a);
  const L = Math.sqrt(l2), dr = r0 - r1;
  if (Math.abs(dr) >= L) return r0 >= r1 ? sdfSphere(r0, a) : sdfSphere(r1, b);
  const bx0 = Math.min(ax - r0, bx - r1), bx1 = Math.max(ax + r0, bx + r1);
  const by0 = Math.min(ay - r0, by - r1), by1 = Math.max(ay + r0, by + r1);
  const bz0 = Math.min(az - r0, bz - r1), bz1 = Math.max(az + r0, bz + r1);
  let fn;
  if (r0 === r1) {
    const invL2 = 1 / l2;
    fn = (x, y, z) => {
      const px = x - ax, py = y - ay, pz = z - az;
      let h = (px * bax + py * bay + pz * baz) * invL2;
      if (h < 0) h = 0; else if (h > 1) h = 1;
      return Math.hypot(px - bax * h, py - bay * h, pz - baz * h) - r0;
    };
  } else {
    const ux = bax / L, uy = bay / L, uz = baz / L;
    const bcos = dr / L, bsin = Math.sqrt(Math.max(0, 1 - bcos * bcos)), lim = L * bsin;
    fn = (x, y, z) => {
      const px = x - ax, py = y - ay, pz = z - az;
      const qy = px * ux + py * uy + pz * uz;
      const rx = px - qy * ux, ry = py - qy * uy, rz = pz - qy * uz;
      const qx = Math.hypot(rx, ry, rz);
      const k = -qx * bcos + qy * bsin;
      if (k < 0) return Math.hypot(qx, qy) - r0;
      if (k > lim) return Math.hypot(qx, qy - L) - r1;
      return qx * bsin + qy * bcos - r0;
    };
  }
  const interval = (x0, x1, y0, y1, z0, z1) => {
    const dc = fn((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
    const rad = 0.5 * Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    const gx = bx0 > x1 ? bx0 - x1 : x0 > bx1 ? x0 - bx1 : 0;
    const gy = by0 > y1 ? by0 - y1 : y0 > by1 ? y0 - by1 : 0;
    const gz = bz0 > z1 ? bz0 - z1 : z0 > bz1 ? z0 - bz1 : 0;
    // The gap to the capsule's bounding box bounds d from below only when the box lies wholly outside it.
    const aabbLo = Math.hypot(gx, gy, gz);
    return [aabbLo > 0 ? Math.max(dc - rad, aabbLo) : dc - rad, dc + rad];
  };
  return makeSdf(fn, interval);
}

/** A torus signed distance function in the xy plane centred at `at`, with ring radius `major` and tube radius `minor`. */
function sdfTorus(major, minor, at = [0, 0, 0]) {
  point3('sdfTorus', 'at', at);
  if (!(major > 0 && minor > 0 && Number.isFinite(major + minor))) {
    throw new RangeError(`sdfTorus: major and minor must be over 0, got ${major} and ${minor}`);
  }
  const [cx, cy, cz] = at;
  const fn = (x, y, z) => Math.hypot(Math.hypot(x - cx, y - cy) - major, z - cz) - minor;
  const interval = (x0, x1, y0, y1, z0, z1) => {
    const [dx0, dx1] = absRange(x0 - cx, x1 - cx);
    const [dy0, dy1] = absRange(y0 - cy, y1 - cy);
    const [dz0, dz1] = absRange(z0 - cz, z1 - cz);
    const r0 = Math.hypot(dx0, dy0), r1 = Math.hypot(dx1, dy1);
    const [u0, u1] = absRange(r0 - major, r1 - major);
    return [Math.hypot(u0, dz0) - minor, Math.hypot(u1, dz1) - minor];
  };
  return makeSdf(fn, interval);
}

/** Moves, turns about z through `about`, and uniformly scales an SDF while preserving signed distance and interval bounds. */
function sdfPlace(field, opt = {}) {
  const inner = asSdf('sdfPlace', field);
  const { move = [0, 0, 0], turn = 0, about = [0, 0, 0], scale = 1 } = opt;
  point3('sdfPlace', 'move', move);
  point3('sdfPlace', 'about', about);
  if (!Number.isFinite(turn)) throw new RangeError(`sdfPlace: turn must be a finite angle in radians, got ${turn}`);
  if (!(scale > 0 && Number.isFinite(scale))) throw new RangeError(`sdfPlace: scale must be over 0, got ${scale}`);
  const c = Math.cos(turn), s = Math.sin(turn), invS = 1 / scale;
  const [mx, my, mz] = move, [ax, ay, az] = about;
  const wrap = (child) => {
    const localBox = (x0, x1, y0, y1, z0, z1) => {
      const ux0 = x0 - mx - ax, ux1 = x1 - mx - ax, vy0 = y0 - my - ay, vy1 = y1 - my - ay;
      const lx00 = ux0 * c + vy0 * s, lx10 = ux1 * c + vy0 * s, lx01 = ux0 * c + vy1 * s, lx11 = ux1 * c + vy1 * s;
      const ly00 = -ux0 * s + vy0 * c, ly10 = -ux1 * s + vy0 * c, ly01 = -ux0 * s + vy1 * c, ly11 = -ux1 * s + vy1 * c;
      return [
        ax + Math.min(lx00, lx10, lx01, lx11) * invS,
        ax + Math.max(lx00, lx10, lx01, lx11) * invS,
        ay + Math.min(ly00, ly10, ly01, ly11) * invS,
        ay + Math.max(ly00, ly10, ly01, ly11) * invS,
        az + (z0 - mz - az) * invS,
        az + (z1 - mz - az) * invS,
      ];
    };
    const fn = (x, y, z) => {
      const u = x - mx - ax, v = y - my - ay;
      return scale * child(ax + (u * c + v * s) * invS, ay + (-u * s + v * c) * invS, az + (z - mz - az) * invS);
    };
    const interval = (x0, x1, y0, y1, z0, z1) => {
      const b = localBox(x0, x1, y0, y1, z0, z1);
      const [lo, hi] = child.interval(b[0], b[1], b[2], b[3], b[4], b[5]);
      return [lo * scale, hi * scale];
    };
    const prune = (x0, x1, y0, y1, z0, z1) => {
      const b = localBox(x0, x1, y0, y1, z0, z1);
      const next = child.prune(b[0], b[1], b[2], b[3], b[4], b[5]);
      return next === child ? fn : wrap(next);
    };
    return makeSdf(fn, interval, prune, child.size || 1);
  };
  return wrap(inner);
}

function smin(a, b, k) {
  if (k <= 0) return a < b ? a : b;
  const h = k - Math.abs(a - b);
  return (a < b ? a : b) - (h > 0 ? h * h / (4 * k) : 0);
}

function buildSdfUnion(list, k) {
  if (list.length === 1) return list[0];
  const m = list.length;
  const totalSize = list.reduce((acc, s) => acc + (s.size || 1), 0);
  const fn = k > 0
    ? (x, y, z) => {
      let acc = list[0](x, y, z);
      for (let i = 1; i < m; i++) acc = smin(acc, list[i](x, y, z), k);
      return acc;
    }
    : (x, y, z) => {
      let acc = list[0](x, y, z);
      for (let i = 1; i < m; i++) { const d = list[i](x, y, z); if (d < acc) acc = d; }
      return acc;
    };
  const interval = (x0, x1, y0, y1, z0, z1) => {
    let [lo, hi] = list[0].interval(x0, x1, y0, y1, z0, z1);
    for (let i = 1; i < m; i++) {
      const [a, b] = list[i].interval(x0, x1, y0, y1, z0, z1);
      lo = smin(lo, a, k);
      hi = smin(hi, b, k);
    }
    return [lo, hi];
  };
  const prune = (x0, x1, y0, y1, z0, z1) => {
    const los = new Float64Array(m), his = new Float64Array(m), preHi = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      const r = list[i].interval(x0, x1, y0, y1, z0, z1);
      los[i] = r[0]; his[i] = r[1];
      preHi[i] = i === 0 ? r[1] : smin(preHi[i - 1], r[1], k);
    }
    // Prefix rule (any k): a child at or above everything folded before it plus k leaves the fold unchanged.
    // Suffix rule (k = 0 only): a child at or above a later child's upper bound never wins a hard min.
    // With k > 0 a later child does not hide an earlier blend, so no suffix rule is sound there.
    const need = new Float64Array(m + 1);
    need[m] = Infinity;
    if (k === 0) {
      for (let i = m - 1; i >= 0; i--) need[i] = Math.min(his[i], los[i] >= need[i + 1] ? need[i + 1] : Infinity);
    } else {
      need.fill(Infinity);
    }
    const kept = [];
    for (let i = 0; i < m; i++) {
      if ((i === 0 || los[i] < preHi[i - 1] + k) && los[i] < need[i + 1]) {
        kept.push(list[i].prune(x0, x1, y0, y1, z0, z1));
      }
    }
    if (kept.length === 0) return list[0].prune(x0, x1, y0, y1, z0, z1);
    if (kept.length === 1) return kept[0];
    return buildSdfUnion(kept, k);
  };
  return makeSdf(fn, interval, prune, totalSize);
}

/**
 * Combines SDFs in `parts` with hard (`k = 0`) or polynomial C1 smooth (`k > 0`)
 * boolean operations (`op`: `'union'` default, `'intersect'`, or `'subtract'`).
 * Carries exact monotone interval bounds and Keeter active-clause subtree pruning.
 */
function sdfSmooth(parts, opt = 0) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new TypeError('sdfSmooth: takes a non-empty list of signed distance functions');
  }
  const { k = 0, op = 'union', lipschitz = 1 } = typeof opt === 'number' ? { k: opt } : (opt || {});
  if (!(Number.isFinite(k) && k >= 0)) throw new RangeError(`sdfSmooth: k must be a finite number of 0 or more, got ${k}`);
  if (op !== 'union' && op !== 'intersect' && op !== 'subtract') {
    throw new RangeError(`sdfSmooth: op must be 'union', 'intersect' or 'subtract', got ${JSON.stringify(op)}`);
  }
  if (!(Number.isFinite(lipschitz) && lipschitz > 0)) throw new RangeError(`sdfSmooth: lipschitz must be over 0, got ${lipschitz}`);
  const list = parts.map((p) => asSdf('sdfSmooth', p, lipschitz));
  if (op === 'union') return buildSdfUnion(list, k);
  if (op === 'intersect') return negateSdf(buildSdfUnion(list.map(negateSdf), k));
  if (list.length === 1) return list[0];
  return negateSdf(buildSdfUnion([negateSdf(list[0]), ...list.slice(1)], k));
}

function frustumBox(cd, u0, u1, v0, v1, t0, t1) {
  let xc0, xc1, yc0, yc1, z0, z1;
  if (cd.ortho) {
    xc0 = u0; xc1 = u1; yc0 = v0; yc1 = v1; z0 = t0; z1 = t1;
  } else {
    const [au0, au1] = absRange(u0, u1), [av0, av1] = absRange(v0, v1);
    const nMin = Math.sqrt(1 + au0 * au0 + av0 * av0);
    const nMax = Math.sqrt(1 + au1 * au1 + av1 * av1);
    z0 = t0 / nMax; z1 = t1 / nMin;
    [xc0, xc1] = mulRange(u0, u1, z0, z1);
    [yc0, yc1] = mulRange(v0, v1, z0, z1);
  }
  const { eye, right, up, fwd } = cd;
  const axis = (k) => {
    const rx = right[k] >= 0 ? [right[k] * xc0, right[k] * xc1] : [right[k] * xc1, right[k] * xc0];
    const uy = up[k] >= 0 ? [up[k] * yc0, up[k] * yc1] : [up[k] * yc1, up[k] * yc0];
    const fz = fwd[k] >= 0 ? [fwd[k] * z0, fwd[k] * z1] : [fwd[k] * z1, fwd[k] * z0];
    return [eye[k] + rx[0] + uy[0] + fz[0], eye[k] + rx[1] + uy[1] + fz[1]];
  };
  const bx = axis(0), by = axis(1), bz = axis(2);
  return [bx[0], bx[1], by[0], by[1], bz[0], bz[1]];
}

function sdfNormal(fn, x, y, z, h) {
  const f0 = fn(x + h, y - h, z - h);
  const f1 = fn(x - h, y - h, z + h);
  const f2 = fn(x - h, y + h, z - h);
  const f3 = fn(x + h, y + h, z + h);
  const gx = f0 - f1 - f2 + f3;
  const gy = -f0 - f1 + f2 + f3;
  const gz = -f0 + f1 - f2 + f3;
  const len = Math.hypot(gx, gy, gz);
  return len > 1e-12 ? [gx / len, gy / len, gz / len] : [0, 0, 1];
}

function marchGrid(root, cd, xs, ys, opt) {
  const w = xs.length, h = ys.length, total = w * h;
  const { near, far, eps, maxSteps, lipschitz, prune, tile } = opt;
  const hit = new Uint8Array(total);
  const depth = new Float32Array(total);
  depth.fill(Infinity);
  const normal = new Float32Array(total * 3);
  const { eye, fwd, right, up, focal, scale, ortho, cx, cy } = cd;
  const [ex, ey, ez] = eye, [fx, fy, fz] = fwd, [rx, ry, rz] = right, [ux, uy, uz] = up;
  const denom = ortho ? scale : focal;
  const uArr = new Float64Array(w), vArr = new Float64Array(h);
  for (let i = 0; i < w; i++) uArr[i] = (xs[i] - cx) / denom;
  for (let j = 0; j < h; j++) vArr[j] = -(ys[j] - cy) / denom;

  const invL = 1 / lipschitz, boundEps = eps * lipschitz;
  let evals = 0, culledTiles = 0, activePixels = 0;

  if (!prune) {
    activePixels = total;
    const rootSize = root.size || 1;
    for (let j = 0; j < h; j++) {
      const v = vArr[j], rowOff = j * w;
      for (let i = 0; i < w; i++) {
        const u = uArr[i];
        let ox, oy, oz, dx, dy, dz;
        if (ortho) {
          ox = ex + u * rx + v * ux; oy = ey + u * ry + v * uy; oz = ez + u * rz + v * uz;
          dx = fx; dy = fy; dz = fz;
        } else {
          const invN = 1 / Math.sqrt(1 + u * u + v * v);
          ox = ex; oy = ey; oz = ez;
          dx = (fx + u * rx + v * ux) * invN;
          dy = (fy + u * ry + v * uy) * invN;
          dz = (fz + u * rz + v * uz) * invN;
        }
        let t = near;
        for (let s = 0; s < maxSteps && t <= far; s++) {
          const d = root(ox + dx * t, oy + dy * t, oz + dz * t) * invL;
          evals += rootSize;
          if (d <= eps) { hit[rowOff + i] = 1; depth[rowOff + i] = t; break; }
          t += d;
        }
      }
    }
  } else {
    const subTile = Math.min(8, tile);
    const tCur = new Float64Array(subTile * subTile);
    const sCur = new Uint16Array(subTile * subTile);
    const rdx = new Float64Array(subTile * subTile);
    const rdy = new Float64Array(subTile * subTile);
    const rdz = new Float64Array(subTile * subTile);
    const stackT0 = new Float64Array(32), stackT1 = new Float64Array(32), stackD = new Uint8Array(32);
    const cT0 = new Float64Array(16), cT1 = new Float64Array(16), cDep = new Uint8Array(16);
    const minSlab = Math.max((far - near) / 16, eps * 16);

    const activeRange = (fn, u0, u1, v0, v1, tMin, tMax, maxDepth) => {
      let sp = 1, loT = Infinity, hiT = -Infinity;
      const fSize = fn.size || 1;
      cT0[0] = tMin; cT1[0] = tMax; cDep[0] = 0;
      while (sp > 0) {
        sp--;
        const a = cT0[sp], b = cT1[sp], dep = cDep[sp];
        const bx = frustumBox(cd, u0, u1, v0, v1, a, b);
        const [dLo] = fn.interval(bx[0], bx[1], bx[2], bx[3], bx[4], bx[5]);
        evals += fSize;
        if (dLo > boundEps) continue;
        if (dep < maxDepth && b - a > minSlab) {
          const m = (a + b) * 0.5;
          cT0[sp] = m; cT1[sp] = b; cDep[sp] = dep + 1; sp++;
          cT0[sp] = a; cT1[sp] = m; cDep[sp] = dep + 1; sp++;
        } else {
          if (a < loT) loT = a;
          if (b > hiT) hiT = b;
        }
      }
      return loT <= hiT ? [loT, hiT] : null;
    };

    for (let ty0 = 0; ty0 < h; ty0 += tile) {
      const ty1 = Math.min(h - 1, ty0 + tile - 1);
      const tv0 = Math.min(vArr[ty0], vArr[ty1]), tv1 = Math.max(vArr[ty0], vArr[ty1]);
      for (let tx0 = 0; tx0 < w; tx0 += tile) {
        const tx1 = Math.min(w - 1, tx0 + tile - 1);
        const tu0 = Math.min(uArr[tx0], uArr[tx1]), tu1 = Math.max(uArr[tx0], uArr[tx1]);
        const cRange = activeRange(root, tu0, tu1, tv0, tv1, near, far, 3);
        if (!cRange) { culledTiles++; continue; }
        const cBox = frustumBox(cd, tu0, tu1, tv0, tv1, cRange[0], cRange[1]);
        const fCoarse = root.prune(cBox[0], cBox[1], cBox[2], cBox[3], cBox[4], cBox[5]);

        for (let sy0 = ty0; sy0 <= ty1; sy0 += subTile) {
          const sy1 = Math.min(ty1, sy0 + subTile - 1), bh = sy1 - sy0 + 1;
          const sv0 = Math.min(vArr[sy0], vArr[sy1]), sv1 = Math.max(vArr[sy0], vArr[sy1]);
          for (let sx0 = tx0; sx0 <= tx1; sx0 += subTile) {
            const sx1 = Math.min(tx1, sx0 + subTile - 1), bw = sx1 - sx0 + 1;
            const su0 = Math.min(uArr[sx0], uArr[sx1]), su1 = Math.max(uArr[sx0], uArr[sx1]);
            const sRange = activeRange(fCoarse, su0, su1, sv0, sv1, cRange[0], cRange[1], 2);
            if (!sRange) { culledTiles++; continue; }
            const sBox = frustumBox(cd, su0, su1, sv0, sv1, sRange[0], sRange[1]);
            const fSub = fCoarse.prune(sBox[0], sBox[1], sBox[2], sBox[3], sBox[4], sBox[5]);

            let alive = bw * bh;
            activePixels += alive;
            for (let bj = 0, k = 0; bj < bh; bj++) {
              const v = vArr[sy0 + bj];
              for (let bi = 0; bi < bw; bi++, k++) {
                const u = uArr[sx0 + bi];
                if (ortho) {
                  // For ortho, rdx/rdy/rdz hold per-pixel ray origins; direction is constant fwd.
                  rdx[k] = ex + u * rx + v * ux;
                  rdy[k] = ey + u * ry + v * uy;
                  rdz[k] = ez + u * rz + v * uz;
                } else {
                  const invN = 1 / Math.sqrt(1 + u * u + v * v);
                  rdx[k] = (fx + u * rx + v * ux) * invN;
                  rdy[k] = (fy + u * ry + v * uy) * invN;
                  rdz[k] = (fz + u * rz + v * uz) * invN;
                }
                tCur[k] = sRange[0];
                sCur[k] = 0;
              }
            }

            let sp = 0;
            stackT0[0] = sRange[0]; stackT1[0] = sRange[1]; stackD[0] = 0; sp = 1;
            const subMinSlab = Math.max((sRange[1] - sRange[0]) / 8, eps * 16);
            while (sp > 0 && alive > 0) {
              sp--;
              const ta = stackT0[sp], tb = stackT1[sp], dep = stackD[sp];
              const slBox = frustumBox(cd, su0, su1, sv0, sv1, ta, tb);
              const [slLo] = fSub.interval(slBox[0], slBox[1], slBox[2], slBox[3], slBox[4], slBox[5]);
              evals += fSub.size || 1;
              if (slLo > boundEps) continue;
              if (dep < 3 && tb - ta > subMinSlab) {
                const tm = (ta + tb) * 0.5;
                stackT0[sp] = tm; stackT1[sp] = tb; stackD[sp] = dep + 1; sp++;
                stackT0[sp] = ta; stackT1[sp] = tm; stackD[sp] = dep + 1; sp++;
                continue;
              }
              const fSlab = fSub.prune(slBox[0], slBox[1], slBox[2], slBox[3], slBox[4], slBox[5]);
              const slabSize = fSlab.size || 1;
              for (let bj = 0, k = 0; bj < bh; bj++) {
                const rowOff = (sy0 + bj) * w + sx0;
                for (let bi = 0; bi < bw; bi++, k++) {
                  const idx = rowOff + bi;
                  if (hit[idx]) continue;
                  let t = tCur[k];
                  if (t > tb) continue;
                  if (t < ta) t = ta;
                  let steps = sCur[k];
                  const ox = ortho ? rdx[k] : ex, oy = ortho ? rdy[k] : ey, oz = ortho ? rdz[k] : ez;
                  const dx = ortho ? fx : rdx[k], dy = ortho ? fy : rdy[k], dz = ortho ? fz : rdz[k];
                  while (steps < maxSteps && t <= tb) {
                    const d = fSlab(ox + dx * t, oy + dy * t, oz + dz * t) * invL;
                    evals += slabSize;
                    steps++;
                    if (d <= eps) { hit[idx] = 1; depth[idx] = t; alive--; break; }
                    t += d;
                  }
                  tCur[k] = t;
                  sCur[k] = steps;
                }
              }
            }
          }
        }
      }
    }
  }

  const nh = Math.max(1e-4, eps * 0.5);
  for (let j = 0; j < h; j++) {
    const v = vArr[j], rowOff = j * w;
    for (let i = 0; i < w; i++) {
      const idx = rowOff + i;
      if (!hit[idx]) continue;
      const u = uArr[i], t = depth[idx];
      let px, py, pz;
      if (ortho) {
        px = ex + u * rx + v * ux + fx * t;
        py = ey + u * ry + v * uy + fy * t;
        pz = ez + u * rz + v * uz + fz * t;
      } else {
        const invN = 1 / Math.sqrt(1 + u * u + v * v);
        px = ex + (fx + u * rx + v * ux) * invN * t;
        py = ey + (fy + u * ry + v * uy) * invN * t;
        pz = ez + (fz + u * rz + v * uz) * invN * t;
      }
      const n = sdfNormal(root, px, py, pz, nh);
      normal[idx * 3] = n[0]; normal[idx * 3 + 1] = n[1]; normal[idx * 3 + 2] = n[2];
    }
  }
  return { w, h, hit, depth, normal, stats: { pixels: total, activePixels, culledTiles, evals } };
}

/**
 * Sphere-traces an SDF from `cam` using hierarchical Keeter frustum-tile and
 * depth-interval bounds pruning (`opt.prune`, default true). Returns
 * `{ w, h, hit, depth, normal, stats }`.
 */
function marchSdf(field, cam, opt = {}) {
  const cd = cameraData('marchSdf', cam);
  const {
    w = Math.max(1, Math.round(cd.frame[2])),
    h = Math.max(1, Math.round(cd.frame[3])),
    near = 1e-3,
    far = Math.max(100, cd.fitFar || 0),
    eps = 1e-3,
    maxSteps = 96,
    lipschitz = 1,
    prune = true,
    tile = 32,
  } = opt;
  if (!(Number.isInteger(w) && w >= 1 && Number.isInteger(h) && h >= 1 && w * h <= MAX_SDF_PIXELS)) {
    throw new RangeError(`marchSdf: w and h must be whole numbers of 1 or more with at most ${MAX_SDF_PIXELS} pixels, got ${w} x ${h}`);
  }
  if (!(Number.isFinite(near) && near > 0 && Number.isFinite(far) && far > near)) {
    throw new RangeError(`marchSdf: near and far must be finite with 0 < near < far, got ${near} and ${far}`);
  }
  if (!(Number.isFinite(eps) && eps > 0)) throw new RangeError(`marchSdf: eps must be over 0, got ${eps}`);
  if (!(Number.isInteger(maxSteps) && maxSteps >= 1 && maxSteps <= 1024)) throw new RangeError(`marchSdf: maxSteps must be a whole number from 1 to 1024, got ${maxSteps}`);
  if (!(Number.isFinite(lipschitz) && lipschitz > 0)) throw new RangeError(`marchSdf: lipschitz must be over 0, got ${lipschitz}`);
  if (typeof prune !== 'boolean') throw new TypeError('marchSdf: prune must be true or false');
  if (!(Number.isInteger(tile) && tile >= 4 && tile <= 256)) throw new RangeError(`marchSdf: tile must be a whole number from 4 to 256, got ${tile}`);
  const root = asSdf('marchSdf', field, lipschitz);
  const [x0, y0, fw, fh] = cd.frame;
  const xs = new Float64Array(w), ys = new Float64Array(h);
  for (let i = 0; i < w; i++) xs[i] = x0 + (i + 0.5) / w * fw;
  for (let j = 0; j < h; j++) ys[j] = y0 + (j + 0.5) / h * fh;
  return marchGrid(root, cd, xs, ys, { near, far, eps, maxSteps, lipschitz, prune, tile });
}

/**
 * Extracts smooth-SDF 2D occluded silhouettes (`'silhouette'`), DeCarlo
 * suggestive contours (`'suggestive'`), and optional principal-curvature
 * hatching (`'hatch'`) from `cam`. Returns `{ kind, points, depth, hidden }`
 * paths matching `outlines()`.
 */
function sdfOutlines(field, cam, opt = {}) {
  const cd = cameraData('sdfOutlines', cam);
  const {
    step = 2,
    near = 1e-3,
    far = Math.max(100, cd.fitFar || 0),
    eps = 1e-3,
    maxSteps = 96,
    lipschitz = 1,
    suggestive = true,
    hatch = false,
    regions = false,
  } = opt;
  if (!(step > 0 && Number.isFinite(step))) throw new RangeError(`sdfOutlines: step must be a spacing over 0, got ${step}`);
  if (!(Number.isFinite(near) && near > 0 && Number.isFinite(far) && far > near)) {
    throw new RangeError(`sdfOutlines: near and far must be finite with 0 < near < far, got ${near} and ${far}`);
  }
  if (!(Number.isFinite(eps) && eps > 0)) throw new RangeError(`sdfOutlines: eps must be over 0, got ${eps}`);
  if (!(Number.isInteger(maxSteps) && maxSteps >= 1 && maxSteps <= 1024)) throw new RangeError(`sdfOutlines: maxSteps must be a whole number from 1 to 1024, got ${maxSteps}`);
  if (!(Number.isFinite(lipschitz) && lipschitz > 0)) throw new RangeError(`sdfOutlines: lipschitz must be over 0, got ${lipschitz}`);
  if (typeof suggestive !== 'boolean' && !(Number.isFinite(suggestive) && suggestive >= 0)) {
    throw new RangeError(`sdfOutlines: suggestive must be true, false or a non-negative number, got ${suggestive}`);
  }
  if (hatch !== false && hatch !== true && !(hatch && typeof hatch === 'object')) {
    throw new TypeError('sdfOutlines: hatch must be false, true or an options object');
  }
  if (regions !== false && regions !== true && !(regions && typeof regions === 'object' && !Array.isArray(regions))) {
    throw new TypeError('sdfOutlines: regions must be false, true or an options object');
  }
  const root = asSdf('sdfOutlines', field, lipschitz);
  const [fx0, fy0, fw, fh] = cd.frame;
  const cols = Math.max(2, Math.ceil(fw / step)), rows = Math.max(2, Math.ceil(fh / step));
  const w = cols + 1, h = rows + 1;
  const xs = new Float64Array(w), ys = new Float64Array(h);
  for (let i = 0; i < w; i++) xs[i] = fx0 + i / cols * fw;
  for (let j = 0; j < h; j++) ys[j] = fy0 + j / rows * fh;
  const grid = marchGrid(root, cd, xs, ys, { near, far, eps, maxSteps, lipschitz, prune: true, tile: 32 });
  const { hit, depth, normal } = grid;
  const { eye, fwd, right, up, focal, scale, ortho, cx, cy } = cd;
  const [ex, ey, ez] = eye;
  const invL = 1 / lipschitz, nh = Math.max(1e-4, eps * 0.5);
  const orthoView = ortho ? [-fwd[0], -fwd[1], -fwd[2]] : null;

  const rayAt = (x, y) => {
    if (ortho) {
      const u = (x - cx) / scale, v = -(y - cy) / scale;
      return {
        o: [ex + u * right[0] + v * up[0], ey + u * right[1] + v * up[1], ez + u * right[2] + v * up[2]],
        d: fwd,
      };
    }
    const u = (x - cx) / focal, v = -(y - cy) / focal, invN = 1 / Math.sqrt(1 + u * u + v * v);
    return {
      o: eye,
      d: [
        (fwd[0] + u * right[0] + v * up[0]) * invN,
        (fwd[1] + u * right[1] + v * up[1]) * invN,
        (fwd[2] + u * right[2] + v * up[2]) * invN,
      ],
    };
  };
  const footAt = (t) => (ortho ? step / scale : t * step / focal);
  const viewAt = (p) => (ortho ? orthoView : unit(sub(eye, p)));
  const posAt = (idx) => {
    const i = idx % w, j = (idx - i) / w, { o, d } = rayAt(xs[i], ys[j]), t = depth[idx];
    return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
  };
  const isAirGap = (qa, qb) => {
    if (!hit[qa] || !hit[qb]) return hit[qa] !== hit[qb];
    const ta = depth[qa], tb = depth[qb], diff = Math.abs(tb - ta);
    const foot = footAt(Math.min(ta, tb));
    if (diff <= 3 * foot + 4 * eps) return false;
    const pa = posAt(qa), pb = posAt(qb);
    const dMid = root((pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5, (pa[2] + pb[2]) * 0.5) * invL;
    return dMid > Math.max(1.5 * foot, 0.15 * diff);
  };
  const marchCap = (x, y, tMin, tMax) => {
    const { o, d } = rayAt(x, y);
    let t = Math.max(near, tMin);
    for (let s = 0; s < maxSteps && t <= tMax; s++) {
      const dist = root(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t) * invL;
      if (dist <= eps) return t;
      t += dist;
    }
    return Infinity;
  };

  // --- 1. Smooth occluded silhouettes with sub-cell grazing ray bisection ---
  const rimCache = new Map();
  const refineEdge = (qa, qb, fgA) => {
    const key = qa < qb ? `${qa},${qb}` : `${qb},${qa}`;
    if (rimCache.has(key)) return rimCache.get(key);
    const inQ = fgA ? qa : qb, outQ = fgA ? qb : qa;
    const i0 = inQ % w, j0 = (inQ - i0) / w, i1 = outQ % w, j1 = (outQ - i1) / w;
    let ax = xs[i0], ay = ys[j0], bx = xs[i1], by = ys[j1];
    let tHit = depth[inQ];
    const foot = footAt(tHit);
    const tCap = hit[outQ] ? (tHit + depth[outQ]) * 0.5 : Math.min(far, tHit + Math.max(8 * foot, 0.5));
    const tStart = Math.max(near, tHit - Math.max(6 * foot, 0.25));
    for (let it = 0; it < 6; it++) {
      const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
      const tm = marchCap(mx, my, tStart, tCap);
      if (tm < Infinity) { ax = mx; ay = my; tHit = tm; }
      else { bx = mx; by = my; }
    }
    const res = { pt: [(ax + bx) * 0.5, (ay + by) * 0.5], depth: tHit };
    rimCache.set(key, res);
    return res;
  };

  const silSegs = [], silDepths = new Map();
  const pushSil = (a, b) => {
    const seg = [a.pt, b.pt];
    silSegs.push(seg);
    silDepths.set(seg, (a.depth + b.depth) * 0.5);
  };
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const tl = j * w + i, tr = tl + 1, bl = tl + w, br = bl + 1;
      const qs = [tl, tr, br, bl];
      let best = -1, bestT = Infinity;
      for (const q of qs) if (hit[q] && depth[q] < bestT) { bestT = depth[q]; best = q; }
      if (best < 0) continue;
      const m0 = hit[tl] && !isAirGap(best, tl) ? 1 : 0;
      const m1 = hit[tr] && !isAirGap(best, tr) ? 1 : 0;
      const m2 = hit[br] && !isAirGap(best, br) ? 1 : 0;
      const m3 = hit[bl] && !isAirGap(best, bl) ? 1 : 0;
      const c = (m0 << 3) | (m1 << 2) | (m2 << 1) | m3;
      if (c === 0 || c === 15) continue;
      const T = () => refineEdge(tl, tr, m0 === 1);
      const R = () => refineEdge(tr, br, m1 === 1);
      const B = () => refineEdge(bl, br, m3 === 1);
      const L = () => refineEdge(tl, bl, m0 === 1);
      switch (c) {
        case 1: case 14: pushSil(L(), B()); break;
        case 2: case 13: pushSil(B(), R()); break;
        case 3: case 12: pushSil(L(), R()); break;
        case 4: case 11: pushSil(T(), R()); break;
        case 6: case 9: pushSil(T(), B()); break;
        case 7: case 8: pushSil(L(), T()); break;
        case 5: pushSil(L(), T()); pushSil(B(), R()); break;
        case 10: pushSil(T(), R()); pushSil(L(), B()); break;
        default: break;
      }
    }
  }

  const out = [];

  // --- 0. Closed depth-ordered 2D part / light-plane regions ---
  if (regions) {
    const rOpt = regions === true ? {} : regions;
    const {
      light: rLight = [-0.4, -0.6, 0.7],
      bands = 3,
      parts = null,
      minArea = step * step * 0.5,
    } = rOpt;
    if (!(Number.isInteger(bands) && bands >= 1 && bands <= 16)) {
      throw new RangeError(`sdfOutlines: regions.bands must be a whole number from 1 to 16, got ${bands}`);
    }
    if (!(Number.isFinite(minArea) && minArea >= 0)) {
      throw new RangeError(`sdfOutlines: regions.minArea must be 0 or more, got ${minArea}`);
    }
    if (rLight !== null) {
      point3('sdfOutlines', 'regions.light', rLight);
      if (Math.hypot(...rLight) === 0) throw new RangeError('sdfOutlines: regions.light must not be [0, 0, 0]');
    }
    const rLightU = rLight ? unit(rLight) : null;
    let partList = null;
    if (parts !== null) {
      if (!Array.isArray(parts) || parts.length === 0) {
        throw new TypeError('sdfOutlines: regions.parts must be a non-empty list of SDFs or { name, sdf } entries');
      }
      partList = parts.map((entry, idx) => {
        if (typeof entry === 'function') return { name: idx, sdf: entry };
        const fn = entry && typeof entry === 'object'
          ? (typeof entry.sdf === 'function' ? entry.sdf : typeof entry.field === 'function' ? entry.field : null)
          : null;
        if (fn) {
          return { name: entry.name !== undefined ? entry.name : idx, sdf: fn };
        }
        throw new TypeError(`sdfOutlines: regions.parts[${idx}] must be an SDF function or { name, sdf }`);
      });
    }

    const totalQ = w * h;
    const partId = new Int32Array(totalQ).fill(-1);
    const bandId = new Int32Array(totalQ).fill(-1);
    const cellTone = new Float64Array(totalQ);
    for (let q = 0; q < totalQ; q++) {
      if (!hit[q]) continue;
      const nVec = [normal[q * 3], normal[q * 3 + 1], normal[q * 3 + 2]];
      const tVal = rLightU ? Math.min(1, Math.max(0, dot(nVec, rLightU) * 0.5 + 0.5)) : 0.5;
      cellTone[q] = tVal;
      bandId[q] = bands === 1 ? 0 : Math.min(bands - 1, Math.floor(tVal * bands));
      if (partList) {
        const p3 = posAt(q);
        let bestK = 0, bestD = Infinity;
        for (let k = 0; k < partList.length; k++) {
          const dk = partList[k].sdf(p3[0], p3[1], p3[2]);
          if (dk < bestD) { bestD = dk; bestK = k; }
        }
        partId[q] = bestK;
      } else {
        partId[q] = 0;
      }
    }

    // Marching-squares binary contour tracer on padded (cw x ch) masks.
    const MS_SEG = [
      [], [[3, 2]], [[2, 1]], [[3, 1]], [[0, 1]], [[3, 0], [2, 1]], [[0, 2]], [[3, 0]],
      [[0, 3]], [[0, 2]], [[0, 1], [3, 2]], [[0, 1]], [[3, 1]], [[2, 1]], [[3, 2]], [],
    ];
    const MS_EX = [0.5, 1, 0.5, 0], MS_EY = [0, 0.5, 1, 0.5];
    const MS_SX = [0, 1, 0, -1], MS_SY = [-1, 0, 1, 0];
    const MS_OTHER = new Int8Array(64).fill(-1);
    for (let mc = 1; mc < 15; mc++) for (const [a, b] of MS_SEG[mc]) { MS_OTHER[mc * 4 + a] = b; MS_OTHER[mc * 4 + b] = a; }

    const compSeen = new Uint8Array(totalQ);
    const bfs = new Int32Array(totalQ);
    const extracted = [];
    const scaleX = fw / cols, scaleY = fh / rows;

    for (let q0 = 0; q0 < totalQ; q0++) {
      if (!hit[q0] || compSeen[q0]) continue;
      compSeen[q0] = 1;
      let head = 0, tail = 0;
      bfs[tail++] = q0;
      let iMin = w, iMax = -1, jMin = h, jMax = -1;
      let dSum = 0, tSum = 0, nxSum = 0, nySum = 0, nzSum = 0;
      const pTarget = partId[q0], bTarget = bandId[q0];

      while (head < tail) {
        const q = bfs[head++];
        const i = q % w, j = (q - i) / w;
        if (i < iMin) iMin = i;
        if (i > iMax) iMax = i;
        if (j < jMin) jMin = j;
        if (j > jMax) jMax = j;
        dSum += depth[q];
        tSum += cellTone[q];
        nxSum += normal[q * 3]; nySum += normal[q * 3 + 1]; nzSum += normal[q * 3 + 2];
        const tryNb = (nq) => {
          if (compSeen[nq] || !hit[nq] || partId[nq] !== pTarget || bandId[nq] !== bTarget) return;
          if (isAirGap(q, nq)) return;
          compSeen[nq] = 1;
          bfs[tail++] = nq;
        };
        if (i > 0) tryNb(q - 1);
        if (i < w - 1) tryNb(q + 1);
        if (j > 0) tryNb(q - w);
        if (j < h - 1) tryNb(q + w);
      }

      const mCols = iMax - iMin + 3, mRows = jMax - jMin + 3;
      const mask = new Uint8Array(mCols * mRows);
      for (let k = 0; k < tail; k++) {
        const q = bfs[k], i = q % w, j = (q - i) / w;
        mask[(j - jMin + 1) * mCols + (i - iMin + 1)] = 1;
      }
      const cw = mCols - 1, ch = mRows - 1, used = new Uint8Array(cw * ch);
      const kindAt = (ci, cj) => {
        const p = cj * mCols + ci;
        return (mask[p] << 3) | (mask[p + 1] << 2) | (mask[p + mCols + 1] << 1) | mask[p + mCols];
      };
      const loops = [];
      for (let cj0 = 0; cj0 < ch; cj0++) {
        for (let ci0 = 0; ci0 < cw; ci0++) {
          const mc = kindAt(ci0, cj0);
          if (mc === 0 || mc === 15) continue;
          for (const [ea, eb] of MS_SEG[mc]) {
            const k0 = cj0 * cw + ci0;
            if (used[k0] & (1 << ea)) continue;
            used[k0] |= (1 << ea) | (1 << eb);
            const mapPt = (ci, cj, e) => {
              const gx = ci + MS_EX[e] + iMin - 1, gy = cj + MS_EY[e] + jMin - 1;
              return [fx0 + gx * scaleX, fy0 + gy * scaleY];
            };
            const pts = [mapPt(ci0, cj0, ea)];
            for (let ci = ci0, cj = cj0, e = eb; !(ci + MS_SX[e] === ci0 && cj + MS_SY[e] === cj0 && (e ^ 2) === ea);) {
              pts.push(mapPt(ci, cj, e));
              ci += MS_SX[e]; cj += MS_SY[e];
              const into = e ^ 2;
              e = MS_OTHER[kindAt(ci, cj) * 4 + into];
              used[cj * cw + ci] |= (1 << into) | (1 << e);
            }
            loops.push({ pts, ci0, cj0, ea, eb });
          }
        }
      }

      const outers = [], holes = [];
      for (const lp of loops) {
        const raw = lp.pts;
        let signed = 0;
        for (let k = 0; k < raw.length; k++) {
          const [ax, ay] = raw[k], [bx, by] = raw[(k + 1) % raw.length];
          signed += ax * by - bx * ay;
        }
        const area = Math.abs(signed) * 0.5;
        if (area < minArea) continue;
        // Probe half a grid cell inward to distinguish outer boundary from interior hole.
        const a0 = [lp.ci0 + MS_EX[lp.ea], lp.cj0 + MS_EY[lp.ea]];
        const b0 = [lp.ci0 + MS_EX[lp.eb], lp.cj0 + MS_EY[lp.eb]];
        const dl = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]) || 1;
        const gSigned = raw.reduce((s, _, k) => {
          const pA = raw[k], pB = raw[(k + 1) % raw.length];
          return s + ((pA[0] - fx0) / scaleX) * ((pB[1] - fy0) / scaleY) - ((pB[0] - fx0) / scaleX) * ((pA[1] - fy0) / scaleY);
        }, 0);
        const side = gSigned > 0 ? 0.5 / dl : -0.5 / dl;
        const px = Math.round((a0[0] + b0[0]) * 0.5 - (b0[1] - a0[1]) * side);
        const py = Math.round((a0[1] + b0[1]) * 0.5 + (b0[0] - a0[0]) * side);
        const insideMask = px >= 0 && px < mCols && py >= 0 && py < mRows && mask[py * mCols + px] === 1;
        if (insideMask) outers.push({ pts: raw, area });
        else holes.push({ pts: raw, area });
      }
      if (!outers.length) continue;
      outers.sort((a, b) => b.area - a.area);
      const nl = Math.hypot(nxSum, nySum, nzSum) || 1;
      const meanDepth = dSum / tail, meanTone = tSum / tail;
      const partVal = partList ? partList[pTarget].name : 0;
      for (let oi = 0; oi < outers.length; oi++) {
        extracted.push({
          kind: 'region',
          points: outers[oi].pts,
          holes: oi === 0 ? holes.map((h0) => h0.pts) : [],
          depth: meanDepth,
          normal: [nxSum / nl, nySum / nl, nzSum / nl],
          tone: meanTone,
          band: bTarget,
          part: partVal,
          hidden: false,
        });
      }
    }
    // Painter's order: farthest depth first, nearest depth last.
    extracted.sort((a, b) => b.depth - a.depth);
    out.push(...extracted);
  }
  const emitChained = (kind, segs, depthMap, minLen = 0) => {
    const depthAt = new Map();
    for (const seg of segs) for (const p of seg) depthAt.set(`${p[0]},${p[1]}`, depthMap.get(seg));
    for (const pts of chain(segs)) {
      if (minLen > 0) {
        let len = 0;
        for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
        if (len < minLen) continue;
      }
      let sum = 0, cnt = 0;
      for (const p of pts) { const d = depthAt.get(`${p[0]},${p[1]}`); if (d !== undefined) { sum += d; cnt++; } }
      out.push({ kind, points: pts, depth: cnt ? sum / cnt : 0, hidden: false });
    }
  };
  emitChained('silhouette', silSegs, silDepths);

  // --- 2. DeCarlo suggestive contours (kr = 0, Dw kr > scThresh) ---
  if (suggestive !== false) {
    const scThresh = suggestive === true ? 0.08 : suggestive;
    const kr = new Float64Array(w * h);
    const nvArr = new Float64Array(w * h);
    kr.fill(NaN);
    const radialK = (p, delta) => {
      const n = sdfNormal(root, p[0], p[1], p[2], nh);
      const v = viewAt(p);
      const nv = dot(n, v);
      const wp = [v[0] - nv * n[0], v[1] - nv * n[1], v[2] - nv * n[2]];
      const wl = Math.hypot(wp[0], wp[1], wp[2]);
      if (wl <= 1e-5) return { k: NaN, nv, wHat: null };
      const wHat = [wp[0] / wl, wp[1] / wl, wp[2] / wl];
      const np = sdfNormal(root, p[0] + delta * wHat[0], p[1] + delta * wHat[1], p[2] + delta * wHat[2], nh);
      const nm = sdfNormal(root, p[0] - delta * wHat[0], p[1] - delta * wHat[1], p[2] - delta * wHat[2], nh);
      return { k: ((np[0] - nm[0]) * wHat[0] + (np[1] - nm[1]) * wHat[1] + (np[2] - nm[2]) * wHat[2]) / (2 * delta), nv, wHat };
    };
    for (let q = 0; q < w * h; q++) {
      if (!hit[q]) continue;
      const p = posAt(q), delta = Math.max(2 * eps, 0.5 * footAt(depth[q]));
      const r = radialK(p, delta);
      kr[q] = r.k; nvArr[q] = r.nv;
    }
    const scSegs = [], scDepths = new Map();
    const interp = (qa, qb) => {
      const ka = kr[qa], kb = kr[qb], t = ka / (ka - kb);
      const ia = qa % w, ja = (qa - ia) / w, ib = qb % w, jb = (qb - ib) / w;
      return { pt: [xs[ia] + (xs[ib] - xs[ia]) * t, ys[ja] + (ys[jb] - ys[ja]) * t], depth: depth[qa] + (depth[qb] - depth[qa]) * t };
    };
    const pushSc = (a, b) => {
      const mx = (a.pt[0] + b.pt[0]) * 0.5, my = (a.pt[1] + b.pt[1]) * 0.5;
      const md = (a.depth + b.depth) * 0.5, foot = footAt(md);
      const tm = marchCap(mx, my, Math.max(near, md - 3 * foot), Math.min(far, md + 3 * foot));
      if (!(tm < Infinity)) return;
      const { o, d } = rayAt(mx, my), mp = [o[0] + d[0] * tm, o[1] + d[1] * tm, o[2] + d[2] * tm];
      const delta = Math.max(2 * eps, 0.5 * footAt(tm));
      const r0 = radialK(mp, delta);
      if (!r0.wHat || !(r0.nv > 0.08 && r0.nv < 0.96)) return;
      const dStep = Math.max(delta, 4 * eps);
      const rp = radialK([mp[0] + dStep * r0.wHat[0], mp[1] + dStep * r0.wHat[1], mp[2] + dStep * r0.wHat[2]], delta);
      const rm = radialK([mp[0] - dStep * r0.wHat[0], mp[1] - dStep * r0.wHat[1], mp[2] - dStep * r0.wHat[2]], delta);
      if (!Number.isFinite(rp.k) || !Number.isFinite(rm.k)) return;
      if ((rp.k - rm.k) / (2 * dStep) > scThresh) {
        const seg = [a.pt, b.pt];
        scSegs.push(seg);
        scDepths.set(seg, tm);
      }
    };
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const tl = j * w + i, tr = tl + 1, bl = tl + w, br = bl + 1;
        if (!hit[tl] || !hit[tr] || !hit[br] || !hit[bl]) continue;
        if (isAirGap(tl, tr) || isAirGap(tr, br) || isAirGap(bl, br) || isAirGap(tl, bl)) continue;
        const k0 = kr[tl], k1 = kr[tr], k2 = kr[br], k3 = kr[bl];
        if (!Number.isFinite(k0) || !Number.isFinite(k1) || !Number.isFinite(k2) || !Number.isFinite(k3)) continue;
        if (Math.min(nvArr[tl], nvArr[tr], nvArr[br], nvArr[bl]) <= 0.06) continue;
        const c = (k0 > 0 ? 8 : 0) | (k1 > 0 ? 4 : 0) | (k2 > 0 ? 2 : 0) | (k3 > 0 ? 1 : 0);
        if (c === 0 || c === 15) continue;
        const T = () => interp(tl, tr), R = () => interp(tr, br), B = () => interp(bl, br), L = () => interp(tl, bl);
        switch (c) {
          case 1: case 14: pushSc(L(), B()); break;
          case 2: case 13: pushSc(B(), R()); break;
          case 3: case 12: pushSc(L(), R()); break;
          case 4: case 11: pushSc(T(), R()); break;
          case 6: case 9: pushSc(T(), B()); break;
          case 7: case 8: pushSc(L(), T()); break;
          case 5:
            if ((k0 + k1 + k2 + k3) * 0.25 > 0) { pushSc(L(), T()); pushSc(B(), R()); }
            else { pushSc(T(), R()); pushSc(L(), B()); }
            break;
          case 10:
            if ((k0 + k1 + k2 + k3) * 0.25 > 0) { pushSc(T(), R()); pushSc(L(), B()); }
            else { pushSc(L(), T()); pushSc(B(), R()); }
            break;
          default: break;
        }
      }
    }
    emitChained('suggestive', scSegs, scDepths, step * 0.5);
  }

  // --- 3. Principal curvature hatching (Weingarten 2x2 + evenStreamlines) ---
  if (hatch) {
    const hOpt = hatch === true ? {} : hatch;
    const {
      spacing = 8,
      light = [-0.4, -0.6, 0.7],
      maxTone = 0.65,
      crossTone = 0,
      direction = 'max',
      minLength = spacing,
    } = hOpt;
    if (!(Number.isFinite(spacing) && spacing > 0)) throw new RangeError(`sdfOutlines: hatch.spacing must be over 0, got ${spacing}`);
    if (direction !== 'max' && direction !== 'min') throw new RangeError(`sdfOutlines: hatch.direction must be 'max' or 'min', got ${JSON.stringify(direction)}`);
    if (!(Number.isFinite(maxTone) && maxTone >= 0 && maxTone <= 1)) throw new RangeError(`sdfOutlines: hatch.maxTone must be in [0, 1], got ${maxTone}`);
    if (!(Number.isFinite(crossTone) && crossTone >= 0 && crossTone <= 1)) throw new RangeError(`sdfOutlines: hatch.crossTone must be in [0, 1], got ${crossTone}`);
    if (light !== null) {
      point3('sdfOutlines', 'hatch.light', light);
      if (Math.hypot(...light) === 0) throw new RangeError('sdfOutlines: hatch.light must not be [0, 0, 0]');
    }
    const lightU = light ? unit(light) : null;
    const c2Max = new Float64Array(w * h), s2Max = new Float64Array(w * h);
    const c2Min = new Float64Array(w * h), s2Min = new Float64Array(w * h);
    const toneArr = new Float32Array(w * h);
    const valid = new Uint8Array(w * h);
    for (let q = 0; q < w * h; q++) {
      if (!hit[q]) continue;
      const n = [normal[q * 3], normal[q * 3 + 1], normal[q * 3 + 2]];
      const p = posAt(q), v = viewAt(p);
      if (dot(n, v) <= 0.06) continue;
      const [e1, e2] = across(n);
      const delta = Math.max(2 * eps, 0.5 * footAt(depth[q]));
      const n1p = sdfNormal(root, p[0] + delta * e1[0], p[1] + delta * e1[1], p[2] + delta * e1[2], nh);
      const n1m = sdfNormal(root, p[0] - delta * e1[0], p[1] - delta * e1[1], p[2] - delta * e1[2], nh);
      const n2p = sdfNormal(root, p[0] + delta * e2[0], p[1] + delta * e2[1], p[2] + delta * e2[2], nh);
      const n2m = sdfNormal(root, p[0] - delta * e2[0], p[1] - delta * e2[1], p[2] - delta * e2[2], nh);
      const dn1 = sub(n1p, n1m), dn2 = sub(n2p, n2m);
      const s11 = dot(dn1, e1) / (2 * delta), s22 = dot(dn2, e2) / (2 * delta);
      const s12 = (dot(dn1, e2) + dot(dn2, e1)) / (4 * delta);
      const aniso = Math.hypot(s11 - s22, 2 * s12);
      let u1, u2;
      if (aniso > 0.05) {
        const phi = 0.5 * Math.atan2(2 * s12, s11 - s22), cp = Math.cos(phi), sp = Math.sin(phi);
        u1 = [cp * e1[0] + sp * e2[0], cp * e1[1] + sp * e2[1], cp * e1[2] + sp * e2[2]];
        u2 = [-sp * e1[0] + cp * e2[0], -sp * e1[1] + cp * e2[1], -sp * e1[2] + cp * e2[2]];
      } else {
        const ref = lightU || v;
        const c0 = cross(n, ref), cl = Math.hypot(...c0);
        u1 = cl > 1e-6 ? [c0[0] / cl, c0[1] / cl, c0[2] / cl] : e1;
        u2 = cross(n, u1);
      }
      const p0 = cam.project(p);
      const proj = (u) => {
        const p1 = cam.project([p[0] + u[0] * delta, p[1] + u[1] * delta, p[2] + u[2] * delta]);
        const dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy);
        return l > 1e-9 ? Math.atan2(dy, dx) : 0;
      };
      const a1 = proj(u1), a2 = proj(u2);
      c2Max[q] = Math.cos(2 * a1); s2Max[q] = Math.sin(2 * a1);
      c2Min[q] = Math.cos(2 * a2); s2Min[q] = Math.sin(2 * a2);
      toneArr[q] = lightU ? Math.max(0, dot(n, lightU)) : 0;
      valid[q] = 1;
    }

    const bounds = [fx0, fy0, fx0 + fw, fy0 + fh];
    const traceHatch = (c2, s2, toneLimit) => {
      const fieldFn = (x, y) => {
        const gx = (x - fx0) / fw * cols, gy = (y - fy0) / fh * rows;
        const i = Math.floor(gx), j = Math.floor(gy);
        if (i < 0 || i >= cols || j < 0 || j >= rows) return [0, 0];
        const tl = j * w + i, tr = tl + 1, bl = tl + w, br = bl + 1;
        if (!valid[tl] || !valid[tr] || !valid[br] || !valid[bl]) return [0, 0];
        if (isAirGap(tl, tr) || isAirGap(tr, br) || isAirGap(bl, br) || isAirGap(tl, bl)) return [0, 0];
        const tx = gx - i, ty = gy - j;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const tone = w00 * toneArr[tl] + w10 * toneArr[tr] + w01 * toneArr[bl] + w11 * toneArr[br];
        if (tone > toneLimit) return [0, 0];
        const cx2 = w00 * c2[tl] + w10 * c2[tr] + w01 * c2[bl] + w11 * c2[br];
        const sy2 = w00 * s2[tl] + w10 * s2[tr] + w01 * s2[bl] + w11 * s2[br];
        if (cx2 * cx2 + sy2 * sy2 < 1e-6) return [0, 0];
        const ang = 0.5 * Math.atan2(sy2, cx2);
        return [Math.cos(ang), Math.sin(ang)];
      };
      for (const pts of evenStreamlines(fieldFn, bounds, { separation: spacing, axial: true, minLength })) {
        let sum = 0, cnt = 0;
        for (const [px, py] of pts) {
          const ci = Math.min(w - 1, Math.max(0, Math.round((px - fx0) / fw * cols)));
          const cj = Math.min(h - 1, Math.max(0, Math.round((py - fy0) / fh * rows)));
          const d = depth[cj * w + ci];
          if (Number.isFinite(d)) { sum += d; cnt++; }
        }
        out.push({ kind: 'hatch', points: pts, depth: cnt ? sum / cnt : 0, hidden: false });
      }
    };
    if (direction === 'max') {
      traceHatch(c2Max, s2Max, maxTone);
      if (crossTone > 0 && lightU) traceHatch(c2Min, s2Min, crossTone);
    } else {
      traceHatch(c2Min, s2Min, maxTone);
      if (crossTone > 0 && lightU) traceHatch(c2Max, s2Max, crossTone);
    }
  }

  return out;
}

module.exports = {
  box, prism, cylinder, loft, tube, place, clipSolid, camera, outlines, ellipsoid, hullOutline, bvh,
  sdfSphere, sdfBox, sdfCapsule, sdfTorus, sdfPlace, sdfSmooth, marchSdf, sdfOutlines,
};
