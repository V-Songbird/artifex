// A small renderer for pictures that must look made in 3D: solids with rounded
// edges, lamps of a real size, light that bounces from one thing to another,
// gloss, a lens with a focus. It traces paths over triangles in plain memory,
// so Node and the browser give the same picture; the result is `ground` for a
// sheet of paint.js, or masks and depths to paint over.
//
// Subject-neutral: shapes, materials, lamps and camera come from the caller.
// z runs up, angles are radians, and every random choice comes from the seed.
/*@LAYOUT_INDEX
 * vectors   turnOf, placeOf: a place { at, turn, scale } as a matrix
 * shapes    box, hewn, ball, lathe, slab, tube, terrain, cushion, clay, blob, scatter, join
 * tree      build, nearest, blocked: the boxes over the triangles and its rays
 * stage     add, group, lamp, sun, shoot: the scene and the path tracer, whose
 *           other half, for the graphics card, is render-gpu.js
 * calm      the noise filter, guided by colour, facing and depth
 * develop   exposure, highlights, bloom, haze: light to display values
 */
'use strict';

const { rng } = require('../../../core/rand.js');
const { rgb, toLinear, toSRGB } = require('../../../core/colour.js');
const { blurPlane, noiseAt } = require('./paint.js');
const { trace } = require('./render-gpu.js');

const bad = (who, what) => new Error(`render ${who}: ${what}`);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const only = (who, o, keys) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw bad(who, `no option ${k}; it takes ${keys.join(', ')}`); };
const isVec = (v, n = 3) => Array.isArray(v) && v.length >= n && Array.from(v).every(Number.isFinite);
const css = new Map();
/** A colour, '#rrggbb' or [r, g, b] display values, in linear light. */
function light(who, c) {
  if (isVec(c)) return [toLinear(clamp01(c[0])), toLinear(clamp01(c[1])), toLinear(clamp01(c[2]))];
  let v = css.get(c);
  if (!v) {
    try { v = rgb(c).slice(0, 3).map(toLinear); } catch { throw bad(who, `a colour is '#rrggbb' or [r, g, b] from 0 to 1, got ${JSON.stringify(c)}`); }
    css.set(c, v);
  }
  return v;
}

// ---- vectors ----------------------------------------------------------------

/** The nine numbers, row by row, of a turn about x, then y, then z. */
function turnOf([a = 0, b = 0, c = 0] = []) {
  const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa, sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa, -sb, cb * sa, cb * ca];
}
function placeOf(who, { at = [0, 0, 0], turn = [0, 0, 0], scale = 1 } = {}) {
  const s = Array.isArray(scale) ? scale : [scale, scale, scale];
  if (!isVec(at) || !isVec(turn) || !isVec(s) || s.some((v) => v === 0)) throw bad(who, 'a place is { at: [x, y, z], turn: [x, y, z] in radians, scale: a number or [x, y, z] }');
  return { at, r: turnOf(turn), s };
}
const moved = ({ at, r, s }, x, y, z) => { x *= s[0]; y *= s[1]; z *= s[2]; return [r[0] * x + r[1] * y + r[2] * z + at[0], r[3] * x + r[4] * y + r[5] * z + at[1], r[6] * x + r[7] * y + r[8] * z + at[2]]; };
// A place read from inside another, whose scale is one number.
const nested = (G, q) => (G ? { at: moved(G, ...q.at), r: [0, 3, 6].flatMap((i) => [0, 1, 2].map((j) => G.r[i] * q.r[j] + G.r[i + 1] * q.r[j + 3] + G.r[i + 2] * q.r[j + 6])), s: q.s.map((v) => v * G.s[0]) } : q);
const turned = ({ r, s }, x, y, z) => { x /= s[0]; y /= s[1]; z /= s[2]; const a = r[0] * x + r[1] * y + r[2] * z, b = r[3] * x + r[4] * y + r[5] * z, c = r[6] * x + r[7] * y + r[8] * z, l = Math.hypot(a, b, c) || 1; return [a / l, b / l, c / l]; };

// ---- shapes -----------------------------------------------------------------
// A shape is { p, n, t, c? }: corner places, their facings, triangles of corner
// numbers and, from clay, a colour at each corner.

const shape = (p, n, t, c) => ({ p: Float32Array.from(p), n: Float32Array.from(n), t: Uint32Array.from(t), ...(c ? { c: Float32Array.from(c) } : {}) });

// Facings for bare triangles: each corner takes those of the faces round it
// that turn from its own by less than `crease` radians.
function facings(p, t, crease = 0.7) {
  const n = t.length / 3, F = new Float64Array(n * 3), key = new Map(), at = new Int32Array(t.length), rows = [];
  // Corners are one where they lie together to a hundred thousandth, of the shape's size if that is under 1.
  const wide = [0, 1, 2].map((k) => { let a = Infinity, b = -Infinity; for (let i = k; i < p.length; i += 3) { if (p[i] < a) a = p[i]; if (p[i] > b) b = p[i]; } return b - a; }), fine = 1e5 / Math.min(1, Math.max(...wide) || 1);
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [t[i * 3] * 3, t[i * 3 + 1] * 3, t[i * 3 + 2] * 3];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    F[i * 3] = uy * vz - uz * vy; F[i * 3 + 1] = uz * vx - ux * vz; F[i * 3 + 2] = ux * vy - uy * vx;
    for (const [q, v] of [[0, a], [1, b], [2, c]]) {
      const k = Math.round(p[v] * fine) + ',' + Math.round(p[v + 1] * fine) + ',' + Math.round(p[v + 2] * fine);
      let id = key.get(k);
      if (id === undefined) { id = rows.length; key.set(k, id); rows.push([]); }
      rows[id].push(i); at[i * 3 + q] = id;
    }
  }
  const P = [], N = [], T = [], least = Math.cos(crease), L = Float64Array.from({ length: n }, (_, i) => Math.hypot(F[i * 3], F[i * 3 + 1], F[i * 3 + 2]));
  for (let i = 0; i < n; i++) {
    const l = L[i];
    if (!l) continue;
    for (let q = 0; q < 3; q++) {
      let x = 0, y = 0, z = 0;
      for (const j of rows[at[i * 3 + q]]) {
        const m = L[j];
        // Its own face always counts: rounding may put its cosine with itself under 1.
        if (j === i || m && (F[i * 3] * F[j * 3] + F[i * 3 + 1] * F[j * 3 + 1] + F[i * 3 + 2] * F[j * 3 + 2]) / (l * m) >= least) { x += F[j * 3]; y += F[j * 3 + 1]; z += F[j * 3 + 2]; }
      }
      const m = Math.hypot(x, y, z) || 1, v = t[i * 3 + q] * 3;
      T.push(P.length / 3); P.push(p[v], p[v + 1], p[v + 2]); N.push(x / m, y / m, z / m);
    }
  }
  return shape(P, N, T);
}

/**
 * A lump with flat faces: the box `size` [x, y, z] round the origin with pieces
 * struck off. `cuts` is how many, spread all round it from `seed` and up to
 * `deep` of the way in, or a list of planes [nx, ny, nz, d], each taking away
 * what lies further than d from the middle that way. `round` eases its edges.
 */
function hewn(size, { cuts = 14, deep = 0.3, round = 0, seed = 1 } = {}) {
  if (!isVec(size) || size.some((v) => !(v > 0))) throw bad('hewn', `size takes [x, y, z] above 0, got ${JSON.stringify(size)}`);
  if (!(Array.isArray(cuts) ? cuts.every((c) => isVec(c, 4) && Math.hypot(c[0], c[1], c[2]) > 0) : Number.isInteger(cuts) && cuts >= 0)) throw bad('hewn', `cuts takes a whole number or a list of [nx, ny, nz, d], got ${JSON.stringify(cuts)}`);
  if (!Number.isFinite(+deep)) throw bad('hewn', `deep takes a number, got ${deep}`);
  if (!(round >= 0)) throw bad('hewn', `round takes a number from 0, got ${round}`);
  const h = size.map((v) => v / 2), r = rng(seed), eps = 1e-9 * Math.max(...size), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  const planes = Array.isArray(cuts) ? cuts.map((c) => { const l = Math.hypot(c[0], c[1], c[2]); return [unit(c.slice(0, 3)), c[3] / l]; }) : Array.from({ length: cuts }, (_, i) => {
    const z = 1 - 2 * ((i + 0.5) / cuts), a = i * 2.39996 + r('cut', 'turn', i) * 1.1, q = Math.sqrt(1 - z * z), n = [q * Math.cos(a), q * Math.sin(a), z];
    return [n, Math.hypot(n[0] * h[0], n[1] * h[1], n[2] * h[2]) * (1 - deep * r('cut', 'deep', i))];
  });
  let faces = [];
  for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
    const u = (a + 1) % 3, v = (a + 2) % 3, n = [0, 0, 0]; n[a] = s;
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => { const p = [0, 0, 0]; p[a] = s * h[a]; p[u] = i * h[u]; p[v] = j * h[v]; return p; });
    faces.push([n, s > 0 ? ring : ring.reverse()]);
  }
  const strike = ([n, d]) => {
    if (!faces.some(([, ring]) => ring.some((p) => dot(p, n) > d + eps))) return;
    const kept = [], rim = [];
    for (const [m, ring] of faces) {
      const k = ring.map((p) => { const e = dot(p, n) - d; return Math.abs(e) <= eps ? 0 : e; }), out = [];
      ring.forEach((p, i) => {
        const j = (i + 1) % ring.length;
        if (k[i] <= 0) out.push(p);
        if (k[i] === 0) rim.push(p);
        if (k[i] * k[j] < 0) { const t = k[i] / (k[i] - k[j]), q = p.map((v, c) => v + (ring[j][c] - v) * t); out.push(q); rim.push(q); }
      });
      if (out.length > 2 && k.some((e) => e < 0)) kept.push([m, out]);
    }
    const c = [0, 1, 2].map((i) => rim.reduce((sum, p) => sum + p[i], 0) / rim.length), side = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], u = unit([side[1] * n[2] - side[2] * n[1], side[2] * n[0] - side[0] * n[2], side[0] * n[1] - side[1] * n[0]]), v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const ring = rim.map((p) => { const e = p.map((w, i) => w - c[i]); return [Math.atan2(dot(e, v), dot(e, u)), p]; }).sort((a, b) => a[0] - b[0]).map((e) => e[1]);
    const once = ring.filter((p, i) => Math.hypot(...p.map((w, q) => w - ring[(i + 1) % ring.length][q])) > 10 * eps);
    faces = once.length > 2 ? [...kept, [n, once]] : kept;
  };
  planes.forEach(strike);
  if (faces.length < 4) throw bad('hewn', 'the cuts leave nothing');
  if (round > 0) {
    // Each edge gives way to the plane through the two lines where a rounding of that radius would leave its faces.
    const met = new Map(), name = (p) => p.map((v) => Math.round(v / (1e-6 * Math.max(...size)))).join();
    for (const [n, ring] of faces) ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length], key = [name(p), name(q)].sort().join('|'); if (!met.has(key)) met.set(key, []); met.get(key).push([n, p]); });
    const struck = [];
    for (const pair of met.values()) if (pair.length === 2) { const [[a, p], [b]] = pair, half = Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / 2; if (half > 0.02 && half < 1.5) { const n = unit(a.map((v, i) => v + b[i])); struck.push([n, dot(p, n) - round * Math.sin(half) ** 2 / Math.cos(half)]); } }
    struck.forEach(strike);
    if (faces.length < 4) throw bad('hewn', `a round of ${round} leaves nothing`);
  }
  const P = [], T = [];
  for (const [, ring] of faces) { const o = P.length / 3; for (const p of ring) P.push(...p); for (let i = 1; i + 1 < ring.length; i++) T.push(o, o + i, o + i + 1); }
  return facings(P, T, round > 0 ? 0.9 : 0.02);
}

/** A box of `size` [x, y, z] round the origin, its edges rounded by `round`. */
function box(size, { round = 0, steps = 3 } = {}) {
  if (!isVec(size) || size.some((v) => !(v > 0))) throw bad('box', `size takes [x, y, z] above 0, got ${JSON.stringify(size)}`);
  if (!(round >= 0)) throw bad('box', `round takes a number from 0, got ${round}`);
  if (round > 0 && !(Number.isInteger(steps) && steps > 0)) throw bad('box', `steps takes a whole number above 0, got ${steps}`);
  const h = size.map((v) => v / 2), r = Math.min(round, ...h), k = r > 0 ? steps : 0, P = [], N = [], T = [];
  const turns = r > 0 ? [...Array.from({ length: k + 1 }, (_, i) => [-1, Math.tan((-Math.PI / 4) * (1 - i / k))]), ...Array.from({ length: k + 1 }, (_, i) => [1, Math.tan((Math.PI / 4) * (i / k))])] : [[-1, 0], [1, 0]];
  for (let face = 0; face < 6; face++) {
    const a = face >> 1, s = face & 1 ? 1 : -1, u = (a + 1) % 3, v = (a + 2) % 3, first = P.length / 3, m = turns.length;
    for (const [sv, tv] of turns) for (const [su, tu] of turns) {
      const l = Math.hypot(1, tu, tv), d = [0, 0, 0], q = [0, 0, 0];
      d[a] = s / l; d[u] = tu / l; d[v] = tv / l;
      q[a] = s * (h[a] - r) + r * d[a]; q[u] = su * (h[u] - r) + r * d[u]; q[v] = sv * (h[v] - r) + r * d[v];
      P.push(...q); N.push(...d);
    }
    for (let j = 0; j + 1 < m; j++) for (let i = 0; i + 1 < m; i++) {
      // Where the rounding takes up a whole side, nothing is left between its two halves.
      if ((i === k && h[u] === r) || (j === k && h[v] === r)) continue;
      const o = first + j * m + i;
      if (s > 0) T.push(o, o + 1, o + m + 1, o, o + m + 1, o + m); else T.push(o, o + m + 1, o + 1, o, o + m, o + m + 1);
    }
  }
  return shape(P, N, T);
}

/** A ball, or an egg with three radii [x, y, z], round the origin. */
function ball(radius, { sides = 48 } = {}) {
  const r = Array.isArray(radius) ? radius : [radius, radius, radius];
  if (!isVec(r) || r.some((v) => !(v > 0))) throw bad('ball', 'radius takes a number above 0, or [x, y, z]');
  if (!Number.isInteger(sides) || sides < 3) throw bad('ball', `sides takes a whole number from 3, got ${sides}`);
  const rows = Math.max(4, sides >> 1), P = [], N = [], T = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= sides; i++) {
    const a = (j / rows) * Math.PI, b = (i / sides) * 2 * Math.PI, x = Math.sin(a) * Math.cos(b), y = Math.sin(a) * Math.sin(b), z = Math.cos(a), l = Math.hypot(x / r[0], y / r[1], z / r[2]);
    P.push(x * r[0], y * r[1], z * r[2]); N.push(x / r[0] / l, y / r[1] / l, z / r[2] / l);
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < sides; i++) { const o = j * (sides + 1) + i, q = o + sides + 1; if (j) T.push(o, q, o + 1); if (j < rows - 1) T.push(o + 1, q, q + 1); }
  return shape(P, N, T);
}

/** An outline [[radius, z], ...], from the foot up, turned about z as on a lathe. Corners sharper than `crease` radians stay sharp. */
function lathe(outline, { sides = 48, crease = 0.6 } = {}) {
  if (!Array.isArray(outline) || outline.length < 2 || !outline.every((q) => isVec(q, 2) && q[0] >= 0)) throw bad('lathe', 'takes an outline [[radius, z], ...] of two places or more, no radius under 0');
  if (!Number.isInteger(sides) || sides < 3) throw bad('lathe', `sides takes a whole number from 3, got ${sides}`);
  const P = [], T = [], n = outline.length;
  for (const [r, z] of outline) for (let i = 0; i < sides; i++) { const a = (i / sides) * 2 * Math.PI; P.push(r * Math.cos(a), r * Math.sin(a), z); }
  for (let j = 0; j + 1 < n; j++) for (let i = 0; i < sides; i++) { const o = j * sides + i, q = j * sides + ((i + 1) % sides); if (outline[j][0] > 0) T.push(o, q, o + sides); if (outline[j + 1][0] > 0) T.push(q, q + sides, o + sides); }
  return facings(P, T, crease);
}

const areaOf = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a / 2; };
// A flat ring cut into triangles by its ears; holes are first joined by a cut,
// from the right, so that a hole still to join never hides the way. Nothing
// comes back when a line crosses another or a hole lies outside, but a loop
// within a loop that winds the same way is filled. A turn up to `least` is none.
function ears(outer, holes, least) {
  const pts = [...outer], ring = outer.map((_, i) => i), right = (hole) => Math.max(...hole.map((q) => q[0]));
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), is = (p, q) => p[0] === q[0] && p[1] === q[1];
  const on = (a, b, p) => o(a, b, p) === 0 && Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]) && !is(p, a) && !is(p, b);
  // Whether the line a, b crosses the edge c, d or runs through one of its corners.
  const crosses = (a, b, c, d) => (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) || on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b);
  // Whether p lies on the inner side of the corner a, b, c.
  const inner = (a, b, c, p) => (o(a, b, c) >= 0 ? o(a, b, p) >= 0 && o(b, c, p) >= 0 : o(a, b, p) >= 0 || o(b, c, p) >= 0);
  const cuts = [...holes].sort((a, b) => right(b) - right(a));
  for (const [k, hole] of cuts.entries()) {
    const base = pts.length, n = ring.length;
    pts.push(...hole);
    let far = 0;
    hole.forEach((q, i) => { if (q[0] > hole[far][0]) far = i; });
    // The nearest corner that the cut can reach from inside without crossing.
    let best = -1, near = Infinity;
    const h = hole[far], rest = cuts.slice(k);
    for (let i = 0; i < n; i++) {
      const q = pts[ring[i]], d = (q[0] - h[0]) ** 2 + (q[1] - h[1]) ** 2;
      if (d >= near || !inner(pts[ring[(i + n - 1) % n]], q, pts[ring[(i + 1) % n]], h)) continue;
      if (ring.some((_, j) => crosses(h, q, pts[ring[j]], pts[ring[(j + 1) % n]])) || rest.some((r) => r.some((c, j) => crosses(h, q, c, r[(j + 1) % r.length])))) continue;
      near = d; best = i;
    }
    if (best < 0) return null;
    const loop = Array.from({ length: hole.length + 1 }, (_, i) => base + ((far + i) % hole.length));
    ring.splice(best + 1, 0, ...loop, ring[best]);
  }
  const out = [], live = [...ring];
  const turn = (a, b, c) => (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
  let stuck = 0;
  for (let i = 0; live.length > 3 && stuck < live.length;) {
    const m = live.length, a = live[(i + m - 1) % m], b = live[i % m], c = live[(i + 1) % m];
    const ear = turn(a, b, c) > least &&!live.some((q) => q !== a && q !== b && q !== c && turn(a, b, q) >= 0 && turn(b, c, q) >= 0 && turn(c, a, q) >= 0 && !(pts[q][0] === pts[a][0] && pts[q][1] === pts[a][1]) && !(pts[q][0] === pts[c][0] && pts[q][1] === pts[c][1]) && !(pts[q][0] === pts[b][0] && pts[q][1] === pts[b][1]));
    if (ear || (stuck === live.length - 1 && turn(a, b, c) >= -least)) { out.push([a, b, c]); live.splice(i % m, 1); stuck = 0; if (i >= live.length) i = 0; } else { i = (i + 1) % m; stuck++; }
  }
  if (live.length === 3) out.push(live);
  // Triangles that overlap, turn over or are missing do not add up to the ring.
  const whole = areaOf(ring.map((i) => pts[i]));
  if (!(Math.abs(out.reduce((sum, [a, b, c]) => sum + Math.abs(turn(a, b, c)) / 2, 0) - whole) <= 1e-6 * whole)) return null;
  return { pts, tri: out };
}

// How wide a rounding `r` fits between `rings`, an outline and its holes: `r` where
// some place inside is that far from every one of them, else as far as one gets,
// within a twentieth, or among 100,000 squares where the way is too thin for more.
// Squares that cannot hold a farther place are left aside.
function room(rings, r) {
  const far = (x, y) => { let d = Infinity, inside = false; for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [ax, ay] = ring[j], [bx, by] = ring[i], ex = bx - ax, ey = by - ay, t = clamp01(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)); d = Math.min(d, Math.hypot(x - ax - ex * t, y - ay - ey * t)); if ((ay > y) !== (by > y) && x < ax + ((y - ay) / ey) * ex) inside = !inside; } return inside ? d : -d; };
  const xs = rings[0].map((q) => q[0]), ys = rings[0].map((q) => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  // No place is farther from the sides than half the outline is wide, across any of them.
  rings[0].forEach(([ax, ay], i) => { const [bx, by] = rings[0][(i + 1) % rings[0].length], l = Math.hypot(bx - ax, by - ay); if (!l) return; let a = Infinity, b = -Infinity; for (const [x, y] of rings[0]) { const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / l; a = Math.min(a, v); b = Math.max(b, v); } r = Math.min(r, (b - a) / 2); });
  let best = 0;
  for (let squares = [[(x0 + x1) / 2, (y0 + y1) / 2]], half = Math.max(x1 - x0, y1 - y0) / 2; squares.length && squares.length <= 1e5 && half > 1e-9 * (x1 - x0 + y1 - y0); half /= 2) {
    const held = squares.map(([x, y]) => far(x, y));
    for (const d of held) best = Math.max(best, d);
    if (best >= r * (1 - 1e-9)) return r;
    squares = squares.filter((_, i) => held[i] + half * Math.SQRT2 > best * 1.05).flatMap(([x, y]) => [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([u, v]) => [x + (u * half) / 2, y + (v * half) / 2]));
  }
  return best;
}

/** A flat outline [[x, y], ...] with a thickness along z round 0, its edges rounded by `round`, or by as much as fits; `holes` are outlines cut through it. */
function slab(outline, thick, { round = 0, steps = 3, holes = [], crease = 0.6 } = {}) {
  if (!Array.isArray(outline) || outline.length < 3 || !outline.every((q) => isVec(q, 2))) throw bad('slab', 'takes an outline [[x, y], ...] of three places or more');
  if (!(thick > 0 && thick < Infinity)) throw bad('slab', 'takes a thickness above 0');
  if (!(round >= 0)) throw bad('slab', `round takes a number from 0, got ${round}`);
  if (round > 0 && !(Number.isInteger(steps) && steps > 0)) throw bad('slab', `steps takes a whole number above 0, got ${steps}`);
  const tidy = (r, ccw) => { const q = r.filter((v, i) => { const w = r[(i + 1) % r.length]; return Math.hypot(v[0] - w[0], v[1] - w[1]) > 1e-9; }); return (areaOf(q) > 0) === ccw ? q : q.reverse(); };
  const rings = [tidy(outline, true), ...holes.map((h) => tidy(h, false))];
  // Places all on one line, or all one, leave no face; an outline that crosses itself is told below.
  rings.forEach((q, i) => { const off = q.map((v) => [v[0] - q[0][0], v[1] - q[0][1]]), far = off.reduce((m, v) => (Math.hypot(...v) > Math.hypot(...m) ? v : m), [0, 0]), wide = Math.hypot(...far); if (!off.some((v) => Math.abs(far[0] * v[1] - far[1] * v[0]) > 1e-12 * wide * wide)) throw bad('slab', `${i ? 'a hole' : 'the outline'} encloses nothing`); });
  const P = [], T = [];
  const inset = (ring, d) => ring.map((q, i) => { const a = ring[(i + ring.length - 1) % ring.length], b = ring[(i + 1) % ring.length], l1 = Math.hypot(q[0] - a[0], q[1] - a[1]), l2 = Math.hypot(b[0] - q[0], b[1] - q[1]), n1 = [-(q[1] - a[1]) / l1, (q[0] - a[0]) / l1], n2 = [-(b[1] - q[1]) / l2, (b[0] - q[0]) / l2], m = Math.max(0.35, 1 + n1[0] * n2[0] + n1[1] * n2[1]); return [q[0] + ((n1[0] + n2[0]) / m) * d, q[1] + ((n1[1] + n2[1]) / m) * d]; });
  // Read from the outline as given, so a rim that its rounding leaves narrow is cut as ever.
  const flat = Math.min(1e-12, 1e-6 * areaOf(rings[0]));
  let r = round > 0 ? room(rings, Math.min(round, thick / 2)) : 0, rims, cap = null, given = null;
  // A rounding too wide for a corner folds its rim: the outline is cut as given and
  // the cuts moved there. Where that turns a piece over, the rounding is narrower.
  const over = ({ pts, tri }) => { let up = 0, down = 0; for (const [a, b, c] of tri) { const [p, q, s] = [pts[a], pts[b], pts[c]], v = (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]); if (v > 0) up += v; else down -= v; } return down > 1e-9 * (up + down); };
  for (const least = r / 1000; ; r = r > least ? r * 0.85 : 0) {
    rims = rings.map((ring) => inset(ring, r)); cap = ears(rims[0], rims.slice(1), flat);
    if (cap) break;
    given = given || ears(rings[0], rings.slice(1), flat);
    if (!given) throw bad('slab', 'the outline crosses itself, or a hole crosses it or lies outside');
    const to = new Map(rings.flatMap((ring, i) => ring.map((q, j) => [q, rims[i][j]])));
    cap = { ...given, pts: given.pts.map((q) => to.get(q)) };
    if (!r || !over(cap)) break;
  }
  const levels = [], k = r > 0 ? steps : 0;
  for (let i = 0; i <= k; i++) { const a = k ? (i / k) * (Math.PI / 2) : Math.PI / 2; levels.push([r * (1 - Math.sin(a)), -thick / 2 + r * (1 - Math.cos(a))]); }
  const all = [...levels, ...levels.map(([d, z]) => [d, -z]).reverse()];
  for (const ring of rings) {
    const first = P.length / 3, m = ring.length;
    for (const [d, z] of all) for (const [x, y] of inset(ring, d)) P.push(x, y, z);
    for (let j = 0; j + 1 < all.length; j++) for (let i = 0; i < m; i++) { const o = first + j * m + i, q = first + j * m + ((i + 1) % m); T.push(o, q, q + m, o, q + m, o + m); }
  }
  for (const s of [-1, 1]) { const first = P.length / 3; for (const [x, y] of cap.pts) P.push(x, y, (s * thick) / 2); for (const [a, b, c] of cap.tri) T.push(first + a, first + (s > 0 ? b : c), first + (s > 0 ? c : b)); }
  return facings(P, T, crease);
}

/** A round bar along the places `line` [[x, y, z], ...]: `radius` a number, one per place or (u) => r along it, with rounded ends unless `open`. */
function tube(line, radius, { sides = 14, open = false, closed = false } = {}) {
  if (!Array.isArray(line) || line.length < 2 || !line.every((q) => isVec(q))) throw bad('tube', 'takes a line [[x, y, z], ...] of two places or more');
  if (!Number.isInteger(sides) || sides < 3) throw bad('tube', `sides takes a whole number from 3, got ${sides}`);
  if (closed && line.length < 3) throw bad('tube', 'a closed line takes three places or more');
  const n = line.length, at = (i) => (typeof radius === 'function' ? radius(i / (n - 1)) : Array.isArray(radius) ? radius[i] : radius);
  const dir = (i) => { const a = line[closed ? (i + n - 1) % n : Math.max(0, i - 1)], b = line[closed ? (i + 1) % n : Math.min(n - 1, i + 1)], d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d); if (!(l > 0)) throw bad('tube', `the line has no direction at place ${i}: the places on both sides of it are one`); return d.map((v) => v / l); };
  const wide = line.map((_, i) => { const r = at(i); if (!Number.isFinite(r)) throw bad('tube', `radius takes a number for each of the ${n} places, got ${r} at place ${i}`); return Math.max(1e-6, r); });
  // How much the side leans along the bar where the radius changes: the facing of a cone.
  const lean = (i) => { const a = closed ? (i + n - 1) % n : Math.max(0, i - 1), b = closed ? (i + 1) % n : Math.min(n - 1, i + 1), far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), g = (wide[b] - wide[a]) / (far(line[a], line[i]) + far(line[i], line[b])); return -g / Math.hypot(1, g); };
  const rings = [], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  let d = dir(0), u = cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  const ring = (c, dd, uu, r, lean) => { const vv = cross(dd, uu); rings.push({ c, u: uu, v: vv, d: dd, r, lean }); };
  // The way across `u`, taken from the direction `a` on to `b`. A sharp bend along
  // it would leave too little of it: there it turns with the bend.
  const carry = (u, a, b) => { const k = u[0] * b[0] + u[1] * b[1] + u[2] * b[2], along = 1 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2], e = k * k > 0.75 ? u.map((v, j) => v - (k / along) * (a[j] + b[j])) : u.map((v, j) => v - b[j] * k), l = Math.hypot(...e) || 1; return e.map((v) => v / l); };
  for (let i = 0; i < n; i++) {
    const before = d; d = dir(i); u = carry(u, before, d);
    const r = wide[i];
    if (i === 0 && !open && !closed) for (let q = 0; q < 4; q++) { const a = (1 - q / 4) * (Math.PI / 2); ring(line[0].map((v, j) => v - d[j] * r * Math.sin(a)), d, u, q ? r * Math.cos(a) : 0, -Math.sin(a)); }
    ring(line[i], d, u, r, lean(i));
    if (i === n - 1 && !open && !closed) for (let q = 1; q <= 4; q++) { const a = (q / 4) * (Math.PI / 2); ring(line[i].map((v, j) => v + d[j] * r * Math.sin(a)), d, u, q < 4 ? r * Math.cos(a) : 0, Math.sin(a)); }
  }
  if (closed) {
    // What the way across has turned by once round is given back a little at every ring.
    const g = rings[0], e = carry(u, d, g.d), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], turn = Math.atan2(dot(e, g.v), dot(e, g.u));
    if (Math.abs(turn) > 1e-9) rings.forEach((q, i) => { const c = Math.cos((turn * i) / n), s = Math.sin((turn * i) / n), { u: a, v: b } = q; q.u = a.map((v, j) => v * c - b[j] * s); q.v = b.map((v, j) => v * c + a[j] * s); });
  }
  const P = [], N = [], T = [], m = rings.length;
  for (const g of rings) for (let i = 0; i < sides; i++) {
    const a = (i / sides) * 2 * Math.PI, x = Math.cos(a), y = Math.sin(a), s = Math.sqrt(Math.max(0, 1 - g.lean * g.lean)), e = [0, 1, 2].map((j) => g.u[j] * x + g.v[j] * y);
    P.push(...e.map((v, j) => g.c[j] + v * g.r)); N.push(...e.map((v, j) => v * s + g.d[j] * g.lean));
  }
  for (let j = 0; j + 1 < m + (closed ? 1 : 0); j++) for (let i = 0; i < sides; i++) { const o = j * sides + i, q = j * sides + ((i + 1) % sides), e = ((j + 1) % m) * sides; if (rings[j].r) T.push(o, q, e + ((i + 1) % sides)); if (rings[(j + 1) % m].r) T.push(o, e + ((i + 1) % sides), e + i); }
  return shape(P, N, T);
}

/** The surface z = height(x, y) over `span` [x0, y0, x1, y1], in `cells` [across, deep]: ground, water, cloth. */
function terrain(height, [x0, y0, x1, y1], [nx, ny] = [120, 120]) {
  if (![nx, ny].every((v) => Number.isInteger(v) && v > 0) || nx * ny > 1.5e6) throw bad('terrain', `cells takes two whole numbers from 1, of 1500000 cells at most, got ${nx} and ${ny}`);
  if (![x0, y0, x1, y1].every(Number.isFinite) || x0 === x1 || y0 === y1) throw bad('terrain', `span takes [x0, y0, x1, y1] with a width and a depth, got ${x0}, ${y0}, ${x1}, ${y1}`);
  const P = [], N = [], T = [], hx = (x1 - x0) / nx, hy = (y1 - y0) / ny;
  // The slope from the heights on both sides, or from one where the other, beyond the span, is no number.
  const lean = (before, here, after, step) => { const a = Number.isFinite(before), b = Number.isFinite(after); return a && b ? (after - before) / (2 * step) : (a ? here - before : after - here) / step; };
  // The far edge is the span's own, not a sum of steps that may pass it by the last digit.
  const xs = Array.from({ length: nx + 1 }, (_, i) => (i === nx ? x1 : x0 + i * hx)), ys = Array.from({ length: ny + 1 }, (_, j) => (j === ny ? y1 : y0 + j * hy)), Z = new Float64Array((nx + 1) * (ny + 1));
  const beyond = (x, y) => { try { return height(x, y); } catch { return NaN; } };
  ys.forEach((y, j) => xs.forEach((x, i) => { const z = height(x, y); if (!Number.isFinite(z)) throw bad('terrain', `height gives no number at ${x}, ${y}, got ${z}`); Z[j * (nx + 1) + i] = z; }));
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = xs[i], y = ys[j], o = j * (nx + 1) + i, z = Z[o];
    const a = lean(i ? Z[o - 1] : beyond(x - hx, y), z, i < nx ? Z[o + 1] : beyond(x + hx, y), hx), b = lean(j ? Z[o - nx - 1] : beyond(x, y - hy), z, j < ny ? Z[o + nx + 1] : beyond(x, y + hy), hy), l = Math.hypot(a, b, 1);
    P.push(x, y, z); N.push(-a / l, -b / l, 1 / l);
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const o = j * (nx + 1) + i, q = o + nx + 1; if (hx * hy > 0) T.push(o, o + 1, q + 1, o, q + 1, q); else T.push(o, q + 1, o + 1, o, q, q + 1); }
  return shape(P, N, T);
}

/**
 * The skin where `field(x, y, z)` passes 0, inside under 0, within `span`
 * [[x0, y0, z0], [x1, y1, z1]], in cells `step` wide. A field that measures
 * distance (such as sdfSmooth of core/solid.js) is followed only near its skin;
 * `loose` widens that when it does not. `tint(x, y, z)` colours each corner.
 * `about(x, y, z, r)` may give a quicker field that is the same within r of there.
 */
const CELLS = 4e7, cellsOf = ([lo, hi], s) => [0, 1, 2].map((i) => Math.max(1, Math.ceil((hi[i] - lo[i]) / s)) + 1);
function blob(field, { span, step, loose = 1.5, tint = null, about = null } = {}) {
  if (typeof field !== 'function' || !span || !isVec(span[0]) || !isVec(span[1])) throw bad('blob', 'takes a function (x, y, z) => distance and { span: [[x0, y0, z0], [x1, y1, z1]], step }');
  const [lo, hi] = span, s = step ?? Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 72;
  if ([0, 1, 2].some((i) => !(hi[i] > lo[i]))) throw bad('blob', 'span takes its lower corner first and has a size along x, y and z');
  if (!(s > 0 && s < Infinity)) throw bad('blob', `step takes a number above 0, got ${s}`);
  const n = cellsOf(span, s);
  if (n[0] * n[1] * n[2] > CELLS) throw bad('blob', `span and step make ${n.join(' x ')} cells; use a longer step`);
  const V = new Float64Array(n[0] * n[1] * n[2]).fill(NaN), id = (i, j, k) => (k * n[1] + j) * n[0] + i, B = 6, near = new Set(), half = (B * s * Math.sqrt(3)) / 2 * loose;
  const none = (x, y, z) => bad('blob', `the field gives no number at ${[x, y, z].map((v) => +v.toFixed(6)).join(', ')}`), real = (f, x, y, z) => { const d = f(x, y, z); if (typeof d !== 'number' || d !== d) throw none(x, y, z); return d; };
  // The middle of the block of cells from i on, as much of it as the span holds.
  const mid = (axis, i) => (i + B < n[axis] - 1 ? lo[axis] + (i + B / 2) * s : (lo[axis] + i * s + hi[axis]) / 2);
  for (let k = 0; k < n[2] - 1; k += B) for (let j = 0; j < n[1] - 1; j += B) for (let i = 0; i < n[0] - 1; i += B) {
    const d = real(field, mid(0, i), mid(1, j), mid(2, k));
    if (Math.abs(d) <= half) near.add(id(i, j, k));
  }
  let here = field;
  // Where the cell line i, or a share u past it, lies along an axis: the last cell ends with the span.
  const place = (axis, i, u = 0) => { if (i + 2 < n[axis]) return lo[axis] + (i + u) * s; const a = Math.min(hi[axis], lo[axis] + i * s); return a + (Math.min(hi[axis], lo[axis] + (i + 1) * s) - a) * u; };
  const at = (i, j, k) => { const o = id(i, j, k); let v = V[o]; if (v !== v) { v = real(here, place(0, i), place(1, j), place(2, k)); V[o] = v; } return v; };
  const vert = new Map(), P = [], N = [], T = [], C = tint ? [] : null, e = s * 0.5;
  const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => [c & 1, (c >> 1) & 1, c >> 2]), EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  // Three numbers a corner: one more or less would move the colour of every corner after it.
  const hue = (x, y, z) => { const got = tint(x, y, z), c = Array.from(got ?? []).slice(0, 3); if (!isVec(c)) throw bad('blob', `tint takes (x, y, z) => [r, g, b], got ${JSON.stringify(got)}`); return c; };
  // How the field rises along an axis at v, asked within the span only.
  const rise = (axis, v, f) => { const a = Math.max(lo[axis], v - e), b = Math.min(hi[axis], v + e), g = f(b) - f(a); return b - a < 1.999 * e ? (g * 2 * e) / (b - a) : g; };
  const cell = (i, j, k) => {
    const o = id(i, j, k);
    if (vert.has(o)) return vert.get(o);
    let x = 0, y = 0, z = 0, c = 0;
    const v = CORNERS.map(([a, b, d]) => at(i + a, j + b, k + d));
    for (const [a, b] of EDGES) if (v[a] < 0 !== v[b] < 0) { const t = v[a] / (v[a] - v[b]), A = CORNERS[a], D = CORNERS[b]; x += A[0] + (D[0] - A[0]) * t; y += A[1] + (D[1] - A[1]) * t; z += A[2] + (D[2] - A[2]) * t; c++; }
    if (!c) return -1;
    const X = place(0, i, x / c), Y = place(1, j, y / c), Z = place(2, k, z / c);
    const gx = rise(0, X, (v) => here(v, Y, Z)), gy = rise(1, Y, (v) => here(X, v, Z)), gz = rise(2, Z, (v) => here(X, Y, v)), l = Math.hypot(gx, gy, gz) || 1, me = P.length / 3;
    if (!Number.isFinite(X + Y + Z + gx + gy + gz)) throw none(place(0, i), place(1, j), place(2, k));
    P.push(X, Y, Z); N.push(gx / l, gy / l, gz / l); if (C) C.push(...hue(X, Y, Z)); vert.set(o, me);
    return me;
  };
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) T.push(a, c, b, a, d, c); else T.push(a, b, c, a, c, d); };
  for (const o of near) {
    const i0 = o % n[0], j0 = Math.floor(o / n[0]) % n[1], k0 = Math.floor(o / (n[0] * n[1]));
    if (about) here = about(mid(0, i0), mid(1, j0), mid(2, k0), ((B + 2) * s * Math.sqrt(3)) / 2);
    for (let k = k0; k < Math.min(k0 + B, n[2] - 1); k++) for (let j = j0; j < Math.min(j0 + B, n[1] - 1); j++) for (let i = i0; i < Math.min(i0 + B, n[0] - 1); i++) {
      const v = at(i, j, k), inside = v < 0;
      if (j && k && inside !== at(i + 1, j, k) < 0) quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), !inside);
      if (i && k && inside !== at(i, j + 1, k) < 0) quad(cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1), !inside);
      if (i && j && inside !== at(i, j, k + 1) < 0) quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), !inside);
    }
  }
  if (!T.length) throw bad('blob', 'the field has no skin inside span');
  return shape(P, N, T, C);
}

/** A flat outline swollen like a cushion, `thick` at its middle; `rise` is how far in from the edge it goes on rising and `sharp` 0 (round) to 1 (a seam) shapes its edge. */
function cushion(outline, thick, { rise, step, sharp = 0.35 } = {}) {
  if (!Array.isArray(outline) || outline.length < 3 || !outline.every((q) => isVec(q, 2))) throw bad('cushion', 'takes an outline [[x, y], ...] of three places or more');
  if (!(thick > 0 && thick < Infinity)) throw bad('cushion', 'takes a thickness above 0');
  const xs = outline.map((q) => q[0]), ys = outline.map((q) => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), big = Math.max(x1 - x0, y1 - y0), s = step ?? big / 64;
  if (!(s > 0)) throw bad('cushion', `step takes a number above 0, got ${s}`);
  const d2 = (x, y) => { let d = Infinity, inside = false; for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) { const [ax, ay] = outline[j], [bx, by] = outline[i], ex = bx - ax, ey = by - ay, t = clamp01(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)); d = Math.min(d, (x - ax - ex * t) ** 2 + (y - ay - ey * t) ** 2); if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside; } return inside ? Math.sqrt(d) : -Math.sqrt(d); };
  // A layer of the grid lies in the middle of the cushion, so that a thin one is met.
  const pad = 3 * s, low = -s * Math.ceil((thick / 2 + pad) / s), nx = Math.ceil((x1 - x0 + 2 * pad) / s) + 1, ny = Math.ceil((y1 - y0 + 2 * pad) / s) + 1, nz = Math.round((-2 * low) / s) + 1;
  if (nx * ny * nz > 4e7) throw bad('cushion', `step makes ${nx} x ${ny} x ${nz} cells; use a longer one`);
  let G = new Float32Array(nx * ny), most = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const v = d2(x0 - pad + i * s, y0 - pad + j * s); G[j * nx + i] = v; if (v > most) most = v; }
  const R = Math.min(rise || most, most), pow = 0.5 + 0.5 * sharp;
  G = G.map((v) => (v <= 0 ? v : (thick / 2) * (1 - (1 - Math.min(1, v / R)) ** 2) ** pow));
  const S = blurPlane(G.map((v) => Math.max(v, 0)), nx, ny, 1.4);
  const h = (x, y) => { const u = Math.min(nx - 1.001, Math.max(0, (x - x0 + pad) / s)), v = Math.min(ny - 1.001, Math.max(0, (y - y0 + pad) / s)), i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * nx + i, M = (F) => (F[o] * (1 - a) + F[o + 1] * a) * (1 - b) + (F[o + nx] * (1 - a) + F[o + nx + 1] * a) * b, g = M(G); return g > 0 ? M(S) : g; };
  return blob((x, y, z) => (Math.abs(z) - h(x, y)) * 0.6, { span: [[x0 - pad, y0 - pad, low], [x1 + pad, y1 + pad, -low]], step: s, loose: 4 });
}

/**
 * Soft modelling: parts that melt into one skin, each with its own colour.
 * `ball(at, radius or [x, y, z])`, `limb(line, radius or one per place)`,
 * `block(at, size)`, `disc(at, radius, height)` and `ring(at, radius, thick)`
 * take { turn, melt, colour, cut }: `melt` is how far a part blends into those
 * before it, and `cut` takes it away; one without a `colour` is grey.
 * `skin({ step })` is the shape.
 */
function clay({ melt = 0 } = {}) {
  const parts = [], WITH = ['turn', 'melt', 'colour', 'cut', 'round'];
  // `tight(x, y, z, r)` may give a quicker distance that is the same within r of a place.
  const push = (who, at, reach, d, o = {}, tight = null) => {
    only('clay ' + who, o, WITH);
    if (!isVec(at)) throw bad('clay ' + who, 'at takes [x, y, z]');
    const r = turnOf(o.turn || []), k = o.melt ?? melt, f = (g) => (o.turn ? (x, y, z, m) => g(r[0] * x + r[3] * y + r[6] * z, r[1] * x + r[4] * y + r[7] * z, r[2] * x + r[5] * y + r[8] * z, m) : g);
    parts.push({ at, reach, k: Math.max(1e-9, k), cut: !!o.cut, d: f(d), near: tight && ((x, y, z, m) => f(f(tight)(x, y, z, m))), colour: o.colour == null ? null : light('clay', o.colour) });
    return me;
  };
  const me = {
    ball(at, radius, o) { const r = Array.isArray(radius) ? radius : [radius, radius, radius]; return push('ball', at, Math.max(...r), r[0] === r[1] && r[1] === r[2] ? (x, y, z) => Math.hypot(x, y, z) - r[0] : (x, y, z) => { const a = Math.hypot(x / r[0], y / r[1], z / r[2]), b = Math.hypot(x / (r[0] * r[0]), y / (r[1] * r[1]), z / (r[2] * r[2])); return b > 1e-9 ? (a * (a - 1)) / b : -Math.min(...r); }, o); },
    limb(line, radius, o = {}) {
      if (!Array.isArray(line) || !line.every((q) => isVec(q)) || line.length < 2) throw bad('clay limb', 'takes a line [[x, y, z], ...] of two places or more');
      const R = line.map((_, i) => (Array.isArray(radius) ? radius[i] : typeof radius === 'function' ? radius(i / (line.length - 1)) : radius)), c = [0, 1, 2].map((j) => line.reduce((s, q) => s + q[j], 0) / line.length), L = line.map((q) => q.map((v, j) => v - c[j]));
      const bone = (i, x, y, z) => { const a = L[i], b = L[i + 1], ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2], px = x - a[0], py = y - a[1], pz = z - a[2], t = clamp01((px * ex + py * ey + pz * ez) / (ex * ex + ey * ey + ez * ez || 1)), u = px - ex * t, v = py - ey * t, w = pz - ez * t; return Math.sqrt(u * u + v * v + w * w) - (R[i] + (R[i + 1] - R[i]) * t); };
      const along = (bones) => (x, y, z) => { let best = Infinity; for (const i of bones) { const d = bone(i, x, y, z); if (d < best) best = d; } return best; }, every = L.slice(1).map((_, i) => i);
      return push('limb', c, Math.max(...L.map((q, i) => Math.hypot(...q) + R[i])), along(every), o, every.length < 3 ? null : (x, y, z, r) => { const d = every.map((i) => bone(i, x, y, z)), least = Math.min(...d) + 2.5 * r; return along(every.filter((i) => d[i] <= least)); });
    },
    block(at, size, o = {}) { const r = Math.min(o.round ?? 0, ...size.map((v) => v / 2)), h = size.map((v) => v / 2 - r); return push('block', at, Math.hypot(...size) / 2, (x, y, z) => { const a = Math.abs(x) - h[0], b = Math.abs(y) - h[1], c = Math.abs(z) - h[2]; return Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) + Math.min(Math.max(a, b, c), 0) - r; }, o); },
    disc(at, radius, height, o = {}) { const r = Math.min(o.round ?? 0, radius, height / 2); return push('disc', at, Math.hypot(radius, height / 2), (x, y, z) => { const a = Math.hypot(x, y) - radius + r, b = Math.abs(z) - height / 2 + r; return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r; }, o); },
    ring(at, radius, thick, o) { return push('ring', at, radius + thick, (x, y, z) => Math.hypot(Math.hypot(x, y) - radius, z) - thick, o); },
    /** The distance at a place, and in `mix` the colour there. */
    field(x, y, z, mix = null, some = parts) {
      let d = Infinity;
      if (mix) mix[0] = mix[1] = mix[2] = 0.5;
      for (const q of some) {
        const px = x - q.at[0], py = y - q.at[1], pz = z - q.at[2], far = Math.hypot(px, py, pz) - q.reach;
        if (q.cut) { if (far > -d + q.k) continue; const e = -q.d(px, py, pz), h = Math.max(q.k - Math.abs(d - e), 0) / q.k; if (mix && q.colour && e > d - q.k * 0.5) for (let c = 0; c < 3; c++) mix[c] = q.colour[c]; d = Math.max(d, e) + (h * h * q.k) / 4; continue; }
        if (far > d + q.k) continue;
        const e = q.d(px, py, pz), h = d === Infinity ? 0 : Math.max(q.k - Math.abs(d - e), 0) / q.k;
        if (mix) { const w = d === Infinity ? 1 : clamp01(0.5 + (0.5 * (d - e)) / q.k); for (let c = 0; c < 3; c++) mix[c] += ((q.colour ? q.colour[c] : 0.5) - mix[c]) * w; }
        d = Math.min(d, e) - (h * h * q.k) / 4;
      }
      return d;
    },
    skin({ step, span } = {}) {
      // Near one place only the parts that reach it shape the skin.
      const blend = Math.max(...parts.map((q) => q.k)), about = (x, y, z, r) => { const far = Math.abs(me.field(x, y, z)) + blend + 2.5 * r, some = parts.filter((q) => Math.hypot(x - q.at[0], y - q.at[1], z - q.at[2]) - q.reach <= far).map((q) => (q.near ? { ...q, d: q.near(x - q.at[0], y - q.at[1], z - q.at[2], r) } : q)); return (a, b, c) => me.field(a, b, c, null, some); };
      const real = parts.filter((q) => !q.cut);
      if (!real.length) throw bad('clay', 'has no part yet');
      const from = [0, 1, 2].map((j) => Math.min(...real.map((q) => q.at[j] - q.reach))), to = [0, 1, 2].map((j) => Math.max(...real.map((q) => q.at[j] + q.reach)));
      // Parts that melt swell past their own reach: the box grows until no wall of it cuts the skin.
      const cuts = ([a, b], s) => [0, 1, 2].some((w) => { const [u, v] = [0, 1, 2].filter((j) => j !== w), lines = (j) => Array.from({ length: Math.ceil((b[j] - a[j]) / s) + 1 }, (_, i) => Math.min(b[j], a[j] + i * s)); const across = lines(u), up = lines(v); return across.some((x) => up.some((y) => [a[w], b[w]].some((z) => { const q = []; q[w] = z; q[u] = x; q[v] = y; return me.field(...q) < 0; }))); });
      const least = Math.max(...real.map((q) => q.k)) * 0.3 + (step || 0) * 2, detail = (most) => step || Math.max(...to.map((v, j) => v + most - (from[j] - most))) / 90;
      let box = span, s = detail(least);
      for (let most = least; !box; most *= 1.5) {
        const lo = from.map((v) => v - most), hi = to.map((v) => v + most);
        s = detail(most);
        box = [lo.map((v) => v - s), hi.map((v) => v + s)];
        // A box of too many cells is left for `blob` to refuse.
        if (cellsOf(box, s).reduce((a, b) => a * b) <= CELLS && cuts(box, s)) box = null;
      }
      return blob((x, y, z) => me.field(x, y, z), { span: box, step: s, loose: 2, tint: (x, y, z) => { const m = [0, 0, 0]; me.field(x, y, z, m); return m; }, about });
    },
  };
  return me;
}

/** Shapes joined into one, each `[shape, place]` or a shape alone. */
function join(list) {
  const P = [], N = [], T = [], C = [];
  let tinted = false;
  for (const item of list) {
    const [m, place] = Array.isArray(item) ? item : [item, {}], M = placeOf('join', place), first = P.length / 3, flip = M.s[0] * M.s[1] * M.s[2] < 0;
    for (let i = 0; i < m.p.length; i += 3) { P.push(...moved(M, m.p[i], m.p[i + 1], m.p[i + 2])); N.push(...turned(M, m.n[i], m.n[i + 1], m.n[i + 2])); if (m.c) { tinted = true; C.push(m.c[i], m.c[i + 1], m.c[i + 2]); } else C.push(0.5, 0.5, 0.5); }
    for (let i = 0; i < m.t.length; i += 3) T.push(first + m.t[i], first + m.t[i + (flip ? 2 : 1)], first + m.t[i + (flip ? 1 : 2)]);
  }
  return shape(P, N, T, tinted ? C : null);
}
/** One shape repeated at many places: leaves, blades, bricks. */
const scatter = (one, places) => join(places.map((q) => [one, q]));

// ---- tree -------------------------------------------------------------------

// Boxes over triangles, split where the surface-area rule finds it cheapest.
function build(A, count) {
  // A holds nine numbers a triangle: a corner and its two sides.
  const lo = new Float32Array(count * 3), hi = new Float32Array(count * 3), mid = new Float32Array(count * 3), order = new Uint32Array(count);
  for (let i = 0; i < count; i++) { order[i] = i; for (let j = 0; j < 3; j++) { const a = A[i * 9 + j], b = a + A[i * 9 + 3 + j], c = a + A[i * 9 + 6 + j]; lo[i * 3 + j] = Math.min(a, b, c); hi[i * 3 + j] = Math.max(a, b, c); mid[i * 3 + j] = (lo[i * 3 + j] + hi[i * 3 + j]) / 2; } }
  const box = new Float32Array(count * 2 * 6 + 12), from = new Int32Array(count * 2 + 2), size = new Int32Array(count * 2 + 2), BINS = 12;
  let used = 1;
  const stack = [[0, 0, count]], b = new Float64Array(6), bins = new Float64Array(BINS * 6), num = new Int32Array(BINS), right = new Float64Array(BINS);
  const area = (q, o) => { const x = q[o + 3] - q[o], y = q[o + 4] - q[o + 1], z = q[o + 5] - q[o + 2]; return x < 0 ? 0 : x * y + y * z + z * x; };
  while (stack.length) {
    const [node, s, e] = stack.pop();
    b.fill(Infinity, 0, 3); b.fill(-Infinity, 3, 6);
    const cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
    for (let i = s; i < e; i++) { const o = order[i] * 3; for (let j = 0; j < 3; j++) { if (lo[o + j] < b[j]) b[j] = lo[o + j]; if (hi[o + j] > b[j + 3]) b[j + 3] = hi[o + j]; if (mid[o + j] < cl[j]) cl[j] = mid[o + j]; if (mid[o + j] > ch[j]) ch[j] = mid[o + j]; } }
    for (let j = 0; j < 6; j++) box[node * 6 + j] = b[j];
    let axis = 0;
    for (let j = 1; j < 3; j++) if (ch[j] - cl[j] > ch[axis] - cl[axis]) axis = j;
    const wide = ch[axis] - cl[axis];
    if (e - s <= 4 || !(wide > 0)) { from[node] = s; size[node] = e - s; continue; }
    bins.fill(0); num.fill(0);
    for (let k = 0; k < BINS; k++) { bins.fill(Infinity, k * 6, k * 6 + 3); bins.fill(-Infinity, k * 6 + 3, k * 6 + 6); }
    const f = (BINS * 0.9999) / wide, bin = (i) => ((mid[order[i] * 3 + axis] - cl[axis]) * f) | 0;
    for (let i = s; i < e; i++) { const k = bin(i), o = order[i] * 3; num[k]++; for (let j = 0; j < 3; j++) { if (lo[o + j] < bins[k * 6 + j]) bins[k * 6 + j] = lo[o + j]; if (hi[o + j] > bins[k * 6 + 3 + j]) bins[k * 6 + 3 + j] = hi[o + j]; } }
    const run = new Float64Array(6), reset = () => { run.fill(Infinity, 0, 3); run.fill(-Infinity, 3, 6); }, grow = (k) => { for (let j = 0; j < 3; j++) { run[j] = Math.min(run[j], bins[k * 6 + j]); run[j + 3] = Math.max(run[j + 3], bins[k * 6 + 3 + j]); } };
    reset(); let c = 0;
    for (let k = BINS - 1; k > 0; k--) { grow(k); c += num[k]; right[k] = c * area(run, 0); }
    reset(); c = 0; let best = Infinity, at = -1;
    for (let k = 0; k < BINS - 1; k++) { grow(k); c += num[k]; const cost = c * area(run, 0) + right[k + 1]; if (cost < best && c && c < e - s) { best = cost; at = k; } }
    let m = s;
    if (at < 0 || (e - s <= 8 && best >= (e - s) * area(b, 0))) { if (e - s <= 8) { from[node] = s; size[node] = e - s; continue; } m = (s + e) >> 1; const part = order.slice(s, e).sort((p, q) => mid[p * 3 + axis] - mid[q * 3 + axis]); order.set(part, s); }
    else { let r = e - 1; while (m <= r) { if (bin(m) <= at) m++; else { const t = order[m]; order[m] = order[r]; order[r] = t; r--; } } }
    const l = used; used += 2;
    from[node] = l; size[node] = -1 - axis;
    stack.push([l + 1, m, e], [l, s, m]);
  }
  return { box: box.slice(0, used * 6), from: from.slice(0, used), size: size.slice(0, used), order };
}

// ---- stage ------------------------------------------------------------------

const MATTER = ['colour', 'rough', 'gloss', 'metal', 'glow', 'bump', 'through', 'clear', 'coat', 'name'];

/**
 * A scene. `sky` lights it from all round: a number, a colour, { top, horizon,
 * ground, power } or a function [x, y, z] => [r, g, b] in linear light; 1 lights
 * a white thing fully. Then `add` shapes, `lamp` and `sun` light them, and
 * `shoot` makes the picture.
 */
function stage({ seed = 1, sky = 0 } = {}) {
  const R = rng(seed), parts = [], lamps = [], suns = [];
  let skyAt;
  if (typeof sky === 'function') skyAt = sky;
  else if (typeof sky === 'number') skyAt = () => [sky, sky, sky];
  else if (sky && typeof sky === 'object' && !Array.isArray(sky)) {
    only('stage sky', sky, ['top', 'horizon', 'ground', 'power']);
    const k = sky.power ?? 1, h = light('stage sky', sky.horizon ?? sky.top), t = light('stage sky', sky.top ?? sky.horizon), g = light('stage sky', sky.ground ?? sky.horizon ?? sky.top);
    skyAt = (d) => { const u = Math.sqrt(Math.min(1, Math.abs(d[2]))), e = d[2] > 0 ? t : g; return [(h[0] + (e[0] - h[0]) * u) * k, (h[1] + (e[1] - h[1]) * u) * k, (h[2] + (e[2] - h[2]) * u) * k]; };
  } else { const c = light('stage sky', sky); skyAt = () => c; }

  /**
   * Put a shape in the scene. `matter`: `colour` ('#rrggbb', [r, g, b] or a
   * function (place, facing, tint, world) => colour, in the shape's own
   * measures), `rough` 0 (mirror) to 1, `gloss` 0 to 1 how much it shines, each
   * a number or a function like `colour`, `coat` 0 to 1 or { amount, rough } a
   * smooth clear varnish over it all, `metal`, `glow` (a colour or { colour, power } it gives off), `bump`
   * (x, y, z) => height for fine relief, `through` 0 to 1 the light that passes
   * through it, as through a lampshade, a leaf or an ear, `clear` how much a
   * closed shape one sees through bends what is behind it: 1.5 glass, 1.33 water.
   * `place` is { at, turn, scale }.
   */
  const add = (what, matter = {}, place = {}) => part(null, what, matter, place);
  function part(within, what, matter = {}, place = {}) {
    if (!what || !what.p || !what.t) throw bad('add', 'takes a shape, such as box([1, 1, 1])');
    only('add', matter, MATTER);
    const { clear = 0 } = matter, plain = clear ? 0.12 : 0.6, { metal = 0, through = 0 } = matter, roughAt = typeof matter.rough === 'function' ? matter.rough : null, glossAt = typeof matter.gloss === 'function' ? matter.gloss : null, rough = roughAt ? plain : matter.rough ?? plain, gloss = glossAt ? 0.04 : matter.gloss ?? 0.04;
    if (matter.coat && typeof matter.coat === 'object') only('add coat', matter.coat, ['amount', 'rough']);
    const { amount: coat = 1, rough: coatRough = 0.12 } = matter.coat && typeof matter.coat === 'object' ? matter.coat : { amount: matter.coat ?? 0 };
    if (clear && !(clear >= 1 && clear <= 3)) throw bad('add', `clear takes 1.5 for glass, 1.33 for water, from 1 to 3, got ${clear}`);
    for (const [k, v] of Object.entries({ rough, gloss, metal, through, coat, 'coat rough': coatRough })) if (!(v >= 0 && v <= 1)) throw bad('add', `${k} takes 0 to 1, got ${v}`);
    const g = matter.glow, glow = g == null ? null : typeof g === 'object' && !Array.isArray(g) ? light('add glow', g.colour ?? '#ffffff').map((v) => v * (g.power ?? 1)) : light('add glow', g);
    const c = matter.colour, tint = c == null && what.c;
    parts.push({ shape: what, place: nested(within, placeOf('add', place)), name: matter.name, colour: typeof c === 'function' ? c : null, flat: typeof c === 'function' || tint ? null : light('add', c ?? (clear ? '#ffffff' : '#cccccc')), rough: Math.max(clear ? 0.12 : 0.03, rough), gloss: clear ? ((clear - 1) / (clear + 1)) ** 2 : gloss, varies: !clear && !!(roughAt || glossAt), roughAt, glossAt, coat: clear ? 0 : coat, coatRough: Math.max(0.03, coatRough), metal: clear ? 0 : metal, glow, bump: matter.bump || null, through: clear ? 0 : through, clear, id: parts.length });
    return parts.length - 1;
  }
  /**
   * A place { at, turn, scale } that others are read from: what you `add` to it,
   * its own `group`s and its `lamp`s move, turn and grow with it, as a hand does
   * with its arm; a lamp's `power` stays. `at` gives where one of its places is
   * in the scene.
   */
  function group(place = {}, within = null) {
    const own = placeOf('group', place);
    if (own.s.some((v) => v !== own.s[0])) throw bad('group', 'scale takes one number; give each part its own [x, y, z]');
    const G = nested(within, own);
    return { add: (what, matter, inner) => part(G, what, matter, inner), group: (inner) => group(inner, G), lamp: (o = {}) => { if (!isVec(o.at)) throw bad('lamp', 'takes { at: [x, y, z], ... }'); lamp({ ...o, at: moved(G, ...o.at), radius: (o.radius ?? 0.1) * Math.abs(G.s[0]) }); }, at: ([x, y, z]) => moved(G, x, y, z) };
  }
  /** A round lamp at `at`: `power` is how bright it makes a white thing one unit away; the larger its `radius` the softer its shadows. `seen` shows it; `name` is what `mix` calls it, and lamps of one name count as one. */
  function lamp(opt = {}) {
    only('lamp', opt, ['at', 'radius', 'colour', 'power', 'seen', 'name']);
    const { at, radius = 0.1, colour = '#ffffff', power = 1, seen = false, name = `lamp ${lamps.length + 1}` } = opt;
    if (!isVec(at) || !(radius > 0)) throw bad('lamp', 'takes { at: [x, y, z], radius above 0, colour, power, seen }');
    lamps.push({ at, r: radius, c: light('lamp', colour).map((v) => (v * power) / (radius * radius)), seen, name });
  }
  /** Light from far away, coming from the direction `from` [x, y, z]; `size` is how many degrees wide it is, which softens its shadows. */
  function sun(opt = {}) {
    only('sun', opt, ['from', 'colour', 'power', 'size', 'name']);
    const { from, colour = '#ffffff', power = 1, size = 2, name = `sun ${suns.length + 1}` } = opt;
    if (!isVec(from)) throw bad('sun', 'takes { from: [x, y, z], colour, power, size in degrees }');
    const l = Math.hypot(...from);
    if (!(l > 0)) throw bad('sun', 'from takes a direction, not [0, 0, 0]');
    const a = Math.max(0.05, size / 2) * Math.PI / 180;
    suns.push({ d: from.map((v) => v / l), cos: Math.cos(a), c: light('sun', colour).map((v) => v * power), name });
  }
  // What lights the scene, by name: lamps and suns, `sky`, and `glow` for all that shines by itself.
  function lights() {
    const by = new Map(), of = (name) => { if (!by.has(name)) by.set(name, { name, lamps: [], suns: [], sky: false, glow: false }); return by.get(name); };
    for (const l of lamps) of(l.name).lamps.push(l);
    for (const l of suns) of(l.name).suns.push(l);
    if (typeof sky === 'function' || [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]].some((d) => skyAt(d).some((v) => v > 0))) of('sky').sky = true;
    if (parts.some((q) => q.glow)) of('glow').glow = true;
    return [...by.values()];
  }

  // Every triangle in the world, and what it belongs to.
  let world = null;
  function gather(cut) {
    if (world && world.n === parts.length && !cut) return world;
    let count = 0;
    for (const q of parts) count += q.shape.t.length / 3;
    if (!count) throw bad('shoot', 'the scene has no shape yet');
    if (count > 3e6) throw bad('shoot', `the scene has ${count} triangles, over 3 million; make shapes coarser`);
    let A = new Float32Array(count * 9), N = new Float32Array(count * 9), C = new Float32Array(count * 9), of = new Uint32Array(count), V = cut && new Int32Array(count * 3), i = 0, corners = 0;
    for (const q of parts) {
      const { p, n, t, c } = q.shape, M = q.place, P = new Float32Array(p.length), F = new Float32Array(n.length);
      for (let k = 0; k < p.length; k += 3) { const v = moved(M, p[k], p[k + 1], p[k + 2]), f = turned(M, n[k], n[k + 1], n[k + 2]); for (let j = 0; j < 3; j++) { P[k + j] = v[j]; F[k + j] = f[j]; } }
      for (let k = 0; k < t.length; k += 3, i++) {
        of[i] = q.id;
        if (V) for (let m = 0; m < 3; m++) V[i * 3 + m] = corners + t[k + m];
        for (let j = 0; j < 3; j++) { const a = P[t[k] * 3 + j]; A[i * 9 + j] = a; A[i * 9 + 3 + j] = P[t[k + 1] * 3 + j] - a; A[i * 9 + 6 + j] = P[t[k + 2] * 3 + j] - a; for (let m = 0; m < 3; m++) { N[i * 9 + m * 3 + j] = F[t[k + m] * 3 + j]; if (c) C[i * 9 + m * 3 + j] = c[t[k + m] * 3 + j]; } }
      }
      corners += p.length / 3;
    }
    if (cut) ({ A, N, C, of, V, count } = cut({ A, N, C, of, V, count, corners }));
    const tree = build(A, count), B = new Float32Array(count * 9);
    for (let k = 0; k < count; k++) { const o = tree.order[k] * 9; for (let j = 0; j < 9; j++) B[k * 9 + j] = A[o + j]; }
    const { box: X, from, size, order } = tree;
    const stack = new Int32Array(128), hit = { t: 0, i: -1, u: 0, v: 0 };
    // The nearest triangle along a ray within `far`, kept in `hit`.
    function nearest(ox, oy, oz, dx, dy, dz, far, any) {
      // Never 1 / 0: a start on the side of a box would make it 0 * Infinity, and the box is missed.
      const ix = 1 / (dx || 1e-30), iy = 1 / (dy || 1e-30), iz = 1 / (dz || 1e-30);
      let top = 0, node = 0, best = far, bi = -1, bu = 0, bv = 0;
      for (;;) {
        const s = size[node];
        if (s >= 0) {
          for (let k = from[node], e = k + s; k < e; k++) {
            const o = k * 9, ex = B[o + 3], ey = B[o + 4], ez = B[o + 5], fx = B[o + 6], fy = B[o + 7], fz = B[o + 8];
            const px = dy * fz - dz * fy, py = dz * fx - dx * fz, pz = dx * fy - dy * fx, det = ex * px + ey * py + ez * pz;
            if (det > -1e-14 && det < 1e-14) continue;
            const inv = 1 / det, tx = ox - B[o], ty = oy - B[o + 1], tz = oz - B[o + 2], u = (tx * px + ty * py + tz * pz) * inv;
            if (u < 0 || u > 1) continue;
            const qx = ty * ez - tz * ey, qy = tz * ex - tx * ez, qz = tx * ey - ty * ex, v = (dx * qx + dy * qy + dz * qz) * inv;
            if (v < 0 || u + v > 1) continue;
            const t = (fx * qx + fy * qy + fz * qz) * inv;
            if (t > 1e-7 && t < best) { if (any) return true; best = t; bi = k; bu = u; bv = v; }
          }
          if (!top) break;
          node = stack[--top];
          continue;
        }
        const l = from[node], a = l * 6, b = a + 6;
        let t0 = (X[a] - ox) * ix, t1 = (X[a + 3] - ox) * ix, n0 = t0 < t1 ? t0 : t1, f0 = t0 < t1 ? t1 : t0;
        t0 = (X[a + 1] - oy) * iy; t1 = (X[a + 4] - oy) * iy; if (t0 > t1) { const q = t0; t0 = t1; t1 = q; } if (t0 > n0) n0 = t0; if (t1 < f0) f0 = t1;
        t0 = (X[a + 2] - oz) * iz; t1 = (X[a + 5] - oz) * iz; if (t0 > t1) { const q = t0; t0 = t1; t1 = q; } if (t0 > n0) n0 = t0; if (t1 < f0) f0 = t1;
        const A0 = f0 >= n0 && f0 > 0 && n0 < best;
        t0 = (X[b] - ox) * ix; t1 = (X[b + 3] - ox) * ix; let n1 = t0 < t1 ? t0 : t1, f1 = t0 < t1 ? t1 : t0;
        t0 = (X[b + 1] - oy) * iy; t1 = (X[b + 4] - oy) * iy; if (t0 > t1) { const q = t0; t0 = t1; t1 = q; } if (t0 > n1) n1 = t0; if (t1 < f1) f1 = t1;
        t0 = (X[b + 2] - oz) * iz; t1 = (X[b + 5] - oz) * iz; if (t0 > t1) { const q = t0; t0 = t1; t1 = q; } if (t0 > n1) n1 = t0; if (t1 < f1) f1 = t1;
        const B0 = f1 >= n1 && f1 > 0 && n1 < best;
        if (A0 && B0) { if (n0 <= n1) { stack[top++] = l + 1; node = l; } else { stack[top++] = l; node = l + 1; } } else if (A0) node = l; else if (B0) node = l + 1; else { if (!top) break; node = stack[--top]; }
      }
      if (any) return false;
      hit.t = best; hit.u = bu; hit.v = bv; hit.i = bi < 0 ? -1 : order[bi];
      return bi >= 0;
    }
    world = { n: parts.length, count, N, C, of, V, A, nearest, hit, tree, corners };
    return world;
  }

  // The colour of a part at a place of its surface, in linear light, and in
  // `relief` the facing its fine relief gives it there, in `shine` how rough it is and its gloss.
  const relief = [0, 0, 0], shine = [0, 0];
  const share = (name, v) => { if (!(v >= 0 && v <= 1)) throw bad('add', `${name} takes 0 to 1, and its function gave ${v}`); return v; };
  function read(q, x, y, z, nx, ny, nz, tint, bumpy) {
    const M = q.place, ax = x - M.at[0], ay = y - M.at[1], az = z - M.at[2], r = M.r, qx = (r[0] * ax + r[3] * ay + r[6] * az) / M.s[0], qy = (r[1] * ax + r[4] * ay + r[7] * az) / M.s[1], qz = (r[2] * ax + r[5] * ay + r[8] * az) / M.s[2];
    const c = q.colour ? light('add colour', q.colour([qx, qy, qz], [(r[0] * nx + r[3] * ny + r[6] * nz), (r[1] * nx + r[4] * ny + r[7] * nz), (r[2] * nx + r[5] * ny + r[8] * nz)], tint && tint.map(toSRGB), [x, y, z])) : q.flat || tint;
    if (q.varies) {
      const at = [qx, qy, qz], face = [(r[0] * nx + r[3] * ny + r[6] * nz), (r[1] * nx + r[4] * ny + r[7] * nz), (r[2] * nx + r[5] * ny + r[8] * nz)], own = tint && tint.map(toSRGB);
      shine[0] = q.roughAt ? Math.max(0.03, share('rough', q.roughAt(at, face, own, [x, y, z]))) : q.rough; shine[1] = q.glossAt ? share('gloss', q.glossAt(at, face, own, [x, y, z])) : q.gloss;
    }
    if (q.bump && bumpy) {
      const e = 2e-3 / Math.max(Math.abs(M.s[0]), 1e-6), h0 = q.bump(qx, qy, qz), bx = (q.bump(qx + e, qy, qz) - h0) / e, by = (q.bump(qx, qy + e, qz) - h0) / e, bz = (q.bump(qx, qy, qz + e) - h0) / e;
      const wx = r[0] * bx + r[1] * by + r[2] * bz, wy = r[3] * bx + r[4] * by + r[5] * bz, wz = r[6] * bx + r[7] * by + r[8] * bz, m = wx * nx + wy * ny + wz * nz;
      nx -= wx - m * nx; ny -= wy - m * ny; nz -= wz - m * nz; const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= l; ny *= l; nz *= l;
    }
    relief[0] = nx; relief[1] = ny; relief[2] = nz;
    return c;
  }

  const SHOT = ['eye', 'target', 'lens', 'up', 'focus', 'aperture', 'samples', 'gpu', 'bounces', 'beams', 'calm', 'most', 'apart'];
  /**
   * The picture of the scene, `w` x `h`, from `eye` to `target`, `lens` degrees
   * high. `focus` (a place or a distance) and `aperture` (the lens's radius)
   * blur what stands nearer or farther. `samples` paths a pixel (4 to try, 24 to
   * 64 to finish), `bounces` of light (default 3), `calm` false keeps the noise.
   * `gpu` paths a pixel, some hundreds, are traced instead on the graphics card
   * of the page that draws, in seconds; where there is none, `samples` holds.
   * `beams` rays, some millions, are followed from the lamps through what is
   * `clear`, bending there, so glass gathers light; 0 lets light cross it straight.
   * `apart` traces every light on its own, so that `develop({ mix })` can weigh
   * them afterwards without tracing again. Returns { develop, mask, contour,
   * project, depth, facing, colour, w, h, card, lights }.
   */
  function shoot(width, height, opt = {}) {
    only('shoot', opt, SHOT);
    // A host may set `art.crew` to share the rows of a picture among threads
    // that run the same piece; its `fast` asks for a quarter of the pixels. A
    // host written before 0.8.0 sets `artifex.crew`.
    const crew = globalThis[Symbol.for('art.crew')] || globalThis[Symbol.for('artifex.crew')] || null, part = crew && crew.fast ? 2 : 1, w = Math.ceil(width / part), h = Math.ceil(height / part);
    const { eye, target, lens = 40, up = [0, 0, 1], focus, aperture = 0, samples = 16, gpu = 0, bounces = 3, beams = 0, calm: smoothen = true, most = 6, apart = false } = opt;
    if (!isVec(eye) || !isVec(target)) throw bad('shoot', 'takes { eye: [x, y, z], target: [x, y, z], lens in degrees }');
    if (!(samples >= 1)) throw bad('shoot', 'samples takes 1 or more');
    if (!(gpu >= 0)) throw bad('shoot', 'gpu takes the paths a pixel to trace on the graphics card, or 0');
    if (!(Number.isInteger(beams) && beams >= 0 && beams <= 1e8)) throw bad('shoot', `beams takes a whole number of rays to follow from the lamps through what is clear, up to 100 million, or 0, got ${beams}`);
    const S = samples < 2 ? 1 : 2 * Math.round((part > 1 ? Math.min(8, samples) : samples) / 2);
    const nrm = (v) => { const l = Math.hypot(...v) || 1; return v.map((q) => q / l); }, cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const F = nrm(target.map((v, i) => v - eye[i])), X = nrm(cr(F, up)), Y = cr(X, F), half = Math.tan((lens * Math.PI) / 360), wide = (half * width) / height;
    const fd = Array.isArray(focus) ? focus.reduce((s, v, i) => s + (v - eye[i]) * F[i], 0) : focus ?? Math.hypot(...target.map((v, i) => v - eye[i]));
    const seed32 = Math.floor(R('paths', 'seed') * 4294967296) >>> 0;
    const DARK = [0, 0, 0], every = { lamps, suns, sky: true, glow: true }, asked = apart ? lights() : [], passes = (asked.length ? asked : [every]).map((on) => {
      const got = once(on);
      // The threads of a crew write the next pass over these.
      return apart ? got.map((a) => a && a.slice()) : got;
    });
    // Light adds as light does: the picture is the sum of its lights.
    const sum = passes.length > 1 ? passes[0][0].slice() : passes[0][0];
    for (const [layer] of passes.slice(1)) for (let i = 0; i < sum.length; i++) sum[i] += layer[i];
    const { nearest, hit, of, count } = gather(), full = (a) => (part > 1 ? larger(a, w, h, width, height) : a), [, far, face, tone, cover, ids] = passes[0];
    return finish(width, height, [sum, far, face, tone, cover].map(full), { eye, F, X, Y, wide, half, nearest, hit, of, count, ids }, apart ? asked.map(({ name }, i) => ({ name, light: full(passes[i][0]) })) : null);

    // One pass: the light of what is `on`, distance, facing, colour, cover and, from the card, the part in each quarter of a pixel.
    function once(on) {
    const above = on.sky ? skyAt : () => DARK, seen = lamps.filter((l) => l.seen).map((l) => (on.lamps.includes(l) ? l : { ...l, c: DARK }));
    if (gpu && !crew) {
      const got = trace({ w, h, eye, F, X, Y, half, wide, fd, aperture, bounces, most, beams, paths: gpu, seed: seed32, calm: smoothen }, { gather, shine, parts: on.glow ? parts : parts.map((q) => (q.glow ? { ...q, glow: null } : q)), lamps: [...on.lamps.filter((l) => !l.seen), ...seen], suns: on.suns, skyAt: above, read: (q, p, f, tint) => read(q, ...p, ...f, tint, false) });
      if (got) return finished(got.planes, got.ids);
    }
    const W = gather(), { nearest, hit, N, C, of } = W;
    // Light, its spread, colour, facing, distance, glow and cover of each pixel.
    const n = w * h, PLANES = [3, 1, 3, 3, 1, 3, 1], planes = crew ? crew.start(n, PLANES) : PLANES.map((k) => new Float32Array(n * k)), [L, L2, Al, Nm, Z, Em, Cov] = planes;
    const least = Math.min(S, Math.max(6, S >> 2));
    const primes = [7919, 6841, 5387, 4481, 3469, 2843, 9973, 8191, 7043, 6007, 5003, 4001, 3001, 2003], hashes = new Uint32Array(64);
    const mix = (x) => { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0; };
    let pix = 0, k = 0, u0 = 0, u1 = 0;
    // Pairs of well-spread numbers: pair `d` of path `k` of this pixel.
    const pair = (d) => {
      const a = mix(pix * 2 + 1 + d * 0x9e3779b1 + seed32), b = mix(a + 0x7f4a7c15), i = (k * primes[d % 14] + (a >>> 7)) % S;
      u0 = (a / 4294967296 + i * 0.7548776662466927) % 1; u1 = (b / 4294967296 + i * 0.5698402909980532) % 1;
    };
    const P = parts, sunny = on.suns, lit = on.lamps, dirs = [0, 0, 0];
    // One light's share at a place: a point on it, and the light along it when nothing stands between.
    let lx = 0, ly = 0, lz = 0, lr = 0, lg = 0, lb = 0;
    const cone = (d, cos) => { const z = 1 - u0 * (1 - cos), r = Math.sqrt(Math.max(0, 1 - z * z)), a = u1 * 2 * Math.PI, s = d[2] < 0 ? -1 : 1, q = -1 / (s + d[2]), b = d[0] * d[1] * q, x = Math.cos(a) * r, y = Math.sin(a) * r; lx = (1 + s * d[0] * d[0] * q) * x + b * y + d[0] * z; ly = s * b * x + (s + d[1] * d[1] * q) * y + d[1] * z; lz = -s * d[0] * x - d[1] * y + d[2] * z; };
    const fromLamp = (l, x, y, z) => {
      const ax = l.at[0] - x, ay = l.at[1] - y, az = l.at[2] - z, d2 = ax * ax + ay * ay + az * az, d = Math.sqrt(d2);
      if (d <= l.r) return -1;
      const cos = Math.sqrt(1 - (l.r * l.r) / d2); dirs[0] = ax / d; dirs[1] = ay / d; dirs[2] = az / d; cone(dirs, cos);
      const solid = 2 * (1 - cos); lr = l.c[0] * solid; lg = l.c[1] * solid; lb = l.c[2] * solid;
      const c = (ax * lx + ay * ly + az * lz), q = l.r * l.r - (d2 - c * c);
      return c - Math.sqrt(Math.max(0, q));
    };
    // The colour, where the ray towards a lamp met it, of a part that is not of one colour.
    const toneMet = (q, x, y, z) => {
      const o = hit.i * 9, u = hit.u, v = hit.v, t = 1 - u - v, at = (T, j) => T[o + j] * t + T[o + 3 + j] * u + T[o + 6 + j] * v, n = [at(N, 0), at(N, 1), at(N, 2)], l = (n[0] * lx + n[1] * ly + n[2] * lz > 0 ? -1 : 1) / (Math.hypot(...n) || 1);
      return read(q, x, y, z, n[0] * l, n[1] * l, n[2] * l, q.shape.c ? [at(C, 0), at(C, 1), at(C, 2)] : null, false);
    };
    // What stands between a place and a lamp lets by the light `through` it.
    const thin = P.some((q) => q.through > 0 || q.clear);
    let pr = 1, pg = 1, pb = 1;
    const open = (x, y, z, reach, solid) => {
      if (!thin) return !nearest(x, y, z, lx, ly, lz, reach, true);
      pr = pg = pb = 1;
      let gone = 0;
      for (let i = 0; i < 12; i++) {
        if (!nearest(x + lx * gone, y + ly * gone, z + lz * gone, lx, ly, lz, reach - gone, false)) return true;
        const q = P[of[hit.i]];
        if (!q.through && (!q.clear || solid)) return false;
        const c = q.flat || toneMet(q, x + lx * (gone + hit.t), y + ly * (gone + hit.t), z + lz * (gone + hit.t));
        // A clear shape is met twice, going in and coming out.
        if (q.clear) { pr *= 0.95 * Math.sqrt(c[0]); pg *= 0.95 * Math.sqrt(c[1]); pb *= 0.95 * Math.sqrt(c[2]); } else { pr *= q.through * c[0]; pg *= q.through * c[1]; pb *= q.through * c[2]; }
        gone += hit.t + 1e-4;
      }
      return false;
    };
    for (let py = crew ? crew.row(h) : 0; py < h; py = crew ? crew.row(h) : py + 1) {
      for (let pxl = 0; pxl < w; pxl++) {
      pix = py * w + pxl;
      let sr = 0, sg = 0, sb = 0, s1 = 0, s2 = 0;
      for (k = 0; k < S; k++) {
        // A pixel whose light already agrees needs no more paths.
        if (k >= least && (k & 1) === 0) { const m = s1 / k, v = Math.max(0, s2 / k - m * m) / k; if (v < (0.02 * m + 0.002) ** 2) break; }
        pair(0);
        const sx = ((pxl + u0) / w * 2 - 1) * wide, sy = (1 - ((py + u1) / h) * 2) * half;
        let dx = F[0] + X[0] * sx + Y[0] * sy, dy = F[1] + X[1] * sx + Y[1] * sy, dz = F[2] + X[2] * sx + Y[2] * sy, ox = eye[0], oy = eye[1], oz = eye[2];
        if (aperture > 0) { pair(1); const r = aperture * Math.sqrt(u0), a = u1 * 2 * Math.PI, ax = r * Math.cos(a), ay = r * Math.sin(a), fx = ox + dx * fd, fy = oy + dy * fd, fz = oz + dz * fd; ox += X[0] * ax + Y[0] * ay; oy += X[1] * ax + Y[1] * ay; oz += X[2] * ax + Y[2] * ay; dx = fx - ox; dy = fy - oy; dz = fz - oz; }
        { const l = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz); dx *= l; dy *= l; dz *= l; }
        // `beyond`: how many clear skins the path has crossed. They are no bounce.
        let tr = 1, tg = 1, tb = 1, cr0 = 0, cg0 = 0, cb0 = 0, sharp = true, beyond = 0;
        for (let b = 0; b <= bounces; b++) {
          const found = nearest(ox, oy, oz, dx, dy, dz, 1e9, false);
          let far = found ? hit.t : 1e9, bulb = null;
          // Lamps that show, met by the eye or in a mirror.
          if (sharp && seen.length) for (const l of seen) { const ax = l.at[0] - ox, ay = l.at[1] - oy, az = l.at[2] - oz, m = ax * dx + ay * dy + az * dz, q = l.r * l.r - (ax * ax + ay * ay + az * az - m * m); if (q > 0 && m - Math.sqrt(q) > 1e-6 && m - Math.sqrt(q) < far) { far = m - Math.sqrt(q); bulb = l; } }
          if (bulb) { const e = b || beyond ? 1 : 0; if (e) { cr0 += tr * Math.min(most, bulb.c[0]); cg0 += tg * Math.min(most, bulb.c[1]); cb0 += tb * Math.min(most, bulb.c[2]); } else { Em[pix * 3] += bulb.c[0]; Em[pix * 3 + 1] += bulb.c[1]; Em[pix * 3 + 2] += bulb.c[2]; Cov[pix] += 1; Al[pix * 3] += 1; Al[pix * 3 + 1] += 1; Al[pix * 3 + 2] += 1; Z[pix] += far; } break; }
          if (!found) { if (b || beyond) { dirs[0] = dx; dirs[1] = dy; dirs[2] = dz; const c = above(dirs); cr0 += tr * c[0]; cg0 += tg * c[1]; cb0 += tb * c[2]; } else { Z[pix] += 1e6; Al[pix * 3] += 1; Al[pix * 3 + 1] += 1; Al[pix * 3 + 2] += 1; } break; }
          const i = hit.i, q = P[of[i]], o = i * 9, u = hit.u, v = hit.v, t = 1 - u - v;
          const x = ox + dx * far, y = oy + dy * far, z = oz + dz * far;
          let nx = N[o] * t + N[o + 3] * u + N[o + 6] * v, ny = N[o + 1] * t + N[o + 4] * u + N[o + 7] * v, nz = N[o + 2] * t + N[o + 5] * u + N[o + 8] * v;
          { const l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); nx *= l; ny *= l; nz *= l; }
          // The true facing of the flat triangle keeps rays off its back.
          const G = W.A; let gx = G[o + 4] * G[o + 8] - G[o + 5] * G[o + 7], gy = G[o + 5] * G[o + 6] - G[o + 3] * G[o + 8], gz = G[o + 3] * G[o + 7] - G[o + 4] * G[o + 6];
          { const l = 1 / (Math.sqrt(gx * gx + gy * gy + gz * gz) || 1); gx *= l; gy *= l; gz *= l; }
          const out = gx * dx + gy * dy + gz * dz > 0;
          if (out) { gx = -gx; gy = -gy; gz = -gz; }
          if (nx * gx + ny * gy + nz * gz < 0) { nx = -nx; ny = -ny; nz = -nz; }
          const vx = nx, vy = ny, vz = nz;
          let c = q.flat;
          if (q.colour || q.bump || q.varies || !c) {
            const tint = q.shape.c ? [C[o] * t + C[o + 3] * u + C[o + 6] * v, C[o + 1] * t + C[o + 4] * u + C[o + 7] * v, C[o + 2] * t + C[o + 5] * u + C[o + 8] * v] : null;
            c = read(q, x, y, z, nx, ny, nz, tint, b < 2); [nx, ny, nz] = relief;
          }
          const ro = q.varies ? shine[0] : q.rough, gs = q.varies ? shine[1] : q.gloss;
          const cosv = Math.max(1e-4, -(dx * nx + dy * ny + dz * nz)), metal = q.metal, f0r = gs * (1 - metal) + c[0] * metal, f0g = gs * (1 - metal) + c[1] * metal, f0b = gs * (1 - metal) + c[2] * metal, fw = (1 - cosv) ** 5 * (1 - 0.7 * ro) * (gs > 0 || metal > 0 ? 1 : 0);
          const Fr = f0r + (1 - f0r) * fw, Fg = f0g + (1 - f0g) * fw, Fb = f0b + (1 - f0b) * fw, ps = clamp01(Math.max(Fr, Fg, Fb));
          if (b === 0 && !beyond) {
            Cov[pix] += 1; Z[pix] += far; Nm[pix * 3] += nx; Nm[pix * 3 + 1] += ny; Nm[pix * 3 + 2] += nz;
            const m = metal > 0.5 || q.clear || (ro < 0.2 && gs > 0.3) ? 1 : 0; Al[pix * 3] += (m ? 1 : Math.max(0.03, c[0])); Al[pix * 3 + 1] += (m ? 1 : Math.max(0.03, c[1])); Al[pix * 3 + 2] += (m ? 1 : Math.max(0.03, c[2]));
          }
          if (q.glow && on.glow) { if (b === 0 && !beyond) { Em[pix * 3] += q.glow[0]; Em[pix * 3 + 1] += q.glow[1]; Em[pix * 3 + 2] += q.glow[2]; } else { cr0 += tr * Math.min(most, q.glow[0]); cg0 += tg * Math.min(most, q.glow[1]); cb0 += tb * Math.min(most, q.glow[2]); } }
          const e = 1e-4 * Math.max(1, far * 0.2), kd = q.clear ? 0 : 1 - metal, a2 = ro ** 4, th = q.through;
          // Varnish lies smooth over the relief: it shines by the facing below it, and what is under it gets the rest.
          const cc = q.coat ? Math.max(1e-4, -(dx * vx + dy * vy + dz * vz)) : 1, Fc = q.coat * (0.04 + 0.96 * (1 - Math.min(1, cc)) ** 5 * (1 - 0.7 * q.coatRough)), ca = q.coatRough ** 4;
          // Lamps and suns: all of them where the eye looks, one after a bounce.
          const total = q.clear && (b || beyond) ? 0 : lit.length + sunny.length, first = b === 0 ? 0 : Math.floor(((mix(pix + k * 7 + b * 131) >>> 8) / 16777216) * total), last = b === 0 ? total : Math.min(total, first + 1), boost = b === 0 ? 1 : total;
          for (let j = first; j < last; j++) {
            pair(2 + b * 5 + j * 3);
            let reach;
            if (j < lit.length) { reach = fromLamp(lit[j], x, y, z); if (reach < 0) continue; }
            else { const s = sunny[j - lit.length]; cone(s.d, s.cos); lr = s.c[0]; lg = s.c[1]; lb = s.c[2]; reach = 1e9; }
            let cl = nx * lx + ny * ly + nz * lz; const front = gx * lx + gy * ly + gz * lz > 0;
            let dr = 0, dg = 0, db = 0, sside = 1;
            if (front && cl > 0) {
              const hx = lx - dx, hy = ly - dy, hz = lz - dz, hl = 1 / Math.sqrt(hx * hx + hy * hy + hz * hz), nh = Math.max(0, (nx * hx + ny * hy + nz * hz) * hl), vh = Math.max(0, -(dx * hx + dy * hy + dz * hz) * hl);
              let spec = 0;
              if (ro >= 0.12 && ps > 0) { const den = nh * nh * (a2 - 1) + 1, D = a2 / (Math.PI * den * den), kk = ((ro + 1) ** 2) / 8, gv = 1 / (cosv * (1 - kk) + kk), gl = 1 / (cl * (1 - kk) + kk); spec = (D * gv * gl) / 4 * Math.PI; }
              const ff = (1 - vh) ** 5 * (gs > 0 || metal > 0 ? 1 - 0.7 * ro : 0), w0 = kd * (1 - th);
              dr = cl * (c[0] * w0 * (1 - Fr) + spec * (f0r + (1 - f0r) * ff)); dg = cl * (c[1] * w0 * (1 - Fg) + spec * (f0g + (1 - f0g) * ff)); db = cl * (c[2] * w0 * (1 - Fb) + spec * (f0b + (1 - f0b) * ff));
            } else if (!front && th > 0 && cl < 0 && b === 0) { sside = -1; cl = -cl; dr = cl * c[0] * th; dg = cl * c[1] * th; db = cl * c[2] * th; } else if (!front || !q.coat) continue;
            if (front && q.coat) {
              dr *= 1 - Fc; dg *= 1 - Fc; db *= 1 - Fc;
              const cx = vx * lx + vy * ly + vz * lz;
              if (cx > 0 && q.coatRough >= 0.12) {
                const hx = lx - dx, hy = ly - dy, hz = lz - dz, hl = 1 / Math.sqrt(hx * hx + hy * hy + hz * hz), nh = Math.max(0, (vx * hx + vy * hy + vz * hz) * hl), vh = Math.max(0, -(dx * hx + dy * hy + dz * hz) * hl), den = nh * nh * (ca - 1) + 1, kk = ((q.coatRough + 1) ** 2) / 8;
                const add = cx * (ca / (den * den) / ((cc * (1 - kk) + kk) * (cx * (1 - kk) + kk)) / 4) * q.coat * (0.04 + 0.96 * (1 - vh) ** 5 * (1 - 0.7 * q.coatRough));
                dr += add; dg += add; db += add;
              }
              if (!(dr + dg + db > 0)) continue;
            }
            if (!open(x + gx * e * sside, y + gy * e * sside, z + gz * e * sside, reach - e * 2, beams > 0 && b === 0 && !beyond)) continue;
            if (thin) { dr *= pr; dg *= pg; db *= pb; }
            const cap = b === 0 ? Infinity : most;
            cr0 += Math.min(cap, tr * dr * lr * boost); cg0 += Math.min(cap, tg * dg * lg * boost); cb0 += Math.min(cap, tb * db * lb * boost);
          }
          if (q.clear) {
            // Off the skin or bent through it, by the share of each (Fresnel).
            if (++beyond > 12) break;
            const n1 = out ? q.clear : 1 / q.clear, s2 = n1 * n1 * (1 - Math.min(1, cosv * cosv)), ct = Math.sqrt(Math.max(0, 1 - s2)), R1 = (n1 * cosv - ct) / (n1 * cosv + ct), R2 = (n1 * ct - cosv) / (n1 * ct + cosv), R = s2 >= 1 ? 1 : (R1 * R1 + R2 * R2) / 2;
            const back = s2 >= 1 ? 1 : Math.min(0.9, Math.max(0.1, R));
            sharp = true;
            if ((mix(pix * 11 + k * 1259 + b * 541 + beyond * 7331) >>> 8) / 16777216 < back) {
              const m = 2 * cosv, w1 = R / back; dx += nx * m; dy += ny * m; dz += nz * m; tr *= w1; tg *= w1; tb *= w1;
              if (dx * gx + dy * gy + dz * gz <= 0) break;
              ox = x + gx * e; oy = y + gy * e; oz = z + gz * e;
            } else {
              const m = n1 * cosv - ct, w1 = (1 - R) / (1 - back); dx = dx * n1 + nx * m; dy = dy * n1 + ny * m; dz = dz * n1 + nz * m;
              tr *= w1 * Math.sqrt(c[0]); tg *= w1 * Math.sqrt(c[1]); tb *= w1 * Math.sqrt(c[2]);
              if (dx * gx + dy * gy + dz * gz >= 0) break;
              ox = x - gx * e; oy = y - gy * e; oz = z - gz * e;
            }
            const l = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz); dx *= l; dy *= l; dz *= l; b--; continue;
          }
          if (b === bounces) break;
          // Where the path goes on: a shine, a pass through, or off the matte colour.
          pair(3 + b * 5);
          const pick = (mix(pix * 3 + k * 1013 + b * 977 + 5) >>> 8) / 16777216, p1 = ps > 0 ? Math.min(0.9, Math.max(0.1, ps)) : 0;
          let coated = false;
          if (q.coat) { const pc = Math.min(0.9, Math.max(0.1, Fc)); coated = (mix(pix * 13 + k * 1381 + b * 613 + 17) >>> 8) / 16777216 < pc; const w1 = coated ? Fc / pc : (1 - Fc) / (1 - pc); tr *= w1; tg *= w1; tb *= w1; }
          if (coated || pick < p1) {
            const fx = coated ? vx : nx, fy = coated ? vy : ny, fz = coated ? vz : nz, al = coated ? q.coatRough * q.coatRough : ro * ro, ct = Math.sqrt((1 - u0) / (1 + (al * al - 1) * u0)), st = Math.sqrt(Math.max(0, 1 - ct * ct)), a = u1 * 2 * Math.PI, sg0 = fz < 0 ? -1 : 1, qq = -1 / (sg0 + fz), bb = fx * fy * qq, mx = Math.cos(a) * st, my = Math.sin(a) * st;
            const hx = (1 + sg0 * fx * fx * qq) * mx + bb * my + fx * ct, hy = sg0 * bb * mx + (sg0 + fy * fy * qq) * my + fy * ct, hz = -sg0 * fx * mx - fy * my + fz * ct, m = -2 * (dx * hx + dy * hy + dz * hz);
            dx += hx * m; dy += hy * m; dz += hz * m;
            if (dx * gx + dy * gy + dz * gz <= 0) break;
            if (!coated) { tr *= Fr / p1; tg *= Fg / p1; tb *= Fb / p1; } sharp = (coated ? q.coatRough : ro) < 0.12; ox = x + gx * e; oy = y + gy * e; oz = z + gz * e;
          } else {
            const side = th > 0 && (mix(pix * 5 + k * 733 + b * 389 + 11) >>> 8) / 16777216 < th ? -1 : 1, ct = Math.sqrt(1 - u0), st = Math.sqrt(u0), a = u1 * 2 * Math.PI, mxn = nx * side, myn = ny * side, mzn = nz * side, sg0 = mzn < 0 ? -1 : 1, qq = -1 / (sg0 + mzn), bb = mxn * myn * qq, mx = Math.cos(a) * st, my = Math.sin(a) * st;
            dx = (1 + sg0 * mxn * mxn * qq) * mx + bb * my + mxn * ct; dy = sg0 * bb * mx + (sg0 + myn * myn * qq) * my + myn * ct; dz = -sg0 * mxn * mx - myn * my + mzn * ct;
            // Bounced light is soft: every other path is enough for it.
            if (b === 0 && S > 1 && (k & 1)) break;
            const w1 = (kd / (1 - p1)) * (b === 0 && S > 1 ? 2 : 1); tr *= c[0] * (1 - Fr) * w1; tg *= c[1] * (1 - Fg) * w1; tb *= c[2] * (1 - Fb) * w1; sharp = false; ox = x + gx * e * side; oy = y + gy * e * side; oz = z + gz * e * side;
          }
          const m = Math.max(tr, tg, tb);
          if (m < 0.003) break;
          if (b > 1) { const live = Math.min(0.95, m); if ((mix(pix * 7 + k * 499 + b * 211 + 3) >>> 8) / 16777216 > live) break; tr /= live; tg /= live; tb /= live; }
        }
        sr += cr0; sg += cg0; sb += cb0; const lum = 0.3 * cr0 + 0.6 * cg0 + 0.1 * cb0; s1 += lum; s2 += lum * lum;
      }
      const m = 1 / k, o3 = pix * 3; L[o3] = sr * m; L[o3 + 1] = sg * m; L[o3 + 2] = sb * m; L2[pix] = Math.max(0, s2 * m - (s1 * m) ** 2) / Math.max(1, k - 1);
      Z[pix] *= m; Cov[pix] *= m; for (let j = 0; j < 3; j++) { Em[o3 + j] *= m; Al[o3 + j] *= m; Nm[o3 + j] *= m; }
      }
      if (crew) crew.done(h);
    }
    return finished(crew ? crew.meet(h) : planes);
    // The card's light is calm already.
    function finished([light0, spread, tone, face, far, glow, cover], ids = null) {
      const out = smoothen && !ids ? calm(light0, spread, tone, face, far, w, h) : light0;
      for (let i = 0; i < out.length; i++) out[i] += glow[i];
      const more = beams ? beamed(on, { count: beams, w, h, eye, F, X, Y, half, wide, fd, aperture, seed: seed32 }) : null;
      if (more) { const [E, spread2] = more, soft = smoothen ? calm(E, spread2, new Float32Array(E.length).fill(1), face, far, w, h, false) : E; for (let i = 0; i < out.length; i++) out[i] += soft[i] * tone[i]; }
      return [out, far, face, tone, cover, ids];
    }
    }
  }

  /**
   * Light followed from the lamps through what is clear, bending at every skin,
   * to the first thing it cannot pass: it gathers in one place and leaves
   * another darker. What the eye sees of it, straight, goes to its pixel. Answers
   * with that light, before the colour of things, and how far each pixel's may be
   * off, or null where nothing clear is lit.
   */
  function beamed(on, { count, w, h, eye, F, X, Y, half, wide, fd, aperture, seed }) {
    const { nearest, hit, A, N, C, of, count: all } = gather(), E = new Float32Array(w * h * 3), S = new Float32Array(w * h), skins = [];
    for (let i = 0; i < all; i++) if (parts[of[i]].clear) skins.push(i);
    let turn = seed ^ 0x5bd1e995, lx = 0, ly = 0, lz = 0, reach = 0, gx = 0, gy = 0, gz = 0;
    const any = () => { turn = (turn + 0x6d2b79f5) | 0; let t = Math.imul(turn ^ (turn >>> 15), 1 | turn); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    // Towards a place of the light, and its strength at x, y, z.
    const towards = (l, x, y, z, u, v) => {
      let d = l.d, cos = l.cos, solid = 1, d2 = 0, ax = 0, ay = 0, az = 0;
      if (l.at) { ax = l.at[0] - x; ay = l.at[1] - y; az = l.at[2] - z; d2 = ax * ax + ay * ay + az * az; if (d2 <= l.r * l.r) return 0; const far = Math.sqrt(d2); d = [ax / far, ay / far, az / far]; cos = Math.sqrt(1 - (l.r * l.r) / d2); solid = 2 * (1 - cos); }
      const c = 1 - u * (1 - cos), r = Math.sqrt(Math.max(0, 1 - c * c)), a = v * 2 * Math.PI, s = d[2] < 0 ? -1 : 1, q = -1 / (s + d[2]), b = d[0] * d[1] * q, p = Math.cos(a) * r, o = Math.sin(a) * r;
      lx = (1 + s * d[0] * d[0] * q) * p + b * o + d[0] * c; ly = s * b * p + (s + d[1] * d[1] * q) * o + d[1] * c; lz = -s * d[0] * p - d[1] * o + d[2] * c;
      reach = 1e9;
      if (l.at) { const m = ax * lx + ay * ly + az * lz; reach = m - Math.sqrt(Math.max(0, l.r * l.r - (d2 - m * m))); }
      return solid;
    };
    // The true facing of a triangle, and its size.
    const facing = (i) => { const o = i * 9; gx = A[o + 4] * A[o + 8] - A[o + 5] * A[o + 7]; gy = A[o + 5] * A[o + 6] - A[o + 3] * A[o + 8]; gz = A[o + 3] * A[o + 7] - A[o + 4] * A[o + 6]; const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1; gx /= l; gy /= l; gz /= l; return l / 2; };
    // Rays start on the clear skins that a light meets first, by how much of it each may take.
    const lights = [...on.lamps, ...on.suns], upto = new Float64Array(lights.length * skins.length);
    let total = 0;
    lights.forEach((l, j) => {
      skins.forEach((i, m) => {
        const o = i * 9, size = facing(i), x = A[o] + (A[o + 3] + A[o + 6]) / 3, y = A[o + 1] + (A[o + 4] + A[o + 7]) / 3, z = A[o + 2] + (A[o + 5] + A[o + 8]) / 3, k = towards(l, x, y, z, 0, 0), cos = gx * lx + gy * ly + gz * lz, slack = l.at ? 0.3 : 0.05;
        if (k && cos > -slack) total += size * k * (0.3 * l.c[0] + 0.6 * l.c[1] + 0.1 * l.c[2]) * Math.max(0.05, cos) * (nearest(x + gx * 1e-4, y + gy * 1e-4, z + gz * 1e-4, lx, ly, lz, reach - 2e-4, true) ? 0.1 : 1);
        upto[j * skins.length + m] = total;
      });
    });
    if (!(total > 0)) return null;
    const spot = (2 * half / h) * (2 * wide / w);
    for (let j = 0, m = 0; j < count; j++) {
      const mark = ((j + any()) / count) * total;
      while (m < upto.length - 1 && upto[m] <= mark) m++;
      const l = lights[Math.floor(m / skins.length)], take = upto[m] - (m ? upto[m - 1] : 0);
      if (!take) continue;
      let i = skins[m % skins.length], u = Math.sqrt(any()), v = any() * u; u = 1 - u;
      const size = facing(i), o = i * 9;
      let x = A[o] + A[o + 3] * u + A[o + 6] * v, y = A[o + 1] + A[o + 4] * u + A[o + 7] * v, z = A[o + 2] + A[o + 5] * u + A[o + 8] * v;
      const k = towards(l, x, y, z, any(), any()), cos = gx * lx + gy * ly + gz * lz;
      if (!k || cos <= 0 || nearest(x + gx * 1e-4, y + gy * 1e-4, z + gz * 1e-4, lx, ly, lz, reach - 2e-4, true)) continue;
      const own = (k * cos * size * total) / (take * count);
      let r = l.c[0] * own, g = l.c[1] * own, b = l.c[2] * own, dx = -lx, dy = -ly, dz = -lz;
      for (let skin = 0; skin < 12; skin++) {
        const q = parts[of[i]], a = i * 9, t = 1 - u - v;
        let nx = N[a] * t + N[a + 3] * u + N[a + 6] * v, ny = N[a + 1] * t + N[a + 4] * u + N[a + 7] * v, nz = N[a + 2] * t + N[a + 5] * u + N[a + 8] * v;
        { const s = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); nx *= s; ny *= s; nz *= s; }
        facing(i);
        const out = gx * dx + gy * dy + gz * dz > 0;
        if (out) { gx = -gx; gy = -gy; gz = -gz; }
        if (nx * gx + ny * gy + nz * gz < 0) { nx = -nx; ny = -ny; nz = -nz; }
        let c = q.flat;
        if (q.colour || q.bump || q.varies || !c) { c = read(q, x, y, z, nx, ny, nz, q.shape.c ? [C[a] * t + C[a + 3] * u + C[a + 6] * v, C[a + 1] * t + C[a + 4] * u + C[a + 7] * v, C[a + 2] * t + C[a + 5] * u + C[a + 8] * v] : null, true); [nx, ny, nz] = relief; }
        const ro = q.varies ? shine[0] : q.rough, gs = q.varies ? shine[1] : q.gloss;
        const cosv = Math.max(1e-4, -(dx * nx + dy * ny + dz * nz));
        if (!q.clear) {
          // At rest: seen from the eye, or lost.
          let ex = eye[0], ey = eye[1], ez = eye[2];
          if (aperture > 0) { const s = aperture * Math.sqrt(any()), f = any() * 2 * Math.PI, p1 = s * Math.cos(f), p2 = s * Math.sin(f); ex += X[0] * p1 + Y[0] * p2; ey += X[1] * p1 + Y[1] * p2; ez += X[2] * p1 + Y[2] * p2; }
          const wx = x - ex, wy = y - ey, wz = z - ez, deep = wx * F[0] + wy * F[1] + wz * F[2], far = Math.sqrt(wx * wx + wy * wy + wz * wz), seen = -(wx * gx + wy * gy + wz * gz) / far;
          if (deep <= 1e-6 || seen <= 0) break;
          // Where the line from the lens to here crosses the plane in focus says the pixel.
          const s = fd / deep, fx = ex + wx * s - eye[0], fy = ey + wy * s - eye[1], fz = ez + wz * s - eye[2], px = Math.floor(((fx * X[0] + fy * X[1] + fz * X[2]) / fd / wide + 1) / 2 * w), py = Math.floor((1 - (fx * Y[0] + fy * Y[1] + fz * Y[2]) / fd / half) / 2 * h);
          if (px < 0 || py < 0 || px >= w || py >= h || nearest(ex, ey, ez, wx / far, wy / far, wz / far, far * (1 - 1e-4), true)) break;
          const ce = Math.max(1e-4, seen), up = (1 - Math.min(1, ce)) ** 5, bare = (1 - q.metal) * (1 - q.through) * (1 - gs - (1 - gs) * up * (1 - 0.7 * ro) * (gs > 0 ? 1 : 0)) * (1 - q.coat * (0.04 + 0.96 * up * (1 - 0.7 * q.coatRough)));
          // Relief turns a place towards the light or away from it, as under a lamp.
          const lean = q.bump ? Math.min(3, cosv / Math.max(0.05, -(dx * gx + dy * gy + dz * gz))) : 1, give = (bare * lean * seen) / (far * far * spot * (deep / far) ** 3), at = py * w + px;
          // A thing whose shine hides its colour is kept as white by the picture's planes.
          const own = q.metal > 0.5 || (ro < 0.2 && gs > 0.3) ? c : null;
          r *= give * (own ? own[0] : 1); g *= give * (own ? own[1] : 1); b *= give * (own ? own[2] : 1);
          E[at * 3] += r; E[at * 3 + 1] += g; E[at * 3 + 2] += b; S[at] += (0.3 * r + 0.6 * g + 0.1 * b) ** 2;
          break;
        }
        const n1 = out ? q.clear : 1 / q.clear, s2 = n1 * n1 * (1 - Math.min(1, cosv * cosv)), ct = Math.sqrt(Math.max(0, 1 - s2)), R1 = (n1 * cosv - ct) / (n1 * cosv + ct), R2 = (n1 * ct - cosv) / (n1 * ct + cosv), back = s2 >= 1 ? 1 : (R1 * R1 + R2 * R2) / 2, e = any() < back ? 1e-4 : -1e-4;
        if (e > 0) { const f = 2 * cosv; dx += nx * f; dy += ny * f; dz += nz * f; } else { const f = n1 * cosv - ct; dx = dx * n1 + nx * f; dy = dy * n1 + ny * f; dz = dz * n1 + nz * f; r *= Math.sqrt(c[0]); g *= Math.sqrt(c[1]); b *= Math.sqrt(c[2]); }
        if ((dx * gx + dy * gy + dz * gz) * e <= 0) break;
        { const s = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz); dx *= s; dy *= s; dz *= s; }
        x += gx * e; y += gy * e; z += gz * e;
        if (!nearest(x, y, z, dx, dy, dz, 1e9, false)) break;
        i = hit.i; u = hit.u; v = hit.v; x += dx * hit.t; y += dy * hit.t; z += dz * hit.t;
      }
    }
    return [E, S];
  }

  // What a shot answers with, once its light is known.
  function finish(w, h, [out, Z, Nm, Al, Cov], { eye, F, X, Y, wide, half, nearest, hit, of, count, ids }, layers) {
    const n = w * h, P = parts;
    // The part in each quarter of every pixel, found once.
    let quarters = ids;
    const inQuarters = () => {
      if (quarters) return quarters;
      quarters = new Int32Array(n * 4).fill(-1);
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++) for (const [a, b] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) { const sx = ((x + a) / w * 2 - 1) * wide, sy = (1 - ((y + b) / h) * 2) * half; if (nearest(eye[0], eye[1], eye[2], F[0] + X[0] * sx + Y[0] * sy, F[1] + X[1] * sx + Y[1] * sy, F[2] + X[2] * sx + Y[2] * sy, 1e9, false)) quarters[i] = of[hit.i]; i++; }
      return quarters;
    };

    /** Where a place of the scene falls in the picture, [x, y, distance], or null behind the eye. */
    const project = (p) => { const d = p.map((v, i) => v - eye[i]), z = d[0] * F[0] + d[1] * F[1] + d[2] * F[2]; if (z <= 1e-6) return null; const x = d[0] * X[0] + d[1] * X[1] + d[2] * X[2], y = d[0] * Y[0] + d[1] * Y[1] + d[2] * Y[2]; return [((x / z / wide + 1) / 2) * w, ((1 - y / z / half) / 2) * h, Math.hypot(...d)]; };
    /** The share of each pixel that the named parts show in, as (x, y) => 0..1 for a sheet; without a name, everything that is not sky. */
    const mask = (name) => {
      if (name === undefined) return (x, y) => clamp01(Cov[Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))]);
      const names = (q) => (Array.isArray(name) ? name.includes(q.name) : q.name === name);
      if (!P.some(names)) throw bad('mask', `no part is named ${JSON.stringify(name)}`);
      const M = new Float32Array(n);
      const mine = P.map((q) => names(q) ? 0.25 : 0), who = inQuarters();
      for (let i = 0; i < n * 4; i++) if (who[i] >= 0) M[i >> 2] += mine[who[i]];
      return (x, y) => M[Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))];
    };
    /**
     * Lines where a drawing of the scene would have them, as (x, y) => 0..1 for
     * `cover`: where one thing stands before another and where a surface folds.
     * `width` pixels, `gap` the least step in distance (a share of it) and `fold`
     * the least turn of the surface, 0 to 1, that count.
     */
    const contour = (opt = {}) => {
      only('contour', opt, ['width', 'gap', 'fold']);
      const { width = 2, gap = 0.03, fold = 0.35 } = opt;
      const M = new Float32Array(n), r = Math.max(1, Math.round(width / 2));
      for (let y = r; y < h - r; y++) for (let x = r; x < w - r; x++) {
        const i = y * w + x, z0 = Math.min(Z[i], 1e5);
        let e = 0;
        for (const [a, b] of [[r, 0], [0, r], [r, r], [r, -r]]) {
          const p = i + b * w + a, q = i - b * w - a, zp = Math.min(Z[p], 1e5), zq = Math.min(Z[q], 1e5);
          // A slope is no step: both sides are held against the line between them.
          e = Math.max(e, clamp01((Math.abs(zp + zq - 2 * z0) / z0 - gap) / gap));
          if (fold < 1 && Cov[p] > 0.5 && Cov[q] > 0.5) { const d = 1 - (Nm[p * 3] * Nm[q * 3] + Nm[p * 3 + 1] * Nm[q * 3 + 1] + Nm[p * 3 + 2] * Nm[q * 3 + 2]); e = Math.max(e, clamp01((d - fold) / fold)); }
        }
        M[i] = e;
      }
      return (x, y) => M[Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))];
    };
    /**
     * The picture as a function (x, y) => [r, g, b] display values, for the
     * `ground` of a sheet. `exposure` scales the light; `shoulder` 0 to 1 is how
     * much of the top of the range bends instead of clipping; `bloom` { over,
     * radius, power } spreads what is brighter than white; `haze` { colour, from,
     * to, amount } fades with distance; `back`, a colour,
     * a function (x, y) => [r, g, b] or a painted sheet, shows where nothing stands.
     * `mix` { name: weight } weighs lights that were shot `apart`, each by a
     * number or [r, g, b]; one it leaves out counts as it was set. `film` 0 to 1
     * answers to light as film does, in place of the shoulder: darks go deeper
     * and strong light pales to white through every colour.
     */
    const develop = (opt = {}) => {
      only('develop', opt, ['exposure', 'shoulder', 'bloom', 'haze', 'back', 'mix', 'film']);
      const { exposure = 1, shoulder = 0.4, bloom, haze, back, mix, film = 0 } = opt;
      if (!(film >= 0 && film <= 1)) throw bad('develop', `film takes 0 to 1, got ${film}`);
      let lit = out;
      if (mix) {
        if (!layers) throw bad('develop', 'mix weighs lights shot apart; shoot with apart: true');
        for (const k of Object.keys(mix)) if (!layers.some((l) => l.name === k)) throw bad('develop', `no light is named ${JSON.stringify(k)}; this shot has ${layers.map((l) => l.name).join(', ')}`);
        lit = new Float32Array(n * 3);
        for (const { name, light: own } of layers) { const m = mix[name] ?? 1, k = Array.isArray(m) ? m : [m, m, m]; if (!k.every((v) => v >= 0) || k.length !== 3) throw bad('develop', `mix takes a number or [r, g, b] from 0 for ${name}, got ${JSON.stringify(m)}`); for (let i = 0; i < n * 3; i++) lit[i] += own[i] * k[i % 3]; }
      }
      const D = Float32Array.from(lit, (v) => v * exposure), hz = haze ? light('develop haze', haze.colour) : null, paint = back == null ? null : typeof back === 'function' ? back : back.px ? (() => { if (back.w !== w || back.h !== h) throw bad('develop', `back is a sheet of ${back.w} x ${back.h} and the shot ${w} x ${h}`); return (x, y) => { const o = (Math.floor(y) * w + Math.floor(x)) * 3; return [back.px[o], back.px[o + 1], back.px[o + 2]]; }; })() : (() => { const c = rgb(back).slice(0, 3); return () => c; })();
      if (hz) for (let i = 0; i < n; i++) { const k0 = clamp01((Z[i] - haze.from) / (haze.to - haze.from)) * (haze.amount ?? 1) * clamp01(Cov[i]); for (let j = 0; j < 3; j++) D[i * 3 + j] += (hz[j] - D[i * 3 + j]) * k0; }
      let glare = null;
      if (bloom) { const { over = 1, radius = 40, power = 0.6 } = bloom; glare = [0, 1, 2].map((j) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) { const top = Math.max(D[i * 3], D[i * 3 + 1], D[i * 3 + 2]); a[i] = top > over ? (D[i * 3 + j] * Math.min(12, top - over)) / top : 0; } const b1 = blurPlane(a, w, h, radius / 4), b2 = blurPlane(a, w, h, radius); return a.map((_, i) => power * (0.5 * b1[i] + 0.5 * b2[i])); }); }
      const k0 = 1 - shoulder, bend = (v) => (v <= k0 ? v : k0 + shoulder * (1 - Math.exp(-(v - k0) / shoulder)));
      const px = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const cov = clamp01(Cov[i]), bg = paint && cov < 1 ? paint((i % w) + 0.5, ((i / w) | 0) + 0.5) : null;
        const shot = film ? filmed(D[i * 3], D[i * 3 + 1], D[i * 3 + 2]) : null;
        for (let j = 0; j < 3; j++) { let v = D[i * 3 + j]; if (shoulder > 0) v = bend(v); if (film) v += (shot[j] - v) * film; if (bg) v += toLinear(clamp01(bg[j])) * (1 - cov); if (glare) v = v + glare[j][i] * (1 - 0.5 * clamp01(v)); px[i * 3 + j] = toSRGB(clamp01(v)); }
      }
      return (x, y) => { const o = (Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))) * 3; return [px[o], px[o + 1], px[o + 2]]; };
    };
    /**
     * How brightly each surface is lit, whatever its colour, as (x, y) => 0..1:
     * for tones of your own, `s.lay(shot.mask('coat'), (x, y) => ramp(lit(x, y)))`
     * gives a material the colour it has at every light. 0.5 is a middle grey.
     */
    const lit = (opt = {}) => {
      only('lit', opt, ['exposure', 'shoulder']);
      const { exposure = 1, shoulder = 0.4 } = opt, k0 = 1 - shoulder, M = new Float32Array(n), sum = (a, i) => 0.3 * a[i * 3] + 0.6 * a[i * 3 + 1] + 0.1 * a[i * 3 + 2];
      for (let i = 0; i < n; i++) { const v = (exposure * sum(out, i)) / Math.max(0.03, sum(Al, i)); M[i] = toSRGB(clamp01(v <= k0 || !shoulder ? v : k0 + shoulder * (1 - Math.exp(-(v - k0) / shoulder)))); }
      return (x, y) => M[Math.min(h - 1, Math.max(0, y | 0)) * w + Math.min(w - 1, Math.max(0, x | 0))];
    };
    /**
     * The dark that gathers where things meet, as (x, y) => k for `shade`: 1 in
     * the open, down to 1 - `power` in a joint, from what stands over a place
     * within `reach`. True light darkens joints too; this is for more of it.
     */
    const joints = (opt = {}) => {
      only('joints', opt, ['reach', 'power']);
      const { reach = 0.05, power = 0.8 } = opt;
      if (!(reach > 0) || !(power >= 0 && power <= 1)) throw bad('joints', `takes { reach above 0, power 0 to 1 }, got ${JSON.stringify({ reach, power })}`);
      const u = Math.ceil(w / 2), v = Math.ceil(h / 2), at = new Float32Array(u * v * 3), pixels = h / (2 * half), LOOKS = 40, open = new Float32Array(u * v).fill(1);
      const from = (x, y) => (Math.min(h - 1, y * 2) * w + Math.min(w - 1, x * 2));
      for (let y = 0, i = 0; y < v; y++) for (let x = 0; x < u; x++, i++) { const sx = ((x * 2 + 0.5) / w * 2 - 1) * wide, sy = (1 - ((y * 2 + 0.5) / h) * 2) * half, d = [0, 1, 2].map((q) => F[q] + X[q] * sx + Y[q] * sy), l = Z[from(x, y)] / Math.hypot(...d); for (let q = 0; q < 3; q++) at[i * 3 + q] = d[q] * l; }
      for (let y = 0, i = 0; y < v; y++) for (let x = 0; x < u; x++, i++) {
        const o = from(x, y), z = Z[o];
        if (Cov[o] < 0.5 || z > 1e5) continue;
        const r = Math.min(u / 4, Math.max(1.5, (reach / z) * pixels / 2)), turn = R('joints', 'turn', i) * 2 * Math.PI;
        let sum = 0;
        for (let j = 0; j < LOOKS; j++) {
          const t = (j + 0.5) / LOOKS, a = turn + t * 14 * Math.PI, p = Math.round(x + Math.cos(a) * r * t), q = Math.round(y + Math.sin(a) * r * t);
          if (p < 0 || q < 0 || p >= u || q >= v) continue;
          const m = (q * u + p) * 3, dx = at[m] - at[i * 3], dy = at[m + 1] - at[i * 3 + 1], dz = at[m + 2] - at[i * 3 + 2], l = dx * dx + dy * dy + dz * dz;
          if (l > 0 && l < reach * reach) sum += Math.max(0, (dx * Nm[o * 3] + dy * Nm[o * 3 + 1] + dz * Nm[o * 3 + 2]) / Math.sqrt(l) - 0.08) * (1 - Math.sqrt(l) / reach);
        }
        open[i] = sum;
      }
      // Few looks scatter: each place takes the middle of its neighbours that lie as deep.
      const calmed = new Float32Array(u * v), near = [];
      for (let y = 0, i = 0; y < v; y++) for (let x = 0; x < u; x++, i++) {
        const z = Z[from(x, y)]; near.length = 0;
        if (Cov[from(x, y)] < 0.5 || z > 1e5) { calmed[i] = 1; continue; }
        const e = ((reach / z) * pixels) / 2 < 12 ? 1 : 2;
        for (let q = Math.max(0, y - e); q <= Math.min(v - 1, y + e); q++) for (let p = Math.max(0, x - e); p <= Math.min(u - 1, x + e); p++) if (Math.abs(Z[from(p, q)] - z) < 0.04 * z) near.push(open[q * u + p]);
        near.sort((a, b) => a - b); const mid = near.slice(near.length >> 2, near.length - (near.length >> 2));
        calmed[i] = 1 - power * clamp01((mid.reduce((a, b) => a + b, 0) / mid.length / LOOKS) * 14);
      }
      return (x, y) => { const a = Math.min(u - 1, Math.max(0, x / 2 - 0.25)), b = Math.min(v - 1, Math.max(0, y / 2 - 0.25)), i = Math.min(u - 2, a | 0), j = Math.min(v - 2, b | 0), s = a - i, t = b - j, o = j * u + i; return (calmed[o] * (1 - s) + calmed[o + 1] * s) * (1 - t) + (calmed[o + u] * (1 - s) + calmed[o + u + 1] * s) * t; };
    };
    return { w, h, light: out, depth: Z, facing: Nm, colour: Al, cover: Cov, develop, mask, contour, lit, joints, project, triangles: count, card: !!ids, lights: layers ? layers.map((l) => l.name) : null };
  }
  return { add, group, lamp, sun, shoot, R };
}

// Linear light as film answers to it, by one curve that keeps middle grey.
// Dull light keeps its hue; in strong light each colour takes a little of the
// others before it bends, and gives it back after, so the whole runs to white.
function filmed(r, g, b) {
  const c = 0.18 ** 1.35 * (1 / 0.18 - 1), bend = (v) => { const p = Math.max(0, v) ** 1.35; return p / (p + c); };
  const k = 0.1, a = 1 - 3 * k, s = k * (r + g + b), x = bend(a * r + s), y = bend(a * g + s), z = bend(a * b + s), t = k * (x + y + z);
  const Y = 0.3 * r + 0.6 * g + 0.1 * b, f = bend(Y), m = Y > 1e-9 ? ((1 - f) * f) / Y : 0;
  return [r * m + (f * (x - t)) / a, g * m + (f * (y - t)) / a, b * m + (f * (z - t)) / a];
}

// A plane of `k` numbers a pixel, w x h, drawn out to W x H.
function larger(a, w, h, W, H) {
  const k = a.length / (w * h), out = new Float32Array(W * H * k);
  for (let y = 0, o = 0; y < H; y++) {
    const v = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5)), j = Math.min(h - 2, v | 0), b = v - j;
    for (let x = 0; x < W; x++) { const u = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5)), i = Math.min(w - 2, u | 0), c = u - i, p = (j * w + i) * k, q = p + w * k; for (let m = 0; m < k; m++) out[o++] = (a[p + m] * (1 - c) + a[p + k + m] * c) * (1 - b) + (a[q + m] * (1 - c) + a[q + k + m] * c) * b; }
  }
  return out;
}

// ---- calm -------------------------------------------------------------------

// The noise of few paths taken out: the light, parted from the colour of
// things, is averaged with ever wider neighbours that face the same way, lie
// as deep and differ by no more than the noise itself does.
function calm(L, L2, Al, Nm, Z, w, h, stray = true) {
  const n = w * h;
  let I = new Float32Array(n * 3), V = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const al = 0.3 * Al[i * 3] + 0.6 * Al[i * 3 + 1] + 0.1 * Al[i * 3 + 2] || 1;
    for (let j = 0; j < 3; j++) I[i * 3 + j] = L[i * 3 + j] / Math.max(0.03, Al[i * 3 + j]);
    V[i] = L2[i] / (al * al);
  }
  // A pixel far above all its neighbours is a stray path: it takes the level
  // of the second brightest round it.
  const tone = new Float32Array(n);
  for (let i = 0; i < n; i++) tone[i] = 0.3 * I[i * 3] + 0.6 * I[i * 3 + 1] + 0.1 * I[i * 3 + 2];
  if (stray) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    let a = 0, b = 0;
    for (const j of [i - w - 1, i - w, i - w + 1, i - 1, i + 1, i + w - 1, i + w, i + w + 1]) { const v = tone[j]; if (v > a) { b = a; a = v; } else if (v > b) b = v; }
    if (tone[i] > b * 1.25 + 0.02) { const k = (b * 1.1 + 0.01) / tone[i]; for (let j = 0; j < 3; j++) I[i * 3 + j] *= k; V[i] *= k * k; }
  }
  const K = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16];
  V = blurPlane(V, w, h, 1.6);
  for (let pass = 0; pass < 5; pass++) {
    const step = 1 << pass, J = new Float32Array(n * 3), U = new Float32Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 3, l0 = 0.3 * I[o] + 0.6 * I[o + 1] + 0.1 * I[o + 2], z0 = Z[i], nx = Nm[o], ny = Nm[o + 1], nz = Nm[o + 2], tol = 1 / (3.2 * Math.sqrt(V[i]) + 0.004 + 0.012 * l0), xr = x < w - 1 ? i + 1 : i - 1, yd = y < h - 1 ? i + w : i - w, gz = Math.max(Math.min(Math.abs(Z[xr] - z0), Math.abs(Z[yd] - z0)), z0 * 0.002) + 1e-6;
      let r = 0, g = 0, b = 0, sw = 0, sv = 0;
      for (let v = -2; v <= 2; v++) {
        const yy = y + v * step;
        if (yy < 0 || yy >= h) continue;
        for (let u = -2; u <= 2; u++) {
          const xx = x + u * step;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx, q = j * 3;
          const dz = Math.abs(Z[j] - z0) / (gz * (Math.abs(u) + Math.abs(v)) * step * 2 + 1e-6);
          if (dz > 5) continue;
          const d = nx * Nm[q] + ny * Nm[q + 1] + nz * Nm[q + 2], m = Math.max(0, d + 1 - Math.max(nx * nx + ny * ny + nz * nz, Nm[q] ** 2 + Nm[q + 1] ** 2 + Nm[q + 2] ** 2)), m4 = m * m * m * m, m16 = m4 * m4 * m4 * m4;
          const l1 = 0.3 * I[q] + 0.6 * I[q + 1] + 0.1 * I[q + 2], e = Math.abs(l1 - l0) * tol + dz;
          const k = K[u + 2] * K[v + 2] * m16 * m16 * Math.exp(-e);
          r += I[q] * k; g += I[q + 1] * k; b += I[q + 2] * k; sw += k; sv += V[j] * k * k;
        }
      }
      if (sw > 1e-9) { J[o] = r / sw; J[o + 1] = g / sw; J[o + 2] = b / sw; U[i] = sv / (sw * sw); } else { J[o] = I[o]; J[o + 1] = I[o + 1]; J[o + 2] = I[o + 2]; U[i] = V[i]; }
    }
    I = J; V = U;
  }
  for (let i = 0; i < n * 3; i++) I[i] *= Math.max(0.03, Al[i]);
  return I;
}

module.exports = { box, hewn, ball, lathe, slab, tube, terrain, cushion, blob, clay, join, scatter, stage, noiseAt };
