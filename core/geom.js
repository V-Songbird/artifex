// Geometry on polylines: measurement, intersections, offsets and construction.
// Segment and point-in-polygon decisions use exact orientation predicates.
// Triangulation, Delaunay and Voronoi live in mesh.js; polygon booleans and
// offsets that merge where they meet live in clip.js.
//
// Nothing here knows what kind of art a piece makes.

'use strict';

const { orient2d } = require('./robust-predicates.js');

/**
 * Exact orientation of c against the directed line a -> b: its sign is never
 * wrong, however close to collinear the points are. Coordinates past 2^500 are
 * first divided by one power of two, which is exact, so the products cannot overflow.
 */
function orient(a, b, c) {
  const big = Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(b[0]), Math.abs(b[1]), Math.abs(c[0]), Math.abs(c[1]));
  if (big <= 2 ** 500) return orient2d(a[0], a[1], b[0], b[1], c[0], c[1]);
  const k = 2 ** 524;
  return orient2d(a[0] / k, a[1] / k, b[0] / k, b[1] / k, c[0] / k, c[1] / k);
}

// `forEach(finitePoint)` passes an index second, so only a string names the caller.
function finitePoint(p, who) {
  if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
    throw new TypeError(`${typeof who === 'string' ? who : 'geometry'}: expected a finite [x, y] point`);
  }
}

function difference(a, b) {
  const v = [a[0] - b[0], a[1] - b[1]];
  if (!v.every(Number.isFinite)) throw new RangeError('geometry: coordinate difference overflow');
  return v;
}

/** Closest point on the CLOSED segment a-b, its parameter t in [0, 1], and distance. */
function closestPointOnSegment(p, a, b) {
  for (const q of [p, a, b]) finitePoint(q);
  const [dx, dy] = difference(b, a);
  const [px, py] = difference(p, a);
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(len)) throw new RangeError('geometry: segment length overflow');
  // Scale the two vectors separately before dot products. This also preserves
  // direction for subnormal segments whose hypot cannot represent their length.
  const scale = Math.max(Math.abs(dx), Math.abs(dy));
  const pScale = Math.max(Math.abs(px), Math.abs(py));
  const vx = scale === 0 ? 0 : dx / scale; const vy = scale === 0 ? 0 : dy / scale;
  const dot = pScale === 0 ? 0 : (px / pScale) * vx + (py / pScale) * vy;
  const ratio = pScale / scale;
  const projection = dot === 0 ? 0 : Number.isFinite(ratio)
    ? (dot / (vx * vx + vy * vy)) * ratio
    : ((dot * pScale) / scale) / (vx * vx + vy * vy);
  const t = Math.max(0, Math.min(1, projection));
  const point = t === 0 ? [...a] : t === 1 ? [...b]
    : [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t];
  const distance = Math.hypot(p[0] - point[0], p[1] - point[1]);
  if (!Number.isFinite(distance)) throw new RangeError('geometry: distance overflow');
  return { point, t, distance };
}

/**
 * Closed segment intersection: null, { type: 'point', point }, or
 * { type: 'overlap', points: [start, end] }, ordered along a-b.
 * Endpoints and zero-length segments count. No snapping tolerance is applied.
 * Whether the segments meet, touch or overlap is decided by exact predicates;
 * an endpoint lying on the other segment is returned as that endpoint, and only
 * a proper crossing's point is computed in double arithmetic.
 */
function segmentIntersection(a, b, c, d) {
  for (const p of [a, b, c, d]) finitePoint(p);
  const r = difference(b, a);
  const s = difference(d, c);
  const q = difference(c, a);
  const magnitude = Math.max(...r.map(Math.abs), ...s.map(Math.abs), ...q.map(Math.abs));
  const hit = (point) => ({ type: 'point', point: [...point] });
  if (magnitude === 0) return hit(a);
  // A binary scale preserves representable differences. Dividing by an
  // arbitrary length can turn exactly collinear integer vectors into a cross.
  const scale = 2 ** Math.min(1023, Math.floor(Math.log2(magnitude)));
  const [rx, ry] = r.map((v) => v / scale);
  const [sx, sy] = s.map((v) => v / scale);
  const [qx, qy] = q.map((v) => v / scale);
  const cross = (x, y, u, v) => x * v - y * u;
  const within = (p, u, v) => p[0] >= Math.min(u[0], v[0]) && p[0] <= Math.max(u[0], v[0])
    && p[1] >= Math.min(u[1], v[1]) && p[1] <= Math.max(u[1], v[1]);
  if (r[0] === 0 && r[1] === 0) {
    return orient(c, d, a) === 0 && within(a, c, d) ? hit(a) : null;
  }
  if (s[0] === 0 && s[1] === 0) {
    return orient(a, b, c) === 0 && within(c, a, b) ? hit(c) : null;
  }
  const oc = orient(a, b, c);
  const od = orient(a, b, d);
  const oa = orient(c, d, a);
  const ob = orient(c, d, b);
  if (oc === 0 && od === 0) {
    // Overlap boundaries are input endpoints, so preserve their coordinates.
    const axis = Math.abs(r[0]) >= Math.abs(r[1]) ? 0 : 1;
    const ends = [a, b, c, d].filter((p) => within(p, a, b) && within(p, c, d))
      .sort((p, v) => r[axis] > 0 ? p[axis] - v[axis] : v[axis] - p[axis]);
    if (!ends.length) return null;
    const start = ends[0]; const end = ends[ends.length - 1];
    if (start[0] === end[0] && start[1] === end[1]) return hit(start);
    return { type: 'overlap', points: [[...start], [...end]] };
  }
  if ((oc > 0 && od > 0) || (oc < 0 && od < 0) || (oa > 0 && ob > 0) || (oa < 0 && ob < 0)) return null;
  // They meet. An endpoint on the other segment is the meeting point exactly.
  if (oa === 0) return hit(a);
  if (ob === 0) return hit(b);
  if (oc === 0) return hit(c);
  if (od === 0) return hit(d);
  // A proper crossing: rounding may put t a hair outside [0, 1], never more.
  const t = Math.max(0, Math.min(1, cross(qx, qy, sx, sy) / cross(rx, ry, sx, sy)));
  return hit([a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t]);
}

/**
 * Offset an OPEN polyline along its left normal (-dy, dx).
 * Miter joins fall back to bevels beyond miterLimit * abs(distance); butt ends.
 * Consecutive duplicate points collapse. Empty/singleton inputs are copied.
 * Reversals bevel; self-intersections are retained, not trimmed into polygons.
 * For an outline that merges where it meets, use offset in core/clip.js.
 *
 * The third argument is `miterLimit`, or `{ miterLimit, clean }`. Where the
 * line bends tighter than the offset on its inner side, the offset runs
 * backwards and draws a loop. `clean: true` drops every offset point that
 * steps against the way the source runs there, so such a bend gives a plain
 * corner; the two end points are always kept.
 */
function offsetPolyline(pts, distance, limit = 4) {
  const { miterLimit = 4, clean = false } = typeof limit === 'object' && limit !== null ? limit : { miterLimit: limit };
  if (typeof clean !== 'boolean') throw new TypeError('offsetPolyline: clean must be true or false');
  if (!Number.isFinite(distance)) throw new TypeError('offsetPolyline: distance must be finite');
  if (!Number.isFinite(miterLimit) || miterLimit < 1) throw new RangeError('offsetPolyline: miterLimit must be finite and at least 1');
  const src = [];
  for (const p of pts) {
    finitePoint(p);
    const prev = src[src.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) src.push([...p]);
  }
  if (src.length < 2 || distance === 0) return src;
  const normals = [];
  for (let i = 1; i < src.length; i++) {
    const [dx, dy] = difference(src[i], src[i - 1]);
    const scale = Math.max(Math.abs(dx), Math.abs(dy));
    const ux = dx / scale; const uy = dy / scale;
    const len = Math.hypot(ux, uy);
    normals.push([-uy / len, ux / len]);
  }
  const out = [], runs = [];
  let segment = 0;
  const append = (p, nx, ny, amount) => {
    const v = [p[0] + nx * amount, p[1] + ny * amount];
    if (!v.every(Number.isFinite)) throw new RangeError('offsetPolyline: offset overflow');
    out.push(v);
    runs.push(segment);
  };
  append(src[0], ...normals[0], distance);
  for (let i = 1; i < src.length - 1; i++) {
    segment = i - 1;
    const a = normals[i - 1]; const b = normals[i];
    const mx = a[0] + b[0]; const my = a[1] + b[1];
    const len = Math.hypot(mx, my);
    // |n0+n1| = 2*cos(turn/2), stable even near a reversal.
    const ratio = len === 0 ? Infinity : 2 / len;
    if (ratio <= miterLimit) {
      append(src[i], mx / len, my / len, distance * ratio);
    } else {
      append(src[i], ...a, distance);
      append(src[i], ...b, distance);
    }
  }
  segment = normals.length - 1;
  append(src[src.length - 1], ...normals[normals.length - 1], distance);
  if (!clean) return out;
  // A normal turned a quarter back is the way its source segment runs.
  const kept = [out[0]];
  for (let k = 1; k < out.length - 1; k++) {
    const [nx, ny] = normals[runs[k]], last = kept[kept.length - 1];
    if ((out[k][0] - last[0]) * ny - (out[k][1] - last[1]) * nx > 0) kept.push(out[k]);
  }
  kept.push(out[out.length - 1]);
  return kept;
}

/** Arc length of a polyline. `close` counts the closing edge. */
function lengthOf(pts, close = false) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (close && pts.length > 2) {
    d += Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
  }
  return d;
}

/** Axis-aligned bounds of a point set, as [x0, y0, x1, y1]. Empty set throws. */
function bbox(pts) {
  if (!pts || pts.length === 0) throw new Error('bbox: needs at least one point');
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}

/**
 * The AREA centroid of a closed polygon.
 *
 * A TRAP, NOT A CONVENIENCE. Averaging the vertices is not the centroid of the
 * shape, it is the centroid of the vertex list -- so a run of closely-spaced
 * points along one edge drags the answer towards that edge. Every polygon that
 * came out of a resampler, a contour tracer or a smoothing pass has exactly that
 * property, which is to say: almost every polygon in generative work.
 *
 * Falls back to the vertex mean only when the area is zero, because a degenerate
 * polygon has no area centroid and returning NaN would propagate silently.
 */
function centroid(pts) {
  if (!pts || pts.length === 0) throw new Error('centroid: needs at least one point');
  let a = 0; let cx = 0; let cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const w = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    a += w;
    cx += (pts[j][0] + pts[i][0]) * w;
    cy += (pts[j][1] + pts[i][1]) * w;
  }
  if (a === 0) {
    let mx = 0; let my = 0;
    for (const p of pts) { mx += p[0]; my += p[1]; }
    return [mx / pts.length, my / pts.length];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/**
 * Is a point inside a closed polygon? Ray crossing, odd winding. Which side of
 * an edge the point lies on is decided exactly, so a point a few ulps off an
 * edge gets the right answer.
 *
 * Points exactly on the boundary are not promised either answer -- a boundary
 * test wants a distance, not a predicate, and pretending otherwise is how a
 * tiling grows a one-pixel seam that only shows up in print.
 */
function pointInPoly(p, pts) {
  const y = p[1];
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const yi = pts[i][1];
    const yj = pts[j][1];
    if ((yi > y) !== (yj > y)) {
      // Left of the edge walked upward is left of where it crosses the ray's row.
      const [lo, up] = yi > y ? [pts[j], pts[i]] : [pts[i], pts[j]];
      if (orient(lo, up, p) < 0) hit = !hit;
    }
  }
  return hit;
}

/**
 * Resample a polyline to points spaced `spacing` apart along its own length.
 *
 * Even spacing is what lets a per-point effect -- a jitter, a taper, a dotted
 * treatment, a pen pressure -- be even on the paper rather than even in the
 * index. A flow line integrated with a fixed step is already even; a letter from
 * a stroke font, a traced contour, or anything a human placed is not, and
 * applying a per-point effect to it clumps the effect wherever the points clump.
 *
 * The LAST POINT IS ALWAYS KEPT, even when it falls short of a full spacing.
 * Dropping it shortens the mark, and a run of marks all shortened by a different
 * fraction of one step reads as a ragged edge that nothing in the piece asked
 * for. Straight runs are preserved exactly, because a two-point run resamples to
 * its own two endpoints and no curvature test is applied -- a T lost its
 * crossbar to a curvature-based resampler once, in this project.
 */
function resample(pts, spacing, close = false) {
  if (!(spacing > 0)) throw new Error(`resample: spacing must be positive, got ${spacing}`);
  const src = close && pts.length > 2 ? [...pts, pts[0]] : pts;
  if (src.length < 2) return src.map((p) => [p[0], p[1]]);
  const out = [[src[0][0], src[0][1]]];
  let carry = 0;
  for (let i = 1; i < src.length; i++) {
    const ax = src[i - 1][0]; const ay = src[i - 1][1];
    const bx = src[i][0]; const by = src[i][1];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg === 0) continue;
    let d = spacing - carry;
    while (d <= seg) {
      const t = d / seg;
      out.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
      d += spacing;
    }
    carry = seg - (d - spacing);
  }
  const last = src[src.length - 1];
  const tail = out[out.length - 1];
  if (tail[0] !== last[0] || tail[1] !== last[1]) out.push([last[0], last[1]]);
  return out;
}

/**
 * Chaikin corner cutting. Each pass replaces every corner with two points at
 * 1/4 and 3/4 of its edges, so the polyline converges on a quadratic B-spline.
 *
 * Why this and not a spline fit: it needs no tangents, no parameterisation and
 * no special case at the ends, it cannot overshoot the hull the points make, and
 * it is the same operation on an open line and a closed ring. `n` passes
 * multiply the point count by roughly 2^n, so two or three is the useful range.
 *
 * An OPEN line keeps its first and last points exactly. That is what makes it
 * safe on anything that has to meet something else -- a contour clipped to a
 * box, a letter that joins the next letter, a road that reaches the edge.
 */
function chaikin(pts, passes = 1, close = false) {
  let cur = pts;
  for (let k = 0; k < passes; k++) {
    if (cur.length < 3) return cur.map((p) => [p[0], p[1]]);
    const out = [];
    if (!close) out.push([cur[0][0], cur[0][1]]);
    const n = close ? cur.length : cur.length - 1;
    for (let i = 0; i < n; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % cur.length];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!close) out.push([cur[cur.length - 1][0], cur[cur.length - 1][1]]);
    cur = out;
  }
  return cur;
}

/**
 * A uniform Catmull-Rom spline THROUGH the points, `samples` points per span.
 *
 * Why this and not chaikin: chaikin cuts every corner, so the smoothed line
 * passes about a quarter of the way inside each turn and misses anything seated
 * at it. This curve passes through every input point exactly -- input `i` is
 * output `i * samples`, copied, not computed -- so marks placed at the points
 * stay on the line. The price is that it swings outward past every turn, so it
 * leaves the hull of the points even when all spans are equal: most at a
 * right-angle turn, up to about an eighth of a span, and less at gentler or
 * sharper turns. Very uneven
 * span lengths can also make it loop or cusp. Use chaikin when the line must
 * stay inside the hull.
 *
 * `alpha` spaces the curve's knots by each span's length to that power: 0, the
 * default, is the uniform curve above; 0.5 is the centripetal one, which never
 * loops or cusps inside a span however uneven the spans are, and swings out
 * less past a turn between a long span and a short one; 1 follows the chord
 * lengths. Use 0.5 for points a hand, a tracer or a simulation placed unevenly.
 *
 * An OPEN line ends on its first and last points, with the end tangent taken
 * from the end span alone, and returns `(n - 1) * samples + 1` points. A CLOSED
 * ring returns `n * samples` points and does not repeat its first point at the
 * end. Fewer than two points (three for a ring) come back as a copy.
 */
function catmullRom(pts, samples = 8, close = false, { alpha = 0 } = {}) {
  if (!Number.isInteger(samples) || samples < 1) {
    throw new Error(`catmullRom: samples must be a positive integer, got ${samples}`);
  }
  knotPower('catmullRom', alpha);
  const n = pts.length;
  if (n < (close ? 3 : 2)) return pts.map((p) => [p[0], p[1]]);
  const at = close
    ? (i) => pts[(i + n) % n]
    : (i) => pts[Math.min(n - 1, Math.max(0, i))];
  const spans = close ? n : n - 1;
  const out = [];
  for (let i = 0; i < spans; i++) {
    const p0 = at(i - 1); const p1 = at(i); const p2 = at(i + 1); const p3 = at(i + 2);
    out.push([p1[0], p1[1]]);
    const [b1, b2] = alpha === 0 ? [] : spanControls(p0, p1, p2, p3, alpha);
    for (let k = 1; k < samples; k++) {
      const t = k / samples; const t2 = t * t; const t3 = t2 * t;
      if (alpha !== 0) {
        // The span as the cubic Bézier it equals, from p1 to p2.
        const u = 1 - t; const a = u * u * u; const b = 3 * u * u * t; const c = 3 * u * t2;
        out.push([a * p1[0] + b * b1[0] + c * b2[0] + t3 * p2[0], a * p1[1] + b * b1[1] + c * b2[1] + t3 * p2[1]]);
        continue;
      }
      const a = (-t3 + 2 * t2 - t) / 2;
      const b = (3 * t3 - 5 * t2 + 2) / 2;
      const c = (-3 * t3 + 4 * t2 + t) / 2;
      const d = (t3 - t2) / 2;
      out.push([
        a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
        a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
      ]);
    }
  }
  if (!close) out.push([pts[n - 1][0], pts[n - 1][1]]);
  return out;
}

/**
 * Bézier segments sampled into a polyline whose steps are about `spacing`
 * long, ready for `outline` and `fill` in core/path.js.
 *
 * `path` is a start point followed by segments. Each segment holds the points a
 * canvas call takes after the pen: `[end]` is a straight line, `[control, end]`
 * a quadratic and `[control1, control2, end]` a cubic. Every segment's end is
 * copied exactly into the result, so where two segments meet at an angle the
 * corner stays sharp. Between its ends a segment is cut into the fewest equal
 * steps along its length that keep each step within `spacing`, so no short
 * stub is left before a corner. Step lengths are measured on a polyline eight
 * times finer than `spacing`, which runs slightly shorter than the curve, so a
 * step can come out a small fraction of a percent over `spacing`; the points
 * themselves lie on the curve.
 *
 * `close` adds a straight segment back to the start when the last segment ends
 * elsewhere, and the result does not repeat its first point, which is how
 * `outline(pts, width, { closed: true })` takes a loop. A segment of zero length
 * adds nothing. An empty path returns an empty array.
 */
function bezier(path, spacing, close = false) {
  if (!(spacing > 0)) throw new Error(`bezier: spacing must be positive, got ${spacing}`);
  if (!path.length) return [];
  finitePoint(path[0]);
  const segs = path.slice(1);
  segs.forEach((s, i) => {
    if (!Array.isArray(s) || s.length < 1 || s.length > 3) {
      throw new TypeError(`bezier: segment ${i + 1} must hold 1 to 3 points: end, control and end, or two controls and end`);
    }
    s.forEach(finitePoint);
  });
  const start = path[0];
  const out = [[start[0], start[1]]];
  if (close && segs.length) {
    const end = segs[segs.length - 1][segs[segs.length - 1].length - 1];
    if (end[0] !== start[0] || end[1] !== start[1]) segs.push([start]);
  }
  let from = start;
  for (const s of segs) {
    const c = [from, ...s];
    from = s[s.length - 1];
    // A quadratic as the cubic it equals, so one formula samples both curves.
    // A line is interpolated directly, so a straight run stays exactly straight.
    const [p0, p1, p2, p3] = c.length === 3
      ? [c[0], lerp2(c[0], c[1], 2 / 3), lerp2(c[2], c[1], 2 / 3), c[2]]
      : [c[0], c[1], c[2], c[c.length - 1]];
    const at = c.length === 2 ? (t) => lerp2(p0, p3, t) : (t) => {
      const u = 1 - t; const a = u * u * u; const b = 3 * u * u * t; const d = 3 * u * t * t; const e = t * t * t;
      return [a * p0[0] + b * p1[0] + d * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + d * p2[1] + e * p3[1]];
    };
    // The control polygon is never shorter than the curve, so this bounds every fine step.
    let hull = 0;
    for (let i = 1; i < c.length; i++) hull += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]);
    if (!Number.isFinite(hull)) throw new RangeError('bezier: segment length overflow');
    if (hull === 0) continue;
    const m = c.length === 2 ? 1 : Math.max(16, Math.ceil((8 * hull) / spacing));
    const run = [0];
    let prev = p0;
    for (let k = 1; k <= m; k++) {
      const q = k === m ? p3 : at(k / m);
      run.push(run[k - 1] + Math.hypot(q[0] - prev[0], q[1] - prev[1]));
      prev = q;
    }
    const total = run[m];
    if (total === 0) continue;
    const steps = Math.ceil(total / spacing);
    for (let k = 1, j = 0; k < steps; k++) {
      const target = (total * k) / steps;
      while (run[j + 1] < target) j++;
      out.push(at((j + (target - run[j]) / (run[j + 1] - run[j])) / m));
    }
    out.push([p3[0], p3[1]]);
  }
  const last = out[out.length - 1];
  if (close && out.length > 1 && last[0] === start[0] && last[1] === start[1]) out.pop();
  return out;
}

function lerp2(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function knotPower(who, alpha) {
  if (!(typeof alpha === 'number' && alpha >= 0 && alpha <= 1)) throw new RangeError(`${who}: alpha must be from 0 to 1, got ${alpha}`);
}

// The two inner Bézier controls of the Catmull-Rom span from p1 to p2 whose
// knots are spaced by each chord's length to the power `alpha`. A neighbour
// that sits on its end of the span, as at an open line's end or a corner,
// takes the span's own spacing, so the tangent there comes from the span alone.
function spanControls(p0, p1, p2, p3, alpha) {
  const gap = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) ** alpha;
  const d2 = gap(p1, p2);
  if (!(d2 > 0)) return [[p1[0], p1[1]], [p2[0], p2[1]]];
  // The control beside `b` on its span to `c`, with `a` the neighbour past `b`, `da` away.
  const beside = (a, b, c, da) => {
    const k = 3 * da * (da + d2);
    return [0, 1].map((i) => (da * da * c[i] - d2 * d2 * a[i] + (2 * da * da + 3 * da * d2 + d2 * d2) * b[i]) / k);
  };
  return [beside(p0, p1, p2, gap(p0, p1) || d2), beside(p3, p2, p1, gap(p2, p3) || d2)];
}

/**
 * A Catmull-Rom spline through `pts` with chosen points left as corners,
 * sampled as `bezier` samples, every step about `spacing` long.
 *
 * `corners` lists indices of points where the line turns sharply instead of
 * rounding. A span that leaves or reaches a corner takes its tangent there from
 * itself alone, as `catmullRom` does at an open line's two ends, so one list of
 * points can hold both smooth turns and sharp ones. Without corners the curve is
 * the one `catmullRom` draws through the same points. Every input point is
 * copied exactly into the result; a span is cut into the fewest equal steps that
 * keep each within `spacing`, measured as `bezier` measures them.
 *
 * `close` joins the last point back to the first with one more span, and the
 * result does not repeat its first point. Fewer than two points (three for a
 * ring) come back as a copy. `alpha` spaces the knots as `catmullRom`'s does:
 * 0.5 keeps unevenly spaced points from looping or cusping.
 */
function spline(pts, spacing, { corners = [], close = false, alpha = 0 } = {}) {
  if (!(spacing > 0)) throw new Error(`spline: spacing must be positive, got ${spacing}`);
  knotPower('spline', alpha);
  pts.forEach(finitePoint);
  const n = pts.length;
  const sharp = new Set();
  for (const i of corners) {
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new RangeError(`spline: corner ${i} is not an index of the ${n} points`);
    sharp.add(i);
  }
  if (n < (close ? 3 : 2)) return pts.map((p) => [p[0], p[1]]);
  const at = (i) => pts[(i + n) % n];
  const path = [pts[0]];
  for (let i = 0; i < (close ? n : n - 1); i++) {
    const p1 = at(i); const p2 = at(i + 1);
    const p0 = sharp.has(i) || (!close && i === 0) ? p1 : at(i - 1);
    const p3 = sharp.has((i + 1) % n) || (!close && i === n - 2) ? p2 : at(i + 2);
    if (alpha !== 0) { path.push([...spanControls(p0, p1, p2, p3, alpha), p2]); continue; }
    path.push([
      [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
      p2,
    ]);
  }
  return bezier(path, spacing, close);
}

/**
 * The few cubic Béziers that pass within `tolerance` of every point of a
 * sampled line, as a path `bezier` takes: a start point, then one
 * `[control1, control2, end]` per curve. A stroke that was traced, recorded or
 * simulated carries the jitter of its samples; dropping points leaves a line of
 * straight runs with a bend at each kept point, while this keeps the stroke
 * smooth through all of them and `bezier(fitBezier(pts, tolerance), spacing)`
 * draws it clean at any step.
 *
 * Each curve is a least-squares fit to its run of points, placed along it by
 * chord length and moved a few times to where the curve passes nearest; a run
 * the curve still misses by more than `tolerance` is cut at its worst point and
 * each half fitted again, the two sharing their direction at the cut so the
 * join stays smooth. A larger tolerance gives fewer, smoother curves, and one
 * near the samples' jitter gives the cleanest line. `corners` lists indices of
 * points where the line turns sharply: the curves on each side end there
 * exactly, each with its own direction.
 *
 * The path starts on the first point and ends on the last, exactly. One point
 * comes back as a path of that point, and no points as an empty path.
 */
function fitBezier(pts, tolerance, { corners = [] } = {}) {
  if (!(tolerance > 0)) throw new Error(`fitBezier: tolerance must be positive, got ${tolerance}`);
  pts.forEach(finitePoint);
  const n = pts.length;
  const cuts = new Set([0, n - 1]);
  for (const i of corners) {
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new RangeError(`fitBezier: corner ${i} is not an index of the ${n} points`);
    cuts.add(i);
  }
  if (n === 0) return [];
  const path = [[pts[0][0], pts[0][1]]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const unit = (v) => { const l = Math.hypot(v[0], v[1]); return l > 0 ? [v[0] / l, v[1] / l] : [0, 0]; };
  // The direction the line leaves point `i` in, towards `step`: to the nearest point that is not on it.
  const leaving = (i, step, stop) => {
    for (let j = i + step; j !== stop + step; j += step) if (pts[j][0] !== pts[i][0] || pts[j][1] !== pts[i][1]) return unit(sub(pts[j], pts[i]));
    return [0, 0];
  };
  const curve = (c, t) => {
    const u = 1 - t; const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [k[0] * c[0][0] + k[1] * c[1][0] + k[2] * c[2][0] + k[3] * c[3][0], k[0] * c[0][1] + k[1] * c[1][1] + k[2] * c[2][1] + k[3] * c[3][1]];
  };
  const fit = (first, last, t1, t2) => {
    const [p0, p3] = [pts[first], pts[last]];
    const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    const thirds = () => [p0, [p0[0] + (t1[0] * chord) / 3, p0[1] + (t1[1] * chord) / 3], [p3[0] + (t2[0] * chord) / 3, p3[1] + (t2[1] * chord) / 3], p3];
    const done = (c) => path.push([c[1], c[2], [p3[0], p3[1]]]);
    if (last - first === 1) return done(thirds());
    // Where each point sits along the run, by chord length, 0 to 1.
    let u = [0];
    for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = u[u.length - 1];
    if (total === 0) return done(thirds());
    u = u.map((v) => v / total);
    // The control distances along the two end directions that bring the curve nearest the points.
    const solve = () => {
      let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
      u.forEach((t, i) => {
        const s = 1 - t; const b1 = 3 * s * s * t; const b2 = 3 * s * t * t;
        const [a1, a2] = [[t1[0] * b1, t1[1] * b1], [t2[0] * b2, t2[1] * b2]];
        const near = s * s * s + b1; const far = b2 + t * t * t;
        const rest = [pts[first + i][0] - (p0[0] * near + p3[0] * far), pts[first + i][1] - (p0[1] * near + p3[1] * far)];
        c00 += dot(a1, a1); c01 += dot(a1, a2); c11 += dot(a2, a2); x0 += dot(a1, rest); x1 += dot(a2, rest);
      });
      const det = c00 * c11 - c01 * c01;
      const [l, r] = det === 0 ? [0, 0] : [(x0 * c11 - x1 * c01) / det, (c00 * x1 - c01 * x0) / det];
      // A distance at or under zero would turn the curve back on its end: use a third of the chord.
      if (!(l > 1e-6 * chord && r > 1e-6 * chord)) return thirds();
      return [p0, [p0[0] + t1[0] * l, p0[1] + t1[1] * l], [p3[0] + t2[0] * r, p3[1] + t2[1] * r], p3];
    };
    const worst = (c) => {
      let far = 0, at = Math.floor((last - first + 1) / 2);
      u.forEach((t, i) => {
        const q = curve(c, t); const d = (q[0] - pts[first + i][0]) ** 2 + (q[1] - pts[first + i][1]) ** 2;
        if (d > far) { far = d; at = i; }
      });
      return { far, at: first + Math.min(Math.max(at, 1), last - first - 1) };
    };
    let c = solve();
    let miss = worst(c);
    // Close enough to be worth moving the points along the curve: one Newton step each, up to four times.
    for (let pass = 0; pass < 4 && miss.far > tolerance * tolerance && miss.far < 16 * tolerance * tolerance; pass++) {
      const d1 = [0, 1, 2].map((k) => [3 * (c[k + 1][0] - c[k][0]), 3 * (c[k + 1][1] - c[k][1])]);
      const d2 = [0, 1].map((k) => [2 * (d1[k + 1][0] - d1[k][0]), 2 * (d1[k + 1][1] - d1[k][1])]);
      u = u.map((t, i) => {
        const s = 1 - t;
        const off = sub(curve(c, t), pts[first + i]);
        const v = [s * s * d1[0][0] + 2 * s * t * d1[1][0] + t * t * d1[2][0], s * s * d1[0][1] + 2 * s * t * d1[1][1] + t * t * d1[2][1]];
        const a = [s * d2[0][0] + t * d2[1][0], s * d2[0][1] + t * d2[1][1]];
        const under = dot(v, v) + dot(off, a);
        return under === 0 ? t : Math.min(1, Math.max(0, t - dot(off, v) / under));
      });
      c = solve();
      miss = worst(c);
    }
    if (miss.far <= tolerance * tolerance) return done(c);
    // Cut at the worst point; both halves leave it along one line, so the join is smooth.
    let through = unit(sub(pts[miss.at - 1], pts[miss.at + 1]));
    if (through[0] === 0 && through[1] === 0) through = leaving(miss.at, -1, first);
    // The later half waits under the earlier one, so the curves come out in order.
    return todo.push([miss.at, last, [-through[0], -through[1]], t2], [first, miss.at, t1, through]);
  };
  // A list of runs still to fit, not a function that calls itself: a line that
  // is cut one point at a time would otherwise nest as deep as it is long.
  const todo = [];
  const ends = [...cuts].sort((a, b) => a - b);
  for (let k = ends.length - 1; k > 0; k--) todo.push([ends[k - 1], ends[k], leaving(ends[k - 1], 1, ends[k]), leaving(ends[k], -1, ends[k - 1])]);
  while (todo.length) fit(...todo.pop());
  return path;
}

/**
 * The smooth curve through every point that Hobby's method draws (Hobby 1986,
 * the curves of METAFONT), as a path `bezier` takes: a start point, then one
 * `[control1, control2, end]` per span.
 *
 * Why this and not `spline`: each point's direction is solved for the whole
 * line at once, so the bend changes about as little as it can from one span to
 * the next, and points on a circle give a circle. A Catmull-Rom spline takes
 * each direction from two neighbours alone, so its bend jumps at every point;
 * through four points on a circle the uniform one misses the circle by over
 * one percent of the radius, this one by under 0.03 percent. Curvature is
 * matched in the method's linear estimate of it, not exactly. The price is a
 * global solve: moving one point moves every span a little, most near it.
 *
 * An OPEN line ends with spans shaped as circular arcs; `close: true` joins the
 * last point back to the first with one more span, and a first point repeated
 * at the end is dropped. Consecutive repeated points collapse. Every point is
 * copied exactly as a span end. Two points give one straight span, with or
 * without `close`, since a closed ring needs three; one point
 * comes back as a path of that point, and no points as an empty path.
 * `bezier(hobby(pts), spacing)` samples it for `outline` and `fill`.
 */
function hobby(pts, { close = false } = {}) {
  const z = [];
  for (const p of pts) {
    finitePoint(p, 'hobby');
    const q = z[z.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) z.push([p[0], p[1]]);
  }
  if (close && z.length > 1 && z[0][0] === z[z.length - 1][0] && z[0][1] === z[z.length - 1][1]) z.pop();
  const cyclic = close && z.length > 2;
  const n = z.length;
  if (n < 2) return z;
  const spans = cyclic ? n : n - 1;
  const chord = []; const len = [];
  for (let k = 0; k < spans; k++) {
    const d = difference(z[(k + 1) % n], z[k]);
    chord.push(d);
    len.push(Math.hypot(d[0], d[1]));
  }
  // The turn from the chord arriving at point k to the one leaving it.
  const turn = (k) => {
    const a = chord[(k - 1 + spans) % spans]; const b = chord[k % spans];
    return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
  };
  // theta[k] turns the leaving direction off chord k, and the arriving one at
  // k + 1 is chord k turned by -phi. Smooth points make phi[k + 1] = -turn - theta
  // of the next span, and matching the linear curvature estimate,
  // (2 theta - 4 phi) / len at a span's end and (2 phi - 4 theta) / len at its
  // start, gives one tridiagonal row per point. An open line's end spans are arcs.
  const theta = new Array(spans).fill(0);
  if (spans > 1) {
    const A = []; const B = []; const C = []; const D = [];
    const row = (k) => {
      const a = 1 / len[k - 1]; const c = 1 / len[k % spans];
      A.push(a); B.push(2 * (a + c)); C.push(c);
      D.push(-2 * turn(k) * a - turn((k + 1) % n) * c);
    };
    if (cyclic) {
      // Row 0 is point 0, whose arriving span is the last.
      for (let k = 0; k < n; k++) row(k === 0 ? n : k);
      theta.splice(0, spans, ...cyclicSolve(A, B, C, D));
    } else {
      A.push(0); B.push(1); C.push(1); D.push(-turn(1));
      for (let k = 1; k < spans - 1; k++) row(k);
      const a = 1 / len[spans - 2];
      A.push(a); B.push(2 * a + 1 / len[spans - 1]); C.push(0); D.push(-2 * turn(spans - 1) * a);
      theta.splice(0, spans, ...cyclicSolve(A, B, C, D));
    }
  }
  const phi = (k) => (cyclic || k + 1 < spans ? -turn(k + 1) - theta[(k + 1) % spans] : spans > 1 ? theta[k] : 0);
  // Hobby's velocity: how far each control sits along its direction, in thirds of the chord.
  const S5 = Math.sqrt(5);
  const speed = (t, f) => (2 + Math.SQRT2 * (Math.sin(t) - Math.sin(f) / 16) * (Math.sin(f) - Math.sin(t) / 16) * (Math.cos(t) - Math.cos(f)))
    / (1 + ((S5 - 1) / 2) * Math.cos(t) + ((3 - S5) / 2) * Math.cos(f));
  const path = [[z[0][0], z[0][1]]];
  for (let k = 0; k < spans; k++) {
    const t = theta[k]; const f = phi(k);
    const [dx, dy] = chord[k];
    const a = speed(t, f) / 3; const b = speed(f, t) / 3;
    const end = z[(k + 1) % n];
    path.push([
      [z[k][0] + a * (dx * Math.cos(t) - dy * Math.sin(t)), z[k][1] + a * (dx * Math.sin(t) + dy * Math.cos(t))],
      [end[0] - b * (dx * Math.cos(f) + dy * Math.sin(f)), end[1] - b * (-dx * Math.sin(f) + dy * Math.cos(f))],
      [end[0], end[1]],
    ]);
  }
  return path;
}

// Solves the tridiagonal rows A[k] x[k-1] + B[k] x[k] + C[k] x[k+1] = D[k],
// where A[0] and C[last] wrap round (Sherman and Morrison); zero there is the
// plain open system. The rows here are diagonally dominant, so no pivoting.
function cyclicSolve(A, B, C, D) {
  const n = B.length;
  const thomas = (b, d) => {
    const c = new Array(n); const x = new Array(n);
    c[0] = C[0] / b[0]; x[0] = d[0] / b[0];
    for (let k = 1; k < n; k++) {
      const m = b[k] - A[k] * c[k - 1];
      c[k] = C[k] / m; x[k] = (d[k] - A[k] * x[k - 1]) / m;
    }
    for (let k = n - 2; k >= 0; k--) x[k] -= c[k] * x[k + 1];
    return x;
  };
  const alpha = C[n - 1]; const beta = A[0];
  if (alpha === 0 && beta === 0) return thomas(B, D);
  const g = -B[0];
  const b = B.slice(); b[0] -= g; b[n - 1] -= (alpha * beta) / g;
  const u = new Array(n).fill(0); u[0] = g; u[n - 1] = alpha;
  const x = thomas(b, D); const q = thomas(b, u);
  const k = (x[0] + (beta * x[n - 1]) / g) / (1 + q[0] + (beta * q[n - 1]) / g);
  return x.map((v, i) => v - k * q[i]);
}

/**
 * Join loose segments end to end into as few polylines as possible.
 *
 * THIS IS WHAT A PLOTTER PAYS FOR. Lifting the pen, travelling and putting it
 * down again is the slow, noisy, inaccurate part of a plot, and a contour tracer
 * or a boundary walk hands back its output as thousands of unordered two-point
 * segments. Chaining them is the difference between a plot that takes four
 * minutes and one that takes forty.
 *
 * MATCHED EXACTLY, NOT WITHIN A TOLERANCE. Two segments that share a cell edge
 * have that endpoint computed from the same inputs by the same expression, so
 * the two copies are bit-identical. The index is therefore keyed on the
 * coordinate itself: a Map compares keys by SameValueZero, which makes -0 and 0
 * the same key without anyone having to remember that they are not the same
 * string. Rounding the key to six places, as this project did while the code
 * lived in an example, is a tolerance in disguise -- it cannot separate two
 * genuinely distinct endpoints a millionth apart, and it cost a `toFixed` on
 * every coordinate to do it.
 *
 * Keyed two levels deep rather than on `x + ',' + y`, because building that key
 * allocates a string per lookup, and there are two lookups per segment per pass.
 */
function chain(segs) {
  const at = new Map();
  const used = new Array(segs.length).fill(false);

  const bucket = (p) => {
    let inner = at.get(p[0]);
    if (inner === undefined) { inner = new Map(); at.set(p[0], inner); }
    let list = inner.get(p[1]);
    if (list === undefined) { list = []; inner.set(p[1], list); }
    return list;
  };
  const lookup = (p) => {
    const inner = at.get(p[0]);
    return inner === undefined ? undefined : inner.get(p[1]);
  };
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];

  for (let i = 0; i < segs.length; i++) {
    bucket(segs[i][0]).push(i);
    bucket(segs[i][segs[i].length - 1]).push(i);
  }

  // The next unused segment touching `p`, returned as the point it leads to.
  const step = (p) => {
    const list = lookup(p);
    if (list === undefined) return null;
    for (const i of list) {
      if (used[i]) continue;
      const s = segs[i];
      const head = same(s[0], p);
      if (!head && !same(s[s.length - 1], p)) continue;
      used[i] = true;
      return head ? s.slice(1) : s.slice(0, -1).reverse();
    }
    return null;
  };

  const paths = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const pts = segs[i].slice();

    for (let more = step(pts[pts.length - 1]); more; more = step(pts[pts.length - 1])) {
      for (const q of more) pts.push(q);
      if (same(pts[pts.length - 1], pts[0])) break;              // closed
    }

    // Growing backwards with unshift is O(n) per point and O(n^2) per path, and
    // a traced contour is thousands of points. The far end is collected
    // forwards, then reversed and joined once.
    if (!same(pts[0], pts[pts.length - 1])) {
      const front = [];
      let head = pts[0];
      for (let more = step(head); more; more = step(head)) {
        for (const q of more) front.push(q);
        head = more[more.length - 1];
        if (same(head, pts[pts.length - 1])) break;              // closed the long way
      }
      if (front.length) { front.reverse(); paths.push(front.concat(pts)); continue; }
    }
    paths.push(pts);
  }
  return paths;
}

/**
 * A closed irregular ring: a circle whose radius is modulated by a function of
 * the angle. `radiusAt(angle, i, n)` returns the radius for that spoke.
 *
 * This constructor takes its shape from the radius function: a noise field
 * makes an organic blob,
 * hand it a step function and it is a gear, hand it a constant and it is a
 * circle drawn the slow way.
 */
function ring(cx, cy, n, radiusAt, rot = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    const r = radiusAt(a, i, n);
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

/**
 * A closed outline around a polyline, at a half-width given per point.
 *
 * Up one side on the left normal and back down the other, which is how a stroke
 * of varying weight becomes a FILLABLE SHAPE. A plotter cannot vary a pen's
 * width and a vector file has one stroke-width per path, so a tapered mark has
 * to be an outline or it is not a tapered mark.
 *
 * `widthAt(i, n)` is the half-width at point `i`. Ends are not capped: the
 * caller decides, because a nib, a brush and a cut edge end differently.
 *
 * It thins a line at a sharp turn; use `outline()` in `core/path.js` for a plain
 * variable-width fill (see `skills/artifex/reference/geometry-fields.md`).
 */
function ribbon(pts, widthAt) {
  if (pts.length < 2) throw new Error('ribbon: needs at least two points');
  const left = [];
  const right = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const w = widthAt(i, pts.length);
    const nx = (-dy / len) * w;
    const ny = (dx / len) * w;
    left.push([pts[i][0] + nx, pts[i][1] + ny]);
    right.push([pts[i][0] - nx, pts[i][1] - ny]);
  }
  right.reverse();
  return left.concat(right);
}

// Two or more key outlines, every one with the same point count; returns it.
function keyList(name, keys, least) {
  if (!Array.isArray(keys) || keys.length < 2) {
    throw new TypeError(`${name}: needs at least two key outlines, got ${Array.isArray(keys) ? keys.length : keys}`);
  }
  const n = Array.isArray(keys[0]) ? keys[0].length : 0;
  if (n < least) throw new RangeError(`${name}: needs at least ${least} points in each key, got ${n}`);
  keys.forEach((key, k) => {
    const len = Array.isArray(key) ? key.length : 'no';
    if (len !== n) throw new RangeError(`${name}: key ${k} has ${len} points, key 0 has ${n}; trace every key with the same points in the same order`);
    key.forEach((p, i) => {
      if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        throw new TypeError(`${name}: key ${k} point ${i} must be a finite [x, y], got ${Array.isArray(p) ? `[${p.join(', ')}]` : p}`);
      }
    });
  });
  return n;
}

/**
 * The outline at track value `v` between key outlines traced with the same
 * points in the same order: the floor of the value picks the pair of keys, the
 * fraction blends them point by point. Each key comes back exactly on its whole
 * value, and a value outside 0 .. keys.length - 1 holds the nearer end key.
 *
 * With `weights`, `v` is an array of track values and `weights` holds one row
 * per point, one non-negative number per track value with a positive sum: point
 * `i` reads the weighted mean of the values. Rows that ease from one track to
 * the next across neighbouring points keep the outline from kinking there.
 * Returns new points; the keys are not changed.
 */
function keyOutline(keys, v, weights) {
  const n = keyList('keyOutline', keys, 1);
  let values = null;
  if (weights === undefined) {
    if (!Number.isFinite(v)) {
      throw new TypeError(Array.isArray(v) ? 'keyOutline: an array of track values needs weights, one row per point'
        : `keyOutline: v must be a finite number, got ${v}`);
    }
  } else {
    if (!Array.isArray(v) || !v.length || !v.every(Number.isFinite)) {
      throw new TypeError(`keyOutline: with weights, v must be an array of finite track values, got ${v}`);
    }
    if (!Array.isArray(weights) || weights.length !== n) {
      throw new RangeError(`keyOutline: weights has ${Array.isArray(weights) ? weights.length : weights} rows for ${n} points`);
    }
    values = weights.map((row, i) => {
      const fine = Array.isArray(row) && row.length === v.length && row.every((w) => Number.isFinite(w) && w >= 0);
      const sum = fine ? row.reduce((s, w) => s + w, 0) : 0;
      if (!(sum > 0) || !Number.isFinite(sum)) {
        throw new RangeError(`keyOutline: weights row ${i} must hold ${v.length} non-negative numbers with a positive sum`);
      }
      return row.reduce((s, w, j) => s + w * v[j], 0) / sum;
    });
  }
  const last = keys.length - 1;
  return keys[0].map((_, i) => {
    const value = Math.max(0, Math.min(last, values ? values[i] : v));
    const k = Math.min(Math.floor(value), last - 1);
    const u = value - k;
    const a = keys[k][i]; const b = keys[k + 1][i];
    return [a[0] * (1 - u) + b[0] * u, a[1] * (1 - u) + b[1] * u];
  });
}

/**
 * Faults in moving through key outlines: an outline that crosses itself, and a
 * span that stretches or shrinks past `ratio` between two keys.
 *
 * Samples `keyOutline(keys, s / steps)` for every s from 0 to
 * (keys.length - 1) * steps, so the default of 2 looks at each key and each
 * blend's middle. Span `i` joins point `i` to the next; `close` adds the span
 * from the last point to the first. Returns, in sample order, every
 * `{ type: 'cross', at, spans: [i, j], point }` where two spans that share no
 * point meet, then every `{ type: 'stretch', at: [k, k + 1], span, ratio }`
 * whose longest length over the samples of keys k to k + 1 is above `ratio`
 * times its shortest; [] when there are none. A crossing between samples is
 * missed: raise `steps` to look finer. The cost is O(points^2) per sample, so
 * run it in a test or a build stage, never in draw.
 */
function keyFaults(keys, { ratio, steps = 2, close = true } = {}) {
  if (!Number.isFinite(ratio) || ratio <= 1) throw new RangeError(`keyFaults: ratio must be a finite number above 1, got ${ratio}`);
  if (!Number.isInteger(steps) || steps < 1) throw new RangeError(`keyFaults: steps must be a positive integer, got ${steps}`);
  const n = keyList('keyFaults', keys, close ? 3 : 2);
  const spans = close ? n : n - 1;
  const crosses = []; const lengths = [];
  for (let s = 0; s <= (keys.length - 1) * steps; s++) {
    const at = s / steps;
    const pts = keyOutline(keys, at);
    const tip = (i) => pts[(i + 1) % n];
    lengths.push(pts.slice(0, spans).map((p, i) => Math.hypot(tip(i)[0] - p[0], tip(i)[1] - p[1])));
    for (let i = 0; i < spans; i++) {
      for (let j = i + 2; j < spans; j++) {
        if (close && i === 0 && j === n - 1) continue;
        const meet = segmentIntersection(pts[i], tip(i), pts[j], tip(j));
        if (meet) crosses.push({ type: 'cross', at, spans: [i, j], point: meet.point || meet.points[0] });
      }
    }
  }
  const stretches = [];
  for (let k = 0; k < keys.length - 1; k++) {
    const run = lengths.slice(k * steps, (k + 1) * steps + 1);
    for (let i = 0; i < spans; i++) {
      const most = Math.max(...run.map((l) => l[i])); const least = Math.min(...run.map((l) => l[i]));
      if (most > ratio * least) stretches.push({ type: 'stretch', at: [k, k + 1], span: i, ratio: most / least });
    }
  }
  return crosses.concat(stretches);
}

function cleanOutline(who, pts, close) {
  if (!Array.isArray(pts)) throw new TypeError(`${who}: expected an outline array of [x, y] points`);
  const out = [];
  const rawToClean = new Int32Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new TypeError(`${who}: point ${i} must be a finite [x, y]`);
    }
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) out.push([p[0], p[1]]);
    rawToClean[i] = out.length - 1;
  }
  if (close && out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) {
    out.pop();
    for (let i = rawToClean.length - 1; i >= 0 && rawToClean[i] === out.length; i--) rawToClean[i] = 0;
  }
  const least = close ? 3 : 2;
  if (out.length < least) throw new RangeError(`${who}: needs at least ${least} distinct points, got ${out.length}`);
  return { pts: out, rawToClean };
}

function wrapAngle(a) {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r <= 0) r += 2 * Math.PI;
  return r - Math.PI;
}

function signedArea2(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return a;
}

function outlineIntrinsic(pts, close) {
  const n = pts.length;
  const edgeCount = close ? n : n - 1;
  const len = new Float64Array(edgeCount);
  const ang = new Float64Array(edgeCount);
  let total = 0;
  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i]; const b = pts[(i + 1) % n];
    const dx = b[0] - a[0]; const dy = b[1] - a[1];
    len[i] = Math.hypot(dx, dy);
    ang[i] = Math.atan2(dy, dx);
    total += len[i];
  }
  const arc = new Float64Array(edgeCount + 1);
  let run = 0;
  for (let i = 0; i < edgeCount; i++) {
    run += len[i];
    arc[i + 1] = total > 0 ? run / total : (i + 1) / edgeCount;
  }
  const turns = new Float64Array(n);
  if (close) {
    for (let i = 0; i < n; i++) turns[i] = wrapAngle(ang[i] - ang[(i + n - 1) % n]);
  } else {
    for (let i = 1; i < n - 1; i++) turns[i] = wrapAngle(ang[i] - ang[i - 1]);
  }
  return { len, ang, arc, turns, total };
}

function dpSpanAnchors(tA, sA, tB, sB) {
  const n = tA.length; const m = tB.length;
  if (n === 0 || m === 0) return { matched: [], cost: 0 };
  const W = m + 1;
  const dp = new Float64Array((n + 1) * W).fill(Infinity);
  const bt = new Uint8Array((n + 1) * W);
  const skipEps = 1e-3;
  dp[0] = 0;
  for (let i = 1; i <= n; i++) {
    dp[i * W] = dp[(i - 1) * W] + tA[i - 1] * tA[i - 1] + skipEps;
    bt[i * W] = 2;
  }
  for (let j = 1; j <= m; j++) {
    dp[j] = dp[j - 1] + tB[j - 1] * tB[j - 1] + skipEps;
    bt[j] = 3;
  }
  for (let i = 1; i <= n; i++) {
    const ta = tA[i - 1]; const sa = sA[i - 1];
    const skipA = ta * ta + skipEps;
    for (let j = 1; j <= m; j++) {
      const tb = tB[j - 1]; const sb = sB[j - 1];
      const dt = ta - tb; const ds = sa - sb;
      const cMatch = dp[(i - 1) * W + (j - 1)] + dt * dt + 0.5 * ds * ds;
      const cA = dp[(i - 1) * W + j] + skipA;
      const cB = dp[i * W + (j - 1)] + tb * tb + skipEps;
      const idx = i * W + j;
      if (cMatch <= cA && cMatch <= cB) { dp[idx] = cMatch; bt[idx] = 1; }
      else if (cA <= cB) { dp[idx] = cA; bt[idx] = 2; }
      else { dp[idx] = cB; bt[idx] = 3; }
    }
  }
  const matched = [];
  let i = n; let j = m;
  while (i > 0 || j > 0) {
    const move = bt[i * W + j];
    if (move === 1) { matched.push([i - 1, j - 1]); i--; j--; }
    else if (move === 2) i--;
    else j--;
  }
  matched.reverse();
  return { matched, cost: dp[n * W + m] };
}

function sampleChainAt(chain, cum, u) {
  const total = cum[cum.length - 1];
  if (!(total > 0) || u <= 0) return [chain[0][0], chain[0][1]];
  if (u >= 1) return [chain[chain.length - 1][0], chain[chain.length - 1][1]];
  const d = u * total;
  let k = 0;
  while (k < chain.length - 2 && cum[k + 1] < d) k++;
  const seg = cum[k + 1] - cum[k];
  const t = seg > 0 ? (d - cum[k]) / seg : 0;
  return [
    chain[k][0] + (chain[k + 1][0] - chain[k][0]) * t,
    chain[k][1] + (chain[k + 1][1] - chain[k][1]) * t,
  ];
}

function refineSpan(chainA, chainB) {
  const cumOf = (ch) => {
    const c = new Float64Array(ch.length);
    for (let i = 1; i < ch.length; i++) {
      c[i] = c[i - 1] + Math.hypot(ch[i][0] - ch[i - 1][0], ch[i][1] - ch[i - 1][1]);
    }
    return c;
  };
  const cumA = cumOf(chainA); const cumB = cumOf(chainB);
  const totA = cumA[cumA.length - 1] || 1;
  const totB = cumB[cumB.length - 1] || 1;
  const knots = [];
  for (let i = 1; i < chainA.length - 1; i++) knots.push({ u: cumA[i] / totA, ia: i, jb: -1 });
  for (let j = 1; j < chainB.length - 1; j++) knots.push({ u: cumB[j] / totB, ia: -1, jb: j });
  knots.sort((p, q) => p.u - q.u);
  // A knot of one outline joins a knot of the other at nearly the same share;
  // every vertex keeps its own knot otherwise, however close, so none is lost.
  const merged = [];
  for (const k of knots) {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(k.u - prev.u) <= 1e-7 && ((prev.ia < 0 && k.ia >= 0) || (prev.jb < 0 && k.jb >= 0))) {
      if (k.ia >= 0) prev.ia = k.ia;
      if (k.jb >= 0) prev.jb = k.jb;
      prev.u = (prev.u + k.u) / 2;
    } else {
      merged.push({ ...k });
    }
  }
  const outA = [[chainA[0][0], chainA[0][1]]];
  const outB = [[chainB[0][0], chainB[0][1]]];
  for (const m of merged) {
    outA.push(m.ia >= 0 ? [chainA[m.ia][0], chainA[m.ia][1]] : sampleChainAt(chainA, cumA, m.u));
    outB.push(m.jb >= 0 ? [chainB[m.jb][0], chainB[m.jb][1]] : sampleChainAt(chainB, cumB, m.u));
  }
  return { outA, outB };
}

/**
 * Align two outlines (possibly with different vertex counts) via dynamic-programming
 * turning-angle and arc-length correspondence, preserving explicit `landmarks`
 * (`[[indexA, indexB], ...]`) when given. Returns `{ a, b, pairs }` where `a` and `b`
 * have identical vertex counts and preserve every vertex of both input outlines.
 */
function matchOutlines(a, b, opts = {}) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('matchOutlines: options must be an object');
  }
  const { close = true, landmarks = null, cyclic = true, orient: orientOpt = null } = opts;
  if (typeof close !== 'boolean') throw new TypeError('matchOutlines: close must be true or false');
  if (typeof cyclic !== 'boolean') throw new TypeError('matchOutlines: cyclic must be true or false');
  if (orientOpt !== null && typeof orientOpt !== 'boolean') {
    throw new TypeError('matchOutlines: orient must be true, false or null');
  }
  const ca = cleanOutline('matchOutlines', a, close);
  const cbRaw = cleanOutline('matchOutlines', b, close);
  const A = ca.pts;
  let B = cbRaw.pts;
  const n = A.length; const m = B.length;
  const autoOrient = orientOpt === null ? (close && landmarks === null) : orientOpt;
  let reversedB = false;
  if (close && autoOrient) {
    const areaA = signedArea2(A); const areaB = signedArea2(B);
    if (areaA !== 0 && areaB !== 0 && Math.sign(areaA) !== Math.sign(areaB)) {
      B = [B[0], ...B.slice(1).reverse()];
      reversedB = true;
    }
  }
  const mapRawB = (rawJ) => {
    const cj = cbRaw.rawToClean[rawJ];
    return reversedB && cj > 0 ? m - cj : cj;
  };
  const unmapCleanB = (cj) => (reversedB && cj > 0 ? m - cj : cj);

  let parsedLandmarks = null;
  if (landmarks !== null && landmarks !== undefined) {
    if (!Array.isArray(landmarks) || landmarks.length === 0) {
      throw new TypeError('matchOutlines: landmarks must be a non-empty array of [indexA, indexB] pairs');
    }
    parsedLandmarks = landmarks.map((pair, k) => {
      if (!Array.isArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0]) || !Number.isInteger(pair[1])) {
        throw new TypeError(`matchOutlines: landmark ${k} must be an integer [indexA, indexB] pair`);
      }
      if (pair[0] < 0 || pair[0] >= a.length || pair[1] < 0 || pair[1] >= b.length) {
        throw new RangeError(`matchOutlines: landmark ${k} [${pair[0]}, ${pair[1]}] is out of bounds for lengths ${a.length} and ${b.length}`);
      }
      return [ca.rawToClean[pair[0]], mapRawB(pair[1])];
    });
  }

  const solveBetween = (seqA, seqB, fixedPairs) => {
    const iA = outlineIntrinsic(seqA, false);
    const iB = outlineIntrinsic(seqB, false);
    const anchors = [];
    let totalCost = 0;
    for (let s = 0; s < fixedPairs.length - 1; s++) {
      const [a0, b0] = fixedPairs[s];
      const [a1, b1] = fixedPairs[s + 1];
      anchors.push([a0, b0]);
      const inA = a1 - a0 - 1; const inB = b1 - b0 - 1;
      if (inA > 0 && inB > 0) {
        const lenA = (iA.arc[a1] - iA.arc[a0]) || 1;
        const lenB = (iB.arc[b1] - iB.arc[b0]) || 1;
        const tSubA = new Float64Array(inA); const sSubA = new Float64Array(inA);
        for (let i = 0; i < inA; i++) {
          tSubA[i] = iA.turns[a0 + 1 + i];
          sSubA[i] = (iA.arc[a0 + 1 + i] - iA.arc[a0]) / lenA;
        }
        const tSubB = new Float64Array(inB); const sSubB = new Float64Array(inB);
        for (let j = 0; j < inB; j++) {
          tSubB[j] = iB.turns[b0 + 1 + j];
          sSubB[j] = (iB.arc[b0 + 1 + j] - iB.arc[b0]) / lenB;
        }
        const sub = dpSpanAnchors(tSubA, sSubA, tSubB, sSubB);
        totalCost += sub.cost;
        for (const [mi, mj] of sub.matched) anchors.push([a0 + 1 + mi, b0 + 1 + mj]);
      } else if (inA > 0) {
        for (let i = 0; i < inA; i++) totalCost += iA.turns[a0 + 1 + i] ** 2 + 1e-3;
      } else if (inB > 0) {
        for (let j = 0; j < inB; j++) totalCost += iB.turns[b0 + 1 + j] ** 2 + 1e-3;
      }
    }
    anchors.push(fixedPairs[fixedPairs.length - 1]);
    return { anchors, cost: totalCost };
  };

  if (!close) {
    const fixed = parsedLandmarks ? [...parsedLandmarks] : [[0, 0], [n - 1, m - 1]];
    for (let k = 1; k < fixed.length; k++) {
      if (fixed[k][0] <= fixed[k - 1][0] || fixed[k][1] <= fixed[k - 1][1]) {
        throw new RangeError('matchOutlines: open-outline landmarks must increase strictly on both outlines');
      }
    }
    if (fixed[0][0] !== 0 || fixed[0][1] !== 0) {
      if (fixed[0][0] === 0 || fixed[0][1] === 0) {
        throw new RangeError('matchOutlines: open-outline endpoint landmark 0 must pair index 0 with index 0');
      }
      fixed.unshift([0, 0]);
    }
    const tail = fixed[fixed.length - 1];
    if (tail[0] !== n - 1 || tail[1] !== m - 1) {
      if (tail[0] === n - 1 || tail[1] === m - 1) {
        throw new RangeError('matchOutlines: open-outline end landmark must pair the final vertices together');
      }
      fixed.push([n - 1, m - 1]);
    }
    const { anchors } = solveBetween(A, B, fixed);
    const alignedA = []; const alignedB = [];
    for (let k = 0; k < anchors.length - 1; k++) {
      const [a0, b0] = anchors[k]; const [a1, b1] = anchors[k + 1];
      const { outA, outB } = refineSpan(A.slice(a0, a1 + 1), B.slice(b0, b1 + 1));
      for (let q = 0; q < outA.length; q++) { alignedA.push(outA[q]); alignedB.push(outB[q]); }
    }
    alignedA.push([A[n - 1][0], A[n - 1][1]]);
    alignedB.push([B[m - 1][0], B[m - 1][1]]);
    return { a: alignedA, b: alignedB, pairs: anchors };
  }

  const rotRing = (pts, start) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) out.push(pts[(start + i) % pts.length]);
    out.push(pts[start]);
    return out;
  };

  let startA = 0; let startB = 0; let cycAnchors = null;
  if (parsedLandmarks) {
    [startA, startB] = parsedLandmarks[0];
    const fixed = [[0, 0]];
    for (let k = 1; k < parsedLandmarks.length; k++) {
      const da = (parsedLandmarks[k][0] - startA + n) % n;
      const db = (parsedLandmarks[k][1] - startB + m) % m;
      if (da <= fixed[fixed.length - 1][0] || db <= fixed[fixed.length - 1][1]) {
        throw new RangeError('matchOutlines: closed-outline landmarks must advance monotonically around both rings');
      }
      fixed.push([da, db]);
    }
    fixed.push([n, m]);
    const rA = rotRing(A, startA); const rB = rotRing(B, startB);
    cycAnchors = solveBetween(rA, rB, fixed).anchors;
  } else {
    const intA = outlineIntrinsic(A, true);
    const intB = outlineIntrinsic(B, true);
    if (!cyclic) {
      const rA = rotRing(A, 0); const rB = rotRing(B, 0);
      cycAnchors = solveBetween(rA, rB, [[0, 0], [n, m]]).anchors;
    } else {
      let bestI = 0;
      for (let i = 1; i < n; i++) {
        if (Math.abs(intA.turns[i]) > Math.abs(intA.turns[bestI]) + 1e-9) bestI = i;
      }
      startA = bestI;
      const rA = rotRing(A, startA);
      const cands = [startA < m && n === m ? startA : 0];
      const scored = [];
      for (let j = 0; j < m; j++) {
        if (j !== cands[0]) scored.push({ j, d: (intA.turns[startA] - intB.turns[j]) ** 2 });
      }
      if (m <= 48) {
        for (const s of scored) cands.push(s.j);
      } else {
        scored.sort((p, q) => p.d - q.d);
        for (let k = 0; k < Math.min(23, scored.length); k++) cands.push(scored[k].j);
      }
      let bestCost = Infinity;
      for (const j0 of cands) {
        const rB = rotRing(B, j0);
        const solved = solveBetween(rA, rB, [[0, 0], [n, m]]);
        const cost = (intA.turns[startA] - intB.turns[j0]) ** 2 + solved.cost;
        if (cost < bestCost - 1e-6) {
          bestCost = cost;
          startB = j0;
          cycAnchors = solved.anchors;
        }
      }
    }
  }

  const rA = rotRing(A, startA);
  const rB = rotRing(B, startB);
  const alignedA = []; const alignedB = [];
  let zeroIdx = -1;
  for (let k = 0; k < cycAnchors.length - 1; k++) {
    const [a0, b0] = cycAnchors[k]; const [a1, b1] = cycAnchors[k + 1];
    const { outA, outB } = refineSpan(rA.slice(a0, a1 + 1), rB.slice(b0, b1 + 1));
    for (let q = 0; q < outA.length; q++) {
      if (zeroIdx < 0 && outA[q][0] === A[0][0] && outA[q][1] === A[0][1]) zeroIdx = alignedA.length;
      alignedA.push(outA[q]);
      alignedB.push(outB[q]);
    }
  }
  if (zeroIdx > 0) {
    const rotArr = (arr, s) => [...arr.slice(s), ...arr.slice(0, s)];
    const outPairs = cycAnchors.slice(0, -1).map(([da, db]) => [(startA + da) % n, unmapCleanB((startB + db) % m)]);
    outPairs.sort((p, q) => p[0] - q[0]);
    return { a: rotArr(alignedA, zeroIdx), b: rotArr(alignedB, zeroIdx), pairs: outPairs };
  }
  const outPairs = cycAnchors.slice(0, -1).map(([da, db]) => [(startA + da) % n, unmapCleanB((startB + db) % m)]);
  return { a: alignedA, b: alignedB, pairs: outPairs };
}

function closeEdgeLengths(baseLen, phi) {
  const n = baseLen.length;
  const L = Float64Array.from(baseLen);
  const active = new Uint8Array(n).fill(1);
  for (let pass = 0; pass < 4; pass++) {
    let ex = 0; let ey = 0;
    let scc = 0; let scs = 0; let sss = 0;
    for (let i = 0; i < n; i++) {
      const c = Math.cos(phi[i]); const s = Math.sin(phi[i]);
      ex += L[i] * c; ey += L[i] * s;
      if (active[i]) {
        const w = Math.max(baseLen[i], 1e-6) ** 2;
        scc += w * c * c; scs += w * c * s; sss += w * s * s;
      }
    }
    if (Math.hypot(ex, ey) <= 1e-12) return L;
    const det = scc * sss - scs * scs;
    if (!(det > 1e-24)) break;
    const lx = (sss * ex - scs * ey) / det;
    const ly = (-scs * ex + scc * ey) / det;
    let clamped = false;
    for (let i = 0; i < n; i++) {
      if (!active[i]) continue;
      const w = Math.max(baseLen[i], 1e-6) ** 2;
      const next = L[i] - w * (lx * Math.cos(phi[i]) + ly * Math.sin(phi[i]));
      if (next < 0) { L[i] = 0; active[i] = 0; clamped = true; }
      else L[i] = next;
    }
    if (!clamped) return L;
  }
  return L;
}

function morphMatched(A, B, u, close, anchor) {
  const n = A.length;
  const iA = outlineIntrinsic(A, close);
  const iB = outlineIntrinsic(B, close);
  const m = iA.len.length;
  if (close) {
    // Blending turns between rings that wind differently passes through a ring
    // that does not close, so it is refused rather than drawn collapsed.
    const total = (t) => t.reduce((s, v) => s + v, 0) / (2 * Math.PI);
    const ta = total(iA.turns); const tb = total(iB.turns);
    if (Math.round(ta) !== Math.round(tb)) {
      throw new RangeError(`morphOutline: both outlines must turn the same total way round; reverse one outline's points, got ${Math.round(ta)} and ${Math.round(tb)} turns`);
    }
  }
  if (u <= 0) return A.map((p) => [p[0], p[1]]);
  if (u >= 1) return B.map((p) => [p[0], p[1]]);

  const cA = close ? centroid(A) : A[0];
  const cB = close ? centroid(B) : B[0];
  let dot = 0; let cross = 0;
  for (let i = 0; i < n; i++) {
    const ax = A[i][0] - cA[0]; const ay = A[i][1] - cA[1];
    const bx = B[i][0] - cB[0]; const by = B[i][1] - cB[1];
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
  }
  const globalRot = dot === 0 && cross === 0 ? wrapAngle(iB.ang[0] - iA.ang[0]) : Math.atan2(cross, dot);
  const phi0Target = iA.ang[0] + globalRot + wrapAngle(iB.ang[0] - (iA.ang[0] + globalRot));

  const phi = new Float64Array(m);
  const len = new Float64Array(m);
  phi[0] = iA.ang[0] + u * (phi0Target - iA.ang[0]);
  len[0] = iA.len[0] * (1 - u) + iB.len[0] * u;
  for (let k = 1; k < m; k++) {
    const turnK = iA.turns[k] * (1 - u) + iB.turns[k] * u;
    phi[k] = phi[k - 1] + turnK;
    len[k] = iA.len[k] * (1 - u) + iB.len[k] * u;
  }
  const finalLen = close ? closeEdgeLengths(len, phi) : len;
  const raw = new Array(n);
  raw[0] = [0, 0];
  for (let k = 0; k < n - 1; k++) {
    raw[k + 1] = [
      raw[k][0] + finalLen[k] * Math.cos(phi[k]),
      raw[k][1] + finalLen[k] * Math.sin(phi[k]),
    ];
  }
  const mode = anchor === null || anchor === undefined ? (close ? 'centroid' : 'start') : anchor;
  let refNow; let refTarget;
  if (mode === 'centroid') {
    refNow = centroid(raw);
    refTarget = [cA[0] * (1 - u) + cB[0] * u, cA[1] * (1 - u) + cB[1] * u];
  } else if (mode === 'start') {
    refNow = raw[0];
    refTarget = [A[0][0] * (1 - u) + B[0][0] * u, A[0][1] * (1 - u) + B[0][1] * u];
  } else if (Number.isInteger(mode) && mode >= 0 && mode < n) {
    refNow = raw[mode];
    refTarget = [A[mode][0] * (1 - u) + B[mode][0] * u, A[mode][1] * (1 - u) + B[mode][1] * u];
  } else {
    throw new RangeError(`morphOutline: anchor must be 'centroid', 'start', or a vertex index in 0..${n - 1}, got ${mode}`);
  }
  const dx = refTarget[0] - refNow[0]; const dy = refTarget[1] - refNow[1];
  return raw.map((p) => [p[0] + dx, p[1] + dy]);
}

/**
 * Intrinsic angle and edge-length shape morphing for equal or unequal-vertex outlines.
 *
 * Call as `morphOutline(a, b, u, opts)` for two outlines at `u` in `[0, 1]`, or as
 * `morphOutline(keys, v, opts)` for an array of two or more outlines at track value `v`.
 * Unlike `keyOutline`, outlines may differ in vertex count (aligned via `matchOutlines`)
 * and rotating shapes keep their size instead of shrinking linearly through the chord.
 */
function morphOutline(first, second, third, fourth) {
  const isKeyList = Array.isArray(first) && Array.isArray(first[0]) && Array.isArray(first[0][0]);
  let a; let b; let u; let opts;
  if (isKeyList) {
    const keys = first;
    if (keys.length < 2) throw new TypeError(`morphOutline: needs at least two key outlines, got ${keys.length}`);
    const v = second;
    opts = third === undefined ? {} : third;
    if (!Number.isFinite(v)) throw new TypeError(`morphOutline: v must be a finite number, got ${v}`);
    const last = keys.length - 1;
    const clamped = Math.max(0, Math.min(last, v));
    const k = Math.min(Math.floor(clamped), last - 1);
    a = keys[k]; b = keys[k + 1]; u = clamped - k;
  } else {
    if (Array.isArray(first) && first.length === 0 && (third === undefined || typeof third === 'object')) {
      throw new TypeError('morphOutline: needs at least two key outlines, got 0');
    }
    a = first; b = second; u = third;
    opts = fourth === undefined ? {} : fourth;
    if (!Number.isFinite(u)) throw new TypeError(`morphOutline: u must be a finite number, got ${u}`);
  }
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('morphOutline: options must be an object');
  }
  const { close = true, align = true, landmarks = null, cyclic = true, orient = null, anchor = null } = opts;
  if (typeof close !== 'boolean') throw new TypeError('morphOutline: close must be true or false');
  if (typeof align !== 'boolean') throw new TypeError('morphOutline: align must be true or false');
  const clampedU = Math.max(0, Math.min(1, u));
  if (!align) {
    const ca = cleanOutline('morphOutline', a, close);
    const cb = cleanOutline('morphOutline', b, close);
    if (ca.pts.length !== cb.pts.length) {
      throw new RangeError(`morphOutline: align: false requires equal vertex counts, got ${ca.pts.length} and ${cb.pts.length}`);
    }
    return morphMatched(ca.pts, cb.pts, clampedU, close, anchor);
  }
  const matched = matchOutlines(a, b, { close, landmarks, cyclic, orient });
  return morphMatched(matched.a, matched.b, clampedU, close, anchor);
}

function unitUp(who, up) {
  finitePoint(up, who);
  const len = Math.hypot(up[0], up[1]);
  if (!(len > 0) || !Number.isFinite(len)) throw new RangeError(`${who}: up must be a non-zero finite [x, y] vector`);
  return up[0] === 0 && up[1] === -1 ? [0, -1] : [up[0] / len, up[1] / len];
}

function levelChord(src, toS, toH, level) {
  const target = -level;
  const hits = [];
  for (let i = 0; i < src.length - 1; i++) {
    const a = src[i]; const b = src[i + 1];
    const ha = toH(a); const hb = toH(b);
    if (ha === target && hb === target) { hits.push([a[0], a[1]], [b[0], b[1]]); continue; }
    if ((target >= ha && target <= hb) || (target >= hb && target <= ha)) {
      hits.push(target === ha ? [a[0], a[1]] : target === hb ? [b[0], b[1]] : lerp2(a, b, (target - ha) / (hb - ha)));
    }
  }
  if (!hits.length) return null;
  hits.sort((p, q) => toS(p) - toS(q));
  return [[...hits[0]], [...hits[hits.length - 1]]];
}

/**
 * Place an object in exact contact with a polyline `curve` at `x` (a number or
 * `{ x }`), arc-length share `{ u }` in `[0, 1]`, or arc length `{ length }`.
 *
 * Returns `{ position, pitch, tangent, normal, contact, support, waterline }`:
 * - `span` bridges a rigid flat base across valleys and peaks on the upper
 *   convex support hull over `[x - span / 2, x + span / 2]`, never clipping
 *   interior vertices.
 * - `radius` rests a disc of that radius against segments and corners with
 *   zero penetration.
 * - `draft` sinks the origin into the surface and returns the `[left, right]`
 *   `waterline` chord on `curve`; an explicit `waterline` level intersects that
 *   plane with `curve`.
 * - `offset` shifts `position` along the outward `normal` (`up` defaults to
 *   `[0, -1]`, canvas up, in every mode, so `normal` faces it and
 *   `pitch = 0` on level ground whichever way the curve runs).
 */
function restOnCurve(curve, at, opts = {}) {
  const byObj = typeof at === 'object' && at !== null && !Array.isArray(at);
  const cfg = byObj ? { ...at, ...opts } : opts;
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new TypeError('restOnCurve: options must be an object');
  const { close = false, span = 0, radius = 0, draft = 0, offset = 0, waterline: waterLevel } = cfg;
  if (typeof close !== 'boolean') throw new TypeError('restOnCurve: close must be true or false');
  for (const [k, v] of [['span', span], ['radius', radius], ['draft', draft]]) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`restOnCurve: ${k} must be a finite number of 0 or more, got ${v}`);
  }
  if (!Number.isFinite(offset)) throw new RangeError(`restOnCurve: offset must be a finite number, got ${offset}`);
  if (waterLevel !== undefined && waterLevel !== null && !Number.isFinite(waterLevel)) {
    throw new RangeError(`restOnCurve: waterline must be a finite number or null, got ${waterLevel}`);
  }
  const xVal = typeof at === 'number' ? at : (byObj ? at.x : undefined);
  const uVal = byObj ? at.u : undefined;
  const lenVal = byObj ? at.length : undefined;
  if ([xVal !== undefined, uVal !== undefined, lenVal !== undefined].filter(Boolean).length !== 1) {
    throw new TypeError('restOnCurve: expected a finite x coordinate or one of { x, u, length }');
  }
  const coord = xVal !== undefined ? xVal : uVal !== undefined ? uVal : lenVal;
  if (!Number.isFinite(coord)) throw new TypeError(`restOnCurve: placement coordinate must be finite, got ${coord}`);
  if (!Array.isArray(curve)) throw new TypeError('restOnCurve: curve must be an array of [x, y] points');
  const src = [];
  for (const p of curve) {
    finitePoint(p, 'restOnCurve');
    const prev = src[src.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) src.push([p[0], p[1]]);
  }
  if (close && src.length > 2 && (src[0][0] !== src[src.length - 1][0] || src[0][1] !== src[src.length - 1][1])) {
    src.push([src[0][0], src[0][1]]);
  }
  if (src.length < 2) throw new RangeError('restOnCurve: needs at least two distinct points');

  const up = unitUp('restOnCurve', cfg.up === undefined ? [0, -1] : cfg.up);
  const right = [-up[1], up[0]];
  const stdUp = up[0] === 0 && up[1] === -1;
  const toS = stdUp ? (p) => p[0] : (p) => p[0] * right[0] + p[1] * right[1];
  const toH = stdUp ? (p) => -p[1] : (p) => p[0] * up[0] + p[1] * up[1];
  const fromSH = stdUp ? (s, h) => [s, -h] : (s, h) => [right[0] * s + up[0] * h, right[1] * s + up[1] * h];
  const explicitWater = waterLevel !== undefined && waterLevel !== null ? levelChord(src, toS, toH, waterLevel) : null;

  if (xVal === undefined) {
    // The normal faces `up`, and the tangent turns with it, so a line drawn
    // either way gives the same pitch.
    const facing = (tangent) => {
      const n = [tangent[1], -tangent[0]];
      return n[0] * up[0] + n[1] * up[1] < 0 ? { tangent: [-tangent[0], -tangent[1]], normal: [-n[0], -n[1]] } : { tangent, normal: n };
    };
    const run = [0];
    for (let i = 1; i < src.length; i++) run.push(run[i - 1] + Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1]));
    const total = run[run.length - 1];
    const atArc = (d) => {
      const q = close ? ((d % total) + total) % total : Math.min(total, Math.max(0, d));
      let i = 0;
      while (i < src.length - 2 && run[i + 1] < q) i++;
      const seg = run[i + 1] - run[i];
      const t = seg === 0 ? 0 : (q - run[i]) / seg;
      const point = t <= 0 ? [...src[i]] : t >= 1 ? [...src[i + 1]] : lerp2(src[i], src[i + 1], t);
      const dirOf = (k) => {
        const dx = src[k + 1][0] - src[k][0]; const dy = src[k + 1][1] - src[k][1];
        const l = Math.hypot(dx, dy) || 1;
        return [dx / l, dy / l];
      };
      let tangent = dirOf(i);
      if (t >= 1 && i + 1 < src.length - 1) {
        const next = dirOf(i + 1);
        const sx = tangent[0] + next[0]; const sy = tangent[1] + next[1];
        const sl = Math.hypot(sx, sy);
        if (sl > 0) tangent = [sx / sl, sy / sl];
      }
      return { point, ...facing(tangent) };
    };
    const d0 = uVal !== undefined ? Math.min(1, Math.max(0, uVal)) * total : Math.min(total, Math.max(0, lenVal));
    const base = atArc(d0);
    let { point: contact, tangent, normal } = base;
    let support = [[...contact], [...contact]];
    const halfW = draft > 0
      ? (span > 0 ? span / 2 : radius > 0 && draft < 2 * radius ? Math.sqrt(draft * (2 * radius - draft)) : 0)
      : span / 2;
    if (halfW > 0) {
      const pL = atArc(d0 - halfW).point; const pR = atArc(d0 + halfW).point;
      const dx = pR[0] - pL[0]; const dy = pR[1] - pL[1]; const len = Math.hypot(dx, dy);
      if (len > 0) {
        ({ tangent, normal } = facing([dx / len, dy / len]));
        contact = lerp2(pL, pR, 0.5);
        support = tangent[0] * (pR[0] - pL[0]) + tangent[1] * (pR[1] - pL[1]) >= 0 ? [pL, pR] : [pR, pL];
      }
    }
    if (radius > 0 && draft === 0) {
      // Lift the disc's centre along the normal past every place it would
      // overlap the curve: each segment's capsule of `radius` cuts that line in
      // one interval of heights, and the centre stops at the end of the last
      // interval it is pushed into, where it touches.
      const base0 = contact;
      const cuts = [];
      for (let i = 0; i < src.length - 1; i++) {
        const a = src[i]; const b = src[i + 1];
        const px = base0[0] - a[0]; const py = base0[1] - a[1];
        const dx = b[0] - a[0]; const dy = b[1] - a[1]; const L = Math.hypot(dx, dy);
        let lo = Infinity; let hi = -Infinity;
        for (const e of [a, b]) {
          const ex = e[0] - base0[0]; const ey = e[1] - base0[1];
          const along = ex * normal[0] + ey * normal[1];
          const q = radius * radius - (ex * ex + ey * ey - along * along);
          if (q >= 0) { const r = Math.sqrt(q); lo = Math.min(lo, along - r); hi = Math.max(hi, along + r); }
        }
        if (L > 0) {
          const ux = dx / L; const uy = dy / L;
          // The band 0 <= along-segment <= L and |across| <= radius, cut by the line.
          let h0 = -Infinity; let h1 = Infinity;
          for (const [p0, k, lim0, lim1] of [[px * ux + py * uy, normal[0] * ux + normal[1] * uy, 0, L], [px * -uy + py * ux, normal[0] * -uy + normal[1] * ux, -radius, radius]]) {
            if (k === 0) { if (p0 < lim0 || p0 > lim1) { h0 = Infinity; h1 = -Infinity; } continue; }
            const t0 = (lim0 - p0) / k; const t1 = (lim1 - p0) / k;
            h0 = Math.max(h0, Math.min(t0, t1)); h1 = Math.min(h1, Math.max(t0, t1));
          }
          if (h0 <= h1) { lo = Math.min(lo, h0); hi = Math.max(hi, h1); }
        }
        if (lo < hi) cuts.push([lo, hi]);
      }
      let lift = 0;
      for (let moved = true; moved;) {
        moved = false;
        for (const [lo, hi] of cuts) if (lo < lift && lift < hi) { lift = hi; moved = true; }
      }
      const centre = [base0[0] + normal[0] * lift, base0[1] + normal[1] * lift];
      const touches = [];
      for (let i = 0; i < src.length - 1; i++) {
        const c = closestPointOnSegment(centre, src[i], src[i + 1]);
        if (c.distance <= radius * (1 + 1e-9) && !touches.some((p) => Math.hypot(p[0] - c.point[0], p[1] - c.point[1]) <= 1e-7 * Math.max(1, radius))) touches.push(c.point);
      }
      touches.sort((p, q) => (p[0] - q[0]) * tangent[0] + (p[1] - q[1]) * tangent[1]);
      if (touches.length >= 2) {
        const pL = touches[0]; const pR = touches[touches.length - 1];
        const dx = pR[0] - pL[0]; const dy = pR[1] - pL[1]; const len = Math.hypot(dx, dy);
        ({ tangent, normal } = facing([dx / len, dy / len]));
        support = [pL, pR];
        contact = lerp2(pL, pR, 0.5);
      } else if (touches.length === 1) {
        const nx = centre[0] - touches[0][0]; const ny = centre[1] - touches[0][1]; const len = Math.hypot(nx, ny);
        if (len > 0) { normal = [nx / len, ny / len]; tangent = [-normal[1], normal[0]]; }
        contact = touches[0];
        support = [[...contact], [...contact]];
      }
      const position = [centre[0] + normal[0] * offset, centre[1] + normal[1] * offset];
      return { position, pitch: Math.atan2(tangent[1], tangent[0]), tangent, normal, contact, support, waterline: explicitWater };
    }
    const waterline = explicitWater !== null ? explicitWater : (draft > 0 ? [[...support[0]], [...support[1]]] : null);
    const shift = radius - draft + offset;
    const position = [contact[0] + normal[0] * shift, contact[1] + normal[1] * shift];
    return { position, pitch: Math.atan2(tangent[1], tangent[0]), tangent, normal, contact, support, waterline };
  }

  let sMin = Infinity; let sMax = -Infinity;
  for (const p of src) { const s = toS(p); if (s < sMin) sMin = s; if (s > sMax) sMax = s; }
  const s0 = Math.min(sMax, Math.max(sMin, xVal));

  const sampleAtS = (s) => {
    const hits = [];
    for (let i = 0; i < src.length - 1; i++) {
      const a = src[i]; const b = src[i + 1];
      const as = toS(a); const bs = toS(b); const ah = toH(a); const bh = toH(b);
      if (as === bs) {
        if (s === as) hits.push({ point: ah >= bh ? [...a] : [...b], h: Math.max(ah, bh), vert: true, ts: 0, th: 1 });
        continue;
      }
      if ((s >= as && s <= bs) || (s >= bs && s <= as)) {
        const t = (s - as) / (bs - as);
        const h = s === as ? ah : s === bs ? bh : ah * (1 - t) + bh * t;
        const point = s === as ? [...a] : s === bs ? [...b] : fromSH(s, h);
        const ds = Math.abs(bs - as); const dh = bs >= as ? bh - ah : ah - bh;
        const len = Math.hypot(ds, dh);
        hits.push({ point, h, vert: false, ts: ds / len, th: dh / len });
      }
    }
    let maxH = -Infinity;
    for (const r of hits) if (r.h > maxH) maxH = r.h;
    const tol = 1e-12 * Math.max(1, Math.abs(maxH));
    const top = hits.filter((r) => r.h >= maxH - tol);
    const nonVert = top.filter((r) => !r.vert);
    const chosen = nonVert.length ? nonVert : top;
    let ts = 0; let th = 0;
    for (const r of chosen) { ts += r.ts; th += r.th; }
    const len = Math.hypot(ts, th) || 1;
    return { point: chosen[0].point, s, h: chosen[0].h, ts: ts / len, th: th / len };
  };

  let contact; let support; let ts; let th; let shift = offset;

  if (draft > 0) {
    const halfW = span > 0 ? span / 2 : (radius > 0 && draft < 2 * radius ? Math.sqrt(draft * (2 * radius - draft)) : 0);
    const sL = Math.max(sMin, s0 - halfW); const sR = Math.min(sMax, s0 + halfW);
    if (halfW > 0 && sR > sL) {
      const left = sampleAtS(sL); const rightPt = sampleAtS(sR);
      const ds = rightPt.s - left.s; const dh = rightPt.h - left.h; const len = Math.hypot(ds, dh) || 1;
      ts = ds / len; th = dh / len;
      const u = (s0 - sL) / (sR - sL);
      contact = u === 0 ? left.point : u === 1 ? rightPt.point : lerp2(left.point, rightPt.point, u);
      support = [[...left.point], [...rightPt.point]];
    } else {
      const hit = sampleAtS(s0);
      contact = hit.point; support = [[...contact], [...contact]]; ts = hit.ts; th = hit.th;
    }
    shift = (radius > 0 ? radius - draft : -draft) + offset;
  } else if (radius > 0) {
    const cands = [];
    for (let i = 0; i < src.length - 1; i++) {
      const a = src[i]; const b = src[i + 1];
      const as = toS(a); const ah = toH(a); const bs = toS(b); const bh = toH(b);
      for (const [es, eh, ep] of [[as, ah, a], [bs, bh, b]]) {
        if (Math.abs(s0 - es) <= radius) {
          cands.push({ h: eh + Math.sqrt(Math.max(0, radius * radius - (s0 - es) ** 2)), cs: es, ch: eh, pt: [...ep] });
        }
      }
      if (as !== bs) {
        const ds = bs - as; const dh = bh - ah; const len = Math.hypot(ds, dh);
        const ux = Math.abs(ds) / len; const uy = (ds > 0 ? dh : -dh) / len;
        const cs = s0 + uy * radius;
        const t = (cs - as) / ds;
        if (t > 0 && t < 1) {
          const ch = ah + dh * t;
          cands.push({ h: ch + ux * radius, cs, ch, pt: fromSH(cs, ch) });
        }
      }
    }
    let bestH = -Infinity;
    for (const c of cands) if (c.h > bestH) bestH = c.h;
    const tol = 1e-9 * Math.max(1, radius, Math.abs(bestH));
    const touches = [];
    for (const c of cands.filter((x) => x.h >= bestH - tol).sort((p, q) => p.cs - q.cs)) {
      const prev = touches[touches.length - 1];
      if (!prev || Math.hypot(c.cs - prev.cs, c.ch - prev.ch) > 1e-7 * Math.max(1, radius)) touches.push(c);
    }
    if (touches.length >= 2) {
      const cL = touches[0]; const cR = touches[touches.length - 1];
      support = [cL.pt, cR.pt];
      contact = lerp2(cL.pt, cR.pt, 0.5);
      const ds = cR.cs - cL.cs; const dh = cR.ch - cL.ch; const len = Math.hypot(ds, dh) || 1;
      ts = ds / len; th = dh / len;
    } else {
      const c0 = touches[0];
      support = [[...c0.pt], [...c0.pt]];
      contact = [...c0.pt];
      const ns = s0 - c0.cs; const nh = bestH - c0.ch; const len = Math.hypot(ns, nh) || 1;
      ts = nh / len; th = -ns / len;
    }
    const centre = fromSH(s0, bestH);
    const tangent = fromSH(ts, th);
    const normal = fromSH(-th, ts);
    const position = [centre[0] + normal[0] * offset, centre[1] + normal[1] * offset];
    return { position, pitch: Math.atan2(tangent[1], tangent[0]), tangent, normal, contact, support, waterline: explicitWater };
  } else if (span > 0 && sMax > sMin) {
    const sL = Math.max(sMin, s0 - span / 2); const sR = Math.min(sMax, s0 + span / 2);
    if (sR > sL) {
      const raw = [sampleAtS(sL), sampleAtS(s0), sampleAtS(sR)];
      for (const p of src) {
        const s = toS(p);
        if (s > sL && s < sR) raw.push({ s, h: toH(p), point: [...p] });
      }
      raw.sort((a, b) => a.s - b.s || b.h - a.h);
      const pts = [];
      for (const r of raw) if (!pts.length || r.s > pts[pts.length - 1].s) pts.push(r);
      const hull = [];
      for (const c of pts) {
        while (hull.length >= 2) {
          const p = hull[hull.length - 2]; const q = hull[hull.length - 1];
          if ((q.s - p.s) * (c.h - p.h) - (q.h - p.h) * (c.s - p.s) >= 0) hull.pop();
          else break;
        }
        hull.push(c);
      }
      const peak = hull.findIndex((p, k) => k > 0 && k < hull.length - 1 && p.s === s0);
      if (peak > 0) {
        const p = hull[peak - 1]; const q = hull[peak]; const r = hull[peak + 1];
        const l1 = Math.hypot(q.s - p.s, q.h - p.h) || 1;
        const l2 = Math.hypot(r.s - q.s, r.h - q.h) || 1;
        const sx = (q.s - p.s) / l1 + (r.s - q.s) / l2;
        const sy = (q.h - p.h) / l1 + (r.h - q.h) / l2;
        const sl = Math.hypot(sx, sy) || 1;
        ts = sx / sl; th = sy / sl;
        contact = [...q.point];
        support = [[...contact], [...contact]];
      } else {
        let k = 0;
        while (k < hull.length - 2 && s0 > hull[k + 1].s) k++;
        const a = hull[k]; const b = hull[Math.min(k + 1, hull.length - 1)];
        const u = b.s === a.s ? 0 : (s0 - a.s) / (b.s - a.s);
        contact = u === 0 ? [...a.point] : u === 1 ? [...b.point] : lerp2(a.point, b.point, u);
        support = [[...a.point], [...b.point]];
        const ds = b.s - a.s; const dh = b.h - a.h; const len = Math.hypot(ds, dh) || 1;
        ts = ds / len; th = dh / len;
      }
    } else {
      const hit = sampleAtS(s0);
      contact = hit.point; support = [[...contact], [...contact]]; ts = hit.ts; th = hit.th;
    }
  } else {
    const hit = sampleAtS(s0);
    contact = hit.point; support = [[...contact], [...contact]]; ts = hit.ts; th = hit.th;
  }

  const tangent = fromSH(ts, th);
  const normal = fromSH(-th, ts);
  const waterline = explicitWater !== null ? explicitWater : (draft > 0 ? [[...support[0]], [...support[1]]] : null);
  const position = [contact[0] + normal[0] * shift, contact[1] + normal[1] * shift];
  return { position, pitch: Math.atan2(tangent[1], tangent[0]), tangent, normal, contact, support, waterline };
}

function isBox2d(v) {
  return (Array.isArray(v) && v.length === 4)
    || (typeof v === 'object' && v !== null && !Array.isArray(v) && 'w' in v && 'h' in v);
}

function readSpan1d(who, v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new TypeError(`${who}: expected a finite number, got ${v}`);
    return { lo: v, hi: v, kind: 'scalar' };
  }
  if (!Array.isArray(v) || v.length !== 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) {
    throw new TypeError(`${who}: expected a finite [lo, hi] interval`);
  }
  if (v[1] < v[0]) throw new RangeError(`${who}: interval [${v[0]}, ${v[1]}] has hi < lo`);
  return { lo: v[0], hi: v[1], kind: 'span' };
}

function readBox2d(who, v, allowPoint = false) {
  if (allowPoint && Array.isArray(v) && v.length === 2) {
    finitePoint(v, who);
    return { x0: v[0], y0: v[1], x1: v[0], y1: v[1], kind: 'point', raw: v };
  }
  if (Array.isArray(v) && v.length === 4) {
    if (!v.every(Number.isFinite)) throw new TypeError(`${who}: box [x0, y0, x1, y1] must hold finite numbers`);
    if (v[2] < v[0] || v[3] < v[1]) throw new RangeError(`${who}: box [${v.join(', ')}] has x1 < x0 or y1 < y0`);
    return { x0: v[0], y0: v[1], x1: v[2], y1: v[3], kind: 'array', raw: v };
  }
  if (typeof v === 'object' && v !== null && !Array.isArray(v) && Number.isFinite(v.w) && Number.isFinite(v.h)) {
    const x = v.x === undefined ? 0 : v.x;
    const y = v.y === undefined ? 0 : v.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError(`${who}: box x and y must be finite numbers`);
    if (v.w < 0 || v.h < 0) throw new RangeError(`${who}: box w and h must be 0 or more, got ${v.w} x ${v.h}`);
    return { x0: x, y0: y, x1: x + v.w, y1: y + v.h, kind: 'object', raw: v };
  }
  throw new TypeError(`${who}: expected a 2D box [x0, y0, x1, y1] or { x?, y?, w, h }${allowPoint ? ', or [x, y]' : ''}`);
}

function writeBox2d(parsed, x0, y0, x1, y1) {
  if (parsed.kind === 'point') return [x0, y0];
  if (parsed.kind === 'array') return [x0, y0, x1, y1];
  return { ...parsed.raw, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function pad1d(who, pad) {
  const p = Array.isArray(pad) ? pad : [pad, pad];
  if (p.length !== 2 || !p.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
    throw new RangeError(`${who}: pad must be a finite non-negative number or [left, right]`);
  }
  return p;
}

function pad2d(who, pad) {
  const p = typeof pad === 'number' ? [pad, pad, pad, pad]
    : Array.isArray(pad) && pad.length === 2 ? [pad[0], pad[1], pad[0], pad[1]]
      : pad;
  if (!Array.isArray(p) || p.length !== 4 || !p.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
    throw new RangeError(`${who}: pad must be a finite non-negative number, [px, py], or [left, top, right, bottom]`);
  }
  return p;
}

function inner1d(lo, hi, pL, pR) {
  if (lo + pL <= hi - pR) return [lo + pL, hi - pR];
  const m = (lo + pL + (hi - pR)) / 2;
  return [m, m];
}

function inner2d(b, pad) {
  const [ix0, ix1] = inner1d(b.x0, b.x1, pad[0], pad[2]);
  const [iy0, iy1] = inner1d(b.y0, b.y1, pad[1], pad[3]);
  return [ix0, iy0, ix1, iy1];
}

function alignShare(who, align) {
  if (align === 'start') return 0;
  if (align === 'center' || align === 'middle') return 0.5;
  if (align === 'end') return 1;
  if (typeof align === 'number' && Number.isFinite(align) && align >= 0 && align <= 1) return align;
  throw new RangeError(`${who}: align must be in [0, 1] or 'start' | 'center' | 'end', got ${align}`);
}

/**
 * Constrain a 1D scalar/interval `[lo, hi]` inside `bounds` `[lo, hi]`, or a 2D
 * point/box (`[x0, y0, x1, y1]` or `{ x?, y?, w, h }`, including `piece.size`,
 * `state.box` and `clock.box`) inside a 2D `bounds` box, with optional `pad`.
 * Oversized 2D boxes shrink uniformly about their centre when `shrink` is true,
 * preserving their `w / h` aspect ratio.
 */
function within(item, bounds, { pad = 0, shrink = true } = {}) {
  if (typeof shrink !== 'boolean') throw new TypeError('within: shrink must be true or false');
  if (isBox2d(bounds)) {
    const b = readBox2d('within', bounds, false);
    const a = readBox2d('within', item, true);
    const [ix0, iy0, ix1, iy1] = inner2d(b, pad2d('within', pad));
    if (a.kind === 'point') return [Math.min(ix1, Math.max(ix0, a.x0)), Math.min(iy1, Math.max(iy0, a.y0))];
    const availW = ix1 - ix0; const availH = iy1 - iy0;
    let w = a.x1 - a.x0; let h = a.y1 - a.y0;
    let cx = (a.x0 + a.x1) / 2; let cy = (a.y0 + a.y1) / 2;
    if (shrink && (w > availW || h > availH)) {
      const s = Math.min(w > 0 ? availW / w : 1, h > 0 ? availH / h : 1);
      w *= s; h *= s;
    }
    const clampSpan = (pos, size, lo, hi) => (size > hi - lo ? (lo + hi - size) / 2 : Math.min(hi - size, Math.max(lo, pos)));
    const x0 = clampSpan(cx - w / 2, w, ix0, ix1);
    const y0 = clampSpan(cy - h / 2, h, iy0, iy1);
    return writeBox2d(a, x0, y0, x0 + w, y0 + h);
  }
  const b = readSpan1d('within', bounds);
  if (b.kind !== 'span') throw new TypeError('within: bounds must be [lo, hi] or a 2D box');
  const [pL, pR] = pad1d('within', pad);
  const [ilo, ihi] = inner1d(b.lo, b.hi, pL, pR);
  const a = readSpan1d('within', item);
  if (a.kind === 'scalar') return Math.min(ihi, Math.max(ilo, a.lo));
  const w = a.hi - a.lo;
  if (w > ihi - ilo) return shrink ? [ilo, ihi] : [(ilo + ihi - w) / 2, (ilo + ihi + w) / 2];
  if (a.lo < ilo) return [ilo, ilo + w];
  if (a.hi > ihi) return [ihi - w, ihi];
  return [a.lo, a.hi];
}

function projSpan(b, ax) {
  const c0 = b.x0 * ax[0] + b.y0 * ax[1];
  const c1 = b.x1 * ax[0] + b.y0 * ax[1];
  const c2 = b.x1 * ax[0] + b.y1 * ax[1];
  const c3 = b.x0 * ax[0] + b.y1 * ax[1];
  return [Math.min(c0, c1, c2, c3), Math.max(c0, c1, c2, c3)];
}

/**
 * Keep `item` at least `gap` above `reference` (or at exact `gap` when
 * `exact: true`). In 2D (`reference` a 2D box or a polyline curve), "above"
 * follows `up` (default `[0, -1]`, canvas up, so `item` sits at smaller `y`
 * above a box or clears every vertex of a curve across `item`'s width). In 1D
 * (`[lo, hi]` or numbers), `dir: 1` (default) places `item >= reference + gap`
 * and `dir: -1` places `item <= reference - gap`.
 */
function above(item, reference, { gap = 0, align = null, exact = false, up = [0, -1], dir = 1 } = {}) {
  if (!Number.isFinite(gap)) throw new RangeError(`above: gap must be finite, got ${gap}`);
  if (typeof exact !== 'boolean') throw new TypeError('above: exact must be true or false');
  const refCurve = Array.isArray(reference) && reference.length > 0 && Array.isArray(reference[0]);
  if (refCurve || isBox2d(reference) || isBox2d(item)) {
    const u = unitUp('above', up);
    const right = [-u[1], u[0]];
    const a = readBox2d('above', item, true);
    let { x0, y0, x1, y1 } = a;
    let refMaxH;
    if (refCurve) {
      const [sLo, sHi] = projSpan(a, right);
      // The highest point of the curve across the item's whole span: every
      // vertex inside it and the curve's height where it crosses either edge.
      reference.forEach((p) => finitePoint(p, 'above'));
      const sOf = (p) => p[0] * right[0] + p[1] * right[1]; const hOf = (p) => p[0] * u[0] + p[1] * u[1];
      refMaxH = -Infinity;
      for (let i = 0; i < reference.length; i++) {
        const p = reference[i]; const sp = sOf(p);
        if (sp >= sLo && sp <= sHi) refMaxH = Math.max(refMaxH, hOf(p));
        if (i === 0) continue;
        const q = reference[i - 1]; const sq = sOf(q);
        for (const s of [sLo, sHi]) {
          if (sp !== sq && s >= Math.min(sp, sq) && s <= Math.max(sp, sq)) {
            const t = (s - sq) / (sp - sq);
            refMaxH = Math.max(refMaxH, hOf(q) + (hOf(p) - hOf(q)) * t);
          }
        }
      }
      if (refMaxH === -Infinity) {
        // The curve lies wholly to one side of the item: its nearest vertex counts.
        const gapOf = (p) => Math.max(sLo - sOf(p), sOf(p) - sHi);
        const nearest = reference.reduce((best, p) => (gapOf(p) < gapOf(best) ? p : best));
        refMaxH = hOf(nearest);
      }
    } else {
      const r = readBox2d('above', reference, true);
      if (align !== null && align !== undefined) {
        const share = alignShare('above', align);
        const [iLo, iHi] = projSpan(a, right);
        const [rLo, rHi] = projSpan(r, right);
        const ds = (rLo + ((rHi - rLo) - (iHi - iLo)) * share) - iLo;
        x0 += right[0] * ds; x1 += right[0] * ds;
        y0 += right[1] * ds; y1 += right[1] * ds;
      }
      refMaxH = projSpan(r, u)[1];
    }
    const delta = refMaxH + gap - projSpan({ x0, y0, x1, y1 }, u)[0];
    if (exact || delta > 0) {
      x0 += u[0] * delta; x1 += u[0] * delta;
      y0 += u[1] * delta; y1 += u[1] * delta;
    }
    return writeBox2d(a, x0, y0, x1, y1);
  }
  if (dir !== 1 && dir !== -1) throw new RangeError(`above: dir must be 1 or -1, got ${dir}`);
  const a = readSpan1d('above', item);
  const r = readSpan1d('above', reference);
  const w = a.hi - a.lo;
  if (dir === 1) {
    const lo = exact || a.lo < r.hi + gap ? r.hi + gap : a.lo;
    return a.kind === 'scalar' ? lo : [lo, lo + w];
  }
  const hi = exact || a.hi > r.lo - gap ? r.lo - gap : a.hi;
  return a.kind === 'scalar' ? hi : [hi - w, hi];
}

function pushLeft(limit, size, gap) {
  let x = (limit - gap) - size;
  for (let k = 0; k < 4 && (limit - (x + size) < gap || (gap === 0 && x + size > limit)); k++) {
    x -= Number.EPSILON * Math.max(1, Math.abs(limit), Math.abs(x), Math.abs(size));
  }
  return x;
}

function pushRight(limit, gap) {
  let x = limit + gap;
  for (let k = 0; k < 4 && x - limit < gap; k++) x += Number.EPSILON * Math.max(1, Math.abs(limit), Math.abs(x));
  return x;
}

/**
 * Shift `item` by the smallest Euclidean displacement so it clears one or more
 * `obstacles` by at least `gap` (default `0`), optionally constrained inside
 * `bounds` (with `pad`) and locked on `'x'` or `'y'`. Works on 1D scalars and
 * `[lo, hi]` intervals or 2D points and boxes; `obstacles` is one of them or a
 * list of any length. Throws when no place it tries clears every obstacle.
 */
function clearOf(item, obstacles, { gap = 0, bounds = null, pad = 0, lock = null } = {}) {
  if (!Number.isFinite(gap) || gap < 0) throw new RangeError(`clearOf: gap must be a finite number of 0 or more, got ${gap}`);
  if (lock !== null && lock !== 'x' && lock !== 'y') throw new RangeError(`clearOf: lock must be null, 'x' or 'y', got ${lock}`);
  const has2dBounds = bounds !== null && bounds !== undefined && isBox2d(bounds);
  // A list holds arrays or boxes; a flat array of numbers is one interval or one box.
  const isList = Array.isArray(obstacles) && obstacles.length > 0 && typeof obstacles[0] === 'object' && obstacles[0] !== null;
  const list2d = isList && isBox2d(obstacles[0]);
  const single2d = !isList && isBox2d(obstacles);
  const emptyList = Array.isArray(obstacles) && obstacles.length === 0;

  if (!has2dBounds && !isBox2d(item) && !list2d && !single2d) {
    const single1d = typeof obstacles === 'number' || (Array.isArray(obstacles) && obstacles.length === 2 && typeof obstacles[0] === 'number');
    if (!single1d && !emptyList && !(Array.isArray(obstacles) && obstacles.every((o) => typeof o === 'number' || Array.isArray(o)))) {
      throw new TypeError('clearOf: obstacles must be intervals or 2D boxes');
    }
    const orig1d = readSpan1d('clearOf', item);
    const obs2d = (single1d ? [obstacles] : obstacles).map((o) => {
      const s = readSpan1d('clearOf', o);
      return [s.lo, -1e9, s.hi, 1e9];
    });
    const b2d = bounds === null || bounds === undefined ? null : (() => {
      const b = readSpan1d('clearOf', bounds);
      if (b.kind !== 'span') throw new TypeError('clearOf: 1D bounds must be [lo, hi]');
      const [pL, pR] = pad1d('clearOf', pad);
      const [ilo, ihi] = inner1d(b.lo, b.hi, pL, pR);
      return [ilo, -1e9, ihi, 1e9];
    })();
    let solved;
    try {
      solved = clearOf(orig1d.kind === 'scalar' ? [orig1d.lo, 0] : [orig1d.lo, -1, orig1d.hi, 1], obs2d, { gap, bounds: b2d, lock: 'y' });
    } catch (e) {
      if (!e.noRoom) throw e;
      throw new RangeError(`clearOf: no place inside the bounds clears every obstacle by the gap; got ${orig1d.kind === 'scalar' ? orig1d.lo : `[${orig1d.lo}, ${orig1d.hi}]`} with gap ${gap} among ${obs2d.length} obstacle(s) in [${b2d[0]}, ${b2d[2]}]`);
    }
    return orig1d.kind === 'scalar' ? solved[0] : [solved[0], solved[2]];
  }

  if (!Array.isArray(obstacles) && !single2d) throw new TypeError('clearOf: obstacles must be a 2D box or an array of 2D boxes');
  const obsList = (single2d ? [obstacles] : obstacles).map((o) => readBox2d('clearOf', o, true));
  const orig = readBox2d('clearOf', item, true);
  let a = orig;
  let minX = -Infinity; let minY = -Infinity; let maxX = Infinity; let maxY = Infinity;
  if (bounds !== null && bounds !== undefined) {
    const fitted = readBox2d('clearOf', within(item, bounds, { pad }), true);
    const [ix0, iy0, ix1, iy1] = inner2d(readBox2d('clearOf', bounds, false), pad2d('clearOf', pad));
    a = { ...a, x0: fitted.x0, y0: fitted.y0, x1: fitted.x1, y1: fitted.y1 };
    minX = ix0; minY = iy0; maxX = Math.max(ix0, ix1 - (a.x1 - a.x0)); maxY = Math.max(iy0, iy1 - (a.y1 - a.y0));
  }
  const w = a.x1 - a.x0; const h = a.y1 - a.y0;
  const fx0 = Math.min(maxX, Math.max(minX, a.x0));
  const fy0 = Math.min(maxY, Math.max(minY, a.y0));
  if (!obsList.length) return writeBox2d(a, fx0, fy0, fx0 + w, fy0 + h);

  const penAt = (x, y) => {
    let worst = 0;
    for (const o of obsList) {
      let pen = 0;
      if (gap === 0) {
        if (w === 0 && h === 0) {
          if (x > o.x0 && x < o.x1 && y > o.y0 && y < o.y1) pen = Math.min(x - o.x0, o.x1 - x, y - o.y0, o.y1 - y);
        } else if (x < o.x1 && x + w > o.x0 && y < o.y1 && y + h > o.y0) {
          pen = Math.min(o.x1 - x, x + w - o.x0, o.y1 - y, y + h - o.y0);
        }
      } else {
        const dx = Math.max(0, o.x0 - (x + w), x - o.x1);
        const dy = Math.max(0, o.y0 - (y + h), y - o.y1);
        const sep = Math.hypot(dx, dy);
        if (sep < gap) pen = (gap - sep) + (dx === 0 && dy === 0 ? Math.max(0, Math.min(o.x1 - x, x + w - o.x0, o.y1 - y, y + h - o.y0)) : 0);
      }
      if (pen > worst) worst = pen;
    }
    return worst;
  };

  if (penAt(fx0, fy0) === 0) return writeBox2d(a, fx0, fy0, fx0 + w, fy0 + h);

  const clampX = (x) => (lock === 'x' ? fx0 : Math.min(maxX, Math.max(minX, x)));
  const clampY = (y) => (lock === 'y' ? fy0 : Math.min(maxY, Math.max(minY, y)));
  const xs = new Set([fx0]); const ys = new Set([fy0]);
  if (Number.isFinite(minX)) { xs.add(clampX(minX)); xs.add(clampX(maxX)); }
  if (Number.isFinite(minY)) { ys.add(clampY(minY)); ys.add(clampY(maxY)); }
  for (const o of obsList) {
    xs.add(clampX(pushLeft(o.x0, w, gap))); xs.add(clampX(pushRight(o.x1, gap)));
    ys.add(clampY(pushLeft(o.y0, h, gap))); ys.add(clampY(pushRight(o.y1, gap)));
  }

  let bestX = fx0; let bestY = fy0; let bestPen = penAt(fx0, fy0); let bestDist = Math.hypot(fx0 - orig.x0, fy0 - orig.y0);
  const consider = (cx, cy) => {
    const pen = penAt(cx, cy); const dist = Math.hypot(cx - orig.x0, cy - orig.y0);
    if ((bestPen > 0 && pen === 0)
      || (pen === 0 && bestPen === 0 && (dist < bestDist - 1e-12 || (Math.abs(dist - bestDist) <= 1e-12 && (cy < bestY || (cy === bestY && cx < bestX)))))
      || (pen > 0 && bestPen > 0 && (pen < bestPen - 1e-12 || (Math.abs(pen - bestPen) <= 1e-12 && dist < bestDist)))) {
      bestX = cx; bestY = cy; bestPen = pen; bestDist = dist;
    }
  };
  for (const cx of xs) for (const cy of ys) consider(cx, cy);
  if (gap > 0 && lock === null) {
    for (const o of obsList) {
      for (const [kx, sx, ky, sy] of [[o.x0 - w, -1, o.y0 - h, -1], [o.x1, 1, o.y0 - h, -1], [o.x0 - w, -1, o.y1, 1], [o.x1, 1, o.y1, 1]]) {
        const dx = orig.x0 - kx; const dy = orig.y0 - ky;
        if (dx * sx > 0 && dy * sy > 0) {
          const len = Math.hypot(dx, dy); const r = gap * (1 + 4 * Number.EPSILON);
          consider(clampX(kx + (dx / len) * r), clampY(ky + (dy / len) * r));
        }
      }
    }
  }
  if (bestPen > 0) {
    const where = Number.isFinite(minX) ? ` inside [${minX}, ${minY}, ${maxX + w}, ${maxY + h}]` : '';
    const e = new RangeError(`clearOf: no place${where} clears every obstacle by the gap${lock ? ` with ${lock} locked` : ''}; got a ${w} x ${h} item at [${orig.x0}, ${orig.y0}] with gap ${gap} among ${obsList.length} obstacle(s)`);
    e.noRoom = true;
    throw e;
  }
  return writeBox2d(a, bestX, bestY, bestX + w, bestY + h);
}

function distribute1d(widths, ilo, ihi, { mode, gap, minGap, align, shrink }) {
  const n = widths.length;
  if (n === 0) return [];
  const span = Math.max(0, ihi - ilo);
  const sumW = widths.reduce((s, v) => s + v, 0);
  if (gap !== undefined) {
    const need = sumW + gap * Math.max(0, n - 1);
    const k = shrink && need > span && need > 0 ? span / need : 1;
    const ws = widths.map((w) => w * k);
    const g = gap * k;
    const total = ws.reduce((s, v) => s + v, 0) + g * Math.max(0, n - 1);
    let pos = ilo + (span - total) * align;
    return ws.map((w) => { const r = [pos, pos + w]; pos += w + g; return r; });
  }
  const slots = mode === 'between' ? Math.max(0, n - 1) : mode === 'around' ? n : n + 1;
  const need = sumW + minGap * slots;
  const k = shrink && need > span && need > 0 ? span / need : 1;
  const ws = widths.map((w) => w * k);
  const used = ws.reduce((s, v) => s + v, 0);
  if (n === 1 && mode === 'between') {
    const start = ilo + (span - ws[0]) * align;
    return [[start, start + ws[0]]];
  }
  const g = slots > 0 ? (span - used) / slots : 0;
  let pos = ilo + (mode === 'between' ? 0 : mode === 'around' ? g / 2 : g);
  return ws.map((w, i) => {
    const end = mode === 'between' && i === n - 1 && used <= span ? ihi : pos + w;
    const r = [pos, end];
    pos += w + g;
    return r;
  });
}

/**
 * Distribute 1D intervals/widths/counts across `[lo, hi]`, or 2D boxes across a
 * 2D `bounds` box (`axis: 'x' | 'y' | 'grid'`, `mode: 'between' | 'around' |
 * 'even'`, or fixed `gap`). In 2D, oversized rows, columns or grids scale items
 * by one uniform factor when `shrink` is true, keeping every item's `w / h`
 * aspect ratio invariant across responsive boxes and `reframe` transitions.
 */
function distribute(items, bounds, {
  axis = 'x', mode = 'between', gap, minGap = 0, pad = 0, align = 0.5, cols = null, size, shrink = true,
} = {}) {
  if (!['between', 'around', 'even'].includes(mode)) {
    throw new RangeError(`distribute: mode must be 'between', 'around' or 'even', got ${mode}`);
  }
  if (gap !== undefined && (!Number.isFinite(gap) || gap < 0)) {
    throw new RangeError(`distribute: gap must be a finite number of 0 or more, got ${gap}`);
  }
  if (!Number.isFinite(minGap) || minGap < 0) {
    throw new RangeError(`distribute: minGap must be a finite number of 0 or more, got ${minGap}`);
  }
  if (typeof shrink !== 'boolean') throw new TypeError('distribute: shrink must be true or false');
  const share = alignShare('distribute', align);

  if (isBox2d(bounds)) {
    if (!['x', 'y', 'grid'].includes(axis)) {
      throw new RangeError(`distribute: axis must be 'x', 'y' or 'grid', got ${axis}`);
    }
    if (cols !== null && (!Number.isInteger(cols) || cols < 1)) {
      throw new RangeError(`distribute: cols must be a positive integer, got ${cols}`);
    }
    const b = readBox2d('distribute', bounds, false);
    const [ix0, iy0, ix1, iy1] = inner2d(b, pad2d('distribute', pad));
    const availW = ix1 - ix0; const availH = iy1 - iy0;

    let parsed;
    if (typeof items === 'number') {
      if (!Number.isInteger(items) || items < 0) throw new RangeError(`distribute: count must be a non-negative integer, got ${items}`);
      const cell = size === undefined ? [0, 0, 0, 0]
        : Array.isArray(size) && size.length === 2 ? [0, 0, size[0], size[1]] : size;
      const proto = readBox2d('distribute', cell, false);
      parsed = Array.from({ length: items }, () => ({ ...proto }));
    } else if (Array.isArray(items)) {
      parsed = items.map((it) => readBox2d('distribute', it, true));
    } else {
      throw new TypeError('distribute: items must be a non-negative integer count or an array of boxes');
    }
    const n = parsed.length;
    if (n === 0) return [];

    if (axis === 'grid' || cols !== null) {
      const baseGap = gap !== undefined ? gap : minGap;
      const maxW = Math.max(...parsed.map((p) => p.x1 - p.x0));
      const maxH = Math.max(...parsed.map((p) => p.y1 - p.y0));
      const fitFor = (c) => {
        const r = Math.ceil(n / c);
        const needW = c * maxW + baseGap * Math.max(0, c - 1);
        const needH = r * maxH + baseGap * Math.max(0, r - 1);
        if (!shrink) return 1;
        return Math.min(1, needW > 0 ? availW / needW : 1, needH > 0 ? availH / needH : 1);
      };
      let C = cols !== null ? cols : 1;
      if (cols === null) {
        let bestScale = -1; let bestWaste = Infinity;
        for (let c = 1; c <= n; c++) {
          const r = Math.ceil(n / c);
          const cellW = Math.max(0, (availW - baseGap * (c - 1)) / c);
          const cellH = Math.max(0, (availH - baseGap * (r - 1)) / r);
          const s = maxW === 0 && maxH === 0 ? Math.min(cellW, cellH) : fitFor(c);
          const waste = c * r - n;
          if (s > bestScale + 1e-12 || (Math.abs(s - bestScale) <= 1e-12 && waste < bestWaste)) {
            bestScale = s; bestWaste = waste; C = c;
          }
        }
      }
      const R = Math.ceil(n / C);
      const scale = Math.max(0, fitFor(C));
      const gOpt = gap !== undefined ? { mode, gap: gap * scale, minGap: 0, align: share, shrink: false }
        : { mode, gap: undefined, minGap: minGap * scale, align: share, shrink: false };
      const colSpans = distribute1d(new Array(C).fill(maxW * scale), ix0, ix1, gOpt);
      const rowSpans = distribute1d(new Array(R).fill(maxH * scale), iy0, iy1, gOpt);
      return parsed.map((p, i) => {
        const col = colSpans[i % C]; const row = rowSpans[Math.floor(i / C)];
        const w = (p.x1 - p.x0) * scale; const h = (p.y1 - p.y0) * scale;
        const x0 = col[0] + ((col[1] - col[0]) - w) * share;
        const y0 = row[0] + ((row[1] - row[0]) - h) * share;
        return writeBox2d(p, x0, y0, x0 + w, y0 + h);
      });
    }

    const horiz = axis === 'x';
    const mains = parsed.map((p) => (horiz ? p.x1 - p.x0 : p.y1 - p.y0));
    const crosses = parsed.map((p) => (horiz ? p.y1 - p.y0 : p.x1 - p.x0));
    const availMain = horiz ? availW : availH;
    const availCross = horiz ? availH : availW;
    const slots = gap !== undefined || mode === 'between' ? Math.max(0, n - 1) : mode === 'around' ? n : n + 1;
    const baseGap = gap !== undefined ? gap : minGap;
    const needMain = mains.reduce((s, v) => s + v, 0) + baseGap * slots;
    const maxCross = Math.max(...crosses);
    const scale = shrink
      ? Math.max(0, Math.min(1, needMain > 0 ? availMain / needMain : 1, maxCross > 0 ? availCross / maxCross : 1))
      : 1;
    const placedMain = distribute1d(
      mains.map((m) => m * scale),
      horiz ? ix0 : iy0,
      horiz ? ix1 : iy1,
      { mode, gap: gap !== undefined ? gap * scale : undefined, minGap: minGap * scale, align: share, shrink: false },
    );
    return parsed.map((p, i) => {
      const [m0, m1] = placedMain[i];
      const cSize = crosses[i] * scale;
      const c0 = (horiz ? iy0 : ix0) + (availCross - cSize) * share;
      return horiz ? writeBox2d(p, m0, c0, m1, c0 + cSize) : writeBox2d(p, c0, m0, c0 + cSize, m1);
    });
  }

  const b = readSpan1d('distribute', bounds);
  if (b.kind !== 'span') throw new TypeError('distribute: bounds must be [lo, hi] or a 2D box');
  const [pL, pR] = pad1d('distribute', pad);
  const [ilo, ihi] = inner1d(b.lo, b.hi, pL, pR);
  if (typeof items === 'number') {
    if (!Number.isInteger(items) || items < 0) throw new RangeError(`distribute: count must be a non-negative integer, got ${items}`);
    if (size !== undefined && (!Number.isFinite(size) || size < 0)) {
      throw new RangeError(`distribute: size must be a finite number of 0 or more, got ${size}`);
    }
    const spans = distribute1d(new Array(items).fill(size === undefined ? 0 : size), ilo, ihi, { mode, gap, minGap, align: share, shrink });
    return size === undefined ? spans.map((r) => r[0]) : spans;
  }
  if (!Array.isArray(items)) throw new TypeError('distribute: items must be a non-negative integer count or an array');
  const widths = items.map((it) => {
    if (typeof it === 'number') {
      if (!Number.isFinite(it) || it < 0) throw new RangeError(`distribute: width must be a finite number of 0 or more, got ${it}`);
      return it;
    }
    const s = readSpan1d('distribute', it);
    return s.hi - s.lo;
  });
  return distribute1d(widths, ilo, ihi, { mode, gap, minGap, align: share, shrink });
}

module.exports = {
  closestPointOnSegment, segmentIntersection, offsetPolyline,
  lengthOf, bbox, centroid, pointInPoly,
  resample, chaikin, catmullRom, bezier, spline, fitBezier, hobby, chain,
  ring, ribbon, keyOutline, keyFaults, matchOutlines, morphOutline,
  restOnCurve, within, above, clearOf, distribute,
};
