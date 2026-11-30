// Growth by rule (core/grow.js): tone as dots, lines that branch towards what
// attracts them, rewritten words and their turtle lines, a line that folds as
// it lengthens, and reaction-diffusion.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stipple, colonise, lsystem, turtle, differential, grayScott } = require('../core/grow.js');
const { rng } = require('../core/rand.js');
const { segmentIntersection, closestPointOnSegment, ring } = require('../core/geom.js');
const { isolines } = require('../core/field.js');
const { levels } = require('../core/maps.js');

const spell = (word) => word.map((m) => m[0]).join('');
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
// Compared as text or bytes, so a failure prints one line and not two long lists.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const bytes = (map) => Buffer.from(map.data.buffer, map.data.byteOffset, map.data.byteLength);

// Every pair of a turtle's lines that should not both have been kept, found
// from the returned tree alone: they cross or retrace, or come nearer than
// `clearance` at places more than six clearances apart along the tree.
function collisions({ points, parent }, clearance) {
  const lines = [], along = [];
  points.forEach((p, i) => {
    along.push(parent[i] < 0 ? 0 : along[parent[i]] + apart(points[parent[i]], p));
    if (parent[i] >= 0) lines.push([parent[i], i]);
  });
  const nodes = (a, b) => {
    let u = a, v = b;
    while (u !== v) if (u > v) u = parent[u]; else v = parent[v];
    return along[a] + along[b] - 2 * along[u];
  };
  const tree = (s, p, t, q) => Math.min(...s.flatMap((i) => t.map((j) => apart(p, points[i]) + nodes(i, j) + apart(points[j], q))));
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const s = lines[i], t = lines[j], [a, b, c, d] = [...s, ...t].map((n) => points[n]);
      const hit = segmentIntersection(a, b, c, d);
      if (s.some((n) => t.includes(n))) {
        if (hit && hit.type === 'overlap') found.push(`${i} retraces ${j}`);
        continue;
      }
      if (hit) { found.push(`${i} meets ${j}`); continue; }
      const pairs = [a, b].map((p) => [p, closestPointOnSegment(p, c, d).point])
        .concat([c, d].map((q) => [closestPointOnSegment(q, a, b).point, q]));
      // A gap of rounding size is a touch.
      if (pairs.some(([p, q]) => apart(p, q) < 1e-10)) found.push(`${i} touches ${j}`);
      else if (pairs.some(([p, q]) => apart(p, q) < clearance - 1e-6 && tree(s, p, t, q) > 6 * clearance + 1e-6)) found.push(`${i} crowds ${j}`);
    }
  }
  return found;
}

// How many edges of a line that share no point meet, by trying every pair.
function selfMeetings(line, closed) {
  const n = line.length, edges = closed ? n : n - 1;
  let found = 0;
  for (let i = 0; i < edges; i++) {
    for (let j = i + 2; j < edges; j++) {
      if (closed && i === 0 && j === edges - 1) continue;
      if (segmentIntersection(line[i], line[(i + 1) % n], line[j], line[(j + 1) % n])) found++;
    }
  }
  return found;
}

test('stipple crowds its dots where the tone is high, keeps them apart, and stays in bounds', () => {
  const tone = (x) => (x < 100 ? 0.9 : 0.1), bounds = [0, 0, 200, 100];
  const dots = stipple(rng(3), tone, bounds, 600);
  assert.equal(dots.length, 600);
  const left = dots.filter(([x]) => x < 100).length;
  assert.ok(left > 480 && left < 580, `${left} of 600 dots on the side that takes nine times the ink`);
  assert.ok(dots.every(([x, y]) => x >= 0 && x <= 200 && y >= 0 && y <= 100));
  // Relaxed dots sit apart: the nearest neighbour on the dark side is never very close.
  const dark = dots.filter(([x]) => x < 90);
  let closest = Infinity;
  for (let i = 0; i < dark.length; i++) for (let j = i + 1; j < dark.length; j++) closest = Math.min(closest, Math.hypot(dark[i][0] - dark[j][0], dark[i][1] - dark[j][1]));
  const raw = stipple(rng(3), tone, bounds, 600, { rounds: 0 }).filter(([x]) => x < 90);
  let rawClosest = Infinity;
  for (let i = 0; i < raw.length; i++) for (let j = i + 1; j < raw.length; j++) rawClosest = Math.min(rawClosest, Math.hypot(raw[i][0] - raw[j][0], raw[i][1] - raw[j][1]));
  assert.ok(closest > 2 && closest > rawClosest * 3, `relaxing spreads the dots: nearest ${closest} against ${rawClosest}`);
  assert.deepEqual(stipple(rng(3), tone, bounds, 600), dots, 'the same seed gives the same dots');
  assert.notDeepEqual(stipple(rng(4), tone, bounds, 600), dots);
  assert.deepEqual(stipple(rng(1), () => 0, bounds, 10), [], 'no tone, no dots');
  assert.throws(() => stipple(rng(1), tone, [0, 0, 0, 1], 5), /stipple: bounds must be finite \[x0, y0, x1, y1\] with x1 > x0 and y1 > y0/);
  assert.throws(() => stipple(rng(1), tone, bounds, 0), /stipple: n must be a whole number of dots from 1 to 200000, got 0/);
  assert.throws(() => stipple(rng(1), 0.5, bounds, 5), /stipple: tone must be a function/);
});

test('colonise grows from its roots towards the attractors, one step at a time, thicker where it carries more', () => {
  const R = rng(2), attractors = Array.from({ length: 400 }, (_, i) => [R('a', 'x', i) * 200 - 100, -40 - R('a', 'y', i) * 160]);
  const grown = colonise(attractors, [[0, 0]], { step: 4, reach: 60 });
  const { points, parent, width } = grown;
  assert.ok(points.length > 150, `${points.length} points grown`);
  assert.equal(parent[0], -1);
  for (let i = 1; i < points.length; i++) {
    assert.ok(parent[i] >= 0 && parent[i] < i, 'every point grows from an earlier one');
    assert.ok(Math.abs(Math.hypot(points[i][0] - points[parent[i]][0], points[i][1] - points[parent[i]][1]) - 4) < 1e-9, 'one step long');
    assert.ok(width[parent[i]] >= width[i] - 1e-12, 'a stem is at least as thick as each branch it carries');
  }
  const children = points.map(() => 0);
  parent.forEach((p) => { if (p >= 0) children[p]++; });
  assert.ok(children.filter((c) => c > 1).length > 10, 'it branches');
  assert.ok(children.every((c, i) => c > 0 || width[i] === 1), 'a tip has the tip width');
  assert.equal(Math.max(...width), width[0], 'the root is the thickest');
  assert.ok(Math.min(...points.map((p) => p[1])) < -150 && points.every((p) => p[1] <= 4), 'it climbed into the cloud and not away from it');
  assert.deepEqual(colonise(attractors, [[0, 0]], { step: 4, reach: 60 }), grown);
  assert.deepEqual(colonise([], [[0, 0]], { step: 4 }).points, [[0, 0]], 'nothing to reach for, nothing grown');
  assert.equal(colonise([[1000, 0]], [[0, 0]], { step: 4 }).points.length, 1, 'an attractor out of reach pulls nothing');
  // A row of attractors is followed.
  const row = colonise(Array.from({ length: 30 }, (_, i) => [10 + i * 6, 0]), [[0, 0]], { step: 3 });
  assert.ok(Math.max(...row.points.map((p) => p[0])) > 160 && row.points.every((p) => Math.abs(p[1]) < 1e-9));
  assert.throws(() => colonise(attractors, [], { step: 4 }), /colonise: needs at least one root/);
  assert.throws(() => colonise(attractors, [[0, 0]], {}), /colonise: step must be a distance over 0, got undefined/);
  assert.throws(() => colonise([[0]], [[0, 0]], { step: 1 }), /colonise: attractors must be a list of finite \[x, y\] points/);
});

test('lsystem rewrites every module at once, with numbers and guards', () => {
  // Lindenmayer's algae: A -> AB, B -> A, whose lengths are the Fibonacci numbers.
  const algae = [{ of: 'A', to: 'AB' }, { of: 'B', to: 'A' }];
  assert.equal(spell(lsystem(rng(1), 'A', algae, 5)), 'ABAABABAABAAB');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => lsystem(rng(1), 'A', algae, n).length), [1, 2, 3, 5, 8, 13, 21, 34]);
  const counted = [{ of: 'A', when: ([n]) => n < 4, to: ([n]) => [['F', n], ['A', n + 1]] }];
  assert.deepEqual(lsystem(rng(1), [['A', 1]], counted, 10), [['F', 1], ['F', 2], ['F', 3], ['A', 4]]);
  const passed = [{ of: 'a', left: 'b', right: 'c', to: (p, l, r) => [['s', p[0] + 10 * l[0] + 100 * r[0]]] }];
  assert.deepEqual(lsystem(rng(1), [['b', 2], ['a', 1], ['c', 3]], passed, 1)[1], ['s', 321]);
  const axiom = [['F', 5]], kept = lsystem(rng(1), axiom, [], 3);
  kept[0][1] = 9;
  assert.equal(axiom[0][1], 5, 'the word returned is its own copy');
  assert.deepEqual(lsystem(rng(1), '', algae, 5), []);
});

test('lsystem contexts read along a branch, and the rule naming most of them wins', () => {
  const R = rng(1);
  assert.equal(spell(lsystem(R, 'baaaa', [{ of: 'a', left: 'b', to: 'b' }, { of: 'b', to: 'a' }], 3)), 'aaaba', 'a signal moves one place a step');
  assert.equal(spell(lsystem(R, 'aaaab', [{ of: 'a', right: 'b', to: 'b' }, { of: 'b', to: 'a' }], 2)), 'aabaa', 'and the other way by its right');
  // The signal climbs into each side branch and past it, never from a branch back into the stem.
  const climb = [{ of: 'a', left: 'b', to: 'b' }];
  assert.deepEqual([1, 2, 3].map((n) => spell(lsystem(R, 'ba[+a]a[-a]a', climb, n, { ignore: '+-' }))), ['bb[+a]a[-a]a', 'bb[+b]b[-a]a', 'bb[+b]b[-b]b']);
  assert.equal(spell(lsystem(R, 'a[b]a', [{ of: 'a', right: 'b', to: 'x' }], 1)), 'a[b]a', 'a side branch is not the right');
  const ranked = [{ of: 'a', to: 'x' }, { of: 'a', left: 'b', to: 'y' }, { of: 'a', left: 'b', right: 'c', to: 'z' }];
  assert.equal(spell(lsystem(R, 'a ba bac', ranked, 1)), 'xbybzc');
});

test('lsystem picks among fitting rules by weight, by seed and by where a module came from', () => {
  const rules = [{ of: 'A', to: 'F', weight: 1 }, { of: 'A', to: 'G', weight: 3 }];
  const word = spell(lsystem(rng(7), 'A'.repeat(4000), rules, 1));
  const heavy = [...word].filter((c) => c === 'G').length;
  assert.ok(heavy > 2880 && heavy < 3120, `${heavy} of 4000 took the rule three times as heavy`);
  assert.equal(spell(lsystem(rng(7), 'A'.repeat(4000), rules, 1)), word);
  assert.notEqual(spell(lsystem(rng(8), 'A'.repeat(4000), rules, 1)), word);
  // What one module grows into does not shift the choices made on another.
  const other = [{ of: 'Q', to: 'QQ' }, { of: 'Q', to: 'Qa' }, { of: 'Q', to: 'bQ' }];
  const short = spell(lsystem(rng(5), 'PQ', [{ of: 'P', to: 'p' }, ...other], 5));
  const long = spell(lsystem(rng(5), 'PQ', [{ of: 'P', to: 'pppppp' }, ...other], 5));
  assert.equal(long.slice(6), short.slice(1));
});

test('lsystem refuses what it cannot read', () => {
  const R = rng(1);
  assert.throws(() => lsystem(R, 'F', [{ of: 'F', to: 'FF' }], 20, { limit: 1000 }), /lsystem: the word passed 1000 modules at step 10 of 20; take fewer steps, or raise limit, up to 2000000/);
  assert.throws(() => lsystem(R, 'F[F', [], 1), /lsystem: axiom has a '\[' or '\]' with no partner/);
  assert.throws(() => lsystem(R, 'F', [{ of: 'F', to: 'F]' }], 1), /lsystem: rule 0's to has a '\[' or '\]' with no partner/);
  assert.throws(() => lsystem(R, 'F', [{ of: 'F', to: () => [['F', NaN]] }], 1), /lsystem: rule 0's to holds \[F, NaN\]/);
  assert.throws(() => lsystem(R, 'F', [{ of: 'FF', to: '[', left: ']' }], 1), /lsystem: rule 0 needs of, and any left or right/);
  assert.throws(() => lsystem(R, 'F', [{ of: 'F', to: 'F', weight: 0 }], 1), /lsystem: rule 0's weight must be over 0, got 0/);
  assert.throws(() => lsystem(R, 'F', [], 1.5), /lsystem: steps must be a whole number from 0 to 1000, got 1.5/);
  assert.throws(() => lsystem(7, 'F', [], 1), /lsystem: R must be the function rng\(seed\) returns/);
});

// Whether a turtle's points are these, to rounding.
const at = (points, expected) => points.length === expected.length && points.every((p, i) => apart(p, expected[i]) < 1e-9);

test('turtle draws a word as lines, with turns, branches, moves and widths', () => {
  const square = turtle('F+F+F', { step: 10 });
  assert.ok(at(square.points, [[0, 0], [0, -10], [-10, -10], [-10, 0]]), `up, then left twice: ${JSON.stringify(square.points)}`);
  assert.deepEqual(square.parent, [-1, 0, 1, 2]);
  assert.equal(square.pruned, 0);
  const forked = turtle('F[+F]F', { step: 10 });
  assert.ok(at(forked.points, [[0, 0], [0, -10], [-10, -10], [0, -20]]));
  assert.deepEqual(forked.parent, [-1, 0, 1, 1]);
  const gapped = turtle('FfF', { step: 10 });
  assert.ok(at(gapped.points, [[0, 0], [0, -10], [0, -20], [0, -30]]));
  assert.deepEqual(gapped.parent, [-1, 0, -1, 2]);
  assert.deepEqual(turtle([['!', 3], 'F', ['!', 1], 'F']).width, [3, 3, 1]);
  assert.ok(at(turtle([['G', 4], ['-', Math.PI / 2], ['G', 6]], { draw: 'G', start: [1, 1], heading: 0 }).points, [[1, 1], [5, 1], [5, 7]]));
  assert.deepEqual(turtle(''), { points: [], parent: [], width: [], pruned: 0 });
  assert.throws(() => turtle('F', { clearance: -1 }), /turtle: clearance must be a distance of 0 or more, got -1/);
  assert.throws(() => turtle([['!', 0]]), /turtle: '!' needs a width over 0/);
  assert.throws(() => turtle([['F', -2]]), /turtle: a length must be 0 or more, got -2 for F/);
  assert.throws(() => turtle(']['), /turtle: word has a '\[' or '\]' with no partner/);
});

test('turtle tropism bends each next line towards the pull and never past it', () => {
  const headings = ({ points, parent }) => points.map((p, i) => (parent[i] < 0 ? null : Math.atan2(p[1] - points[parent[i]][1], p[0] - points[parent[i]][0]))).slice(1);
  // A pull square to the heading turns it by the pull's own length; after that, by its sine of what is left.
  const [a, b, c] = headings(turtle('FFF', { tropism: [0.2, 0] }));
  assert.ok(Math.abs(a + Math.PI / 2) < 1e-9 && Math.abs(b - a - 0.2) < 1e-9 && Math.abs(c - b - 0.2 * Math.cos(0.2)) < 1e-9, `${a} ${b} ${c}`);
  const hard = headings(turtle('FFF', { tropism: () => [100, 0] }));
  assert.ok(Math.abs(hard[1]) < 1e-9 && Math.abs(hard[2]) < 1e-9, `${hard}`);
  assert.throws(() => turtle('FF', { tropism: [1] }), /turtle: tropism must be, or return, a finite \[x, y\] pull/);
});

test('turtle pruning leaves no lines that cross, retrace or crowd, and cuts what grew from a cut', () => {
  const dense = lsystem(rng(1), 'F', [{ of: 'F', to: 'FF-[-F+F+F]+[+F-F-F]' }], 4), opt = { step: 3, angle: 0.45 };
  assert.equal(turtle(dense, opt).parent.filter((p) => p >= 0).length, 4096);
  assert.ok(collisions(turtle(lsystem(rng(1), 'F', [{ of: 'F', to: 'FF-[-F+F+F]+[+F-F-F]' }], 2), opt), 0).length > 0, 'unpruned, this plant crosses itself');
  const loose = lsystem(rng(11), 'A', [{ of: 'A', to: 'F[+A]F[-A]+A' }, { of: 'A', to: 'F[-A]F[+A]-A' }, { of: 'A', to: 'F[+A][-A]FA' }], 5);
  for (const [word, base] of [[dense, opt], [loose, { angle: 0.45 }]]) {
    for (const clearance of [0, 1, 2, 4]) {
      const tree = turtle(word, { ...base, clearance });
      assert.ok(tree.pruned > 0 && tree.points.length > 5, `clearance ${clearance}: ${tree.pruned} cuts, ${tree.points.length} points`);
      assert.ok(tree.parent.every((p, i) => p < i), 'a parent comes before its children');
      assert.equal(tree.parent.filter((p) => p < 0).length, 1, 'nothing is left hanging');
      const found = collisions(tree, clearance);
      assert.equal(found.length, 0, `clearance ${clearance}: ${found.length} pairs, first ${found[0]}`);
    }
  }
  assert.ok(same(turtle(dense, { ...opt, clearance: 2 }), turtle(dense, { ...opt, clearance: 2 })));
});

test('turtle pruning tells a corner from two places that came back near each other', () => {
  const count = (word, opt) => {
    const t = turtle(word, opt);
    return [t.parent.filter((p) => p >= 0).length, t.pruned];
  };
  // Short lines in a row are near only because they were drawn one after another.
  assert.deepEqual(count('FFFFFFFF', { step: 1, clearance: 5 }), [8, 0]);
  // A hairpin: two long lines 1 apart, joined by a short one, are far apart along the drawing.
  const hairpin = [['F', 100], '+', ['F', 1], '+', ['F', 100]];
  assert.deepEqual(count(hairpin, { clearance: 2 }), [2, 1]);
  assert.deepEqual(count(hairpin, { clearance: 0.5 }), [3, 0]);
  // Drawing back over a line, whether turned about or branched twice the same way.
  assert.deepEqual(count('F|F', { clearance: 0 }), [1, 1]);
  assert.deepEqual(count('[F][F]', { clearance: 0 }), [1, 1]);
  assert.deepEqual(count([['F', 20], '+', ['F', 5], '+', ['F', 10], '+', ['F', 10]], { clearance: 0 }), [3, 1]);
  // A refused end cuts the line and what grew from it, and leaves the side branch.
  assert.deepEqual(count('FF[+F]FF', { free: (x, y) => y > -25 }), [3, 1]);
});

test('turtle keeps the same lines when the last bit of a measure differs', () => {
  // Engines round sine and cosine differently, and at a sixth of a turn many lines lie exactly one clearance apart.
  const word = lsystem(rng(1), 'F', [{ of: 'F', to: 'F[+F]F[-F]F' }], 4);
  const kept = (more) => {
    const t = turtle(word, { step: 5, angle: Math.PI / 3, clearance: 5, ...more });
    return `${t.pruned} cuts: ${t.parent.join()}`;
  };
  const nudge = 1 + 4 * Number.EPSILON, want = kept({});
  for (const [what, more] of [['angle', { angle: Math.PI / 3 * nudge }], ['heading', { heading: -Math.PI / 2 * nudge }], ['step', { step: 5 * nudge }]]) {
    assert.ok(kept(more) === want, `a last-bit change of ${what} changed which lines were kept`);
  }
  assert.ok(turtle(word, { step: 5, angle: Math.PI / 3, clearance: 5.001 }).pruned > 0, 'a little more clearance and some of them are nearer');
});

test('differential folds a line without letting it cross itself, with or without its push', () => {
  const start = ring(0, 0, 24, () => 30), opt = { edge: 5, closed: true, rounds: 120 };
  const line = differential(rng(2), start, opt);
  assert.ok(line.length > 150, `grew to ${line.length} points`);
  assert.equal(selfMeetings(line, true), 0);
  const edges = line.map((p, i) => apart(p, line[(i + 1) % line.length]));
  assert.ok(Math.min(...edges) > 2 && Math.max(...edges) <= 7.5 + 1e-9, `edges from ${Math.min(...edges)} to ${Math.max(...edges)}`);
  const radii = line.map((p) => Math.hypot(p[0], p[1]));
  assert.ok(Math.max(...radii) > 2 * Math.min(...radii), `it folded: radii from ${Math.min(...radii)} to ${Math.max(...radii)}`);
  assert.ok(same(differential(rng(2), start, opt), line));
  assert.ok(!same(differential(rng(3), start, opt), line));
  // Nothing pushes folds apart here, so only the refused moves keep it uncrossed.
  const crowded = differential(rng(2), start, { ...opt, rate: 0.08, repel: 0, stiffness: 0 });
  assert.equal(selfMeetings(crowded, true), 0);
  const forced = differential(rng(2), start, { ...opt, rounds: 60, rate: 1, repel: 1, stiffness: 0, radius: 5 });
  assert.equal(selfMeetings(forced, true), 0);
});

test('differential keeps an open line\'s ends, grows where the rate is higher, and stays where it may', () => {
  const path = [[-60, 0], [60, 0]];
  const line = differential(rng(5), path, { edge: 4, rounds: 150, rate: (x) => (x > 0 ? 0.06 : 0.005) });
  assert.deepEqual([line[0], line[line.length - 1]], path);
  assert.equal(selfMeetings(line, false), 0);
  const right = line.filter(([x]) => x > 0).length;
  assert.ok(right > 2 * (line.length - right), `${right} of ${line.length} points on the faster side`);
  const fenced = differential(rng(5), path, { edge: 4, rounds: 150, rate: 0.05, free: (x, y) => y >= -2 });
  assert.ok(fenced.every(([, y]) => y >= -2) && fenced.some(([, y]) => y > 10), 'it folds on the side it may use');
  assert.equal(differential(rng(5), path, { edge: 4, rounds: 400, rate: 0.1, limit: 60 }).length, 60);
  assert.ok(at(differential(rng(1), [[0, 0], [10, 0]], { edge: 4, rounds: 0 }), [[0, 0], [10 / 3, 0], [20 / 3, 0], [10, 0]]));
  assert.deepEqual(path, [[-60, 0], [60, 0]], 'the path given is left as it was');
});

test('differential refuses what it cannot grow', () => {
  const R = rng(1), path = [[0, 0], [10, 0]];
  assert.throws(() => differential(R, path, { closed: true, edge: 4 }), /differential: path must be a list of at least 3 finite \[x, y\] points/);
  assert.throws(() => differential(R, path), /differential: edge must be a distance over 0, got undefined/);
  assert.throws(() => differential(R, path, { edge: 4, radius: 2 }), /differential: radius must be at least the edge, got 2/);
  assert.throws(() => differential(R, [[0, 0], [0, 0]], { edge: 4 }), /differential: path points 0 and 1 are the same/);
  assert.throws(() => differential(R, path, { edge: 0.001 }), /differential: the path alone needs more than 5000 points at edge 0.001/);
  assert.throws(() => differential(R, path, { edge: 4, rate: 2 }), /differential: rate must be a number from 0 to 1, got 2/);
  assert.throws(() => differential(R, path, { edge: 4, rate: () => NaN }), /differential: rate must return a finite number/);
});

// Where a map's amount lies: how far it spreads along x and along y from its
// middle, and how much the two lean together (y down).
function lie({ w, h, data }) {
  let sum = 0, mx = 0, my = 0;
  for (let p = 0; p < data.length; p++) { sum += data[p]; mx += data[p] * (p % w); my += data[p] * Math.floor(p / w); }
  mx /= sum; my /= sum;
  let xx = 0, yy = 0, xy = 0;
  for (let p = 0; p < data.length; p++) {
    const dx = p % w - mx, dy = Math.floor(p / w) - my;
    xx += data[p] * dx * dx; yy += data[p] * dy * dy; xy += data[p] * dx * dy;
  }
  return { wide: Math.sqrt(xx / yy), lean: xy / Math.sqrt(xx * yy) };
}
const total = ({ u, v }) => u.data.reduce((sum, x, p) => sum + x + v.data[p], 0);

test('grayScott settles into a pattern held as two maps that the other helpers read', () => {
  const grown = grayScott(rng(3), 64, 48, { rounds: 3000 });
  const { u, v } = grown;
  assert.deepEqual([u.w, u.h, u.data.length, v.w, v.h, v.data.length], [64, 48, 3072, 64, 48, 3072]);
  assert.ok(u.data.every((x) => x >= 0 && x <= 1) && v.data.every((x) => x >= 0 && x <= 1));
  const share = v.data.filter((x) => x > 0.2).length / v.data.length;
  assert.ok(share > 0.2 && share < 0.7, `v covers ${share} of the grid`);
  assert.ok(isolines(v.data, 63, 47, 0.2).paths.length > 2);
  assert.equal(levels(v, 0, 0.4).data.length, 3072);
  assert.ok(bytes(grayScott(rng(3), 64, 48, { rounds: 3000 }).v).equals(bytes(v)), 'the same seed gives the same bytes');
  assert.ok(!bytes(grayScott(rng(4), 64, 48, { rounds: 3000 }).v).equals(bytes(v)));
  // The default seeds take hold on a small grid, whatever the seed.
  for (let seed = 1; seed <= 12; seed++) {
    const small = grayScott(rng(seed), 32, 32, { rounds: 3000 });
    assert.ok(small.v.data.some((x) => x > 0.2), `seed ${seed} died out on 32 x 32`);
  }
  // At the fastest spread allowed, neighbouring cells stay smooth and not a checkerboard.
  const fast = grayScott(rng(3), 64, 64, { rounds: 2000, du: 0.2, dv: 0.1 }).u.data;
  let jump = 0;
  for (let p = 0; p + 1 < fast.length; p++) if (p % 64 !== 63) jump += Math.abs(fast[p + 1] - fast[p]);
  assert.ok(jump / (63 * 64) < 0.1, `neighbours differ by ${jump / (63 * 64)} on average`);
  const still = grayScott(rng(1), 16, 16, { rounds: 200, start: () => 0 });
  assert.ok(still.u.data.every((x) => x === 1) && still.v.data.every((x) => x === 0), 'with no v, nothing happens');
  const least = grayScott(rng(1), 3, 3, { rounds: 10 });
  assert.ok(least.u.data.every(Number.isFinite));
});

test('grayScott moves substance without making or losing it, whatever way it is slanted', () => {
  // With nothing fed in or taken out, a cell loses u as it gains v, so only spreading
  // is left. Equal spreads keep u + v at 1 or under, so no value reaches the 0..1 hold.
  const opt = { feed: 0, kill: 0, du: 0.1, dv: 0.1, anisotropy: 0.8, direction: (x, y) => (x + 2 * y) / 9 };
  for (const wrap of [false, true]) {
    const before = total(grayScott(rng(2), 48, 32, { ...opt, wrap, rounds: 0 }));
    const after = total(grayScott(rng(2), 48, 32, { ...opt, wrap, rounds: 300 }));
    assert.ok(Math.abs(after - before) < 0.01, `wrap ${wrap}: ${before} became ${after}`);
  }
});

test('grayScott shapes lengthen along its direction', () => {
  const dot = (more) => lie(grayScott(rng(1), 64, 64, { rounds: 150, feed: 0, kill: 0, start: (x, y) => Math.hypot(x - 32, y - 32) < 2, ...more }).v);
  const round = dot({}), across = dot({ anisotropy: 0.75 }), down = dot({ anisotropy: 0.75, direction: Math.PI / 2 });
  assert.ok(Math.abs(round.wide - 1) < 0.05 && Math.abs(round.lean) < 0.05, `even: ${JSON.stringify(round)}`);
  assert.ok(across.wide > 1.4 && down.wide < 1 / 1.4, `along x ${across.wide}, along y ${down.wide}`);
  const falling = dot({ anisotropy: 0.75, direction: Math.PI / 4 }), rising = dot({ anisotropy: 0.75, direction: -Math.PI / 4 });
  assert.ok(falling.lean > 0.3 && rising.lean < -0.3, `leans ${falling.lean} and ${rising.lean}`);
  const map = { w: 64, h: 64, data: new Float32Array(4096).fill(Math.PI / 2) };
  assert.ok(dot({ anisotropy: 0.75, direction: map }).wide < 1 / 1.4, 'a map turns it too');
});

test('grayScott joins opposite sides only when wrapped, and refuses what it cannot run', () => {
  // Two cells from the seed round the side, and 37 across the grid.
  const far = (wrap) => grayScott(rng(1), 40, 24, { rounds: 60, wrap, feed: 0, kill: 0, start: (x, y) => x < 2 && y > 8 && y < 15 }).v.data[11 * 40 + 38];
  assert.ok(far(true) > 0.01 && far(false) < 1e-6, `${far(true)} wrapped, ${far(false)} not`);
  const R = rng(1);
  assert.throws(() => grayScott(R, 2, 8), /grayScott: w and h must be whole numbers of cells, 3 or more, with at most 4194304 cells in all, got 2 x 8/);
  assert.throws(() => grayScott(R, 2048, 2048, { rounds: 1000 }), /grayScott: 2048 x 2048 cells for 1000 rounds is over 2147483648 cell rounds/);
  assert.throws(() => grayScott(R, 8, 8, { du: 0.25 }), /grayScott: du must be over 0 and at most 0.2, got 0.25/);
  assert.throws(() => grayScott(R, 8, 8, { anisotropy: 0.9 }), /grayScott: anisotropy must be a number from 0 to 0.8, got 0.9/);
  assert.throws(() => grayScott(R, 8, 8, { feed: { w: 4, h: 4, data: new Float32Array(16) } }), /grayScott: feed must be a number, a 8 x 8 map or a function \(x, y\)/);
  assert.throws(() => grayScott(R, 8, 8, { kill: () => 2 }), /grayScott: kill must be a number from 0 to 1 in every cell, got 2/);
});
