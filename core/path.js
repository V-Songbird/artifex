// Shared polyline drawing and rectangular clipping operations.
// Use clipping when the design box is a window onto a larger tiling, map or crop.
//
// Nothing here knows what kind of art a piece makes.

'use strict';

/**
 * Draw a polyline. Does NOT paint: the caller decides fill, stroke or both,
 * because a shape and its treatment are separate decisions.
 *
 * `close` joins the last point to the first. Two-point runs are preserved;
 * filtering them by length would remove valid strokes such as letter crossbars.
 */
function poly(g, pts, close = false) {
  if (!pts || pts.length === 0) return g;
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
  return g;
}

/** Stroke a polyline. */
function stroke(g, pts, close = false) {
  poly(g, pts, close);
  g.stroke();
  return g;
}

/** Fill a polyline. */
function fill(g, pts) {
  poly(g, pts, true);
  g.fill();
  return g;
}

/**
 * Clip one segment to an axis-aligned box, by Liang-Barsky.
 * Returns the surviving segment, or null.
 */
function clipSegment(a, b, box) {
  if (!Array.isArray(a) || !Array.isArray(b) || !Array.isArray(box) || box.length < 4) return null;
  const [x0, y0, x1, y1] = box;
  if (!Number.isFinite(a[0] + a[1] + b[0] + b[1] + x0 + y0 + x1 + y1) || x1 < x0 || y1 < y0) return null;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const q0 = a[0] - x0;
  const q1 = x1 - a[0];
  const q2 = a[1] - y0;
  const q3 = y1 - a[1];
  {
    const p = -dx; const q = q0;
    if (p === 0) {
      if (q < 0) return null;                  // parallel and outside
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  {
    const p = dx; const q = q1;
    if (p === 0) {
      if (q < 0) return null;                  // parallel and outside
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  {
    const p = -dy; const q = q2;
    if (p === 0) {
      if (q < 0) return null;                  // parallel and outside
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  {
    const p = dy; const q = q3;
    if (p === 0) {
      if (q < 0) return null;                  // parallel and outside
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
      else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
  }
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

/**
 * Clip a polyline to a box, returning the RUNS that survive.
 *
 * Runs, not one polyline: a line that leaves the box and comes back is two
 * marks, and joining them would draw a stroke across the middle of the picture
 * that the piece never asked for. A plotter would draw it too.
 *
 * `box` is [x0, y0, x1, y1]. `boxOf(size)` makes one from a piece's own size.
 */
function clipPolyline(pts, box, close = false) {
  const src = close && pts.length > 2 ? [...pts, pts[0]] : pts;
  if (src.length < 2) {
    return src.length === 1 && inside(src[0], box) ? [[src[0]]] : [];
  }
  const runs = [];
  let run = null;
  for (let i = 0; i < src.length - 1; i++) {
    const seg = clipSegment(src[i], src[i + 1], box);
    if (!seg) { run = null; continue; }
    if (run && same(run[run.length - 1], seg[0])) run.push(seg[1]);
    else { run = [seg[0], seg[1]]; runs.push(run); }
  }
  // A segment that only grazes a corner clips to a single point. That is a pen
  // down and a pen up with nothing between them -- a lift, not a mark.
  return runs.filter((r) => r.some((q) => !same(q, r[0])));
}

/**
 * The closed outline of a stroke whose width varies along it, to `fill`.
 *
 * A canvas or SVG stroke has one width per path, so a line that swells and
 * thins has to be drawn as a filled outline. `width` is the full width, as a
 * function of the arc-length fraction u (0 at the first point, 1 at the last),
 * or as an array with one width per point. The fraction is measured along the
 * line, not counted in points, so a swell sits where the length is even when
 * the points bunch. The width is taken at the points and is straight between
 * them: `resample` a long or sparse line first for a smooth swell.
 *
 * `cap` is 'round' (the default) or 'butt'. A width of 0 at an end closes the
 * outline to a point there: that is a tapered end, and no cap is added to it.
 *
 * Each segment is a band whose width runs straight between its two points, and
 * the outline joins the bands' edges. Outside a turn the edges meet in a mitre,
 * and bevel beyond `miterLimit` times the half-width, as `offsetPolyline` in
 * core/geom.js does. Inside a turn they are cut where they cross when both
 * bands cover the corner that leaves out, and otherwise fold back through the
 * point: at a sharp turn on short segments, and along a curl tighter than the
 * half-width. Filled with the default nonzero rule, every band is covered;
 * 'evenodd' leaves holes where the outline overlaps itself. Consecutive
 * duplicate points collapse, and fewer than two distinct points throw: a dot
 * is a circle, not a line.
 *
 * `closed: true` draws round a loop: the last point joins the first like any
 * other corner, so there is no cap, taper or seam where the loop starts, and
 * `cap` is ignored. A first point repeated at the end is dropped. u runs from 0
 * at the first point round to 1 back at it, so give a width with w(0) = w(1);
 * it is called for u below 1 only. The result is one polygon tracing the
 * band's two edges in opposite directions, joined by an edge there and back,
 * so `fill` paints the ring and leaves the inside of the loop empty; a band
 * wider than the shape fills its middle too.
 */
// Validate and index a band's polyline and half-widths for `outline` and `bandEdges`.
function bandSetup(who, pts, width, miterLimit, closed) {
  if (!Number.isFinite(miterLimit) || miterLimit < 1) throw new RangeError(`${who}: miterLimit must be finite and at least 1`);
  if (!Array.isArray(pts)) throw new TypeError(`${who}: expected finite [x, y] points`);
  const perPoint = Array.isArray(width);
  if (!perPoint && typeof width !== 'function') throw new TypeError(`${who}: width must be a function of u or an array of widths`);
  if (perPoint && width.length !== pts.length) throw new RangeError(`${who}: ${width.length} widths for ${pts.length} points`);
  const src = [];
  const from = [];
  pts.forEach((p, i) => {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new TypeError(`${who}: expected finite [x, y] points`);
    const q = src[src.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) { src.push(p); from.push(i); }
  });
  if (closed) {
    // A loop given with its first point repeated at the end closes on its own.
    const z = src[src.length - 1];
    if (src.length > 1 && z[0] === src[0][0] && z[1] === src[0][1]) { src.pop(); from.pop(); }
    if (src.length < 3) throw new RangeError(`${who}: a closed ${who === 'outline' ? 'outline' : 'band'} needs three distinct points`);
  }
  const n = src.length;
  if (n < 2) throw new RangeError(`${who}: needs two distinct points`);

  // Unit directions and lengths of the segments, and the length run so far; a
  // closed line has one more segment, from the last point back to the first.
  const dir = [];
  const run = [0];
  for (let i = 1; i < (closed ? n + 1 : n); i++) {
    const dx = src[i % n][0] - src[i - 1][0];
    const dy = src[i % n][1] - src[i - 1][1];
    const len = Math.hypot(dx, dy);
    dir.push([dx / len, dy / len, len]);
    run.push(run[i - 1] + len);
  }
  const total = run[run.length - 1];
  if (!Number.isFinite(total)) throw new RangeError(`${who}: length overflow`);
  const half = from.map((k, i) => {
    const w = perPoint ? width[k] : width(run[i] / total);
    if (!Number.isFinite(w) || w < 0) throw new RangeError(`${who}: width must be finite and not negative, got ${w}`);
    return w / 2;
  });
  return { src, dir, half, n };
}

function outline(pts, width, { cap = 'round', miterLimit = 4, closed = false } = {}) {
  if (cap !== 'round' && cap !== 'butt') throw new RangeError(`outline: cap must be 'round' or 'butt', got ${cap}`);
  const { src, dir, half, n } = bandSetup('outline', pts, width, miterLimit, closed);

  const left = [];
  const right = [];
  if (closed) {
    // Every point is an inner corner: pad the loop with its neighbours across
    // the seam, so the first point joins like the rest.
    const s = [src[n - 1], ...src, src[0]];
    const h = [half[n - 1], ...half, half[0]];
    const d = [dir[n - 1], ...dir];
    const ring = (side) => {
      const joins = [];
      for (let i = 1; i <= n; i++) joins.push(corner(s, h, d, i, side, miterLimit));
      // Each cut leaves out a corner region its two bands both cover. Round a
      // loop there are as many cuts as bands, so a point inside every cut
      // region, as in a band wider than the shape, would be left empty: there,
      // one corner folds back instead, and the rest cannot empty a point.
      const allCut = joins.every((j, k) => j.length === 1 && side * (d[k][0] * d[k + 1][1] - d[k][1] * d[k + 1][0]) > 0);
      if (allCut && sharedArea(joins.map((j, k) => [...corner(s, h, d, k + 1, side, miterLimit, true), j[0]])) > 0) {
        joins[0] = corner(s, h, d, 1, side, miterLimit, true);
      }
      return joins.flat();
    };
    left.push(...ring(1));
    right.push(...ring(-1));
    // The left ring, then the right ring the other way round, bridged by an
    // edge there and back that cancels. Meant for the default nonzero fill:
    // where the band overlaps itself, 'evenodd' leaves it empty.
    return [...left, left[0], right[0], ...right.slice(1).reverse(), right[0]];
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = src[i];
    const h = half[i];
    if (i === 0 || i === n - 1) {
      const [dx, dy] = dir[i === 0 ? 0 : n - 2];
      left.push([x - dy * h, y + dx * h]);
      right.push([x + dy * h, y - dx * h]);
      continue;
    }
    left.push(...corner(src, half, dir, i, 1, miterLimit));
    right.push(...corner(src, half, dir, i, -1, miterLimit));
  }

  // Half a circle from the left side to the right, round the far side of p.
  const STEPS = 16;
  const capAt = ([x, y], h, dx, dy) => {
    const arc = [];
    if (cap === 'butt' || h === 0) return arc;
    const a0 = Math.atan2(dx, -dy);
    for (let k = 1; k < STEPS; k++) {
      const a = a0 - (Math.PI * k) / STEPS;
      arc.push([x + Math.cos(a) * h, y + Math.sin(a) * h]);
    }
    return arc;
  };
  const [ex, ey] = dir[n - 2];
  const [sx, sy] = dir[0];
  return [
    ...left,
    ...capAt(src[n - 1], half[n - 1], ex, ey),
    ...right.reverse(),
    ...capAt(src[0], half[0], -sx, -sy),
  ];
}

/**
 * The left and right boundary polylines of a variable-width band, as
 * `{ left, right }`, sharing `outline`'s band geometry without fusing the two
 * sides or adding fill-winding folds back to the centreline.
 *
 * `width` is the full width in design units: a non-negative finite number, a
 * function of arc-length fraction `u` in `[0, 1]`, or an array with one width
 * per point. Both returned polylines run in the same forward direction as
 * `pts`: `left` sits on the `+normal` (`[-ty, tx]`) side and `right` on the
 * `-normal` (`[ty, -tx]`) side (matching `outline` and `offsetPolyline`; with
 * canvas y growing down, `+normal` points right of travel on screen). Outside
 * turns match `outline`'s mitres and bevels identically; inside turns match
 * `outline`'s cuts, keep bounded one-sided taper joins whose trimmed endpoint
 * is covered by the neighbouring band, and bevel `[a1, b0]` otherwise.
 * `miterLimit` (default 4, at least 1) bounds outer mitres and one-sided inner
 * taper joins before bevelling; `closed: true` joins a loop of at least three
 * distinct points without a seam (dropping a repeated start point). On curls
 * tighter than the half-width, the inner edge can self-cross or fall inside
 * the band.
 */
function bandEdges(pts, width, opt = {}) {
  if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) {
    throw new TypeError(`bandEdges: options must be an object, got ${String(opt)}`);
  }
  for (const key of Object.keys(opt)) {
    if (key !== 'miterLimit' && key !== 'closed') {
      throw new Error(`bandEdges: unknown option ${key}; it takes miterLimit, closed`);
    }
  }
  const { miterLimit = 4, closed = false } = opt;
  if (typeof closed !== 'boolean') {
    throw new TypeError(`bandEdges: closed must be a boolean, got ${String(closed)}`);
  }
  let widthSpec = width;
  if (typeof width === 'number') {
    if (!Number.isFinite(width) || width < 0) {
      throw new RangeError(`bandEdges: width must be finite and not negative, got ${width}`);
    }
    widthSpec = () => width;
  } else if (!Array.isArray(width) && typeof width !== 'function') {
    throw new TypeError('bandEdges: width must be a number, a function of u, or an array of widths');
  }
  const { src, dir, half, n } = bandSetup('bandEdges', pts, widthSpec, miterLimit, closed);
  const left = [];
  const right = [];
  if (closed) {
    const s = [src[n - 1], ...src, src[0]];
    const h = [half[n - 1], ...half, half[0]];
    const d = [dir[n - 1], ...dir];
    for (let i = 1; i <= n; i++) {
      left.push(...edgeCorner(s, h, d, i, 1, miterLimit));
      right.push(...edgeCorner(s, h, d, i, -1, miterLimit));
    }
    return { left, right };
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = src[i];
    const h = half[i];
    if (i === 0 || i === n - 1) {
      const [dx, dy] = dir[i === 0 ? 0 : n - 2];
      left.push([x - dy * h, y + dx * h]);
      right.push([x + dy * h, y - dx * h]);
      continue;
    }
    left.push(...edgeCorner(src, half, dir, i, 1, miterLimit));
    right.push(...edgeCorner(src, half, dir, i, -1, miterLimit));
  }
  return { left, right };
}

// The line's distinct points, each a finite [x, y]; throws with fewer than two.
function distinct(who, pts) {
  const src = [];
  for (const p of pts) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new TypeError(`${who}: expected finite [x, y] points`);
    const q = src[src.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) src.push(p);
  }
  if (src.length < 2) throw new RangeError(`${who}: needs two distinct points in the line`);
  return src;
}

/**
 * The shape a broad nib leaves when it is pulled along a line without turning:
 * a translation. The nib is a straight edge `width` long held at
 * `angle` (radians from the x axis, canvas y down), so the stroke is as thick
 * as the nib's reach across the way the line runs, width * |sin(heading -
 * angle)|: full across the nib, nothing along it. Thick and thin come from
 * the direction alone, as in a broad-pen hand, with no width to choose.
 *
 * Returns closed rings to fill, all turning the same way. One ring would not
 * do: where the line's heading passes the nib's angle the edges swap sides,
 * and a single envelope there cancels itself under the nonzero rule and leaves
 * holes. Each ring is one run between such crossings. Filling each in turn
 * paints the stroke in opaque ink; for translucent ink, add them all to one
 * path and fill it once, so overlaps are painted once. A span running along
 * the nib has no area and gives no ring, so a hairline drawn that way is
 * missing: stroke `pts` thinly under the rings to keep it. The ends are the
 * nib's own edge, with no cap. A loop given with its first point repeated at
 * the end closes. Consecutive repeated points collapse, and fewer than two
 * distinct points throw.
 */
function broadNib(pts, width, angle) {
  if (!Number.isFinite(width) || width <= 0) throw new RangeError(`broadNib: width must be a finite number above 0, got ${width}`);
  if (!Number.isFinite(angle)) throw new TypeError(`broadNib: angle must be a finite number of radians, got ${angle}`);
  const src = distinct('broadNib', pts);
  const hx = (Math.cos(angle) * width) / 2; const hy = (Math.sin(angle) * width) / 2;
  const side = (i) => Math.sign((src[i + 1][0] - src[i][0]) * hy - (src[i + 1][1] - src[i][1]) * hx);
  const rings = [];
  for (let i = 0; i < src.length - 1;) {
    const s = side(i);
    let j = i + 1;
    while (j < src.length - 1 && side(j) === s) j++;
    if (s !== 0) {
      // The run's spans as nib-swept parallelograms whose shared edges cancel.
      const run = src.slice(i, j + 1);
      const ring = [...run.map((p) => [p[0] + hx, p[1] + hy]), ...run.reverse().map((p) => [p[0] - hx, p[1] - hy])];
      rings.push(s > 0 ? ring : ring.reverse());
    }
    i = j;
  }
  return rings;
}

/**
 * A pointed pen's stroke: an expansion. The nib spreads as it is
 * pressed, so the stroke is thick where the line runs the way the pen is
 * pulled, `pull` (canvas y down, so [0, 1] is a downstroke), and `thin` where
 * it runs across or against it: the width is thin + (width - thin) * the
 * cosine of the heading against `pull`, where that is positive. Unlike a
 * broad nib, an up stroke and a down stroke along one line differ.
 *
 * Returns one outline to `fill`, from `outline` with the width set at each
 * point by the heading through it; `cap` and `miterLimit` go to `outline`.
 * Resample a sparse line first, since the width runs straight between points.
 */
function pointedNib(pts, width, { pull = [0, 1], thin = 0, cap = 'round', miterLimit = 4 } = {}) {
  if (!Number.isFinite(width) || width <= 0) throw new RangeError(`pointedNib: width must be a finite number above 0, got ${width}`);
  if (!Number.isFinite(thin) || thin < 0 || thin > width) throw new RangeError(`pointedNib: thin must be from 0 to the width, got ${thin}`);
  const pl = Array.isArray(pull) ? Math.hypot(pull[0], pull[1]) : NaN;
  if (!(pl > 0) || !Number.isFinite(pl)) throw new RangeError(`pointedNib: pull must be a finite [x, y] with a length above 0, got ${pull}`);
  const src = distinct('pointedNib', pts);
  const widths = src.map((p, i) => {
    const a = src[Math.max(0, i - 1)]; const b = src[Math.min(src.length - 1, i + 1)];
    const dx = b[0] - a[0]; const dy = b[1] - a[1];
    const d = Math.hypot(dx, dy);
    const press = d > 0 ? Math.max(0, (dx * pull[0] + dy * pull[1]) / (d * pl)) : 0;
    return thin + (width - thin) * press;
  });
  return outline(src, widths, { cap, miterLimit });
}

/**
 * A shape bent along a line, as a skeletal stroke bends its picture: a serif, a leaf of a stroke, a decorated band or any filled form
 * drawn once straight, then laid on every line that needs it.
 *
 * `shape` is a closed ring of [u, v] points: u from 0 at the line's first
 * point to 1 at its last, measured along its length, and v from -1 to 1
 * across it, -1 on the right, 1 on the left (the left normal, as
 * `offsetPolyline`'s), scaled by `width` / 2. A u outside 0 to 1 runs on
 * straight past that end. Each edge of the shape is cut into steps no longer
 * than `spacing` (a quarter of the width by default) before it is bent, so a
 * long straight edge follows the line's curve. The direction across the line
 * turns smoothly from one point to the next, so the shape has no gaps or
 * seams at the line's corners; where the line bends tighter than the shape's
 * reach to its inside, that side folds back over itself, which the nonzero
 * fill still covers. Returns the bent ring, to `fill`. Consecutive repeated
 * points in the line collapse, and fewer than two distinct points throw.
 */
function skeletal(shape, pts, width, { spacing = width / 4 } = {}) {
  if (!Number.isFinite(width) || width <= 0) throw new RangeError(`skeletal: width must be a finite number above 0, got ${width}`);
  if (!Number.isFinite(spacing) || spacing <= 0) throw new RangeError(`skeletal: spacing must be a finite number above 0, got ${spacing}`);
  if (!Array.isArray(shape) || shape.length < 3) throw new RangeError('skeletal: shape must be a ring of at least three [u, v] points');
  shape.forEach((p) => {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new TypeError('skeletal: expected finite [u, v] points in the shape');
  });
  const src = distinct('skeletal', pts);
  const n = src.length;
  const run = [0]; const dir = [];
  for (let i = 1; i < n; i++) {
    const dx = src[i][0] - src[i - 1][0]; const dy = src[i][1] - src[i - 1][1];
    const d = Math.hypot(dx, dy);
    dir.push([dx / d, dy / d]);
    run.push(run[i - 1] + d);
  }
  const total = run[n - 1];
  if (!Number.isFinite(total)) throw new RangeError('skeletal: length overflow');
  // Each point's direction is the mean of its two spans', or one span's at an
  // end or where the line turns straight back.
  const tangent = src.map((_, i) => {
    const a = dir[Math.max(0, i - 1)]; const b = dir[Math.min(n - 2, i)];
    const x = a[0] + b[0]; const y = a[1] + b[1]; const l = Math.hypot(x, y);
    return l > 1e-12 ? [x / l, y / l] : b;
  });
  let seg = 0;
  const place = ([u, v]) => {
    const s = u * total;
    while (seg > 0 && run[seg] > s) seg--;
    while (seg < n - 2 && run[seg + 1] < s) seg++;
    const t = (s - run[seg]) / (run[seg + 1] - run[seg]);
    const c = Math.min(1, Math.max(0, t));
    const a = tangent[seg]; const b = tangent[seg + 1];
    let tx = a[0] + (b[0] - a[0]) * c; let ty = a[1] + (b[1] - a[1]) * c;
    const l = Math.hypot(tx, ty);
    [tx, ty] = l > 1e-12 ? [tx / l, ty / l] : dir[seg];
    const p = src[seg]; const q = src[seg + 1];
    const h = (v * width) / 2;
    return [p[0] + (q[0] - p[0]) * t - ty * h, p[1] + (q[1] - p[1]) * t + tx * h];
  };
  const out = [];
  shape.forEach((a, i) => {
    const b = shape[(i + 1) % shape.length];
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]) * total, (Math.abs(b[1] - a[1]) * width) / 2) / spacing));
    for (let k = 0; k < steps; k++) out.push(place([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps]));
  });
  return out;
}

/**
 * Cross-contour marks round a projected segment: arcs of its section ellipses
 * that wrap any tube or limb-like form, the way a painter models a round.
 *
 * `seg` is one segment from `project` in core/armature.js: `{ a, b, sections }`.
 * Each mark sits at a fraction `at` along it, on the section there: centre,
 * major and minor run straight between the two end sections. The arc is drawn
 * in from the rim by half the mark's width, so the mark filled with
 * `outline(points, width)` stays inside the outline the two end ellipses span;
 * where the section's radius is under the width, or the mark lies within half
 * its width of an end of the form in depth, its width is cut to fit. An arc
 * covers the visible half of its section, the half on `near`'s side, starting
 * where the major axis
 * meets the rim on the side away from `light` (a picture vector toward the
 * light) and running a seeded 70 to 95 percent of the way round toward it;
 * with the light along the segment, at the end toward [light[1], -light[0]].
 * Where that half faces away from the light, the start turns into it toward
 * its darkest rim point as the section opens, and the arc shrinks to stay in
 * the half. A segment lying in the picture plane gives straight marks across
 * it; one pointing at or away from the viewer gives round ones, whose whole
 * circle shows, so each starts at the rim point straight away from `light`,
 * where the turning start arrives as the segment comes end-on, and turns from
 * there toward [-light[1], light[0]]. Within a tilt of 0.2 of end-on, where the
 * visible half flips sides, a mark's start turns on to the section's darkest
 * point, onto the far half if it lies there, and its span grows to the end-on
 * arc's; a mark that turns the other way shrinks into its start, thinning as
 * it goes, and grows back the end-on arc's way. A segment passing near end-on
 * also swings its picture direction through the light's, where a mark's start
 * end flips to the other end of the major axis; there a mark eases into its
 * mirror image about the light as the major axis's reach toward the light
 * falls under the larger of half of how far the tilt has fallen from 0.2
 * toward 0 and the opening (minor over major) times the lesser of 0.25 and
 * 0.025 over the tilt. Within a tilt of 0.1 the mark's start swings round
 * through the section's darkest point, onto the far half if it lies there;
 * from 0.1 to 0.2 that swing gives way, and from 0.2 out the mark keeps to the
 * visible half: it shrinks into its start, thinning as it goes, vanishes, and
 * grows back from its start's mirror image across the minor axis. So a mark's
 * width, length and end points change smoothly as the segment swings through
 * end-on or past it, at the rim of the 0.2 tilt too; a segment turning through
 * the light nearly in the picture plane changes its mark fast, and one lying
 * in it flips the mark to its mirror image at once. A still segment whose
 * picture direction lies that near the light's draws its marks shorter and
 * thinner than farther from it, or not at all.
 *
 * Without `eye`, every mark on a segment opens alike, as an orthographic or
 * weak-perspective view shows a straight part. `eye: { at, focal }` is the
 * picture point straight ahead of the eye (where `project` puts its `centre`)
 * and `project`'s `focal`: each mark then opens by its own section's direction
 * from the eye, and its near half faces the eye, so it is straight where that
 * direction meets the axis square and faces the other way past that point. Its
 * centre, major and width cut stay as without `eye`, so a mark near an end can
 * reach past the end ellipses, which keep the view's opening. Within a tilt of
 * 0.2 of end-on, a mark's opening, near side and light ease to the view's, so
 * it is straight where its near side flips, and the start's turn eases in as
 * the section's brightest light rises to 0.2, since where the light runs along
 * the segment that point flips across the rim as the opening passes 0. Seen
 * end-on, or with no picture length, `eye` changes nothing.
 *
 * `stop: [low, high]`, fractions of full light, ends each mark where the
 * surface under it first reaches a seeded light level between them, so it
 * starts in the shade and stops in the half-tone. The level is the section's
 * normal against `light`, both taken in the picture plane: 0 at the
 * terminator, 1 facing the light; with `eye`, each mark's own opening sets
 * it. An arc that never reaches its level keeps its seeded end, and a mark
 * already that lit at its first point gives no mark. So that a bend never
 * halves or drops a mark at once, both rules ease in over 0.2 of full light.
 * Where the section's brightest point is under 0.2 past the level, or short
 * of full light for a level above 0.8, the end lies between the seeded end
 * and where the arc reaches the level, nearer that point the brighter the
 * section, so the mark can be lit up to 0.2 past its level, past `high` too.
 * A mark whose first point is under 0.2 short of its level keeps the share
 * (level - light at its first point) / 0.2 of that span, so it thins away as
 * its first point reaches the level. A mark `stop` cuts has `width` scaled by
 * the share of its seeded span it keeps, before the form's fit, which still
 * holds where narrower, so it is at most that share of `width` wide and thins
 * to nothing as the cut nears its first point instead of ending as a
 * full-width dot.
 *
 * Without `at`, the count is the segment's picture length over `spacing`, at
 * least one, placed one to a stratum. `R` is the piece's `R(entity, property,
 * index)`; the marks read `R(name, 'at' | 'from' | 'to', i)`, and
 * `R(name, 'stop', i)` with `stop`, so give each segment its own `name`. Returns `[{ points, width, at }]` in order of `at`;
 * `width` is a function of the arc-length fraction for `outline`, the mark's
 * width at the shade end and 0 at the light end. A section with major 0 gives no mark.
 */
function crossContours(seg, R, name, { light = [-1, -1], spacing = 12, at, width = 2, eye, stop } = {}) {
  const pt = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
  if (!seg || typeof seg !== 'object' || !pt(seg.a) || !pt(seg.b)) {
    throw new TypeError('crossContours: seg must be a projected segment with finite [x, y] a and b');
  }
  const ss = seg.sections;
  if (!Array.isArray(ss) || ss.length !== 2 || !ss.every((s) => s && pt(s.centre) && pt(s.near)
    && Number.isFinite(s.major) && s.major >= 0 && Number.isFinite(s.minor) && s.minor >= 0 && Number.isFinite(s.angle))) {
    throw new TypeError('crossContours: seg sections must be two { centre, major, minor, angle, near }, with finite values and major and minor not below 0');
  }
  if (typeof R !== 'function') throw new TypeError(`crossContours: R must be the piece's R(entity, property, index), got ${R}`);
  if (typeof name !== 'string') throw new TypeError(`crossContours: name must be a string, got ${name}`);
  if (!pt(light) || !(Math.hypot(...light) > 0)) throw new RangeError(`crossContours: light must be a finite [x, y] with a length above 0, got ${light}`);
  if (!Number.isFinite(spacing) || spacing <= 0) throw new RangeError(`crossContours: spacing must be a finite number above 0, got ${spacing}`);
  if (!Number.isFinite(width) || width < 0) throw new RangeError(`crossContours: width must be a finite number not below 0, got ${width}`);
  if (at !== undefined && (!Array.isArray(at) || at.length === 0 || !at.every((t) => Number.isFinite(t) && t >= 0 && t <= 1))) {
    throw new RangeError(`crossContours: at must be a non-empty array of numbers in [0, 1], got ${Array.isArray(at) ? `[${at.join(', ')}]` : at}`);
  }
  if (eye !== undefined && !(eye && pt(eye.at) && Number.isFinite(eye.focal) && eye.focal > 0)) {
    throw new RangeError(`crossContours: eye must be { at: [x, y], focal } with a finite focal above 0, got ${eye && typeof eye === 'object' ? JSON.stringify(eye) : eye}`);
  }
  if (stop !== undefined && !(Array.isArray(stop) && stop.length === 2 && stop.every((x) => Number.isFinite(x) && x >= 0 && x <= 1) && stop[0] <= stop[1])) {
    throw new RangeError(`crossContours: stop must be [low, high] with 0 <= low <= high <= 1, got ${Array.isArray(stop) ? `[${stop.join(', ')}]` : stop}`);
  }
  const [s0, s1] = ss;
  const { a, b } = seg;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const count = Math.max(1, Math.round(len / spacing));
  // The filled stroke round each point must stay inside the form: as a ball in
  // depth, it fits when the arc sits on a section circle drawn in from the rim
  // by its radius over the cosine of the taper's half-angle, and the ball clears
  // both end caps. The sections' minor over major is the cosine of the axis's
  // angle to the view, so `tilt` is its sine and the form's length is len / tilt;
  // a tilt under 1e-6, rounding of a segment seen end-on, counts as end-on.
  const big = s0.major >= s1.major ? s0 : s1;
  const ratio = big.major > 0 ? Math.min(1, big.minor / big.major) : 1;
  const tilt = Math.sqrt(1 - ratio * ratio) < 1e-6 ? 0 : Math.sqrt(1 - ratio * ratio);
  const slope = len > 0 ? Math.hypot(1, (s1.major - s0.major) * tilt / len) : 1;
  const ts = at ? at.slice().sort((x, y) => x - y)
    : Array.from({ length: count }, (_, i) => (i + 0.2 + 0.6 * R(name, 'at', i)) / count);
  // Seen end-on the whole section circle shows, so the arc turns with the light.
  const lit = Math.hypot(...light);
  const u = tilt === 0 ? [light[0] / lit, light[1] / lit] : [Math.cos(s0.angle), Math.sin(s0.angle)];
  // The arc runs from the major axis's end away from the light. With the light
  // along the segment's axis neither end is: every mark starts at the end
  // toward [light[1], -light[0]], so its heavy end stays put as the segment
  // crosses the picture plane, and where the visible half faces away from the
  // light it turns the way an end-on arc does, from -light toward
  // [-light[1], light[0]]. A product within rounding of 0 counts as along it.
  const ul = u[0] * light[0] + u[1] * light[1];
  const sigma = Math.abs(ul) <= 1e-9 * lit ? (u[0] * light[1] - u[1] * light[0] < 0 ? -1 : 1) : ul > 0 ? -1 : 1;
  // With an eye, the axis in camera terms: across the picture by `tilt`, in
  // depth by the signed ratio, the sign read from `near`.
  const view = eye && tilt > 0 && len > 0;
  const dir = view ? [(b[0] - a[0]) / len, (b[1] - a[1]) / len] : null;
  const fz = view && Math.hypot(...s0.near) > 0 ? Math.sign(s0.near[0] * dir[0] + s0.near[1] * dir[1]) * ratio : 0;
  // The visible half flips sides at end-on, so a mark kept to it would jump
  // there: it halves, or with stop goes from one cut short from the rim to one
  // left uncut. Instead, as the tilt falls from 0.2 to 0, `endOn` rises from 0
  // to 1 and a mark eases into the end-on mark's start and span, and with an
  // eye its signed opening, and so its near side and its light, eases to the
  // view's, which the eye leaves unchanged end-on, so where its near side
  // flips it is straight. A mark that turns against the end-on arc shrinks into
  // its start and grows back the other way round, so it arrives as that arc.
  const endOn = tilt > 0 ? Math.max(0, 1 - tilt / 0.2) : 0;
  // Where the segment's picture direction crosses the light's, `sigma` flips,
  // so a mark becomes its mirror image about the line through its centre along
  // the light, and a segment passing near end-on sweeps through there fast. On
  // the side whose `sigma` differs from the light-along rule's, as the major
  // axis's reach toward the light, |ul| / lit, falls from `band` to 0,
  // `mirror` rises from 0 to 1 and the mark eases into the mirror image of the
  // other side's, so it arrives at the light-along rule's mark. `band` is
  // endOn / 2 within a tilt of about 0.1; past it, where endOn / 2 would
  // narrow to nothing at 0.2 and a pass crossing the light there would flip in
  // a step, it is 0.025 * ratio / tilt. A near pass turns the picture direction about
  // 1 / tilt per unit of bend, so the ease takes a like share of each step at
  // any tilt; it narrows with the opening, `ratio`, since the start swings to
  // its mirror image only where the reach is under the opening. So only a
  // section seen edge-on, a segment lying in the picture plane, flips at once.
  const band = Math.max(endOn, Math.min(0.5, 0.05 / tilt) * ratio) / 2;
  const mirror = sigma === (u[0] * light[1] - u[1] * light[0] < 0 ? -1 : 1) ? 0
    : Math.max(0, 1 - Math.abs(ul) / lit / band);
  // That ease swings the start round through the darkest point, which past
  // the end-on zone can lie on the far half. So as the tilt rises from 0.1 to
  // 0.2, `out` rises from 0 to 1 and the swing gives way to a hold: the mark
  // shrinks into its start, vanishes, and grows back from the start's mirror
  // image across the minor axis, which at |ul| = 0 is the light's line, so it
  // keeps to the visible half.
  const out = Math.min(1, Math.max(0, tilt / 0.1 - 1));
  const marks = [];
  ts.forEach((t, i) => {
    const M = s0.major + (s1.major - s0.major) * t;
    if (!(M > 0)) return;
    const c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    // A section opens by the cosine of the axis's angle to the line of sight,
    // and its near half lies on the eye's side. Without an eye that line is the
    // view, alike for every section; with one it runs from the eye to `c`.
    let rt = ratio, nt = s0.near, m = s0.minor + (s1.minor - s0.minor) * t;
    if (view) {
      const w = [c[0] - eye.at[0], c[1] - eye.at[1], eye.focal];
      // Near end-on (see `endOn`), the signed opening eases to the view's, so
      // where its near half flips sides it is straight.
      let sw = (tilt * (dir[0] * w[0] + dir[1] * w[1]) + fz * w[2]) / Math.hypot(...w);
      sw += (fz - sw) * endOn;
      rt = Math.min(1, Math.abs(sw));
      nt = Math.abs(sw) <= 1e-12 ? [0, 0] : [Math.sign(sw) * dir[0], Math.sign(sw) * dir[1]];
      m = M * rt;
    }
    const opens = tilt > 0 && Math.hypot(...nt) > 0;
    const v = opens ? nt : [-u[1], u[0]];
    const vl = v[0] * light[0] + v[1] * light[1];
    // Where the visible half faces away from the light, its rim point darkest
    // under a light in the picture plane lies atan2(ratio * -vl, |ul|) round from
    // that end. The first point turns toward it as the section opens, by its
    // ratio, so it reaches the end-on rule's start, straight away from the
    // light, as the tilt reaches 0. The arc keeps to the visible half: its span
    // shrinks to fit, and its seeded offset past the start, up to 5 percent of
    // a half turn, does not, so it matches the end-on arc's.
    const dark = Math.atan2(-rt * vl, Math.abs(ul));
    let s = opens && vl < 0 ? rt * dark : 0;
    // Near end-on (see `endOn`) the start turns on to the section's darkest
    // point, onto the far half if it lies there, and the span grows to the
    // end-on arc's seeded share of a half turn. With the light along the axis
    // and an eye, that point flips across the rim as the opening passes 0,
    // where the section is unlit, so the turn eases in as its light reaches 0.2.
    if (endOn > 0) s += (dark - s) * endOn * Math.min(1, Math.hypot(ul, rt * vl) / lit / 0.2);
    // End-on, every arc turns from -light toward [-light[1], light[0]]. One
    // that turns the other way has its offset, span and width scaled by g,
    // which runs from 1 down through 0 to -1 as `endOn` rises; past 0 it is
    // drawn mirrored across the major axis (f = -1), so it turns the end-on
    // arc's way from the same start. The swing scales down with the opening
    // below 0.2, to none at 0, where the arc's turn flips as it passes
    // straight. With `mirror`, g eases to the other side's g negated, and the
    // start swings across the darkest point to its mirror image there, so the
    // mark becomes the other side's mirrored; with `out`, see below.
    const swing = endOn * Math.min(1, rt / 0.2);
    const against = sigma * (u[0] * v[1] - u[1] * v[0]) > 0;
    const own = against ? 1 - 2 * swing : 1, other = against ? 1 : 1 - 2 * swing;
    const g = own - (own + other) * mirror;
    // With `out`, the start swings about the rim point a quarter turn from the
    // major axis instead of the darkest point, and jumps where g passes 0; the
    // mark's size, |g| less `gap`, reaches 0 before that, so nothing jumps.
    const gap = 0.4 * out * mirror * (1 - mirror);
    const size = Math.max(0, Math.abs(g) - gap) / (1 - gap);
    if (!(size > 1e-6)) return;
    const f = Math.sign(g);
    const pivot = dark + ((dark < 0 ? -Math.PI : Math.PI) / 2 - dark) * out;
    const start = s + 2 * (pivot - s) * (out * (g < 0) + (1 - out) * mirror);
    const th0 = f * start + size * Math.PI * 0.05 * R(name, 'from', i);
    let th1 = f * start + size * (Math.PI - s * (1 - endOn)) * (0.7 + 0.25 * R(name, 'to', i));
    let keep = 1;
    if (stop) {
      // The light on the section's surface at th: its normal against the unit
      // light, both in the picture plane, A cos th + B sin th, with B taken at
      // this mark's own opening. It is 0 at the terminator and 1 facing the
      // light. The arc ends where it first reaches the mark's seeded level, or
      // keeps its seeded end if it never does; a mark lit past the level at its
      // start gives no mark. A cut mark's `width` is scaled by the share of its
      // seeded span it keeps, before the form's fit below, so one cut toward
      // nothing thins away rather than leaving a full-width dot. Both ends of
      // that rule would jump, so each eases in over 0.2 of full light: the lit
      // stretch opens at the peak, partway along the arc, as the peak light C
      // rises through the level, so the cut slides in from the seeded end as C
      // rises 0.2 past it, or to full light where less is left; and a mark
      // whose start is under 0.2 short of its level keeps that gap over 0.2 of
      // its span, so it is gone as its start reaches the level.
      const level = stop[0] + (stop[1] - stop[0]) * R(name, 'stop', i);
      const A = sigma * ul / lit, B = f * rt * vl / lit;
      const first = A * Math.cos(th0) + B * Math.sin(th0);
      if (first >= level) return;
      const C = Math.hypot(A, B);
      let cut = th1;
      if (C > level) {
        const phi = Math.atan2(B, A), half = Math.acos(level / C);
        const next = (b) => b + 2 * Math.PI * Math.ceil((th0 - b) / (2 * Math.PI));
        cut += (Math.min(th1, next(phi - half), next(phi + half)) - th1) * Math.min(1, (C - level) / Math.min(0.2, 1 - level));
      }
      if (level - first < 0.2) cut = th0 + (cut - th0) * (level - first) / 0.2;
      keep = (cut - th0) / (th1 - th0);
      th1 = cut;
    }
    const n = Math.min(64, Math.max(4, Math.ceil((th1 - th0) * M / 3)));
    const arc = [];
    for (let k = 0; k <= n; k++) {
      const th = th0 + (th1 - th0) * k / n;
      arc.push([sigma * M * Math.cos(th), f * m * Math.sin(th)]);
    }
    // A mitred join reaches 1 / cos(turn / 2) of the half-width from its point;
    // drawing the arc in about its centre keeps every turn.
    let turn = 0;
    for (let k = 1; k < n; k++) {
      const p = [arc[k][0] - arc[k - 1][0], arc[k][1] - arc[k - 1][1]];
      const q = [arc[k + 1][0] - arc[k][0], arc[k + 1][1] - arc[k][1]];
      turn = Math.max(turn, Math.abs(Math.atan2(p[0] * q[1] - p[1] * q[0], p[0] * q[0] + p[1] * q[1])));
    }
    const J = 1 / Math.cos(turn / 2);
    let hw = width / 2 * keep * size;
    if (tilt > 0) hw = Math.min(hw, Math.min(t, 1 - t) * len / (tilt * J));
    hw = Math.min(hw, M / (2 * J * slope));
    const k = 1 - J * slope * hw / M;
    const points = arc.map(([x, y]) => [c[0] + k * (x * u[0] + y * v[0]), c[1] + k * (x * u[1] + y * v[1])]);
    marks.push({ points, width: (q) => 2 * hw * (1 - q), at: t });
  });
  return marks;
}

// The points of `outline`'s left (side 1) or right (side -1) edge at inner
// point i. Each segment's band is a trapezoid whose half-width runs straight
// between its ends, and the outline is the edges of those bands joined at each
// point; filled under the nonzero rule it covers every band whenever each join
// adds area or takes away only area both bands at that point already cover:
// - outside a turn, the edges extend to where they cross, within `miterLimit`
//   times the half-width, or else are joined straight across (a bevel);
// - inside a turn, the edges are cut where they cross if the corner region the
//   cut leaves out lies in both bands, and otherwise fold back through the
//   point. A curl tighter than the half-width folds: its neighbouring cuts
//   would overlap, and one segment's band would lose the same region twice.
// `fold` folds an inner corner even where it could be cut.
function corner(src, half, dir, i, side, miterLimit, fold = false) {
  const [ax, ay, la] = dir[i - 1];
  const [bx, by, lb] = dir[i];
  const p = src[i - 1]; const c = src[i]; const q = src[i + 1];
  const h = half[i];
  const a0 = [p[0] - side * ay * half[i - 1], p[1] + side * ax * half[i - 1]];
  const a1 = [c[0] - side * ay * h, c[1] + side * ax * h];   // where the incoming edge ends
  const b0 = [c[0] - side * by * h, c[1] + side * bx * h];   // where the outgoing edge starts
  const b1 = [q[0] - side * by * half[i + 1], q[1] + side * bx * half[i + 1]];
  const rx = a0[0] - a1[0]; const ry = a0[1] - a1[1];
  const sx = b1[0] - b0[0]; const sy = b1[1] - b0[1];
  const wx = b0[0] - a1[0]; const wy = b0[1] - a1[1];
  const den = rx * sy - ry * sx;
  const t = (wx * sy - wy * sx) / den;     // back along the incoming edge; NaN or infinite when parallel
  const u = (wx * ry - wy * rx) / den;     // on along the outgoing edge
  const cross = [a1[0] + t * rx, a1[1] + t * ry];
  if (side * (ax * by - ay * bx) > 0) {
    const cut = t >= 0 && t <= 1 && u >= 0 && u <= 1
      && inBand(b0, p, ax, ay, la, half[i - 1], h) && inBand(a1, c, bx, by, lb, h, half[i + 1]);
    return cut && !fold ? [cross] : [a1, c, b0];
  }
  // 1 / cos(half the turn): how far a constant-width mitre reaches, in half-widths.
  const reach = 2 / Math.hypot(ay + by, ax + bx);
  const mitre = reach <= miterLimit && t <= 0 && u <= 0
    && Math.hypot(cross[0] - c[0], cross[1] - c[1]) <= miterLimit * h;
  if (mitre) return [cross];
  return a1[0] === b0[0] && a1[1] === b0[1] ? [a1] : [a1, b0];
}

// One join of `bandEdges`'s left (side 1) or right (side -1) boundary polyline
// at interior vertex i. Outside turns match `corner` identically (mitre within
// `miterLimit` when t <= 0 && u <= 0, else bevel `[a1, b0]`). Inside turns take
// `corner`'s exact cut when both trimmed endpoints lie in the neighbouring
// band, or a bounded one-sided taper crossing within `miterLimit * h` when the
// single trimmed endpoint lies in the neighbouring band; otherwise they bevel
// `[a1, b0]` instead of folding through the centreline `c` for nonzero fill.
function edgeCorner(src, half, dir, i, side, miterLimit) {
  const [ax, ay, la] = dir[i - 1];
  const [bx, by, lb] = dir[i];
  const p = src[i - 1]; const c = src[i]; const q = src[i + 1];
  const h = half[i];
  const a0 = [p[0] - side * ay * half[i - 1], p[1] + side * ax * half[i - 1]];
  const a1 = [c[0] - side * ay * h, c[1] + side * ax * h];
  const b0 = [c[0] - side * by * h, c[1] + side * bx * h];
  const b1 = [q[0] - side * by * half[i + 1], q[1] + side * bx * half[i + 1]];
  const rx = a0[0] - a1[0]; const ry = a0[1] - a1[1];
  const sx = b1[0] - b0[0]; const sy = b1[1] - b0[1];
  const wx = b0[0] - a1[0]; const wy = b0[1] - a1[1];
  const den = rx * sy - ry * sx;
  const t = (wx * sy - wy * sx) / den;
  const u = (wx * ry - wy * rx) / den;
  const cross = [a1[0] + t * rx, a1[1] + t * ry];
  if (side * (ax * by - ay * bx) > 0) {
    const b0InA = inBand(b0, p, ax, ay, la, half[i - 1], h);
    const a1InB = inBand(a1, c, bx, by, lb, h, half[i + 1]);
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1 && b0InA && a1InB) return [cross];
    if (Number.isFinite(cross[0]) && Number.isFinite(cross[1])
      && Math.hypot(cross[0] - c[0], cross[1] - c[1]) <= miterLimit * h
      && ((t < 0 && u >= 0 && u <= 1 && b0InA) || (u < 0 && t >= 0 && t <= 1 && a1InB))) {
      return [cross];
    }
    return a1[0] === b0[0] && a1[1] === b0[1] ? [a1] : [a1, b0];
  }
  const reach = 2 / Math.hypot(ay + by, ax + bx);
  const outerMitre = reach <= miterLimit && t <= 0 && u <= 0
    && Math.hypot(cross[0] - c[0], cross[1] - c[1]) <= miterLimit * h;
  if (outerMitre) return [cross];
  return a1[0] === b0[0] && a1[1] === b0[1] ? [a1] : [a1, b0];
}

// Whether c lies in the band of the segment from p along the unit direction
// (dx, dy) for length l, whose half-width runs from h0 to h1.
function inBand(c, p, dx, dy, l, h0, h1) {
  const ex = c[0] - p[0]; const ey = c[1] - p[1];
  const s = (ex * dx + ey * dy) / l;
  const tol = 1e-9 * (l + h0 + h1);
  return s >= -1e-9 && s <= 1 + 1e-9 && Math.abs(ex * dy - ey * dx) <= h0 + (h1 - h0) * s + tol;
}

// The area every one of these convex polygons covers, clipping the first by
// each in turn.
function sharedArea(polys) {
  const area = (p) => p.reduce((a, q, i) => {
    const r = p[(i + 1) % p.length];
    return a + q[0] * r[1] - r[0] * q[1];
  }, 0) / 2;
  let shared = polys[0];
  for (const clip of polys) {
    const o = Math.sign(area(clip));
    if (o === 0) return 0;
    for (let e = 0; e < clip.length && shared.length; e++) {
      const a = clip[e]; const b = clip[(e + 1) % clip.length];
      const at = (p) => o * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
      const kept = [];
      shared.forEach((p, k) => {
        const q = shared[(k + 1) % shared.length];
        const sp = at(p); const sq = at(q);
        if (sp >= 0) kept.push(p);
        if ((sp >= 0) !== (sq >= 0)) {
          const t = sp / (sp - sq);
          kept.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
        }
      });
      shared = kept;
    }
  }
  return shared.length < 3 ? 0 : Math.abs(area(shared));
}

/**
 * A path drawn up to `length` along it: the part a hand has drawn so far, and
 * where the tool is. Returns `{ points, tip, heading, length, total }`.
 *
 * `points` is the start of the path up to that length: every point passed, then
 * the tip, cut part-way along its segment. It is a prefix of the whole path, so
 * a mark built from it grows while the part already drawn stays still. `tip` is
 * its last point and `heading` the direction of travel there, in radians from
 * atan2 (canvas y runs down): along the segment the tip lies on, the one that
 * arrives when the tip sits on a point, and the first segment at length 0. Zero
 * length segments are skipped, and a path with none gives 0. `length` is the
 * length drawn, the argument clamped to 0..total, and `total` the whole path's
 * length.
 *
 * Since `length` is clamped, Infinity draws everything. `close` adds
 * the edge from the last point back to the first, as `lengthOf` does, when
 * there are more than two points. The arrays returned are new; `pts` is not
 * changed.
 *
 * Give a varying width as a function of the length along the whole path, for
 * example `outline(points, (u) => w(u * length / total))`, not of the prefix's
 * own fraction, or the line re-shapes as it grows. Use the returned `length`,
 * not the one passed in: past the end that one runs `w` out of its range, and
 * `outline` throws. At length 0, or a length so
 * small the cut rounds back onto the first point, `points` holds one point,
 * which is no line yet: skip drawing it, since `outline` throws. A cut never
 * repeats the point before it.
 */
function grow(pts, length, close = false) {
  if (!pts || pts.length === 0) throw new RangeError('grow: needs at least one point');
  if (typeof length !== 'number' || Number.isNaN(length)) throw new TypeError(`grow: length must be a number, got ${length}`);
  const src = close && pts.length > 2 ? [...pts, pts[0]] : pts;
  const segs = [];
  let total = 0;
  for (let i = 1; i < src.length; i++) {
    const d = Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1]);
    if (d > 0) { segs.push(i); total += d; }
  }
  const want = Math.min(Math.max(length, 0), total);
  const points = [[src[0][0], src[0][1]]];
  let heading = 0;
  let walked = 0;
  for (let k = 0; k < segs.length; k++) {
    const a = src[segs[k] - 1]; const b = src[segs[k]];
    const dx = b[0] - a[0]; const dy = b[1] - a[1];
    const d = Math.hypot(dx, dy);
    if (k === 0 || walked < want) heading = Math.atan2(dy, dx);
    if (walked >= want) break;
    if (walked + d <= want) {
      points.push([b[0], b[1]]);
      walked += d;
    } else {
      const t = (want - walked) / d;
      const cut = [a[0] + dx * t, a[1] + dy * t];
      // A length too small to move off `a` in floating point rounds back onto it.
      if (cut[0] !== a[0] || cut[1] !== a[1]) points.push(cut);
      break;
    }
  }
  const tip = points[points.length - 1];
  return { points, tip: [tip[0], tip[1]], heading, length: want, total };
}

/**
 * Index a polyline once for O(log V) arc-length queries (`sampleAt`) and
 * O(log V + k) prefix extraction (`grow`).
 *
 * `pts` is a non-empty array of finite `[x, y]` points; `opt.close` (default
 * false) adds the closing edge when there are more than two points, matching
 * `grow` and `lengthOf`. Vertices are copied into internal typed arrays with
 * consecutive zero-length steps collapsed, while `bounds` covers every input
 * point. Exact per-segment lengths are stored beside cumulative arc lengths so
 * `grow(length)` matches `grow(pts, length, close)` bit-for-bit.
 *
 * The returned handle is frozen and carries methods, so pieces using `solve`
 * cache or multi-worker `exportFilm` should store plain point arrays in state
 * and build the handle lazily in `draw`.
 */
function preparePath(pts, opt = {}) {
  if (pts === undefined || pts === null || (Array.isArray(pts) && pts.length === 0)) {
    throw new RangeError('preparePath: needs at least one point');
  }
  if (!Array.isArray(pts)) {
    throw new TypeError('preparePath: expected finite [x, y] points');
  }
  if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) {
    throw new TypeError(`preparePath: options must be an object, got ${String(opt)}`);
  }
  for (const key of Object.keys(opt)) {
    if (key !== 'close') throw new Error(`preparePath: unknown option ${key}; it takes close`);
  }
  if (opt.close !== undefined && typeof opt.close !== 'boolean') {
    throw new TypeError(`preparePath: close must be a boolean, got ${String(opt.close)}`);
  }
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new TypeError('preparePath: expected finite [x, y] points');
    }
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const closed = opt.close === true && pts.length > 2;
  const srcLen = closed ? pts.length + 1 : pts.length;
  const at = (i) => (i < pts.length ? pts[i] : pts[0]);

  let segCount = 0;
  for (let i = 1; i < srcLen; i++) {
    const a = at(i - 1); const b = at(i);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 0) segCount++;
  }

  const count = segCount + 1;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const cum = new Float64Array(count);
  const segLen = new Float64Array(segCount);
  xs[0] = pts[0][0];
  ys[0] = pts[0][1];
  let total = 0;
  let seg = 0;
  for (let i = 1; i < srcLen; i++) {
    const a = at(i - 1); const b = at(i);
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d > 0) {
      segLen[seg] = d;
      total += d;
      cum[seg + 1] = total;
      xs[seg + 1] = b[0];
      ys[seg + 1] = b[1];
      seg++;
    }
  }
  if (!Number.isFinite(total)) throw new RangeError('preparePath: length overflow');

  const firstHeading = segCount > 0 ? Math.atan2(ys[1] - ys[0], xs[1] - xs[0]) : 0;
  const bounds = Object.freeze([minX, minY, maxX, maxY]);
  const lengths = new Float64Array(cum);

  const locate = (want) => {
    let lo = 0;
    let hi = segCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cum[mid + 1] < want) lo = mid + 1; else hi = mid;
    }
    return lo;
  };

  function sampleAt(length) {
    if (typeof length !== 'number' || Number.isNaN(length)) {
      throw new TypeError(`preparePath: length must be a number, got ${String(length)}`);
    }
    const want = Math.min(Math.max(length, 0), total);
    if (segCount === 0) {
      return { point: [xs[0], ys[0]], heading: 0, index: 0, t: 0, length: 0, total: 0 };
    }
    if (want <= 0) {
      return { point: [xs[0], ys[0]], heading: firstHeading, index: 0, t: 0, length: 0, total };
    }
    const idx = locate(want);
    const dx = xs[idx + 1] - xs[idx];
    const dy = ys[idx + 1] - ys[idx];
    const heading = Math.atan2(dy, dx);
    if (cum[idx] + segLen[idx] <= want) {
      return { point: [xs[idx + 1], ys[idx + 1]], heading, index: idx, t: 1, length: want, total };
    }
    const frac = (want - cum[idx]) / segLen[idx];
    return {
      point: [xs[idx] + dx * frac, ys[idx] + dy * frac],
      heading,
      index: idx,
      t: frac,
      length: want,
      total,
    };
  }

  function growPrepared(length) {
    if (typeof length !== 'number' || Number.isNaN(length)) {
      throw new TypeError(`preparePath: length must be a number, got ${String(length)}`);
    }
    const want = Math.min(Math.max(length, 0), total);
    if (segCount === 0) {
      return { points: [[xs[0], ys[0]]], tip: [xs[0], ys[0]], heading: 0, length: 0, total: 0 };
    }
    if (want <= 0) {
      return { points: [[xs[0], ys[0]]], tip: [xs[0], ys[0]], heading: firstHeading, length: 0, total };
    }
    const idx = locate(want);
    const dx = xs[idx + 1] - xs[idx];
    const dy = ys[idx + 1] - ys[idx];
    const heading = Math.atan2(dy, dx);
    if (cum[idx] + segLen[idx] <= want) {
      const points = new Array(idx + 2);
      for (let i = 0; i <= idx + 1; i++) points[i] = [xs[i], ys[i]];
      return { points, tip: [xs[idx + 1], ys[idx + 1]], heading, length: want, total };
    }
    const frac = (want - cum[idx]) / segLen[idx];
    const cx = xs[idx] + dx * frac;
    const cy = ys[idx] + dy * frac;
    const moved = cx !== xs[idx] || cy !== ys[idx];
    const points = new Array(moved ? idx + 2 : idx + 1);
    for (let i = 0; i <= idx; i++) points[i] = [xs[i], ys[i]];
    if (moved) points[idx + 1] = [cx, cy];
    const tip = moved ? [cx, cy] : [xs[idx], ys[idx]];
    return { points, tip, heading, length: want, total };
  }

  return Object.freeze({ total, bounds, closed, count, lengths, sampleAt, grow: growPrepared });
}

const MAX_PATH_FRAMES = 1000000;

/**
 * Sample evenly spaced frames `{ point, tangent, normal, u, length }` along a
 * polyline in one call, built on `preparePath`.
 *
 * `spec` is either a positive finite `spacing` in design units or an options
 * object `{ spacing, count, close = false }` specifying exactly one of
 * `spacing` or `count` (at most 1,000,000 frames). Every frame carries a fresh
 * `[x, y]` `point`, unit forward `tangent`, unit `normal`
 * (`[-tangent[1], tangent[0]]`, matching `outline` and `offsetPolyline`, which
 * points right of travel on a y-down canvas), normalized arc-length fraction
 * `u` in `[0, 1]`, and cumulative arc `length` matching
 * `preparePath(pts, { close })`.
 *
 * On an open path (`close: false`), `spacing` divides the total length into
 * `Math.max(1, Math.round(total / spacing))` equal steps so `u` runs from `0`
 * to `1` inclusive (single `count: 1` returns `u = 0`). On a closed loop
 * (`close: true` with more than two points), `u` runs `i / n` for
 * `0 <= i < n` so the seam vertex is not repeated.
 */
function pathFrames(pts, spec) {
  if (!Array.isArray(pts)) {
    throw new TypeError('pathFrames: expected finite [x, y] points');
  }
  let spacing;
  let count;
  let close = false;
  if (typeof spec === 'number') {
    spacing = spec;
  } else if (spec !== null && typeof spec === 'object' && !Array.isArray(spec)) {
    for (const key of Object.keys(spec)) {
      if (key !== 'spacing' && key !== 'count' && key !== 'close') {
        throw new Error(`pathFrames: unknown option ${key}; it takes spacing, count, close`);
      }
    }
    if (spec.close !== undefined && typeof spec.close !== 'boolean') {
      throw new TypeError(`pathFrames: close must be a boolean, got ${String(spec.close)}`);
    }
    spacing = spec.spacing;
    count = spec.count;
    close = spec.close === true;
  } else {
    throw new TypeError(`pathFrames: expected a positive spacing or options object, got ${String(spec)}`);
  }
  if (spacing !== undefined && count !== undefined) {
    throw new RangeError('pathFrames: pass either spacing or count, not both');
  }
  if (spacing === undefined && count === undefined) {
    throw new RangeError('pathFrames: needs either spacing or count');
  }
  if (spacing !== undefined && (typeof spacing !== 'number' || !Number.isFinite(spacing) || spacing <= 0)) {
    throw new RangeError(`pathFrames: spacing must be a finite number above 0, got ${spacing}`);
  }
  if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_PATH_FRAMES)) {
    throw new RangeError(`pathFrames: count must be an integer from 1 to ${MAX_PATH_FRAMES}, got ${count}`);
  }
  if (pts.length < 2) {
    throw new RangeError('pathFrames: needs two distinct points');
  }
  let prep;
  try {
    prep = preparePath(pts, { close });
  } catch (err) {
    const msg = err.message.replace(/^preparePath:/, 'pathFrames:');
    throw err instanceof TypeError ? new TypeError(msg) : new RangeError(msg);
  }
  if (prep.total === 0) {
    throw new RangeError('pathFrames: needs two distinct points');
  }
  let n;
  if (count !== undefined) {
    n = count;
  } else {
    const steps = Math.max(1, Math.round(prep.total / spacing));
    n = prep.closed ? steps : steps + 1;
    if (!Number.isFinite(n) || n > MAX_PATH_FRAMES) {
      throw new RangeError(`pathFrames: spacing produces ${n} frames, over the ${MAX_PATH_FRAMES} limit`);
    }
  }
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const u = prep.closed ? i / n : (n === 1 ? 0 : i / (n - 1));
    const s = prep.sampleAt(u * prep.total);
    const tx = Math.cos(s.heading);
    const ty = Math.sin(s.heading);
    out[i] = {
      point: s.point,
      tangent: [tx, ty],
      normal: [-ty, tx],
      u,
      length: s.length,
    };
  }
  return out;
}

/** The box of a piece's design size, as [x0, y0, x1, y1]. */
function boxOf(size, inset = 0) {
  return [inset, inset, size.w - inset, size.h - inset];
}

function inside(p, box) {
  return p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3];
}

// Points on a shared boundary are computed from the same inputs by the same
// expression, so they are bit-identical and can be matched exactly. The fix is
// never a tolerance -- but a clipped endpoint arrives from two different
// segments, so this one compares within the printable resolution rather than
// pretending otherwise.
function same(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

/**
 * Clip a closed ring to a box, for FILLING: the part of the area inside the
 * box, as closed rings (one box side at a time).
 * `clipPolyline` returns runs, which are right for a stroke and wrong for a
 * fill: filling an open run closes it with a chord across the form. Returns
 * [] when nothing is inside, else one ring, its closing point not repeated;
 * a form the box cuts into several parts comes back as one ring joined along
 * the box's side, which fills as the parts do.
 */
function clipPolygon(pts, box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[2] < box[0] || box[3] < box[1]) {
    throw new TypeError('clipPolygon: box must be [x0, y0, x1, y1] with x1 >= x0 and y1 >= y0');
  }
  const [x0, y0, x1, y1] = box;
  let ring = pts.map((p) => [p[0], p[1]]);
  // Each side: [axis, limit, keep when the coordinate is over it].
  for (const [axis, limit, over] of [[0, x0, true], [0, x1, false], [1, y0, true], [1, y1, false]]) {
    const inside = (p) => (over ? p[axis] >= limit : p[axis] <= limit), out = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], ain = inside(a), bin = inside(b);
      if (ain) out.push(a);
      if (ain !== bin) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]), cut = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        cut[axis] = limit;
        out.push(cut);
      }
    }
    ring = out;
    if (ring.length === 0) return [];
  }
  return ring.length < 3 ? [] : [ring];
}

/**
 * Variable-width lost-and-found contour outlines (`[ring, ...]` for `fill`),
 * splitting a path into smoothly tapered open sub-strokes wherever the full
 * width drops to or below `minWidth` (default `0.25`, e.g. sunlit edges where
 * `normal · light` is high). `width` may be a number, an array per point, or
 * `(u, info) => w` receiving `{ index, point, tangent, normal, length, total }`.
 */
function litOutline(pts, width, opt = {}) {
  if (opt === null || typeof opt !== 'object' || Array.isArray(opt)) {
    throw new TypeError(`litOutline: options must be an object, got ${String(opt)}`);
  }
  for (const key of Object.keys(opt)) {
    if (key !== 'minWidth' && key !== 'taper' && key !== 'cap' && key !== 'miterLimit' && key !== 'closed') {
      throw new Error(`litOutline: unknown option ${key}; it takes minWidth, taper, cap, miterLimit, closed`);
    }
  }
  const { minWidth = 0.25, taper = 0.15, cap = 'round', miterLimit = 4, closed = false } = opt;
  if (cap !== 'round' && cap !== 'butt') throw new RangeError(`litOutline: cap must be 'round' or 'butt', got ${cap}`);
  if (!Number.isFinite(minWidth) || minWidth < 0) throw new RangeError(`litOutline: minWidth must be finite and not negative, got ${minWidth}`);
  if (!Number.isFinite(taper) || taper < 0 || taper > 0.5) throw new RangeError(`litOutline: taper must be in [0, 0.5], got ${taper}`);
  if (typeof closed !== 'boolean') throw new TypeError(`litOutline: closed must be a boolean, got ${String(closed)}`);
  if (!Number.isFinite(miterLimit) || miterLimit < 1) throw new RangeError('litOutline: miterLimit must be finite and at least 1');
  if (!Array.isArray(pts)) throw new TypeError('litOutline: expected finite [x, y] points');

  let widthFn = width;
  const perPoint = Array.isArray(width);
  if (typeof width === 'number') {
    if (!Number.isFinite(width) || width < 0) throw new RangeError(`litOutline: width must be finite and not negative, got ${width}`);
    widthFn = () => width;
  } else if (!perPoint && typeof width !== 'function') {
    throw new TypeError('litOutline: width must be a number, a function, or an array of widths');
  }
  if (perPoint && width.length !== pts.length) throw new RangeError(`litOutline: ${width.length} widths for ${pts.length} points`);

  const src = [], from = [];
  pts.forEach((p, i) => {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new TypeError('litOutline: expected finite [x, y] points');
    const q = src[src.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) { src.push([p[0], p[1]]); from.push(i); }
  });
  if (closed) {
    const z = src[src.length - 1];
    if (src.length > 1 && z[0] === src[0][0] && z[1] === src[0][1]) { src.pop(); from.pop(); }
    if (src.length < 3) throw new RangeError('litOutline: a closed outline needs three distinct points');
  }
  const n = src.length;
  if (n < 2) throw new RangeError('litOutline: needs two distinct points');

  const segDir = [], run = [0];
  for (let i = 1; i < (closed ? n + 1 : n); i++) {
    const dx = src[i % n][0] - src[i - 1][0], dy = src[i % n][1] - src[i - 1][1];
    const len = Math.hypot(dx, dy);
    segDir.push([dx / len, dy / len, len]);
    run.push(run[i - 1] + len);
  }
  const total = run[run.length - 1];
  if (!Number.isFinite(total) || total <= 0) throw new RangeError('litOutline: needs two distinct points');

  const wArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let tx, ty;
    if (closed) {
      const d0 = segDir[(i + n - 1) % n], d1 = segDir[i];
      tx = d0[0] + d1[0]; ty = d0[1] + d1[1];
    } else if (i === 0) {
      [tx, ty] = segDir[0];
    } else if (i === n - 1) {
      [tx, ty] = segDir[n - 2];
    } else {
      tx = segDir[i - 1][0] + segDir[i][0]; ty = segDir[i - 1][1] + segDir[i][1];
    }
    let tl = Math.hypot(tx, ty);
    if (tl <= 1e-12) { [tx, ty] = segDir[Math.min(i, segDir.length - 1)]; tl = 1; }
    tx /= tl; ty /= tl;
    const nrm = [-ty, tx];
    const u = run[i] / total;
    const w = perPoint ? width[from[i]] : widthFn(u, {
      index: from[i],
      point: src[i],
      tangent: [tx, ty],
      normal: nrm,
      length: run[i],
      total,
    });
    if (!Number.isFinite(w) || w < 0) throw new RangeError(`litOutline: width must be finite and not negative, got ${w}`);
    wArr[i] = w;
  }

  let anyLost = false, anyFound = false;
  for (let i = 0; i < n; i++) {
    if (wArr[i] <= minWidth) anyLost = true;
    else anyFound = true;
  }
  if (!anyFound) return [];
  if (!anyLost) {
    return [outline(src, Array.from(wArr), { cap, miterLimit, closed })];
  }

  // Rotate closed loops to start at a lost vertex so a visible stroke never splits across index 0.
  let seqPts = src, seqW = Array.from(wArr);
  if (closed) {
    let start = 0;
    while (start < n && wArr[start] > minWidth) start++;
    seqPts = [];
    seqW = [];
    for (let k = 0; k <= n; k++) {
      const idx = (start + k) % n;
      seqPts.push(src[idx]);
      seqW.push(wArr[idx]);
    }
  }

  const runs = [];
  let curPts = null, curW = null, lostStart = false;
  for (let i = 0; i < seqPts.length - 1; i++) {
    const pA = seqPts[i], pB = seqPts[i + 1];
    const wA = seqW[i], wB = seqW[i + 1];
    const visA = wA > minWidth, visB = wB > minWidth;
    if (visA && visB) {
      if (!curPts) { curPts = [pA]; curW = [wA]; lostStart = false; }
      curPts.push(pB); curW.push(wB);
    } else if (!visA && visB) {
      const t = (minWidth - wA) / (wB - wA);
      const cut = [pA[0] + (pB[0] - pA[0]) * t, pA[1] + (pB[1] - pA[1]) * t];
      curPts = [cut, pB];
      curW = [0, wB];
      lostStart = true;
    } else if (visA && !visB) {
      if (!curPts) { curPts = [pA]; curW = [wA]; lostStart = false; }
      const t = (wA - minWidth) / (wA - wB);
      const cut = [pA[0] + (pB[0] - pA[0]) * t, pA[1] + (pB[1] - pA[1]) * t];
      curPts.push(cut); curW.push(0);
      runs.push({ pts: curPts, w: curW, lostStart, lostEnd: true });
      curPts = null; curW = null;
    }
  }
  if (curPts) runs.push({ pts: curPts, w: curW, lostStart, lostEnd: false });

  const rings = [];
  for (const r of runs) {
    const cleanPts = [], cleanW = [];
    for (let i = 0; i < r.pts.length; i++) {
      const prev = cleanPts[cleanPts.length - 1];
      if (!prev || Math.hypot(r.pts[i][0] - prev[0], r.pts[i][1] - prev[1]) > 1e-9) {
        cleanPts.push(r.pts[i]);
        cleanW.push(r.w[i]);
      } else if (i === r.pts.length - 1) {
        cleanW[cleanW.length - 1] = r.w[i];
      }
    }
    if (cleanPts.length < 2) continue;
    const cum = [0];
    for (let i = 1; i < cleanPts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(cleanPts[i][0] - cleanPts[i - 1][0], cleanPts[i][1] - cleanPts[i - 1][1]));
    }
    const rLen = cum[cum.length - 1];
    if (!(rLen > 1e-6)) continue;
    const taperLen = taper * rLen;
    const shapedW = cleanW.map((v, i) => {
      let k = 1;
      if (taperLen > 0) {
        if (r.lostStart && cum[i] < taperLen) k = Math.min(k, Math.sin((Math.PI * 0.5 * cum[i]) / taperLen));
        if (r.lostEnd && rLen - cum[i] < taperLen) k = Math.min(k, Math.sin((Math.PI * 0.5 * (rLen - cum[i])) / taperLen));
      }
      if ((r.lostStart && i === 0) || (r.lostEnd && i === cleanPts.length - 1)) return 0;
      return v * k;
    });
    if (shapedW.every((v) => v <= 0)) continue;
    rings.push(outline(cleanPts, shapedW, { cap, miterLimit, closed: false }));
  }
  return rings;
}

module.exports = { poly, stroke, fill, outline, litOutline, bandEdges, broadNib, pointedNib, skeletal, crossContours, clipSegment, clipPolyline, clipPolygon, grow, preparePath, pathFrames, boxOf };
