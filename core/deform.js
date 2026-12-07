// A drawn shape bent by a few pins: the shape is meshed once, and each frame
// the mesh moves so that the pins sit where they are put and every small
// piece of the shape keeps its own form as nearly as it can, turning but not
// stretching (Sorkine & Alexa 2007, "As-rigid-as-possible surface modeling",
// in the plane). Frame-pure: the answer depends on the pins alone.
//
// Nothing here knows what kind of art a piece makes.
'use strict';

const { earcut } = require('./earcut.js');
const { delaunay } = require('./mesh.js');
const { pointInPoly, resample } = require('./geom.js');
const { orient2d } = require('./robust-predicates.js');
const { drawMesh } = require('./image.js');

// Exact orientation of c against a -> b; mesh coordinates stay far below overflow.
const orient = (a, b, c) => orient2d(a[0], a[1], b[0], b[1], c[0], c[1]);

function ring2(who, ring) {
  if (!Array.isArray(ring) || ring.length < 3 || !ring.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) {
    throw new TypeError(`${who}: takes a closed outline of at least 3 finite [x, y] points, the closing point not repeated`);
  }
}

// The 0.1.0 crossing test, kept so a mesh without holes is built exactly as before.
function within(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

// The 0.1.0 mesh for an outline without holes: the edge resampled evenly, a
// lattice inside it, Delaunay triangles whose centroids fall inside.
function plainMesh(outline, spacing) {
  const edge = resample(outline, spacing, true);
  if (edge.length > 1 && edge[0][0] === edge[edge.length - 1][0] && edge[0][1] === edge[edge.length - 1][1]) edge.pop();
  const xs = edge.map((p) => p[0]), ys = edge.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if ((x1 - x0) * (y1 - y0) / (spacing * spacing) > 250000) throw new RangeError('shapeMesh: spacing is too small for this outline; it would lay over 250000 points');
  const points = edge.map((p) => [...p]), near = (spacing * 0.6) ** 2, row = spacing * Math.sqrt(3) / 2;
  for (let j = 0, y = y0 + row / 2; y < y1; y += row, j++) {
    for (let x = x0 + (j % 2 ? spacing : spacing / 2); x < x1; x += spacing) {
      if (within(edge, x, y) && !edge.some((p) => (p[0] - x) ** 2 + (p[1] - y) ** 2 < near)) points.push([x, y]);
    }
  }
  const triangles = delaunay(points).triangles.filter(([a, b, c]) => within(edge, (points[a][0] + points[b][0] + points[c][0]) / 3, (points[a][1] + points[b][1] + points[c][1]) / 3));
  return { points, triangles, outline: edge.map((_, i) => i), holes: [] };
}

function sampleRing(ring, spacing) {
  const clean = [];
  for (const p of ring) {
    const prev = clean[clean.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) clean.push([p[0], p[1]]);
  }
  if (clean.length > 1 && clean[0][0] === clean[clean.length - 1][0] && clean[0][1] === clean[clean.length - 1][1]) clean.pop();
  if (clean.length < 3) return ring.map((p) => [p[0], p[1]]);
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i], b = clean[(i + 1) % clean.length];
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(seg / spacing));
    out.push([a[0], a[1]]);
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function edgeKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function strictlyCross(points, u, v, a, b) {
  if (a === u || a === v || b === u || b === v) return false;
  const pu = points[u], pv = points[v], pa = points[a], pb = points[b];
  const o1 = Math.sign(orient(pu, pv, pa)), o2 = Math.sign(orient(pu, pv, pb));
  if (o1 === 0 || o2 === 0 || o1 === o2) return false;
  const o3 = Math.sign(orient(pa, pb, pu)), o4 = Math.sign(orient(pa, pb, pv));
  return o3 !== 0 && o4 !== 0 && o3 !== o4;
}

function pointStrictlyOnSeg(points, u, v, w) {
  if (w === u || w === v) return false;
  const pu = points[u], pv = points[v], pw = points[w];
  if (orient(pu, pv, pw) !== 0) return false;
  const minX = Math.min(pu[0], pv[0]), maxX = Math.max(pu[0], pv[0]);
  const minY = Math.min(pu[1], pv[1]), maxY = Math.max(pu[1], pv[1]);
  return pw[0] >= minX && pw[0] <= maxX && pw[1] >= minY && pw[1] <= maxY
    && (pw[0] !== pu[0] || pw[1] !== pu[1]) && (pw[0] !== pv[0] || pw[1] !== pv[1]);
}

function triangulateSimpleRing(points, indices) {
  if (indices.length < 3) return [];
  if (indices.length === 3) return [[indices[0], indices[1], indices[2]]];
  const flat = [];
  for (const idx of indices) flat.push(points[idx][0], points[idx][1]);
  const raw = earcut(flat);
  const out = [];
  for (let i = 0; i < raw.length; i += 3) {
    out.push([indices[raw[i]], indices[raw[i + 1]], indices[raw[i + 2]]]);
  }
  return out;
}

function enforceConstraints(points, initialTris, rawConstraints) {
  let tris = initialTris;
  const present = new Set();
  for (const [a, b, c] of tris) {
    present.add(edgeKey(a, b)); present.add(edgeKey(b, c)); present.add(edgeKey(c, a));
  }
  const queue = [];
  for (const [u, v] of rawConstraints) {
    if (u !== v && !present.has(edgeKey(u, v))) queue.push([u, v]);
  }
  if (queue.length === 0) return tris;

  while (queue.length > 0) {
    const [u, v] = queue.pop();
    if (u === v || present.has(edgeKey(u, v))) continue;
    // If another mesh point sits collinearly on (u, v), split the constraint there.
    let splitMid = -1, bestDist = Infinity;
    for (let w = 0; w < points.length; w++) {
      if (pointStrictlyOnSeg(points, u, v, w)) {
        const d = (points[w][0] - points[u][0]) ** 2 + (points[w][1] - points[u][1]) ** 2;
        if (d < bestDist) { bestDist = d; splitMid = w; }
      }
    }
    if (splitMid >= 0) {
      queue.push([splitMid, v], [u, splitMid]);
      continue;
    }

    const kept = [], crossed = [];
    for (const tri of tris) {
      const [a, b, c] = tri;
      if (strictlyCross(points, u, v, a, b) || strictlyCross(points, u, v, b, c) || strictlyCross(points, u, v, c, a)) {
        crossed.push(tri);
      } else {
        kept.push(tri);
      }
    }
    if (crossed.length === 0) continue;

    const dirSet = new Set();
    for (const [a, b, c] of crossed) {
      dirSet.add(`${a}>${b}`); dirSet.add(`${b}>${c}`); dirSet.add(`${c}>${a}`);
    }
    const nextOf = new Map();
    for (const [a, b, c] of crossed) {
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        if (!dirSet.has(`${q}>${p}`)) nextOf.set(p, q);
      }
    }
    const ring = [];
    let cur = u;
    for (let step = 0; step < nextOf.size + 2 && cur !== undefined; step++) {
      ring.push(cur);
      cur = nextOf.get(cur);
      if (cur === u) break;
    }
    const vPos = ring.indexOf(v);
    if (cur !== u || vPos <= 0) continue;
    const chain1 = ring.slice(0, vPos + 1);
    const chain2 = [...ring.slice(vPos), u];
    const patched = [...triangulateSimpleRing(points, chain1), ...triangulateSimpleRing(points, chain2)];
    tris = kept.concat(patched);
    present.clear();
    for (const [a, b, c] of tris) {
      present.add(edgeKey(a, b)); present.add(edgeKey(b, c)); present.add(edgeKey(c, a));
    }
  }
  return tris;
}

/**
 * A mesh for a filled outline. Without a `holes` option it is the 0.1.0 mesh:
 * the edge resampled evenly every `spacing` units, points `spacing` apart
 * inside, Delaunay triangles kept where their centre falls inside. With
 * `holes` (an array of rings, `[]` allowed) every outer and hole edge is cut
 * into steps of at most `spacing`, keeping exact corners, points fill the
 * domain outside every hole, and the triangles are boundary-constrained, so
 * none bridges a narrow concave gap or a hole. Returns
 * `{ points, triangles, outline, holes }`: `outline` lists the indices of the
 * outer edge points in order and `holes` lists each hole's edge indices, so the
 * bent outer ring is `outline.map((i) => bent[i])` and each bent hole is
 * `hole.map((i) => bent[i])`.
 */
function shapeMesh(outline, spacing, opts = {}) {
  ring2('shapeMesh', outline);
  if (!(spacing > 0 && Number.isFinite(spacing))) throw new RangeError(`shapeMesh: spacing must be a distance over 0, got ${spacing}`);
  const cfg = Array.isArray(opts) ? { holes: opts } : opts;
  if (!cfg || typeof cfg !== 'object') throw new TypeError('shapeMesh: options must be an object or an array of hole rings');
  const rawHoles = cfg.holes === undefined ? [] : cfg.holes;
  if (!Array.isArray(rawHoles)) throw new TypeError('shapeMesh: holes must be an array of closed outlines');
  for (const h of rawHoles) ring2('shapeMesh', h);
  if (cfg.holes === undefined) return plainMesh(outline, spacing);

  const edge = sampleRing(outline, spacing);
  const holeEdges = rawHoles.map((h) => sampleRing(h, spacing));
  const xs = edge.map((p) => p[0]), ys = edge.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if ((x1 - x0) * (y1 - y0) / (spacing * spacing) > 250000) throw new RangeError('shapeMesh: spacing is too small for this outline; it would lay over 250000 points');

  const points = edge.map((p) => [...p]);
  const outlineIdx = edge.map((_, i) => i);
  const holesIdx = holeEdges.map((he) => {
    const start = points.length;
    for (const p of he) points.push([p[0], p[1]]);
    return he.map((_, i) => start + i);
  });
  const boundaryCount = points.length;
  const near = (spacing * 0.6) ** 2, row = spacing * Math.sqrt(3) / 2;
  const inDomain = (x, y) => pointInPoly([x, y], edge) && !holeEdges.some((he) => pointInPoly([x, y], he));

  // A triangular lattice inside the outline and outside every hole, kept clear of boundary points.
  for (let j = 0, y = y0 + row / 2; y < y1; y += row, j++) {
    for (let x = x0 + (j % 2 ? spacing : spacing / 2); x < x1; x += spacing) {
      if (!inDomain(x, y)) continue;
      let tooNear = false;
      for (let b = 0; b < boundaryCount; b++) {
        if ((points[b][0] - x) ** 2 + (points[b][1] - y) ** 2 < near) { tooNear = true; break; }
      }
      if (!tooNear) points.push([x, y]);
    }
  }

  const constraints = [];
  for (let i = 0; i < outlineIdx.length; i++) constraints.push([outlineIdx[i], outlineIdx[(i + 1) % outlineIdx.length]]);
  for (const hIdx of holesIdx) {
    for (let i = 0; i < hIdx.length; i++) constraints.push([hIdx[i], hIdx[(i + 1) % hIdx.length]]);
  }
  const constrained = enforceConstraints(points, delaunay(points).triangles, constraints);
  const triangles = constrained.filter(([a, b, c]) => {
    const cx = (points[a][0] + points[b][0] + points[c][0]) / 3;
    const cy = (points[a][1] + points[b][1] + points[c][1]) / 3;
    return inDomain(cx, cy);
  });
  return { points, triangles, outline: outlineIdx, holes: holesIdx };
}

function dijkstraOnMesh(around, edgeLengths, source) {
  const n = around.length;
  const dist = new Float64Array(n).fill(Infinity);
  dist[source] = 0;
  const heapV = [source], heapD = [0];
  while (heapV.length > 0) {
    const u = heapV[0], du = heapD[0];
    const lastV = heapV.pop(), lastD = heapD.pop();
    if (heapV.length > 0) {
      heapV[0] = lastV; heapD[0] = lastD;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let s = i;
        if (l < heapD.length && heapD[l] < heapD[s]) s = l;
        if (r < heapD.length && heapD[r] < heapD[s]) s = r;
        if (s === i) break;
        [heapV[i], heapV[s]] = [heapV[s], heapV[i]];
        [heapD[i], heapD[s]] = [heapD[s], heapD[i]];
        i = s;
      }
    }
    if (du > dist[u]) continue;
    const nbrs = around[u], lens = edgeLengths[u];
    for (let k = 0; k < nbrs.length; k++) {
      const v = nbrs[k], nd = du + lens[k];
      if (nd < dist[v]) {
        dist[v] = nd;
        let i = heapV.length;
        heapV.push(v); heapD.push(nd);
        while (i > 0) {
          const p = (i - 1) >> 1;
          if (heapD[p] <= heapD[i]) break;
          [heapV[p], heapV[i]] = [heapV[i], heapV[p]];
          [heapD[p], heapD[i]] = [heapD[i], heapD[p]];
          i = p;
        }
      }
    }
  }
  return dist;
}

// The start when some pin has a falloff: each free point moved by the pins'
// shifts, weighted by distance and eased out by the nearest falloff, and held
// at rest past every pin's reach. `dist(idx)` gives every point's distance
// from pin `idx`. Fills the arrays in `out`.
function falloffStart(rest, around, held, dist, { x, y, gx, gy, wGuide, lockedRest }) {
  const pinList = [];
  for (const [idx, info] of held) {
    pinList.push({ sx: info.pos[0] - rest[idx][0], sy: info.pos[1] - rest[idx][1], falloff: info.falloff, dist: dist(idx) });
  }
  for (let i = 0; i < rest.length; i++) {
    if (held.has(i)) {
      const p = held.get(i).pos;
      x[i] = p[0]; y[i] = p[1];
      gx[i] = p[0]; gy[i] = p[1];
      continue;
    }
    let minRatio = Infinity;
    let wx = 0, wy = 0, wSum = 0;
    for (const p of pinList) {
      const d = p.dist[i];
      if (!Number.isFinite(d)) continue;
      const ratio = Number.isFinite(p.falloff) ? d / p.falloff : 0;
      if (ratio < minRatio) minRatio = ratio;
      if (ratio < 1) {
        const atten = Number.isFinite(p.falloff) ? (1 - ratio * ratio * (3 - 2 * ratio)) : 1;
        const w = (atten * atten) / (d * d + 1);
        wx += w * p.sx; wy += w * p.sy; wSum += w;
      }
    }
    if (minRatio >= 1) {
      lockedRest[i] = 1;
      x[i] = rest[i][0]; y[i] = rest[i][1];
      gx[i] = rest[i][0]; gy[i] = rest[i][1];
    } else {
      const s = minRatio * minRatio * (3 - 2 * minRatio);
      const atten = 1 - s;
      gx[i] = rest[i][0] + (wSum > 0 ? (wx / wSum) * atten : 0);
      gy[i] = rest[i][1] + (wSum > 0 ? (wy / wSum) * atten : 0);
      x[i] = gx[i];
      y[i] = gy[i];
      wGuide[i] = Math.max(1, around[i].length) * (0.2 * atten + (s * s) / Math.max(1e-6, 1 - s));
    }
  }
}

/**
 * Prepares a mesh for bending and returns `bend(pins, opt)`. `pins` is a list
 * of `[index, [x, y], falloff?]`: the mesh point `index` is put at [x, y].
 * `bend` returns every point's new place, in the mesh's order. It starts from
 * the rest shape each time, so a frame depends on its own pins alone.
 * `opt.rounds` (default 8) is how many times the pieces are turned and the
 * points moved; `opt.falloff` limits pin influence by distance (measured over
 * triangle-graph shortest paths when `opt.distance` is `'geodesic'`, the
 * default, or straight-line rest distance when `'euclidean'`), isolating
 * opposite sides of a concave air gap. Without any falloff the bend is the
 * 0.1.0 one and no distance is measured. With no pin the rest shape comes
 * back; with one pin and no falloff, it moves whole.
 */
function deformer(mesh) {
  if (!mesh || !Array.isArray(mesh.points) || !Array.isArray(mesh.triangles)) throw new TypeError('deformer: takes a mesh { points, triangles }, such as shapeMesh gives');
  const rest = mesh.points, n = rest.length, links = Array.from({ length: n }, () => new Set());
  for (const t of mesh.triangles) {
    if (!Array.isArray(t) || t.length !== 3 || !t.every((i) => Number.isInteger(i) && i >= 0 && i < n)) throw new TypeError('deformer: each triangle must be three indices into points');
    for (let k = 0; k < 3; k++) { links[t[k]].add(t[(k + 1) % 3]); links[t[(k + 1) % 3]].add(t[k]); }
  }
  const around = links.map((set) => [...set].sort((a, b) => a - b));
  const edgeLengths = around.map((nbrs, i) => Float64Array.from(nbrs, (j) => Math.hypot(rest[j][0] - rest[i][0], rest[j][1] - rest[i][1])));
  const geoCache = new Map();
  const geodesicOf = (pinIdx) => {
    let d = geoCache.get(pinIdx);
    if (!d) { d = dijkstraOnMesh(around, edgeLengths, pinIdx); geoCache.set(pinIdx, d); }
    return d;
  };

  return function bend(pins, opt = {}) {
    if (!opt || typeof opt !== 'object' || Array.isArray(opt)) throw new TypeError('deformer: options must be an object');
    const { rounds = 8, falloff = Infinity, distance = 'geodesic' } = opt;
    if (!(Number.isInteger(rounds) && rounds >= 1 && rounds <= 200)) throw new RangeError(`deformer: rounds must be a whole number from 1 to 200, got ${rounds}`);
    if (falloff !== Infinity && !(typeof falloff === 'number' && Number.isFinite(falloff) && falloff > 0)) {
      throw new RangeError(`deformer: falloff must be a distance over 0, got ${falloff}`);
    }
    if (distance !== 'geodesic' && distance !== 'euclidean') {
      throw new RangeError(`deformer: distance must be 'geodesic' or 'euclidean', got ${distance}`);
    }
    if (!Array.isArray(pins)) throw new TypeError('deformer: pins must be a list of [index, [x, y]]');
    const held = new Map();
    let hasFalloff = Number.isFinite(falloff);
    for (const pin of pins) {
      if (!Array.isArray(pin) || !Number.isInteger(pin[0]) || pin[0] < 0 || pin[0] >= n || !Array.isArray(pin[1]) || pin[1].length !== 2 || !pin[1].every(Number.isFinite)) {
        throw new TypeError('deformer: each pin must be [index, [x, y]] with an index into the mesh points');
      }
      const pf = pin[2] !== undefined ? pin[2] : falloff;
      if (pf !== Infinity && !(typeof pf === 'number' && Number.isFinite(pf) && pf > 0)) {
        throw new RangeError(`deformer: pin falloff must be a distance over 0, got ${pf}`);
      }
      if (Number.isFinite(pf)) hasFalloff = true;
      held.set(pin[0], { pos: pin[1], falloff: pf });
    }
    const x = new Float64Array(n), y = new Float64Array(n), cos = new Float64Array(n).fill(1), sin = new Float64Array(n);
    const lockedRest = new Uint8Array(n);
    const wGuide = new Float64Array(n);
    const gx = new Float64Array(n), gy = new Float64Array(n);

    if (!hasFalloff) {
      // The 0.1.0 start: the rest shape moved whole by the pins' mean shift.
      let sx = 0, sy = 0;
      for (const [i, { pos }] of held) { sx += pos[0] - rest[i][0]; sy += pos[1] - rest[i][1]; }
      if (held.size) { sx /= held.size; sy /= held.size; }
      for (let i = 0; i < n; i++) { x[i] = rest[i][0] + sx; y[i] = rest[i][1] + sy; }
      for (const [i, { pos }] of held) { x[i] = pos[0]; y[i] = pos[1]; }
      if (held.size < 2) return Array.from({ length: n }, (_, i) => [x[i], y[i]]);
    }

    if (hasFalloff) {
      const dist = (idx) => (distance === 'geodesic'
        ? geodesicOf(idx)
        : Float64Array.from({ length: n }, (_, i) => Math.hypot(rest[i][0] - rest[idx][0], rest[i][1] - rest[idx][1])));
      falloffStart(rest, around, held, dist, { x, y, gx, gy, wGuide, lockedRest });
    }

    for (let round = 0; round < rounds; round++) {
      // Each point's piece turns to fit where its neighbours now lie.
      for (let i = 0; i < n; i++) {
        if (lockedRest[i]) { cos[i] = 1; sin[i] = 0; continue; }
        let a = 0, b = 0, restSpan = 0;
        const nbrs = around[i], lens = edgeLengths[i];
        for (let k = 0; k < nbrs.length; k++) {
          const j = nbrs[k];
          const ex = rest[j][0] - rest[i][0], ey = rest[j][1] - rest[i][1], dx = x[j] - x[i], dy = y[j] - y[i];
          a += ex * dx + ey * dy; b += ex * dy - ey * dx;
          restSpan += lens[k] * lens[k];
        }
        if (hasFalloff && nbrs.length > 0) {
          const boundaryPull = Math.max(0, wGuide[i] / nbrs.length - 0.2);
          if (boundaryPull > 0) a += boundaryPull * restSpan;
        }
        const len = Math.hypot(a, b);
        cos[i] = len > 0 ? a / len : 1; sin[i] = len > 0 ? b / len : 0;
      }
      // Each free point moves to where its neighbours' turned pieces put it.
      for (let sweep = 0; sweep < 40; sweep++) {
        for (let i = 0; i < n; i++) {
          if (held.has(i) || lockedRest[i] || around[i].length === 0) continue;
          const wg = wGuide[i];
          let px = wg * gx[i], py = wg * gy[i];
          for (const j of around[i]) {
            const ex = rest[i][0] - rest[j][0], ey = rest[i][1] - rest[j][1], c = (cos[i] + cos[j]) / 2, s = (sin[i] + sin[j]) / 2;
            px += x[j] + c * ex - s * ey; py += y[j] + s * ex + c * ey;
          }
          const denom = around[i].length + wg;
          x[i] = px / denom; y[i] = py / denom;
        }
      }
    }
    return Array.from({ length: n }, (_, i) => [x[i], y[i]]);
  };
}

/**
 * Ties places on a mesh's rest shape to the mesh, so marks laid there ride
 * the shape as it bends. `places` is a list of [x, y] on the rest shape.
 * Returns `ride(bent)`: for each place, in order, `{ x, y, turn, scale }`
 * on the bent mesh: where it now lies, how far its piece of the shape has
 * turned, in radians, and how much that piece has grown or shrunk. A place
 * outside every triangle rides the nearest one. A mark placed and turned by
 * these keeps its spot on the thing it paints from frame to frame, so a
 * painted film neither swims nor re-rolls.
 */
function riders(mesh, places) {
  if (!mesh || !Array.isArray(mesh.points) || !Array.isArray(mesh.triangles) || mesh.triangles.length === 0) throw new TypeError('riders: takes a mesh { points, triangles } with at least one triangle');
  if (!Array.isArray(places) || !places.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) throw new TypeError('riders: places must be a list of finite [x, y] points');
  const rest = mesh.points;
  const tied = places.map(([px, py]) => {
    let best = null;
    for (const [a, b, c] of mesh.triangles) {
      const A = rest[a], B = rest[b], C = rest[c], det = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
      if (det === 0) continue;
      const v = ((px - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (py - A[1])) / det, w = ((B[0] - A[0]) * (py - A[1]) - (px - A[0]) * (B[1] - A[1])) / det, u = 1 - v - w;
      const out = Math.max(0, -u, -v, -w);
      if (!best || out < best.out) best = { a, b, c, u, v, w, out, det };
      if (out === 0) break;
    }
    if (!best) throw new RangeError('riders: the mesh has no triangle with an area');
    return best;
  });
  return function ride(bent) {
    if (!Array.isArray(bent) || bent.length !== rest.length) throw new TypeError('riders: ride takes the bent points of the same mesh, one for each of its points');
    return tied.map(({ a, b, c, u, v, w, det }) => {
      const A = bent[a], B = bent[b], C = bent[c], now = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
      // The piece's turn is the mean turn of its three sides.
      let sin = 0, cos = 0;
      for (const [i, j] of [[a, b], [b, c], [c, a]]) {
        const ex = rest[j][0] - rest[i][0], ey = rest[j][1] - rest[i][1], dx = bent[j][0] - bent[i][0], dy = bent[j][1] - bent[i][1];
        cos += ex * dx + ey * dy; sin += ex * dy - ey * dx;
      }
      return { x: u * A[0] + v * B[0] + w * C[0], y: u * A[1] + v * B[1] + w * C[1], turn: Math.atan2(sin, cos), scale: Math.sqrt(Math.abs(now / det)) };
    });
  };
}

/**
 * Volume-preserving (3D) or area-preserving (2D) squash & stretch of `points`
 * about `pivot` along `axis`. In 2D, axial scale is `stretch` and transverse
 * scale is `1 / stretch` (det = 1). In 3D, axial scale is `stretch` and both
 * transverse axes scale by `1 / sqrt(stretch)` (s * (1/sqrt(s))^2 = 1).
 */
function squashStretch(points, opt = {}) {
  if (!Array.isArray(points) || points.length === 0) {
    throw new TypeError('squashStretch: points must be a non-empty list of finite [x, y] or [x, y, z] points');
  }
  const dim = Array.isArray(points[0]) ? points[0].length : 0;
  if (dim !== 2 && dim !== 3) throw new TypeError('squashStretch: points must be 2D [x, y] or 3D [x, y, z]');
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== dim || !p.every(Number.isFinite)) {
      throw new TypeError(`squashStretch: every point must be a finite ${dim}D array`);
    }
  }
  const stretch = opt.stretch ?? 1;
  if (!Number.isFinite(stretch) || stretch <= 0) {
    throw new RangeError(`squashStretch: stretch must be a factor over 0, got ${stretch}`);
  }
  const pivot = opt.pivot ?? (dim === 2 ? [0, 0] : [0, 0, 0]);
  const axisRaw = opt.axis ?? (dim === 2 ? [0, 1] : [0, 1, 0]);
  if (!Array.isArray(pivot) || pivot.length !== dim || !pivot.every(Number.isFinite)) {
    throw new TypeError(`squashStretch: pivot must be a finite ${dim}D point`);
  }
  if (!Array.isArray(axisRaw) || axisRaw.length !== dim || !axisRaw.every(Number.isFinite)) {
    throw new TypeError(`squashStretch: axis must be a finite ${dim}D vector`);
  }
  const alen = Math.hypot(...axisRaw);
  if (!(alen > 0)) throw new RangeError('squashStretch: axis must have length above 0');
  const u = axisRaw.map((v) => v / alen);
  const perpScale = dim === 2 ? 1 / stretch : 1 / Math.sqrt(stretch);

  return points.map((p) => {
    const rel = p.map((v, i) => v - pivot[i]);
    let par = 0;
    for (let i = 0; i < dim; i++) par += rel[i] * u[i];
    return rel.map((v, i) => pivot[i] + par * stretch * u[i] + (v - par * u[i]) * perpScale);
  });
}

module.exports = { shapeMesh, deformer, riders, squashStretch, drawMesh };
