// Ways a picture grows from a rule: tone turned into dots that crowd where it
// is dark, lines that branch towards what attracts them, a word that rewrites
// itself and the lines a turtle draws from it, a line that folds as it
// lengthens, and two substances that settle into spots and stripes.
//
// Nothing here knows what kind of art a piece makes.
'use strict';

const { Delaunay } = require('./d3-delaunay.js');
const { closestPointOnSegment, segmentIntersection } = require('./geom.js');
const { pointIndex } = require('./spatial.js');

function box(who, bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) || !(bounds[2] > bounds[0]) || !(bounds[3] > bounds[1])) {
    throw new RangeError(`${who}: bounds must be finite [x0, y0, x1, y1] with x1 > x0 and y1 > y0`);
  }
  return bounds;
}

/**
 * Tone as dots (Secord 2002, weighted Voronoi stippling): `n` points over
 * `bounds`, crowded where `tone(x, y)` is high and sparse where it is low,
 * evenly spaced among their neighbours. `tone` returns 0 to 1, how much ink
 * a place takes. The points start where `R` and the tone put them, then each
 * moves `rounds` times (default 30) to the weighted middle of the region
 * nearer to it than to any other. `opt.grid` (default 512) is how many
 * samples of the tone the longer side takes. Returns [[x, y], ...]: the same
 * dots for a canvas and an SVG.
 */
function stipple(R, tone, bounds, n, opt = {}) {
  const [x0, y0, x1, y1] = box('stipple', bounds), { rounds = 30, grid = 512, name = 'stipple' } = opt;
  if (typeof tone !== 'function') throw new TypeError('stipple: tone must be a function (x, y) returning 0 to 1');
  if (!Number.isInteger(n) || n < 1 || n > 200000) throw new RangeError(`stipple: n must be a whole number of dots from 1 to 200000, got ${n}`);
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > 500) throw new RangeError(`stipple: rounds must be a whole number from 0 to 500, got ${rounds}`);
  if (!Number.isInteger(grid) || grid < 8 || grid > 2048) throw new RangeError(`stipple: grid must be a whole number of samples from 8 to 2048, got ${grid}`);
  const k = grid / Math.max(x1 - x0, y1 - y0), cols = Math.max(1, Math.round((x1 - x0) * k)), rows = Math.max(1, Math.round((y1 - y0) * k));
  const weight = new Float64Array(cols * rows);
  let most = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const w = tone(x0 + (i + 0.5) * (x1 - x0) / cols, y0 + (j + 0.5) * (y1 - y0) / rows);
      if (!Number.isFinite(w)) throw new TypeError('stipple: tone must return a finite number');
      weight[j * cols + i] = Math.max(0, w);
      most = Math.max(most, weight[j * cols + i]);
    }
  }
  if (most === 0) return [];
  // Start: tries by index, each kept with a chance of its place's tone.
  const points = [];
  for (let t = 0; points.length < n && t < n * 400; t++) {
    const u = R(name, 'x', t), v = R(name, 'y', t), w = weight[Math.min(rows - 1, Math.floor(v * rows)) * cols + Math.min(cols - 1, Math.floor(u * cols))];
    if (R(name, 'keep', t) * most < w) points.push([x0 + u * (x1 - x0), y0 + v * (y1 - y0)]);
  }
  if (points.length < 3) return points;
  const sx = new Float64Array(points.length), sy = new Float64Array(points.length), sw = new Float64Array(points.length);
  for (let round = 0; round < rounds; round++) {
    const near = Delaunay.from(points);
    sx.fill(0); sy.fill(0); sw.fill(0);
    let at = 0;
    for (let j = 0; j < rows; j++) {
      const y = y0 + (j + 0.5) * (y1 - y0) / rows;
      for (let i = 0; i < cols; i++) {
        const w = weight[j * cols + i];
        if (w === 0) continue;
        const x = x0 + (i + 0.5) * (x1 - x0) / cols;
        at = near.find(x, y, at);
        sx[at] += x * w; sy[at] += y * w; sw[at] += w;
      }
    }
    for (let p = 0; p < points.length; p++) if (sw[p] > 0) points[p] = [sx[p] / sw[p], sy[p] / sw[p]];
  }
  return points;
}

/**
 * Lines that branch towards what attracts them (Runions and others 2007,
 * space colonisation). `attractors` are [x, y] points the growth reaches
 * for; `roots` are the [x, y] points it starts from. Each round, every
 * attractor within `reach` of the growth pulls on its nearest tip; a pulled
 * tip grows a new point `step` away, towards the mean of its pulls; an
 * attractor nearer than `kill` to the growth is used up. It ends when no
 * attractor pulls, or after `rounds` (default 400). Returns
 * `{ points, parent, width }`: every point grown, the index of the one it
 * grew from (-1 for a root), and its width, which adds up from the tips
 * down as `(sum of children's width ** power) ** (1 / power)` from `tip`
 * (default 1) with `power` (default 2.2), so a stem is as thick as what it
 * carries. Where the attractors are decides the form: a cloud of them fills
 * as a crown, a line of them is followed.
 */
function colonise(attractors, roots, opt = {}) {
  const { step, reach = step * 6, kill = step * 2, rounds = 400, tip = 1, power = 2.2 } = opt;
  const list = (who, what, v) => { if (!Array.isArray(v) || !v.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) throw new TypeError(`colonise: ${what} must be a list of finite [x, y] points`); return v; };
  list('colonise', 'attractors', attractors);
  if (list('colonise', 'roots', roots).length === 0) throw new RangeError('colonise: needs at least one root');
  if (!(step > 0 && Number.isFinite(step))) throw new RangeError(`colonise: step must be a distance over 0, got ${step}`);
  if (!(reach > 0 && kill > 0 && Number.isFinite(reach + kill))) throw new RangeError('colonise: reach and kill must be distances over 0');
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > 100000) throw new RangeError(`colonise: rounds must be a whole number from 0 to 100000, got ${rounds}`);
  if (!(tip > 0 && power > 0)) throw new RangeError('colonise: tip and power must be over 0');
  const points = roots.map((p) => [...p]), parent = roots.map(() => -1), alive = attractors.map(() => true);
  // The growth's points in cells `reach` wide, so an attractor looks only nearby.
  const cells = new Map(), key = (x, y) => `${Math.floor(x / reach)},${Math.floor(y / reach)}`;
  const put = (i) => { const k = key(points[i][0], points[i][1]); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); };
  points.forEach((_, i) => put(i));
  for (let round = 0; round < rounds; round++) {
    const pull = new Map();
    let any = false;
    attractors.forEach(([ax, ay], a) => {
      if (!alive[a]) return;
      let best = -1, far = reach * reach;
      const ci = Math.floor(ax / reach), cj = Math.floor(ay / reach);
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (let i = ci - 1; i <= ci + 1; i++) {
          for (const p of cells.get(`${i},${j}`) || []) {
            const d = (points[p][0] - ax) ** 2 + (points[p][1] - ay) ** 2;
            if (d < far || (d === far && p < best)) { far = d; best = p; }
          }
        }
      }
      if (best < 0) return;
      if (far < kill * kill) { alive[a] = false; return; }
      const d = Math.sqrt(far), sum = pull.get(best) || [0, 0];
      sum[0] += (ax - points[best][0]) / d; sum[1] += (ay - points[best][1]) / d;
      pull.set(best, sum);
      any = true;
    });
    if (!any) break;
    let grew = false;
    for (const p of [...pull.keys()].sort((a, b) => a - b)) {
      const [dx, dy] = pull.get(p), len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      const next = [points[p][0] + dx / len * step, points[p][1] + dy / len * step];
      // A point already grown from here the same way would only repeat it.
      if ((cells.get(key(next[0], next[1])) || []).some((q) => (points[q][0] - next[0]) ** 2 + (points[q][1] - next[1]) ** 2 < (step * 0.25) ** 2)) continue;
      points.push(next); parent.push(p); put(points.length - 1);
      grew = true;
    }
    if (!grew) break;
  }
  const carried = new Float64Array(points.length);
  for (let i = points.length - 1; i >= 0; i--) {
    if (carried[i] === 0) carried[i] = tip ** power;
    if (parent[i] >= 0) carried[parent[i]] += carried[i];
  }
  return { points, parent, width: Array.from(carried, (c) => c ** (1 / power)) };
}

function whole(who, what, v, least, most) {
  if (!Number.isInteger(v) || v < least || v > most) throw new RangeError(`${who}: ${what} must be a whole number from ${least} to ${most}, got ${v}`);
}

function within(who, what, v, least, most) {
  if (!(Number.isFinite(v) && v >= least && v <= most)) throw new RangeError(`${who}: ${what} must be a number from ${least} to ${most}, got ${v}`);
}

function seeded(who, R, name) {
  if (typeof R !== 'function') throw new TypeError(`${who}: R must be the function rng(seed) returns`);
  if (typeof name !== 'string') throw new TypeError(`${who}: name must be a string, got ${typeof name}`);
}

const isPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);

// One address from another and a position, so a choice depends on where a
// thing came from and not on how many were made before it.
function child(id, k) {
  let h = Math.imul(id ^ Math.imul(k + 1, 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  return Math.imul(h, 0xc2b2ae35) | 0;
}

// Whether two segments' boxes come within `pad` of each other.
function boxesMeet(a, b, c, d, pad) {
  return Math.min(a[0], b[0]) <= Math.max(c[0], d[0]) + pad && Math.min(c[0], d[0]) <= Math.max(a[0], b[0]) + pad
    && Math.min(a[1], b[1]) <= Math.max(c[1], d[1]) + pad && Math.min(c[1], d[1]) <= Math.max(a[1], b[1]) + pad;
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Two segments that do not meet come nearest at an end of one of them: each
// end against the other segment, as [apart, on the first, on the second].
function nearPairs(a, b, c, d) {
  return [a, b].map((p) => { const q = closestPointOnSegment(p, c, d); return [q.distance, p, q.point]; })
    .concat([c, d].map((q) => { const p = closestPointOnSegment(q, a, b); return [p.distance, p.point, q]; }));
}

// The most modules a word may hold: by default, and at most.
const WORD = 200000, LONGEST = 2000000;

// A word as its own list of [symbol, ...numbers] modules, its brackets
// paired. A string gives one module to each character that is not a space.
function wordOf(who, what, v) {
  const out = [];
  const spell = (s) => { for (const c of s) if (c.trim()) out.push([c]); };
  if (typeof v === 'string') spell(v);
  else if (Array.isArray(v)) {
    for (const m of v) {
      if (typeof m === 'string') spell(m);
      else if (Array.isArray(m) && typeof m[0] === 'string' && m[0] !== '' && m.slice(1).every(Number.isFinite)) out.push(m.slice());
      else throw new TypeError(`${who}: ${what} holds ${Array.isArray(m) ? `[${m.join(', ')}]` : String(m)}, which is neither a string nor a [symbol, ...finite numbers] module`);
    }
  } else throw new TypeError(`${who}: ${what} must be a string or a list of modules`);
  let open = 0;
  for (const [s] of out) {
    if (s === '[') open++;
    else if (s === ']' && --open < 0) break;
  }
  if (open !== 0) throw new RangeError(`${who}: ${what} has a '[' or ']' with no partner`);
  return out;
}

// For each module, the one before it on the way back to the start and the next
// one on its own branch, passing over side branches and ignored symbols; -1
// where there is none.
function neighbours(word, skip) {
  const before = new Int32Array(word.length).fill(-1), after = new Int32Array(word.length).fill(-1), stack = [];
  let last = -1;
  for (let i = 0; i < word.length; i++) {
    const s = word[i][0];
    if (s === '[') stack.push(last);
    else if (s === ']') last = stack.pop();
    else { before[i] = last; if (!skip.has(s)) last = i; }
  }
  last = -1;
  for (let i = word.length - 1; i >= 0; i--) {
    const s = word[i][0];
    if (s === ']') { stack.push(last); last = -1; }
    else if (s === '[') last = stack.pop();
    else { after[i] = last; if (!skip.has(s)) last = i; }
  }
  return { before, after };
}

/**
 * A word rewritten `steps` times, every module at once (an L-system,
 * Prusinkiewicz and Lindenmayer 1990): context-sensitive, parametric and,
 * where several rules fit, chosen by `R`. A module is [symbol, ...numbers]
 * and '[' and ']' hold a side branch; `axiom` is a list of them, or a string
 * of one-character symbols. A rule is `{ of, to }` with optional `left`,
 * `right`, `when` and `weight`: it replaces the symbol `of` by `to`, a word
 * or a function `(p, l, r)` returning one, where `p`, `l` and `r` are the
 * numbers of the module and of the contexts the rule names. `left` is the
 * symbol before it on the way back to the start; `right` the next one on its
 * own branch; both pass over side branches and the `ignore` symbols.
 * `when(p, l, r)` must hold. Of the rules that fit, those naming most
 * contexts win, and `R` picks among them by `weight` (default 1). A module
 * no rule fits stays. Refuses a word over `limit` modules (default 200000).
 */
function lsystem(R, axiom, rules, steps, opt = {}) {
  const { ignore = '', limit = WORD, name = 'lsystem' } = opt;
  seeded('lsystem', R, name);
  whole('lsystem', 'steps', steps, 0, 1000);
  whole('lsystem', 'limit', limit, 1, LONGEST);
  if (typeof ignore !== 'string' && !Array.isArray(ignore)) throw new TypeError('lsystem: ignore must be a string or a list of symbols');
  if (!Array.isArray(rules)) throw new TypeError('lsystem: rules must be a list of { of, to } rules');
  const symbol = (v) => typeof v === 'string' && v !== '' && v !== '[' && v !== ']';
  const skip = new Set(ignore), bySymbol = new Map();
  rules.forEach((rule, n) => {
    const { of, to, left, right, when, weight = 1 } = rule || {};
    if (!symbol(of) || !(left === undefined || symbol(left)) || !(right === undefined || symbol(right))) {
      throw new TypeError(`lsystem: rule ${n} needs of, and any left or right, to be one symbol that is not a bracket`);
    }
    if (when !== undefined && typeof when !== 'function') throw new TypeError(`lsystem: rule ${n}'s when must be a function`);
    if (!(weight > 0 && Number.isFinite(weight))) throw new RangeError(`lsystem: rule ${n}'s weight must be over 0, got ${weight}`);
    const fixed = typeof to === 'function' ? null : wordOf('lsystem', `rule ${n}'s to`, to);
    if (!bySymbol.has(of)) bySymbol.set(of, []);
    bySymbol.get(of).push({ n, to, fixed, left, right, when, weight, contexts: (left !== undefined) + (right !== undefined) });
  });
  const long = (length, step) => {
    if (length > limit) throw new RangeError(`lsystem: the word passed ${limit} modules at step ${step} of ${steps}; take fewer steps, or raise limit, up to ${LONGEST}`);
  };
  let word = wordOf('lsystem', 'axiom', axiom), ids = word.map((_, k) => child(0, k));
  long(word.length, 0);
  for (let step = 1; step <= steps; step++) {
    const { before, after } = neighbours(word, skip), next = [], nextIds = [];
    for (let i = 0; i < word.length; i++) {
      let fit = [], most = -1;
      for (const rule of bySymbol.get(word[i][0]) || []) {
        if (rule.contexts < most) continue;
        if (rule.left !== undefined && !(before[i] >= 0 && word[before[i]][0] === rule.left)) continue;
        if (rule.right !== undefined && !(after[i] >= 0 && word[after[i]][0] === rule.right)) continue;
        const seen = [word[i].slice(1), rule.left === undefined ? undefined : word[before[i]].slice(1), rule.right === undefined ? undefined : word[after[i]].slice(1)];
        if (rule.when && !rule.when(...seen)) continue;
        if (rule.contexts > most) { fit = []; most = rule.contexts; }
        fit.push({ rule, seen });
      }
      if (fit.length === 0) { next.push(word[i]); nextIds.push(ids[i]); } else {
        let chosen = fit[0];
        if (fit.length > 1) {
          let at = R(name, 'rule', ids[i]) * fit.reduce((sum, f) => sum + f.rule.weight, 0);
          chosen = fit.find((f) => (at -= f.rule.weight) < 0) || fit[fit.length - 1];
        }
        const { rule, seen } = chosen;
        const grown = rule.fixed ? rule.fixed.map((m) => m.slice()) : wordOf('lsystem', `rule ${rule.n}'s to`, rule.to(...seen));
        for (let k = 0; k < grown.length; k++) { next.push(grown[k]); nextIds.push(child(ids[i], k)); }
      }
      long(next.length, step);
    }
    word = next; ids = nextIds;
  }
  return word;
}

// How far a heading turns towards a pull [tx, ty]: the pull's length times the
// sine of the angle between them, never past it.
function bend(pull, heading) {
  if (!isPoint(pull)) throw new TypeError('turtle: tropism must be, or return, a finite [x, y] pull');
  const strength = Math.hypot(pull[0], pull[1]);
  if (strength === 0) return 0;
  const to = Math.atan2(pull[1], pull[0]) - heading, gap = Math.atan2(Math.sin(to), Math.cos(to)), by = strength * Math.sin(gap);
  return Math.sign(by) * Math.min(Math.abs(by), Math.abs(gap));
}

// How many clearances of drawing must lie between two segments before their
// nearness counts: less than that, they are near only by how they were drawn.
const KIN = 6;

// Two measures this close, as a share, are equal. Engines round sine and cosine
// differently, and a regular drawing puts lines exactly one clearance apart.
const TIE = 1e-9;

// The segments kept so far, in square cells, and whether one more collides.
function crowd(lines, clearance) {
  let longest = 0, sum = 0;
  for (const s of lines) { longest = Math.max(longest, s.length); sum += s.length; }
  const size = Math.max(clearance, longest / 8, 2 * sum / Math.max(1, lines.length)) || 1;
  const cells = new Map(), asked = new Int32Array(lines.length).fill(-1);
  const cover = ({ a, b }, pad) => {
    const keys = [];
    for (let j = Math.floor((Math.min(a[1], b[1]) - pad) / size); j <= Math.floor((Math.max(a[1], b[1]) + pad) / size); j++) {
      for (let i = Math.floor((Math.min(a[0], b[0]) - pad) / size); i <= Math.floor((Math.max(a[0], b[0]) + pad) / size); i++) keys.push(`${i},${j}`);
    }
    return keys;
  };
  // How much drawing lies between point p on line k and point q on line j,
  // counted until it passes `far`. A line always comes before the ones drawn
  // on from it, and the walk back ends on j itself only where k grew from j.
  const drawn = (k, j, p, q, far) => {
    let x = k, y = j, total = 0;
    while (x !== y && total <= far) {
      if (x > y) { if (x !== k) total += lines[x].length; x = lines[x].up; } else { if (y !== j) total += lines[y].length; y = lines[y].up; }
    }
    return total + distance(p, lines[k].a) + distance(q, x === j ? lines[j].b : lines[j].a);
  };
  const near = clearance * (1 - TIE), far = KIN * clearance * (1 + TIE);
  const collide = (k, j) => {
    const s = lines[k], t = lines[j];
    if (s.from === t.from || s.from === t.to) {
      // They share a point by how they were drawn: they collide only when one lies back along the other.
      const flip = s.from === t.from ? 1 : -1, ax = s.b[0] - s.a[0], ay = s.b[1] - s.a[1], bx = (t.b[0] - t.a[0]) * flip, by = (t.b[1] - t.a[1]) * flip;
      return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) < 1e-9;
    }
    const touch = TIE * s.length;
    if (!boxesMeet(s.a, s.b, t.a, t.b, Math.max(clearance, touch))) return false;
    if (segmentIntersection(s.a, s.b, t.a, t.b)) return true;
    return nearPairs(s.a, s.b, t.a, t.b).some(([apart, p, q]) => apart <= touch || (apart < near && drawn(k, j, p, q, far) > far));
  };
  return {
    meets(k) {
      // Padded by the touch distance too, so a touch on a cell's edge is found.
      for (const key of cover(lines[k], Math.max(clearance, TIE * lines[k].length))) {
        for (const j of cells.get(key) || []) {
          if (asked[j] === k) continue;
          asked[j] = k;
          if (collide(k, j)) return true;
        }
      }
      return false;
    },
    add(k) {
      for (const key of cover(lines[k], 0)) {
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(k);
      }
    },
  };
}

/**
 * The lines a turtle draws as it reads a word, such as `lsystem` returns, in
 * the plane. A `draw` symbol (default 'F') draws, and a `move` symbol
 * (default 'f') moves without drawing, by the module's number or `step`
 * (default 10); '+' turns left on the canvas and '-' right, by the module's
 * number in radians or `angle` (default a quarter turn); '|' turns about;
 * ['!', w] sets the width of what follows (starts at `width`, 1); '[' and ']'
 * keep and return to a place. Other symbols do nothing. It starts at `start`
 * (default [0, 0]) facing `heading` radians (default up the canvas).
 * `tropism`, a pull [x, y] or a function (x, y) returning one, bends the
 * heading towards it after each line drawn. Pruning cuts a line and all that
 * is drawn on from it: where `free(x, y)` refuses its far end, and, when
 * `clearance` is given, where it crosses or touches a kept line, or comes
 * nearer than `clearance` to a place on one more than six clearances of
 * drawing away.
 * Lines nearer the start are settled first. Returns
 * `{ points, parent, width, pruned }`: draw each point to its parent (-1
 * starts a line); `width` is that of the line ending there; `pruned` counts
 * the cuts.
 */
function turtle(word, opt = {}) {
  const { start = [0, 0], heading = -Math.PI / 2, step = 10, angle = Math.PI / 2, width = 1, draw = 'F', move = 'f', tropism, clearance, free } = opt;
  if (!isPoint(start)) throw new TypeError('turtle: start must be a finite [x, y] point');
  if (!Number.isFinite(heading) || !Number.isFinite(angle)) throw new RangeError('turtle: heading and angle must be finite radians');
  if (!(step > 0 && Number.isFinite(step) && width > 0 && Number.isFinite(width))) throw new RangeError('turtle: step and width must be over 0');
  if (clearance !== undefined && !(clearance >= 0 && Number.isFinite(clearance))) throw new RangeError(`turtle: clearance must be a distance of 0 or more, got ${clearance}`);
  if (free !== undefined && typeof free !== 'function') throw new TypeError('turtle: free must be a function (x, y)');
  const draws = new Set(draw), moves = new Set(move), lines = [], stack = [];
  let [x, y] = start, h = heading, w = width, node = -1, up = -1, nodes = 0;
  for (const [symbol, value] of wordOf('turtle', 'word', word)) {
    if (draws.has(symbol) || moves.has(symbol)) {
      const length = value === undefined ? step : value;
      if (!(length >= 0)) throw new RangeError(`turtle: a length must be 0 or more, got ${length} for ${symbol}`);
      if (length === 0) continue;
      const a = [x, y];
      x += Math.cos(h) * length; y += Math.sin(h) * length;
      if (moves.has(symbol)) { node = -1; continue; }
      if (node < 0) node = nodes++;
      lines.push({ a, b: [x, y], length, up, from: node, to: nodes, width: w, hops: up < 0 ? 0 : lines[up].hops + 1 });
      up = lines.length - 1; node = nodes++;
      if (tropism !== undefined) h += bend(typeof tropism === 'function' ? tropism(x, y) : tropism, h);
    } else if (symbol === '+') h -= value === undefined ? angle : value;
    else if (symbol === '-') h += value === undefined ? angle : value;
    else if (symbol === '|') h += Math.PI;
    else if (symbol === '!') {
      if (!(value > 0)) throw new RangeError("turtle: '!' needs a width over 0, such as ['!', 2]");
      w = value;
    } else if (symbol === '[') {
      if (node < 0) node = nodes++;
      stack.push([x, y, h, w, node, up]);
    } else if (symbol === ']') [x, y, h, w, node, up] = stack.pop();
  }
  const keep = new Uint8Array(lines.length), near = clearance === undefined ? null : crowd(lines, clearance), order = lines.map((_, k) => k);
  if (near || free) order.sort((a, b) => lines[a].hops - lines[b].hops || a - b);
  let pruned = 0;
  for (const k of order) {
    const s = lines[k];
    if (s.up >= 0 && !keep[s.up]) continue;
    if ((free && !free(s.b[0], s.b[1])) || (near && near.meets(k))) { pruned++; continue; }
    keep[k] = 1;
    if (near) near.add(k);
  }
  const points = [], parent = [], widths = [], placed = new Map();
  lines.forEach((s, k) => {
    if (!keep[k]) return;
    if (!placed.has(s.from)) { placed.set(s.from, points.length); points.push(s.a); parent.push(-1); widths.push(s.width); }
    parent.push(placed.get(s.from)); placed.set(s.to, points.length); points.push(s.b); widths.push(s.width);
  });
  return { points, parent, width: widths, pruned };
}

/**
 * A line that folds as it lengthens (differential growth). From `path`, open
 * or `closed`, each of `rounds` (default 200) moves every point: its two
 * neighbours hold it `edge` away and draw it to their middle by `stiffness`
 * (default 0.15), and every other point within `radius` (default three
 * edges) pushes it by `repel` (default 0.15). Then a point closer than half
 * an edge to the one before it is taken out, a piece longer than one and a
 * half edges is halved, and a piece of an edge or more is halved with the
 * chance `rate` (default 0.02), a number or a function (x, y) of its middle,
 * so the line grows faster in some places than in others. The ends of an
 * open line stay put. A move that would make the line cross itself is not
 * made, so a line that starts uncrossed stays so; the push holds folds
 * apart but promises no least distance. `free(x, y)` false refuses a move.
 * It ends early at `limit` points (default 5000). Returns the points; a
 * closed line's first point is not repeated.
 */
function differential(R, path, opt = {}) {
  const { edge, radius = edge * 3, rounds = 200, closed = false, rate = 0.02, repel = 0.15, stiffness = 0.15, free, limit = 5000, name = 'differential' } = opt;
  seeded('differential', R, name);
  const least = closed ? 3 : 2;
  if (!Array.isArray(path) || path.length < least || !path.every(isPoint)) throw new TypeError(`differential: path must be a list of at least ${least} finite [x, y] points`);
  if (!(edge > 0 && Number.isFinite(edge))) throw new RangeError(`differential: edge must be a distance over 0, got ${edge}`);
  if (!(radius >= edge && Number.isFinite(radius))) throw new RangeError(`differential: radius must be at least the edge, got ${radius}`);
  whole('differential', 'rounds', rounds, 0, 10000);
  whole('differential', 'limit', limit, least, 50000);
  if (typeof rate !== 'function') within('differential', 'rate', rate, 0, 1);
  within('differential', 'repel', repel, 0, 1);
  within('differential', 'stiffness', stiffness, 0, 1);
  if (free !== undefined && typeof free !== 'function') throw new TypeError('differential: free must be a function (x, y)');
  const rateAt = typeof rate !== 'function' ? () => rate : (p) => {
    const v = rate(p[0], p[1]);
    if (!Number.isFinite(v)) throw new TypeError('differential: rate must return a finite number');
    return v;
  };
  let line = [];
  const sides = closed ? path.length : path.length - 1;
  for (let i = 0; i < sides; i++) {
    const a = path[i], b = path[(i + 1) % path.length], length = distance(a, b);
    if (length === 0) throw new RangeError(`differential: path points ${i} and ${(i + 1) % path.length} are the same`);
    const pieces = length > 1.5 * edge ? Math.ceil(length / edge) : 1;
    if (line.length + pieces > limit) throw new RangeError(`differential: the path alone needs more than ${limit} points at edge ${edge}; give a longer edge, or raise limit, up to 50000`);
    for (let k = 0; k < pieces; k++) line.push([a[0] + (b[0] - a[0]) * k / pieces, a[1] + (b[1] - a[1]) * k / pieces]);
  }
  if (!closed) line.push([...path[path.length - 1]]);
  if (line.length > limit) throw new RangeError(`differential: the path alone needs more than ${limit} points at edge ${edge}; give a longer edge, or raise limit, up to 50000`);
  let ids = line.map((_, i) => i), born = line.length;
  const cap = 0.2 * edge;
  for (let round = 0; round < rounds && line.length < limit; round++) {
    const n = line.length, at = line, old = at.slice(), index = pointIndex(old);
    const back = Int32Array.from(old, (_, i) => (i > 0 ? i - 1 : closed ? n - 1 : -1)), ahead = Int32Array.from(old, (_, i) => (i < n - 1 ? i + 1 : closed ? 0 : -1));
    let longest = 1.5 * edge;
    for (let i = 0; i < n; i++) if (ahead[i] >= 0) longest = Math.max(longest, distance(old[i], old[ahead[i]]));
    // Far enough that any edge a move or a removal could cross has an end among a point's near ones.
    const reach = Math.max(radius, 1.5 * longest + 5 * cap);
    const around = old.map((p) => index.within(p, reach));
    const target = old.map((p, i) => {
      const a = back[i], b = ahead[i];
      if (a < 0 || b < 0) return null;
      let fx = ((old[a][0] + old[b][0]) / 2 - p[0]) * stiffness, fy = ((old[a][1] + old[b][1]) / 2 - p[1]) * stiffness;
      for (const j of [a, b]) {
        const dx = old[j][0] - p[0], dy = old[j][1] - p[1], d = Math.hypot(dx, dy);
        if (d > 0) { fx += dx * 0.25 * (d - edge) / d; fy += dy * 0.25 * (d - edge) / d; }
      }
      for (const j of around[i]) {
        if (j === i || j === a || j === b) continue;
        const dx = p[0] - old[j][0], dy = p[1] - old[j][1], d = Math.hypot(dx, dy);
        if (d > 0 && d < radius) { fx += dx * repel * (radius - d) / d; fy += dy * repel * (radius - d) / d; }
      }
      const key = child(ids[i], round);
      fx += (R(name, 'x', key) - 0.5) * 0.02 * edge; fy += (R(name, 'y', key) - 0.5) * 0.02 * edge;
      const size = Math.hypot(fx, fy), k = size > cap ? cap / size : 1;
      return [p[0] + fx * k, p[1] + fy * k];
    });
    const gone = new Uint8Array(n);
    // Whether point i's two edges may give way to `fresh`, each [end, place, end, place].
    const fits = (i, fresh) => {
      for (const c of around[i]) {
        for (const from of [c, back[c]]) {
          if (from < 0 || gone[from]) continue;
          const to = ahead[from];
          if (to < 0 || from === i || to === i) continue;
          const e = at[from], f = at[to];
          for (const [m, u, q, v] of fresh) {
            if (from === m || to === m || from === q || to === q || !boxesMeet(u, v, e, f, 0)) continue;
            if (segmentIntersection(u, v, e, f)) return false;
          }
        }
      }
      return true;
    };
    for (let i = 0; i < n; i++) {
      const p = target[i];
      if (!p || (free && !free(p[0], p[1]))) continue;
      if (fits(i, [[back[i], at[back[i]], i, p], [i, p, ahead[i], at[ahead[i]]]])) at[i] = p;
    }
    let live = n;
    for (let i = 0; i < n; i++) {
      const a = back[i], b = ahead[i];
      if (a < 0 || b < 0 || live <= least || distance(at[a], at[i]) >= 0.5 * edge || distance(at[a], at[b]) > 1.5 * edge) continue;
      if (!fits(i, [[a, at[a], b, at[b]]])) continue;
      ahead[a] = b; back[b] = a; gone[i] = 1; live--;
    }
    const next = [], nextIds = [];
    for (let i = gone.indexOf(0), k = 0, spare = limit - live; k < live; i = ahead[i], k++) {
      next.push(at[i]); nextIds.push(ids[i]);
      const j = ahead[i];
      if (j < 0 || spare <= 0) continue;
      const length = distance(at[i], at[j]), middle = [(at[i][0] + at[j][0]) / 2, (at[i][1] + at[j][1]) / 2];
      if (length > 1.5 * edge || (length >= edge && R(name, 'grow', child(ids[i], round)) < rateAt(middle))) { next.push(middle); nextIds.push(born++); spare--; }
    }
    line = next; ids = nextIds;
  }
  return line;
}

// The most cells, and cells times rounds, one reaction may take.
const GRID = 2 ** 22, WORK = 2 ** 31;

// From each cell: east, south, and the two diagonals below.
const LINKS = [[1, 0], [0, 1], [1, 1], [-1, 1]];

/**
 * Two substances, u and v, feeding on each other over a w x h grid until they
 * settle into spots, stripes or mazes (Gray-Scott reaction-diffusion, as
 * Pearson 1993 maps it): each of `rounds` (default 4000), they spread by
 * `du` and `dv` (defaults 0.16 and 0.08, at most 0.2), u turns into v where
 * they meet, u is fed in at `feed` (default 0.037) and v taken out at
 * `feed + kill` (`kill` default 0.06). `anisotropy` (0 to 0.8, default 0)
 * slows spreading across `direction` (radians from the x axis, y down) by
 * that share, so shapes lengthen along it. `feed`, `kill` and `direction`
 * are each a number, a map of this size or a function (x, y) of a cell.
 * u starts 1 and v 0, with v put in where `start`, a map or a function, is
 * 0.5 or more, or by default in small squares `R` places. `wrap` joins
 * opposite sides, for a tile; otherwise nothing crosses a side. Returns
 * `{ u, v }`, two maps as `core/maps.js` makes them;
 * `isolines(v.data, w - 1, h - 1, level)` outlines the shapes, in cells.
 */
function grayScott(R, w, h, opt = {}) {
  const { rounds = 4000, feed = 0.037, kill = 0.06, du = 0.16, dv = 0.08, anisotropy = 0, direction = 0, wrap = false, start, name = 'grayScott' } = opt;
  seeded('grayScott', R, name);
  if (!(Number.isInteger(w) && w >= 3 && Number.isInteger(h) && h >= 3 && w * h <= GRID)) {
    throw new RangeError(`grayScott: w and h must be whole numbers of cells, 3 or more, with at most ${GRID} cells in all, got ${w} x ${h}`);
  }
  whole('grayScott', 'rounds', rounds, 0, 100000);
  const n = w * h;
  if (n * rounds > WORK) throw new RangeError(`grayScott: ${w} x ${h} cells for ${rounds} rounds is over ${WORK} cell rounds; take fewer cells or rounds`);
  // Past about 0.22 a step overshoots, and neighbouring cells turn to noise.
  for (const [what, v] of [['du', du], ['dv', dv]]) if (!(v > 0 && v <= 0.2)) throw new RangeError(`grayScott: ${what} must be over 0 and at most 0.2, got ${v}`);
  within('grayScott', 'anisotropy', anisotropy, 0, 0.8);
  if (typeof wrap !== 'boolean') throw new TypeError(`grayScott: wrap must be true or false, got ${typeof wrap}`);
  const spread = (what, v, least, most) => {
    const map = v && v.data instanceof Float32Array && v.w === w && v.h === h && v.data.length === n;
    if (!map && typeof v !== 'number' && typeof v !== 'function') throw new TypeError(`grayScott: ${what} must be a number, a ${w} x ${h} map or a function (x, y)`);
    const out = new Float64Array(n);
    for (let p = 0; p < n; p++) {
      out[p] = map ? v.data[p] : typeof v === 'number' ? v : v(p % w, Math.floor(p / w));
      if (!(Number.isFinite(out[p]) && out[p] >= least && out[p] <= most)) throw new RangeError(`grayScott: ${what} must be a number from ${least} to ${most} in every cell, got ${out[p]}`);
    }
    return out;
  };
  const F = spread('feed', feed, 0, 1), K = spread('kill', kill, 0, 1);
  const angle = spread('direction', direction, -Number.MAX_VALUE, Number.MAX_VALUE);
  // How strongly each cell spreads along its four links: the tensor that is 1
  // along the direction and 1 - anisotropy across it. No weight is negative
  // while anisotropy stays at 0.8 or under.
  const own = LINKS.map(() => new Float64Array(n));
  for (let p = 0; p < n; p++) {
    const c = Math.cos(angle[p]), s = Math.sin(angle[p]), across = 1 - anisotropy;
    const xx = c * c + across * s * s, yy = s * s + across * c * c, xy = anisotropy === 0 ? 0 : anisotropy * s * c;
    own[0][p] = xx - Math.abs(xy); own[1][p] = yy - Math.abs(xy); own[2][p] = Math.max(0, xy); own[3][p] = Math.max(0, -xy);
  }
  // Each link once, so what leaves one cell enters the other.
  const from = new Int32Array(4 * n), into = new Int32Array(4 * n), weight = new Float64Array(4 * n);
  let links = 0;
  LINKS.forEach(([dx, dy], k) => {
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        if (!wrap && (x + dx < 0 || x + dx >= w || y + dy >= h)) continue;
        const q = ((y + dy) % h) * w + (x + dx + w) % w, mean = (own[k][p] + own[k][q]) / 2;
        if (mean > 0) { from[links] = p; into[links] = q; weight[links] = mean; links++; }
      }
    }
  });
  const put = new Uint8Array(n);
  if (start === undefined) {
    // A square under 5 cells across mostly dies out before it can spread.
    const patches = Math.max(1, Math.round(n / 2000)), r = Math.max(3, Math.round(Math.min(w, h) / 40));
    for (let i = 0; i < patches; i++) {
      const cx = Math.floor(R(name, 'patch x', i) * w), cy = Math.floor(R(name, 'patch y', i) * h);
      for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) put[y * w + x] = 1;
    }
  } else {
    const level = spread('start', typeof start === 'function' ? (x, y) => Number(start(x, y)) : start, -Number.MAX_VALUE, Number.MAX_VALUE);
    for (let p = 0; p < n; p++) put[p] = level[p] >= 0.5 ? 1 : 0;
  }
  const U = new Float64Array(n).fill(1), V = new Float64Array(n), lu = new Float64Array(n), lv = new Float64Array(n);
  for (let p = 0; p < n; p++) if (put[p]) { U[p] = 0.5; V[p] = 0.25 + (R(name, 'noise', p) - 0.5) * 0.02; }
  const hold = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  for (let round = 0; round < rounds; round++) {
    lu.fill(0); lv.fill(0);
    for (let l = 0; l < links; l++) {
      const p = from[l], q = into[l], k = weight[l], a = k * (U[q] - U[p]), b = k * (V[q] - V[p]);
      lu[p] += a; lu[q] -= a; lv[p] += b; lv[q] -= b;
    }
    for (let p = 0; p < n; p++) {
      const u = U[p], v = V[p], met = u * v * v;
      U[p] = hold(u + du * lu[p] - met + F[p] * (1 - u));
      V[p] = hold(v + dv * lv[p] + met - (F[p] + K[p]) * v);
    }
  }
  return { u: { w, h, data: Float32Array.from(U) }, v: { w, h, data: Float32Array.from(V) } };
}

module.exports = { stipple, colonise, lsystem, turtle, differential, grayScott };
