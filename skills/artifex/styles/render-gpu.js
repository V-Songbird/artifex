// Paths traced on the graphics card, for `shoot` of render.js in a page that has
// WebGL2: the light of its own loop with many times the paths, in seconds.
// Colours and relief written as functions are read first, on a grid laid over
// each triangle as fine as the picture sees it, so the card runs no JavaScript.
//
// The sums of one pixel are always made in the same order, so one card gives one
// picture; another kind of card may round the last digit another way.
/*@LAYOUT_INDEX
 * grids     finer, grids: large triangles cut, functions read on them
 * tables    table: numbers as a texture the card can read
 * SHADER    the path tracer: boxes, triangles, lamps, gloss, thin things
 * CALM      the noise filter
 * trace     draws tile after tile and returns the planes `shoot` works with
 */
'use strict';

const WIDE = 4096, TILE = 256, PATHS = 4, TEXELS = 9e6, FEW = 3, ROUND = [[-0.375, -0.125], [0.125, -0.375], [0.375, 0.125], [-0.125, 0.375]], INSIDE = [[1 / 3, 1 / 3], [0.1, 0.1], [0.8, 0.1], [0.1, 0.8]];

// ---- grids ------------------------------------------------------------------

/** The sides of a triangle in pixels as the eye sees them: from its first corner to the second, to the third, and the one between those two. */
function sidesOf({ eye, half, h }, A, o) {
  const ax = A[o] - eye[0], ay = A[o + 1] - eye[1], az = A[o + 2] - eye[2], e = A[o + 3], f = A[o + 4], g = A[o + 5], p = A[o + 6], q = A[o + 7], r = A[o + 8];
  const mx = ax + (e + p) / 3, my = ay + (f + q) / 3, mz = az + (g + r) / 3, far = Math.hypot(mx, my, mz) || 1, vx = mx / far, vy = my / far, vz = mz / far;
  const k = h / (2 * half * Math.max(1e-3, Math.min(far, Math.hypot(ax, ay, az), Math.hypot(ax + e, ay + f, az + g), Math.hypot(ax + p, ay + q, az + r))));
  const long = (x, y, z) => { const along = x * vx + y * vy + z * vz; return Math.sqrt(Math.max(0, x * x + y * y + z * z - along * along)) * k; };
  return [long(e, f, g), long(p, q, r), long(p - e, q - f, r - g)];
}

/** Whether a triangle may show in the frame: its corners do not all lie past one side of it. */
function framed({ eye, F, X, Y, wide, half }, A, o) {
  let back = 0, left = 0, right = 0, above = 0, below = 0;
  for (let m = 0; m < 3; m++) {
    const x = A[o] - eye[0] + (m ? A[o + m * 3] : 0), y = A[o + 1] - eye[1] + (m ? A[o + m * 3 + 1] : 0), z = A[o + 2] - eye[2] + (m ? A[o + m * 3 + 2] : 0);
    const f = x * F[0] + y * F[1] + z * F[2], a = x * X[0] + y * X[1] + z * X[2], b = x * Y[0] + y * Y[1] + z * Y[2];
    if (f <= 0) back++; if (a < -wide * f * 1.05) left++; if (a > wide * f * 1.05) right++; if (b > half * f * 1.05) above++; if (b < -half * f * 1.05) below++;
  }
  return back < 3 && left < 3 && right < 3 && above < 3 && below < 3;
}

/**
 * Triangles whose colour or relief is a function, turned so their longest side
 * lies across from the first corner and cut in four until none is wider than
 * `most` pixels: a grid along the other two sides then fits near the eye and far
 * away. Takes and returns { A, N, C, of, V, count } as `gather` of render.js
 * holds them; V, the number of each corner, is -1 in what was cut.
 */
function finer(view, world, varied, most = 160) {
  const { A, N, C, of, V, count } = world, work = [], cut = { A: [], N: [], C: [], of: [] }, gone = new Uint8Array(count);
  const turn = (a, n, c, v, o, k, s) => {
    const from = s[2] >= s[0] && s[2] >= s[1] ? 0 : s[0] >= s[1] ? 2 : 1;
    for (let r = 0; r < from; r++) {
      const x = a[o], y = a[o + 1], z = a[o + 2], e = a[o + 3], f = a[o + 4], g = a[o + 5], p = a[o + 6], q = a[o + 7], u = a[o + 8];
      a[o] = x + e; a[o + 1] = y + f; a[o + 2] = z + g; a[o + 3] = p - e; a[o + 4] = q - f; a[o + 5] = u - g; a[o + 6] = -e; a[o + 7] = -f; a[o + 8] = -g;
      for (const b of [n, c]) for (let j = 0; j < 3; j++) { const t = b[o + j]; b[o + j] = b[o + 3 + j]; b[o + 3 + j] = b[o + 6 + j]; b[o + 6 + j] = t; }
      if (v) { const t = v[k]; v[k] = v[k + 1]; v[k + 1] = v[k + 2]; v[k + 2] = t; }
    }
  };
  for (let i = 0; i < count; i++) {
    if (!varied[of[i]]) continue;
    const o = i * 9, s = sidesOf(view, A, o);
    if (Math.max(s[0], s[1], s[2]) > most && framed(view, A, o)) { gone[i] = 1; work.push([[...A.subarray(o, o + 9)], [...N.subarray(o, o + 9)], [...C.subarray(o, o + 9)], of[i], 0]); } else turn(A, N, C, V, o, i * 3, s);
  }
  if (!work.length) return world;
  const mid = (b, u, v) => [0, 1, 2].map((j) => b[j] * (1 - u - v) + b[3 + j] * u + b[6 + j] * v);
  while (work.length) {
    const [a, n, c, part, deep] = work.pop(), s = sidesOf(view, a, 0);
    turn(a, n, c, null, 0, 0, s);
    if (deep > 6 || cut.of.length > 6e5 || Math.max(s[0], s[1], s[2]) <= most || !framed(view, a, 0)) { cut.A.push(...a); cut.N.push(...n); cut.C.push(...c); cut.of.push(part); continue; }
    for (const corners of [[[0, 0], [0.5, 0], [0, 0.5]], [[0.5, 0], [1, 0], [0.5, 0.5]], [[0, 0.5], [0.5, 0.5], [0, 1]], [[0.5, 0.5], [0, 0.5], [0.5, 0]]]) {
      const [p, q, r] = corners.map(([u, v]) => [0, 1, 2].map((j) => a[j] + a[3 + j] * u + a[6 + j] * v));
      work.push([[...p, ...q.map((v, j) => v - p[j]), ...r.map((v, j) => v - p[j])], corners.flatMap(([u, v]) => mid(n, u, v)), corners.flatMap(([u, v]) => mid(c, u, v)), part, deep + 1]);
    }
  }
  let kept = 0;
  for (let i = 0; i < count; i++) if (!gone[i]) kept++;
  const total = kept + cut.of.length, next = { ...world, of: new Uint32Array(total), V: new Int32Array(total * 3).fill(-1), count: total };
  for (const [name, b, k] of [['A', A, 9], ['N', N, 9], ['C', C, 9], ['V', V, 3], ['of', of, 1]]) {
    const to = name in cut || name === 'V' ? (next[name] = name === 'V' ? next.V : name === 'of' ? next.of : new Float32Array(total * 9)) : next[name];
    for (let i = 0, at = 0; i < count; i++) if (!gone[i]) { for (let j = 0; j < k; j++) to[at * k + j] = b[i * k + j]; at++; }
    if (cut[name]) to.set(cut[name], kept * k);
  }
  return next;
}

/**
 * For each triangle its grid: `from`, its first texel, and `size`, the steps
 * along its first side and along its second (times 1024); and at every texel the
 * linear colour and the facing of the surface there. A triangle the eye meets
 * gets a texel a pixel, the others a few, and one of `FEW` pixels or less only
 * its corners, each read once for all the triangles that share it. Beside them
 * stand how rough it is there and its gloss, which `read` leaves in `shine`.
 * `varied` is 2 for a part whose colour, relief or shine is a function, 1 for one tinted at its
 * corners, 0 for one colour.
 */
function grids(view, world, parts, read, varied, shine = [0, 0]) {
  const { A, N, C, of, V, count, nearest, hit, corners } = world, seen = new Uint8Array(count), size = new Int32Array(count), from = new Int32Array(count);
  const { eye, F, X, Y, wide, half, w, h } = view;
  const glass = parts.some((q) => q.clear);
  // Whether a line of sight gets as far as asked, through what is clear; what stops it is seen.
  const sight = (dx, dy, dz, far) => {
    for (let at = 0, k = 0; k < 12; k++) {
      if (!nearest(eye[0] + dx * at, eye[1] + dy * at, eye[2] + dz * at, dx, dy, dz, far - at, false)) return true;
      const clear = parts[of[hit.i]].clear;
      if (!k || !clear) seen[hit.i] = 1;
      if (!clear) return false;
      at += hit.t + 1e-5;
    }
    return false;
  };
  if (varied.includes(2)) {
    for (let y = 0; y < h; y += 2) for (let x = (y >> 1) & 1; x < w; x += 2) {
      const sx = ((x + 0.5) / w * 2 - 1) * wide, sy = (1 - ((y + 0.5) / h) * 2) * half;
      sight(F[0] + X[0] * sx + Y[0] * sy, F[1] + X[1] * sx + Y[1] * sy, F[2] + X[2] * sx + Y[2] * sy, 1e9);
    }
    // A triangle as thin as a needle falls between those rays, so the rest are asked one by one.
    for (let i = 0; i < count; i++) {
      if (seen[i] || varied[of[i]] !== 2) continue;
      const o = i * 9, s = sidesOf(view, A, o);
      if (Math.max(s[0], s[1], s[2]) <= FEW || !framed(view, A, o)) continue;
      for (const [u, v] of INSIDE) {
        const dx = A[o] + A[o + 3] * u + A[o + 6] * v - eye[0], dy = A[o + 1] + A[o + 4] * u + A[o + 7] * v - eye[1], dz = A[o + 2] + A[o + 5] * u + A[o + 8] * v - eye[2];
        if (glass && !parts[of[i]].clear ? sight(dx, dy, dz, 0.9999) : !nearest(eye[0], eye[1], eye[2], dx, dy, dz, 0.9999, true)) { seen[i] = 1; break; }
      }
    }
  }
  const lay = (dense) => {
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const v = varied[of[i]];
      if (!v) continue;
      let a = 1, b = 1;
      if (v === 2) { const s = sidesOf(view, A, i * 9), k = dense * (seen[i] ? 1 : 0.1), top = seen[i] ? 1000 : 12; if (s[2] * k > FEW) { a = Math.max(1, Math.min(top, Math.ceil(s[0] * k))); b = Math.max(1, Math.min(top, Math.ceil(s[1] * k))); } }
      size[i] = a + b * 1024; from[i] = sum; sum += (a + 1) * (b + 1);
    }
    return sum;
  };
  let texels = lay(1);
  // Four texels are the least a triangle takes, however coarse its grid.
  let least = 0;
  if (texels > TEXELS) for (let i = 0; i < count; i++) if (varied[of[i]]) least += 4;
  if (least > TEXELS) throw new Error(`render shoot: the graphics card takes ${TEXELS / 4} triangles whose colour or relief varies, got ${least / 4}; make shapes coarser, or leave \`gpu\` out to trace on the processor`);
  for (let k = Math.sqrt(TEXELS / Math.max(1, texels)); texels > TEXELS; k *= 0.92) texels = lay(Math.min(1, k));
  const rows = Math.max(1, Math.ceil(texels / WIDE)), tone = new Float32Array(WIDE * rows * 4), face = new Float32Array(WIDE * rows * 4);
  let high = new Float64Array(1024);
  const jumps = [];
  // Colour and facing at a corner of a small triangle, its relief as far apart as the triangle is wide.
  // A corner is kept twice, for the triangles met from the front and from behind.
  const once = new Float32Array(corners * 16), had = new Uint8Array(corners * 2), got = new Float32Array(8);
  const corner = (i, m, side, q, M) => {
    const id = V[i * 3 + m] < 0 ? -1 : V[i * 3 + m] * 2 + (side < 0 ? 1 : 0);
    if (id >= 0 && had[id]) { for (let j = 0; j < 8; j++) got[j] = once[id * 8 + j]; return; }
    const o = i * 9, p = [0, 1, 2].map((j) => A[o + j] + (m ? A[o + m * 3 + j] : 0)), l = side / (Math.hypot(N[o + m * 3], N[o + m * 3 + 1], N[o + m * 3 + 2]) || 1);
    let nx = N[o + m * 3] * l, ny = N[o + m * 3 + 1] * l, nz = N[o + m * 3 + 2] * l;
    const c = read(q, p, [nx, ny, nz], q.shape.c ? [C[o + m * 3], C[o + m * 3 + 1], C[o + m * 3 + 2]] : null);
    if (q.bump) {
      const x = p[0] - M.at[0], y = p[1] - M.at[1], z = p[2] - M.at[2], r = M.r, a = (r[0] * x + r[3] * y + r[6] * z) / M.s[0], b = (r[1] * x + r[4] * y + r[7] * z) / M.s[1], d = (r[2] * x + r[5] * y + r[8] * z) / M.s[2];
      const e = Math.max(2e-3, 0.5 * Math.hypot(A[o + 3], A[o + 4], A[o + 5])) / Math.max(Math.abs(M.s[0]), 1e-6), h0 = q.bump(a, b, d), bx = (q.bump(a + e, b, d) - h0) / e, by = (q.bump(a, b + e, d) - h0) / e, bz = (q.bump(a, b, d + e) - h0) / e;
      const wx = r[0] * bx + r[1] * by + r[2] * bz, wy = r[3] * bx + r[4] * by + r[5] * bz, wz = r[6] * bx + r[7] * by + r[8] * bz, on = wx * nx + wy * ny + wz * nz;
      nx -= wx - on * nx; ny -= wy - on * ny; nz -= wz - on * nz; const k = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= k; ny *= k; nz *= k;
    }
    got[0] = c[0]; got[1] = c[1]; got[2] = c[2]; got[3] = nx; got[4] = ny; got[5] = nz; got[6] = shine[0]; got[7] = shine[1];
    if (id >= 0) { had[id] = 1; for (let j = 0; j < 8; j++) once[id * 8 + j] = got[j]; }
  };
  for (let i = 0; i < count; i++) {
    if (!varied[of[i]]) continue;
    const q = parts[of[i]], M = q.place, o = i * 9, a = size[i] % 1024, b = (size[i] - a) / 1024, row = a + 1;
    // As the eye meets it: a surface seen from behind faces the other way.
    const gx = A[o + 4] * A[o + 8] - A[o + 5] * A[o + 7], gy = A[o + 5] * A[o + 6] - A[o + 3] * A[o + 8], gz = A[o + 3] * A[o + 7] - A[o + 4] * A[o + 6];
    const side = seen[i] && gx * (A[o] - eye[0]) + gy * (A[o + 1] - eye[1]) + gz * (A[o + 2] - eye[2]) > 0 ? -1 : 1;
    if (a === 1 && b === 1) {
      const at = from[i] * 4;
      for (let m = 0; m < 3; m++) { corner(i, m, side, q, M); for (let j = 0; j < 3; j++) { tone[at + m * 4 + j] = got[j]; face[at + m * 4 + j] = got[3 + j]; } tone[at + m * 4 + 3] = got[6]; face[at + m * 4 + 3] = got[7]; }
      // The far texel of its one cell, set so the cell is flat over the triangle.
      for (let j = 0; j < 4; j++) { tone[at + 12 + j] = tone[at + 4 + j] + tone[at + 8 + j] - tone[at + j]; face[at + 12 + j] = face[at + 4 + j] + face[at + 8 + j] - face[at + j]; }
      continue;
    }
    // Only cells that touch the triangle are ever read.
    const used = (m, n) => m >= 0 && n >= 0 && m <= a && n <= b && Math.max(0, m - 1) / a + Math.max(0, n - 1) / b < 1;
    const inner = (x, y, z) => [(M.r[0] * x + M.r[3] * y + M.r[6] * z) / M.s[0], (M.r[1] * x + M.r[4] * y + M.r[7] * z) / M.s[1], (M.r[2] * x + M.r[5] * y + M.r[8] * z) / M.s[2]];
    let p0, p1, p2, g11, g12, g22, det, along = null, across;
    if (q.bump) {
      p0 = inner(A[o] - M.at[0], A[o + 1] - M.at[1], A[o + 2] - M.at[2]); p1 = inner(A[o + 3], A[o + 4], A[o + 5]).map((v) => v / a); p2 = inner(A[o + 6], A[o + 7], A[o + 8]).map((v) => v / b);
      g11 = p1[0] ** 2 + p1[1] ** 2 + p1[2] ** 2; g22 = p2[0] ** 2 + p2[1] ** 2 + p2[2] ** 2; g12 = p1[0] * p2[0] + p1[1] * p2[1] + p1[2] * p2[2]; det = g11 * g22 - g12 * g12;
      // Two sides nearly in one line say little of the slope across them: it is read once more, square to the longer step.
      if (det > 0 && g12 * g12 > 0.36 * g11 * g22) { const more = g11 >= g22, k = g12 / Math.max(g11, g22); along = more ? p1 : p2; across = (more ? p2 : p1).map((v, j) => v - along[j] * k); const l = Math.sqrt(Math.max(g11, g22)) / Math.hypot(...across); across = across.map((v) => v * l); }
      if (high.length < row * (b + 1)) high = new Float64Array(row * (b + 1));
      for (let n = 0; n <= b; n++) for (let m = 0; m <= a; m++) if (used(m, n)) high[n * row + m] = q.bump(p0[0] + p1[0] * m + p2[0] * n, p0[1] + p1[1] * m + p2[1] * n, p0[2] + p1[2] * m + p2[2] * n);
    }
    for (let n = 0; n <= b; n++) for (let m = 0; m <= a; m++) {
      if (!used(m, n)) continue;
      const u = m / a, v = n / b, t = 1 - u - v, at = (from[i] + n * row + m) * 4;
      let nx = N[o] * t + N[o + 3] * u + N[o + 6] * v, ny = N[o + 1] * t + N[o + 4] * u + N[o + 7] * v, nz = N[o + 2] * t + N[o + 5] * u + N[o + 8] * v;
      const l = ((nx * gx + ny * gy + nz * gz < 0 ? -1 : 1) * side) / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); nx *= l; ny *= l; nz *= l;
      const c = read(q, [A[o] + A[o + 3] * u + A[o + 6] * v, A[o + 1] + A[o + 4] * u + A[o + 7] * v, A[o + 2] + A[o + 5] * u + A[o + 8] * v], [nx, ny, nz], q.shape.c ? [C[o] * t + C[o + 3] * u + C[o + 6] * v, C[o + 1] * t + C[o + 4] * u + C[o + 7] * v, C[o + 2] * t + C[o + 5] * u + C[o + 8] * v] : null), [rough, gloss] = shine;
      if (q.bump && det > 0) {
        const at0 = n * row + m, ku = used(m + 1, n) ? 1 : -1, kv = used(m, n + 1) ? 1 : -1, d1 = (high[at0 + ku] - high[at0]) * ku, d2 = (high[at0 + kv * row] - high[at0]) * kv, gg = Math.max(g11, g22);
        let c1 = (d1 * g22 - d2 * g12) / det, c2 = (d2 * g11 - d1 * g12) / det, e1 = p1, e2 = p2;
        if (along) { e1 = along; e2 = across; c1 = (along === p1 ? d1 : d2) / gg; c2 = (q.bump(p0[0] + p1[0] * m + p2[0] * n + across[0], p0[1] + p1[1] * m + p2[1] * n + across[1], p0[2] + p1[2] * m + p2[2] * n + across[2]) - high[at0]) / gg; }
        const bx = c1 * e1[0] + c2 * e2[0], by = c1 * e1[1] + c2 * e2[1], bz = c1 * e1[2] + c2 * e2[2], wx = M.r[0] * bx + M.r[1] * by + M.r[2] * bz, wy = M.r[3] * bx + M.r[4] * by + M.r[5] * bz, wz = M.r[6] * bx + M.r[7] * by + M.r[8] * bz, on = wx * nx + wy * ny + wz * nz;
        nx -= wx - on * nx; ny -= wy - on * ny; nz -= wz - on * nz; const k = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= k; ny *= k; nz *= k;
      }
      tone[at] = c[0]; tone[at + 1] = c[1]; tone[at + 2] = c[2]; tone[at + 3] = rough; face[at] = nx; face[at + 1] = ny; face[at + 2] = nz; face[at + 3] = gloss;
    }
    if (!q.colour || !seen[i]) continue;
    // Where the colour jumps, the mean of what lies round the texel, or its edge would show steps.
    jumps.length = 0;
    const far = (s, t) => Math.max(Math.abs(tone[s] - tone[t]), Math.abs(tone[s + 1] - tone[t + 1]), Math.abs(tone[s + 2] - tone[t + 2])) > 0.02;
    for (let n = 0; n <= b; n++) for (let m = 0; m <= a; m++) {
      if (!used(m, n)) continue;
      const at = (from[i] + n * row + m) * 4;
      if ((m && used(m - 1, n) && far(at, at - 4)) || (used(m + 1, n) && far(at, at + 4)) || (n && used(m, n - 1) && far(at, at - row * 4)) || (used(m, n + 1) && far(at, at + row * 4))) jumps.push(m, n);
    }
    for (let j = 0; j < jumps.length; j += 2) {
      const m = jumps[j], n = jumps[j + 1], at = (from[i] + n * row + m) * 4, l = Math.hypot(gx, gy, gz) || 1, sum = [0, 0, 0];
      for (const [du, dv] of ROUND) {
        const u = (m + du) / a, v = (n + dv) / b, t = 1 - u - v;
        const c = read(q, [A[o] + A[o + 3] * u + A[o + 6] * v, A[o + 1] + A[o + 4] * u + A[o + 7] * v, A[o + 2] + A[o + 5] * u + A[o + 8] * v], [(gx / l) * side, (gy / l) * side, (gz / l) * side], q.shape.c ? [0, 1, 2].map((k) => Math.max(0, C[o + k] * t + C[o + 3 + k] * u + C[o + 6 + k] * v)) : null);
        for (let k = 0; k < 3; k++) sum[k] += c[k] / ROUND.length;
      }
      tone[at] = sum[0]; tone[at + 1] = sum[1]; tone[at + 2] = sum[2];
    }
  }
  return { size, from, tone, face, rows, texels };
}

// ---- shader -----------------------------------------------------------------

const VERTEX = '#version 300 es\nvoid main() { gl_Position = vec4(float(gl_VertexID & 1) * 4.0 - 1.0, float(gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }';
const SHADER = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D tNode, tTri, tNor, tTone, tFace, tPart, tLight, tSky, s0, s1, s2, s3;
uniform int lamps, suns, shown, first, paths, bounces, thin, only, beams;
uniform uint seed, whole, stride[14];
uniform ivec2 size;
uniform vec3 eye, F, X, Y;
uniform float tall, wide, focus, aperture, most;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1; layout(location = 2) out vec4 o2; layout(location = 3) out vec4 o3;
const float PI = 3.14159265358979;
uint pix, k;
ivec2 at(int i) { return ivec2(i & ${WIDE - 1}, i >> 12); }
uint hash(uint x) { x = (x ^ (x >> 16)) * 0x45d9f3bu; x = (x ^ (x >> 16)) * 0x45d9f3bu; return x ^ (x >> 16); }
float part(uint x) { return float(x >> 8) / 16777216.0; }
vec2 pair(int d) {
  uint a = hash(pix * 2u + 1u + uint(d) * 0x9e3779b1u + seed), b = hash(a + 0x7f4a7c15u), i = (k * stride[d % 14] + (a >> 7)) % whole;
  return vec2(part(a + i * 3242174889u), part(b + i * 2447445414u));
}
struct Hit { float t; int i; float u; float v; };
void leaf(vec3 o, vec3 d, int from, int n, inout Hit h) {
  for (int j = 0; j < n; j++) {
    int q = (from + j) * 3;
    vec3 a = texelFetch(tTri, at(q), 0).xyz, e = texelFetch(tTri, at(q + 1), 0).xyz, f = texelFetch(tTri, at(q + 2), 0).xyz;
    vec3 p = cross(d, f); float det = dot(e, p);
    if (abs(det) < 1e-14) continue;
    float inv = 1.0 / det; vec3 s = o - a; float u = dot(s, p) * inv;
    if (u < 0.0 || u > 1.0) continue;
    vec3 r = cross(s, e); float v = dot(d, r) * inv;
    if (v < 0.0 || u + v > 1.0) continue;
    float t = dot(f, r) * inv;
    if (t > 1e-6 && t < h.t) h = Hit(t, from + j, u, v);
  }
}
// The nearest triangle along a ray within \`far\`; any one of them will do for a shadow.
Hit meet(vec3 o, vec3 d, float far, bool any) {
  Hit h = Hit(far, -1, 0.0, 0.0);
  vec3 inv = 1.0 / mix(d, vec3(1e-12), lessThan(abs(d), vec3(1e-12)));
  int stack[40]; int top = 0, node = 0;
  for (int guard = 0; guard < 100000; guard++) {
    int q = node * 4;
    vec4 a = texelFetch(tNode, at(q), 0), b = texelFetch(tNode, at(q + 1), 0), c = texelFetch(tNode, at(q + 2), 0), e = texelFetch(tNode, at(q + 3), 0);
    vec3 l0 = (a.xyz - o) * inv, l1 = (b.xyz - o) * inv, r0 = (c.xyz - o) * inv, r1 = (e.xyz - o) * inv;
    vec3 ln = min(l0, l1), lf = max(l0, l1), rn = min(r0, r1), rf = max(r0, r1);
    float n0 = max(max(ln.x, ln.y), max(ln.z, 0.0)), f0 = min(min(lf.x, lf.y), min(lf.z, h.t)), n1 = max(max(rn.x, rn.y), max(rn.z, 0.0)), f1 = min(min(rf.x, rf.y), min(rf.z, h.t));
    bool left = n0 <= f0, right = n1 <= f1;
    if (left && b.w > 0.5) { leaf(o, d, int(a.w), int(b.w), h); left = false; }
    if (right && e.w > 0.5) { leaf(o, d, int(c.w), int(e.w), h); right = false; }
    if (any && h.i >= 0) break;
    if (left && right) {
      bool near = n0 <= n1;
      stack[top] = int(near ? c.w : a.w); top = min(top + 1, 39); node = int(near ? a.w : c.w);
    } else if (left) node = int(a.w); else if (right) node = int(c.w);
    else { if (top == 0) break; top--; node = stack[top]; }
  }
  return h;
}
// The texels of a triangle's grid round a place on it, and their weights.
void round4(int from, int steps, float u, float v, out ivec4 w, out vec4 m) {
  int nu = steps & 1023, nv = steps >> 10;
  float x = u * float(nu), y = v * float(nv);
  int i = clamp(int(x), 0, nu - 1), j = clamp(int(y), 0, nv - 1), r = from + j * (nu + 1) + i;
  float a = clamp(x - float(i), 0.0, 1.0), b = clamp(y - float(j), 0.0, 1.0);
  w = ivec4(r, r + 1, r + nu + 1, r + nu + 2); m = vec4((1.0 - a) * (1.0 - b), a * (1.0 - b), (1.0 - a) * b, a * b);
}
vec4 mixed(sampler2D s, ivec4 w, vec4 m) { return texelFetch(s, at(w.x), 0) * m.x + texelFetch(s, at(w.y), 0) * m.y + texelFetch(s, at(w.z), 0) * m.z + texelFetch(s, at(w.w), 0) * m.w; }
vec3 sky(vec3 d) {
  vec2 p = vec2((atan(d.y, d.x) / (2.0 * PI) + 0.5) * 512.0 - 0.5, acos(clamp(d.z, -1.0, 1.0)) / PI * 256.0 - 0.5), f = fract(p);
  ivec2 q = ivec2(floor(p)); int x0 = (q.x + 512) % 512, x1 = (q.x + 513) % 512, y0 = clamp(q.y, 0, 255), y1 = clamp(q.y + 1, 0, 255);
  return mix(mix(texelFetch(tSky, ivec2(x0, y0), 0).xyz, texelFetch(tSky, ivec2(x1, y0), 0).xyz, f.x), mix(texelFetch(tSky, ivec2(x0, y1), 0).xyz, texelFetch(tSky, ivec2(x1, y1), 0).xyz, f.x), f.y);
}
// A direction \`v\`, given round z, turned to stand round \`n\`.
vec3 round1(vec3 n, vec3 v) { float s = n.z < 0.0 ? -1.0 : 1.0, q = -1.0 / (s + n.z), b = n.x * n.y * q; return vec3((1.0 + s * n.x * n.x * q) * v.x + b * v.y + n.x * v.z, s * b * v.x + (s + n.y * n.y * q) * v.y + n.y * v.z, -s * n.x * v.x - n.y * v.y + n.z * v.z); }
vec3 cone(vec3 d, float cosine, vec2 u) { float z = 1.0 - u.x * (1.0 - cosine), r = sqrt(max(0.0, 1.0 - z * z)), a = u.y * 2.0 * PI; return round1(d, vec3(cos(a) * r, sin(a) * r, z)); }
// What of a lamp's light passes: thin things let their share by, coloured.
vec3 passes(vec3 o, vec3 l, float reach, bool solid) {
  vec3 by = vec3(1.0);
  for (int i = 0; i < (thin == 1 ? 12 : 1); i++) {
    Hit h = meet(o, l, reach, thin == 0);
    if (h.i < 0) return by;
    if (thin == 0) return vec3(0.0);
    int q = int(texelFetch(tTri, at(h.i * 3), 0).w) * 4;
    vec4 matter = texelFetch(tPart, at(q + 1), 0), tint = texelFetch(tPart, at(q), 0); float clear = texelFetch(tPart, at(q + 3), 0).x;
    if (matter.w <= 0.0 && (clear <= 0.0 || solid)) return vec3(0.0);
    vec3 c = tint.xyz;
    if (tint.w > 0.5) { ivec4 w; vec4 m; round4(int(texelFetch(tTri, at(h.i * 3 + 1), 0).w), int(texelFetch(tTri, at(h.i * 3 + 2), 0).w), h.u, h.v, w, m); c = mixed(tTone, w, m).xyz; }
    by *= clear > 0.0 ? 0.95 * sqrt(c) : matter.w * c; o += l * (h.t + 1e-4); reach -= h.t + 1e-4;
  }
  return vec3(0.0);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  pix = uint(p.y * size.x + p.x);
  if (only == 1) {
    // The part that shows in each quarter of the pixel, for masks.
    vec4 parts = vec4(-1.0);
    for (int j = 0; j < 4; j++) {
      vec2 u = (vec2(p) + vec2(j & 1, j >> 1) * 0.5 + 0.25) / vec2(size) * 2.0 - 1.0;
      Hit h = meet(eye, normalize(F + X * (u.x * wide) - Y * (u.y * tall)), 1e9, false);
      if (h.i >= 0) parts[j] = texelFetch(tTri, at(h.i * 3), 0).w;
    }
    o0 = parts; o1 = o2 = o3 = vec4(0.0); return;
  }
  vec4 L = vec4(0.0), E = vec4(0.0), T = vec4(0.0), D = vec4(0.0);
  int total = lamps + suns;
  for (int one = 0; one < paths; one++) {
    k = uint(first + one);
    vec2 u = pair(0);
    vec3 d = F + X * (((float(p.x) + u.x) / float(size.x) * 2.0 - 1.0) * wide) + Y * ((1.0 - (float(p.y) + u.y) / float(size.y) * 2.0) * tall), o = eye;
    if (aperture > 0.0) { u = pair(1); float r = aperture * sqrt(u.x), a = u.y * 2.0 * PI; vec3 q = eye + d * focus; o += X * (r * cos(a)) + Y * (r * sin(a)); d = q - o; }
    d = normalize(d);
    vec3 tr = vec3(1.0), sum = vec3(0.0); bool sharp = true; int beyond = 0;
    for (int b = 0; b <= bounces; b++) {
      Hit h = meet(o, d, 1e9, false);
      int bulb = -1;
      if (sharp) for (int j = 0; j < shown; j++) {
        vec4 q = texelFetch(tLight, at(j * 2), 0); if (texelFetch(tLight, at(j * 2 + 1), 0).w < 0.5) continue;
        vec3 c = q.xyz - o; float m = dot(c, d), r = q.w * q.w - (dot(c, c) - m * m);
        if (r > 0.0) { float t = m - sqrt(r); if (t > 1e-6 && t < h.t) { h.t = t; bulb = j; } }
      }
      if (bulb >= 0) { vec3 c = texelFetch(tLight, at(bulb * 2 + 1), 0).xyz; if (b + beyond > 0) sum += tr * min(vec3(most), c); else { E += vec4(c, 1.0); T += vec4(1.0, 1.0, 1.0, h.t); } break; }
      if (h.i < 0) { if (b + beyond > 0) sum += tr * sky(d); else T += vec4(1.0, 1.0, 1.0, 1e6); break; }
      int q = h.i * 3;
      vec4 t0 = texelFetch(tTri, at(q), 0), t1 = texelFetch(tTri, at(q + 1), 0), t2 = texelFetch(tTri, at(q + 2), 0);
      vec4 tint = texelFetch(tPart, at(int(t0.w) * 4), 0), matter = texelFetch(tPart, at(int(t0.w) * 4 + 1), 0), glow = texelFetch(tPart, at(int(t0.w) * 4 + 2), 0);
      vec4 skin = texelFetch(tPart, at(int(t0.w) * 4 + 3), 0);
      vec3 place = o + d * h.t, g = normalize(cross(t1.xyz, t2.xyz)), n, c = tint.xyz;
      if (tint.w > 0.5) { ivec4 w; vec4 m; round4(int(t1.w), int(t2.w), h.u, h.v, w, m); vec4 a = mixed(tTone, w, m), b1 = mixed(tFace, w, m); c = a.xyz; n = b1.xyz; if (skin.w > 0.5) { matter.x = clamp(a.w, 0.03, 1.0); matter.y = clamp(b1.w, 0.0, 1.0); } }
      else n = texelFetch(tNor, at(q), 0).xyz * (1.0 - h.u - h.v) + texelFetch(tNor, at(q + 1), 0).xyz * h.u + texelFetch(tNor, at(q + 2), 0).xyz * h.v;
      n = normalize(n);
      bool leaves = dot(g, d) > 0.0;
      if (leaves) g = -g;
      if (dot(n, g) < 0.0) n = -n;
      float clear = skin.x, rough = matter.x, gloss = matter.y, metal = matter.z, through = matter.w, shine = gloss > 0.0 || metal > 0.0 ? 1.0 : 0.0;
      float cosv = max(1e-4, -dot(d, n)), fw = pow(1.0 - min(1.0, cosv), 5.0) * (1.0 - 0.7 * rough) * shine;
      vec3 f0 = vec3(gloss * (1.0 - metal)) + c * metal, Fr = f0 + (1.0 - f0) * fw;
      float ps = clamp(max(Fr.x, max(Fr.y, Fr.z)), 0.0, 1.0);
      if (b == 0 && beyond == 0) { bool mirror = metal > 0.5 || clear > 0.0 || (rough < 0.2 && gloss > 0.3); E.w += 1.0; T += vec4(mirror ? vec3(1.0) : max(vec3(0.03), c), h.t); D += vec4(n, 0.0); }
      if (glow.w > 0.5) { if (b == 0 && beyond == 0) E.xyz += glow.xyz; else sum += tr * min(vec3(most), glow.xyz); }
      float e = 1e-4 * max(1.0, h.t * 0.2), kd = clear > 0.0 ? 0.0 : 1.0 - metal, a2 = rough * rough * rough * rough;
      // Varnish lies smooth over the relief: it shines by the facing below it, and what is under it gets the rest.
      float coat = skin.y, cr = skin.z, ca = cr * cr * cr * cr, cc = 1.0, Fc = 0.0; vec3 v0 = n;
      if (coat > 0.0) { v0 = normalize(texelFetch(tNor, at(q), 0).xyz * (1.0 - h.u - h.v) + texelFetch(tNor, at(q + 1), 0).xyz * h.u + texelFetch(tNor, at(q + 2), 0).xyz * h.v); if (dot(v0, g) < 0.0) v0 = -v0; cc = max(1e-4, -dot(d, v0)); Fc = coat * (0.04 + 0.96 * pow(1.0 - min(1.0, cc), 5.0) * (1.0 - 0.7 * cr)); }
      // Lamps and suns: up to four where the eye looks, one after a bounce.
      int picks = clear > 0.0 && b + beyond > 0 ? 0 : b == 0 ? min(total, 4) : min(total, 1);
      for (int s = 0; s < picks; s++) {
        int j = total <= picks ? s : min(total - 1, int((float(s) + part(hash(pix + k * 7u + uint(b * 131 + s * 57)))) / float(picks) * float(total)));
        float boost = float(total) / float(picks), reach = 1e9;
        vec2 v = pair(2 + b * 5 + s * 3); vec3 l, power; vec4 a = texelFetch(tLight, at(j * 2), 0), m = texelFetch(tLight, at(j * 2 + 1), 0);
        if (j < lamps) {
          vec3 to = a.xyz - place; float d2 = dot(to, to), far = sqrt(d2);
          if (far <= a.w) continue;
          float s2 = a.w * a.w / d2, cosine = sqrt(1.0 - s2); l = cone(to / far, cosine, v); power = m.xyz * (2.0 * s2 / (1.0 + cosine));
          float along = dot(to, l); reach = along - sqrt(max(0.0, a.w * a.w - (d2 - along * along)));
        } else { l = cone(a.xyz, a.w, v); power = m.xyz; }
        float cl = dot(n, l), side = 1.0; bool front = dot(g, l) > 0.0; vec3 f = vec3(0.0);
        if (front && cl > 0.0) {
          vec3 half1 = normalize(l - d); float nh = max(0.0, dot(n, half1)), vh = max(0.0, -dot(d, half1)), spec = 0.0;
          if (rough >= 0.12 && ps > 0.0) { float den = nh * nh * (a2 - 1.0) + 1.0, kk = (rough + 1.0) * (rough + 1.0) / 8.0; spec = a2 / (den * den) / ((cosv * (1.0 - kk) + kk) * (cl * (1.0 - kk) + kk)) / 4.0; }
          f = cl * (c * kd * (1.0 - through) * (1.0 - Fr) + spec * (f0 + (1.0 - f0) * pow(1.0 - vh, 5.0) * shine * (1.0 - 0.7 * rough)));
        } else if (!front && through > 0.0 && cl < 0.0 && b == 0) { side = -1.0; f = -cl * c * through; } else if (!front || coat <= 0.0) continue;
        if (front && coat > 0.0) {
          f *= 1.0 - Fc; float cx = dot(v0, l);
          if (cx > 0.0 && cr >= 0.12) { vec3 half1 = normalize(l - d); float nh = max(0.0, dot(v0, half1)), vh = max(0.0, -dot(d, half1)), den = nh * nh * (ca - 1.0) + 1.0, kk = (cr + 1.0) * (cr + 1.0) / 8.0; f += cx * (ca / (den * den) / ((cc * (1.0 - kk) + kk) * (cx * (1.0 - kk) + kk)) / 4.0) * coat * (0.04 + 0.96 * pow(1.0 - vh, 5.0) * (1.0 - 0.7 * cr)); }
        }
        vec3 by = passes(place + g * e * side, l, reach - e * 2.0, beams > 0 && b == 0 && beyond == 0);
        if (max(by.x, max(by.y, by.z)) <= 0.0) continue;
        vec3 got = tr * f * by * power * boost; sum += b == 0 ? got : min(vec3(most), got);
      }
      if (clear > 0.0) {
        // Off the skin or bent through it, by the share of each (Fresnel). No bounce.
        if (++beyond > 12) break;
        float n1 = leaves ? clear : 1.0 / clear, s2 = n1 * n1 * (1.0 - min(1.0, cosv * cosv)), ct = sqrt(max(0.0, 1.0 - s2)), R1 = (n1 * cosv - ct) / (n1 * cosv + ct), R2 = (n1 * ct - cosv) / (n1 * ct + cosv);
        float R = s2 >= 1.0 ? 1.0 : (R1 * R1 + R2 * R2) / 2.0, back = s2 >= 1.0 ? 1.0 : clamp(R, 0.1, 0.9);
        sharp = true;
        if (part(hash(pix * 11u + k * 1259u + uint(b * 541 + beyond * 7331))) < back) {
          d += n * 2.0 * cosv; tr *= R / back; if (dot(d, g) <= 0.0) break; o = place + g * e;
        } else {
          d = d * n1 + n * (n1 * cosv - ct); tr *= sqrt(c) * ((1.0 - R) / (1.0 - back)); if (dot(d, g) >= 0.0) break; o = place - g * e;
        }
        d = normalize(d); b--; continue;
      }
      if (b == bounces) break;
      // Where the path goes on: a shine, a pass through, or off the matte colour.
      u = pair(3 + b * 5);
      float p1 = ps > 0.0 ? clamp(ps, 0.1, 0.9) : 0.0; bool coated = false;
      if (coat > 0.0) { float pc = clamp(Fc, 0.1, 0.9); coated = part(hash(pix * 13u + k * 1381u + uint(b * 613 + 17))) < pc; tr *= coated ? Fc / pc : (1.0 - Fc) / (1.0 - pc); }
      if (coated || part(hash(pix * 3u + k * 1013u + uint(b * 977 + 5))) < p1) {
        float al = coated ? cr * cr : rough * rough, ct = sqrt((1.0 - u.x) / (1.0 + (al * al - 1.0) * u.x)), st = sqrt(max(0.0, 1.0 - ct * ct)), a = u.y * 2.0 * PI;
        d = reflect(d, round1(coated ? v0 : n, vec3(cos(a) * st, sin(a) * st, ct)));
        if (dot(d, g) <= 0.0) break;
        if (!coated) tr *= Fr / p1; sharp = (coated ? cr : rough) < 0.12; o = place + g * e;
      } else {
        float side = through > 0.0 && part(hash(pix * 5u + k * 733u + uint(b * 389 + 11))) < through ? -1.0 : 1.0, st = sqrt(u.x), a = u.y * 2.0 * PI;
        d = round1(n * side, vec3(cos(a) * st, sin(a) * st, sqrt(1.0 - u.x)));
        tr *= c * (1.0 - Fr) * (kd / (1.0 - p1)); sharp = false; o = place + g * e * side;
      }
      d = normalize(d);
      float m = max(tr.x, max(tr.y, tr.z));
      if (m < 0.003) break;
      if (b > 1) { float live = min(0.95, m); if (part(hash(pix * 7u + k * 499u + uint(b * 211 + 3))) > live) break; tr /= live; }
    }
    float y = dot(sum, vec3(0.3, 0.6, 0.1)); L += vec4(sum, y * y); if ((k & 1u) == 1u) D.w += y;
  }
  o0 = texelFetch(s0, p, 0) + L; o1 = texelFetch(s1, p, 0) + E; o2 = texelFetch(s2, p, 0) + T; o3 = texelFetch(s3, p, 0) + D;
}
`;

// The noise that is left, taken out as `calm` of render.js does: the light
// parted from the colour of things, stray paths pulled in, then averaged with
// ever wider neighbours that face the same way and lie as deep.
const CALM = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D from, s0, s2, s3;
uniform int stage, reach;
uniform float all;
uniform ivec2 size;
out vec4 o;
const float K[3] = float[3](0.375, 0.25, 0.0625);
float tone(vec3 c) { return dot(c, vec3(0.3, 0.6, 0.1)); }
vec4 near(ivec2 p) { return texelFetch(from, clamp(p, ivec2(0), size - 1), 0); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 T = texelFetch(s2, p, 0) / all; vec3 al = max(vec3(0.03), T.xyz);
  if (stage == 0) { vec4 L = texelFetch(s0, p, 0) / all; float m = tone(L.xyz), a = tone(T.xyz);
    // Paths are spread evenly, so they stray less than as many cast by chance: how far their two halves stand apart tells.
    float odd = texelFetch(s3, p, 0).w, n = floor(all / 2.0), e = n > 0.0 ? (odd / n - (m * all - odd) / (all - n)) / 2.0 : m;
    o = vec4(L.xyz / al, e * e / (a > 0.0 ? a * a : 1.0)); return; }
  vec4 c = near(p);
  if (stage == 1) {
    float a = 0.0, b = 0.0, t = tone(c.xyz);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { if (x == 0 && y == 0) continue; float v = tone(near(p + ivec2(x, y)).xyz); if (v > a) { b = a; a = v; } else b = max(b, v); }
    float k = t > b * 1.25 + 0.02 ? (b * 1.1 + 0.01) / t : 1.0; o = vec4(c.xyz * k, c.w * k * k); return;
  }
  if (stage == 2) { float s = 0.0, n = 0.0; for (int y = -4; y <= 4; y++) for (int x = -4; x <= 4; x++) { float k = exp(-float(x * x + y * y) / 5.12); s += k * near(p + ivec2(x, y)).w; n += k; } o = vec4(c.xyz, s / n); return; }
  if (stage == 4) { o = vec4(c.xyz * al, 1.0); return; }
  float z0 = T.w, l0 = tone(c.xyz), tol = 1.0 / (3.2 * sqrt(max(0.0, c.w)) + 0.001 + 0.002 * l0);
  vec3 n0 = texelFetch(s3, p, 0).xyz / all;
  float zx = texelFetch(s2, ivec2(p.x < size.x - 1 ? p.x + 1 : p.x - 1, p.y), 0).w / all, zy = texelFetch(s2, ivec2(p.x, p.y < size.y - 1 ? p.y + 1 : p.y - 1), 0).w / all, gz = max(min(abs(zx - z0), abs(zy - z0)), z0 * 0.002) + 1e-6;
  vec4 sum = vec4(0.0); float w = 0.0;
  for (int v = -2; v <= 2; v++) for (int u = -2; u <= 2; u++) {
    ivec2 q = p + ivec2(u, v) * reach;
    if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
    float dz = abs(texelFetch(s2, q, 0).w / all - z0) / (gz * float((abs(u) + abs(v)) * reach) * 2.0 + 1e-6);
    if (dz > 5.0) continue;
    vec3 n1 = texelFetch(s3, q, 0).xyz / all; vec4 g = texelFetch(from, q, 0);
    float m = max(0.0, dot(n0, n1) + 1.0 - max(dot(n0, n0), dot(n1, n1))); m *= m; m *= m; m *= m; m *= m; m *= m;
    float k = K[abs(u)] * K[abs(v)] * m * exp(-abs(tone(g.xyz) - l0) * tol - dz);
    sum += vec4(g.xyz * k, g.w * k * k); w += k;
  }
  o = w > 1e-9 ? vec4(sum.xyz / w, sum.w / (w * w)) : c;
}
`;

// ---- trace ------------------------------------------------------------------

/** The steps by which paths go through their places, one for each pair of numbers: none shares a divisor with `whole`, or two paths would take one place. */
function strides(whole) {
  const shared = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
  return [7919, 6841, 5387, 4481, 3469, 2843, 9973, 8191, 7043, 6007, 5003, 4001, 3001, 2003].map((n) => { while (shared(n, whole) > 1) n++; return n; });
}
const NAMES = ['tNode', 'tTri', 'tNor', 'tTone', 'tFace', 'tPart', 'tLight', 'tSky', 's0', 's1', 's2', 's3'];

/** A WebGL2 context that can hold sums of light, or null: no page, no card, or a card played by the processor. */
function card() {
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : typeof document === 'object' && document.createElement ? document.createElement('canvas') : null;
  const gl = canvas && canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl || typeof gl.texImage2D !== 'function') return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info'), name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  if (!gl.getExtension('EXT_color_buffer_float') || /swiftshader|basic render|llvmpipe|software/i.test(name)) { leave(gl); return null; }
  return gl;
}
function leave(gl) { const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); }

/** The boxes with those of their two children beside them, four texels each, so one read decides both. */
function pairs({ box, from, size }) {
  const inner = new Int32Array(size.length).fill(-1);
  let n = 0;
  for (let i = 0; i < size.length; i++) if (size[i] < 0) inner[i] = n++;
  const out = new Float32Array(Math.max(1, n) * 16);
  const put = (o, node) => {
    for (let j = 0; j < 3; j++) { out[o + j] = box[node * 6 + j]; out[o + 4 + j] = box[node * 6 + 3 + j]; }
    if (size[node] < 0) out[o + 3] = inner[node]; else { out[o + 3] = from[node]; out[o + 7] = size[node]; }
  };
  // A tree of one leaf has no pair: the leaf stands on both sides, as any other box there could be entered.
  if (!n) { put(0, 0); put(8, 0); return out; }
  for (let i = 0; i < size.length; i++) if (size[i] < 0) { put(inner[i] * 16, from[i]); put(inner[i] * 16 + 8, from[i] + 1); }
  return out;
}

/**
 * The { planes } of a shot, `view.paths` a pixel, and the { ids } of the parts in
 * each quarter of a pixel, or null where there is no card.
 * `gather(finer)` gives the triangles, `read(part, place, facing, tint)` the
 * linear colour of a surface there.
 */
function trace(view, { gather, parts, lamps, suns, skyAt, read, shine }) {
  const gl = card();
  if (!gl) return null;
  try { return traced(gl, view, { gather, parts, lamps, suns, skyAt, read, shine }); } finally { leave(gl); }
}
function traced(gl, view, { gather, parts, lamps, suns, skyAt, read, shine }) {
  // What a function gives must be read beforehand; a tint only mixes three corners.
  const varied = parts.map((q) => (q.colour || q.bump || q.varies ? 2 : q.flat ? 0 : 1));
  const world = gather((all) => finer(view, all, varied.map((v) => v > 1))), { A, N, of, count, tree } = world, order = tree.order;
  const { size, from, tone, face, rows } = grids(view, world, parts, read, varied, shine);
  const fail = (what) => { throw new Error('render shoot: the graphics card ' + what + '; leave `gpu` out to trace on the processor'); };
  const room = gl.getParameter(gl.MAX_TEXTURE_SIZE), sound = (what) => { if (!gl.isContextLost() && gl.getError() !== gl.NO_ERROR) fail(what); };
  const whole = () => { if (!gl.isContextLost() && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) fail('cannot hold sums of light'); };
  const linked = (source) => {
    const program = gl.createProgram();
    for (const [kind, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, source]]) { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) fail('refuses the tracer: ' + gl.getShaderInfoLog(s)); }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) fail('refuses the tracer: ' + gl.getProgramInfoLog(program));
    gl.useProgram(program);
    return (name) => gl.getUniformLocation(program, name);
  };
  const U = linked(SHADER);
  const texture = (slot, w, h, data, inside = gl.RGBA32F) => {
    if (Math.max(w, h) > room) fail(`holds tables up to ${room} long, and this scene or picture needs ${Math.max(w, h)}`);
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + slot); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, inside, w, h, 0, gl.RGBA, gl.FLOAT, data);
    return t;
  };
  const table = (slot, data) => { const texels = data.length / 4, h = Math.max(1, Math.ceil(texels / WIDE)); let full = data; if (data.length !== WIDE * h * 4) { full = new Float32Array(WIDE * h * 4); full.set(data); } texture(slot, WIDE, h, full); };
  const tri = new Float32Array(count * 12), nor = new Float32Array(count * 12);
  for (let s = 0; s < count; s++) {
    const i = order[s], o = i * 9, p = s * 12;
    for (let m = 0; m < 3; m++) for (let j = 0; j < 3; j++) { tri[p + m * 4 + j] = A[o + m * 3 + j]; nor[p + m * 4 + j] = N[o + m * 3 + j]; }
    tri[p + 3] = of[i]; tri[p + 7] = from[i]; tri[p + 11] = size[i];
  }
  const matter = new Float32Array(parts.length * 16);
  parts.forEach((q, i) => { matter.set([...(q.flat || [0, 0, 0]), varied[i] ? 1 : 0, q.rough, q.gloss, q.metal, q.through, ...(q.glow || [0, 0, 0]), q.glow ? 1 : 0, q.clear, q.coat, q.coatRough, q.varies ? 1 : 0], i * 16); });
  const lights = new Float32Array(Math.max(1, lamps.length + suns.length) * 8);
  lamps.forEach((l, i) => lights.set([...l.at, l.r, ...l.c, l.seen ? 1 : 0], i * 8));
  suns.forEach((s, i) => lights.set([...s.d, s.cos, ...s.c, 0], (lamps.length + i) * 8));
  const heaven = new Float32Array(512 * 256 * 4);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 512; x++) { const a = ((x + 0.5) / 512 - 0.5) * 2 * Math.PI, b = ((y + 0.5) / 256) * Math.PI, c = skyAt([Math.cos(a) * Math.sin(b), Math.sin(a) * Math.sin(b), Math.cos(b)]); heaven.set([c[0], c[1], c[2], 1], (y * 512 + x) * 4); }
  table(0, pairs(tree)); table(1, tri); table(2, nor); texture(3, WIDE, rows, tone, gl.RGBA16F); texture(4, WIDE, rows, face, gl.RGBA16F); table(5, matter); table(6, lights); texture(7, 512, 256, heaven);
  const { w, h, paths } = view, sums = [0, 1].map(() => { const t = [0, 1, 2, 3].map(() => texture(8, w, h, null)), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); t.forEach((q, j) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + j, gl.TEXTURE_2D, q, 0)); gl.drawBuffers([0, 1, 2, 3].map((j) => gl.COLOR_ATTACHMENT0 + j)); whole(); return { t, f }; });
  sound('has no room for this scene');
  NAMES.forEach((name, i) => gl.uniform1i(U(name), i));
  for (const [name, v] of Object.entries({ lamps: lamps.length, suns: suns.length, beams: view.beams ? 1 : 0, shown: lamps.some((l) => l.seen) ? lamps.length : 0, bounces: view.bounces, thin: parts.some((q) => q.through > 0 || q.clear) ? 1 : 0 })) gl.uniform1i(U(name), v);
  for (const [name, v] of Object.entries({ tall: view.half, wide: view.wide, focus: view.fd, aperture: view.aperture, most: view.most })) gl.uniform1f(U(name), v);
  for (const name of ['eye', 'F', 'X', 'Y']) gl.uniform3fv(U(name), view[name]);
  const all = Math.ceil(paths), passes = Math.ceil(all / PATHS), first = U('first'), one = new Float32Array(4);
  gl.uniform1ui(U('seed'), view.seed); gl.uniform1ui(U('whole'), all); gl.uniform1uiv(U('stride'), strides(all)); gl.uniform2i(U('size'), w, h);
  gl.viewport(0, 0, w, h); gl.enable(gl.SCISSOR_TEST); gl.bindVertexArray(gl.createVertexArray());
  // Small tiles, each sent on its own: a card must never be busy for long.
  const tiles = (each) => { for (let y = 0; y < h; y += TILE) for (let x = 0; x < w; x += TILE) { gl.scissor(x, y, Math.min(TILE, w - x), Math.min(TILE, h - y)); gl.drawArrays(gl.TRIANGLES, 0, 3); if (each) gl.flush(); } };
  const onto = (turn) => { gl.bindFramebuffer(gl.FRAMEBUFFER, sums[turn].f); sums[turn ^ 1].t.forEach((t, j) => { gl.activeTexture(gl.TEXTURE8 + j); gl.bindTexture(gl.TEXTURE_2D, t); }); };
  for (let done = 0, turn = 0; done < all; done += PATHS, turn ^= 1) {
    onto(turn);
    gl.uniform1i(first, done); gl.uniform1i(U('paths'), Math.min(PATHS, all - done));
    tiles(true);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, one);
    if (gl.isContextLost()) throw new Error('render shoot: the graphics card gave up; ask for fewer triangles, or leave `gpu` out to trace on the processor');
  }
  const last = (passes & 1) ^ 1, take = (j) => { const a = new Float32Array(w * h * 4); gl.readBuffer(gl.COLOR_ATTACHMENT0 + j); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, a); if (gl.isContextLost()) fail('gave up'); sound('cannot give the picture back'); return a; };
  // The filter gives the light once more, so it is read only then.
  const got = [0, 1, 2, 3].map((j) => (j || !view.calm ? take(j) : null));
  // The sums stay in `last`; its twin takes the parts that show.
  onto(last ^ 1); gl.uniform1i(U('only'), 1); tiles(true);
  const seen = take(0), ids = new Int32Array(seen.length);
  for (let i = 0; i < ids.length; i++) ids[i] = Math.round(seen[i]);
  if (view.calm) {
    const V = linked(CALM), [s0, , s2, s3] = sums[last].t;
    const two = [0, 1].map(() => { const t = texture(12, w, h, null), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); whole(); return { t, f }; });
    ['s0', 's2', 's3'].forEach((name, j) => { gl.activeTexture(gl.TEXTURE8 + j); gl.bindTexture(gl.TEXTURE_2D, [s0, s2, s3][j]); gl.uniform1i(V(name), 8 + j); });
    gl.uniform1i(V('from'), 12); gl.uniform1f(V('all'), all); gl.uniform2i(V('size'), w, h); gl.activeTexture(gl.TEXTURE12);
    [[0, 0], [1, 0], [2, 0], [3, 1], [3, 2], [3, 4], [3, 8], [3, 16], [4, 0]].forEach(([stage, reach], i) => { gl.bindFramebuffer(gl.FRAMEBUFFER, two[i & 1].f); gl.bindTexture(gl.TEXTURE_2D, two[(i + 1) & 1].t); gl.uniform1i(V('stage'), stage); gl.uniform1i(V('reach'), reach); tiles(false); });
    got[0] = take(0);
    for (let i = 0; i < w * h * 4; i++) got[0][i] *= (i & 3) === 3 ? 0 : all;
  }
  const n = w * h, plane = (k) => new Float32Array(n * k), [L, L2, Al, Nm, Z, Em, Cov] = [plane(3), plane(1), plane(3), plane(3), plane(1), plane(3), plane(1)];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) { L[i * 3 + j] = got[0][i * 4 + j] / all; Em[i * 3 + j] = got[1][i * 4 + j] / all; Al[i * 3 + j] = got[2][i * 4 + j] / all; Nm[i * 3 + j] = got[3][i * 4 + j] / all; }
    const mean = 0.3 * L[i * 3] + 0.6 * L[i * 3 + 1] + 0.1 * L[i * 3 + 2];
    L2[i] = Math.max(0, got[0][i * 4 + 3] / all - mean * mean) / Math.max(1, all - 1); Cov[i] = got[1][i * 4 + 3] / all; Z[i] = got[2][i * 4 + 3] / all;
  }
  return { planes: [L, L2, Al, Nm, Z, Em, Cov], ids };
}

module.exports = { trace, finer, grids, pairs, strides };
