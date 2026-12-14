// Particles computed from the seed and the time, not stepped from frame to frame.
//
// A spec says where particles leave, when, how long each lives and what moves
// it. `at(seconds)` then answers every particle alive at that moment and
// `ribbons(seconds)` the trail behind each one, so any frame can be drawn
// alone, in any order and on any worker. Motion with no formula (curl, a speed
// limit, an orbit that changes) is stepped at 120 steps a second from the
// particle's own birth, never from the film's start or the last frame drawn.
// Particles never meet: `simulate` in core/sim.js solves bodies that do.
//
// Draws nothing, and knows nothing about what a piece depicts.

'use strict';

const { gradient2 } = require('./rand.js');
const { ease, palindrome } = require('./time.js');
const { curl: curlOf } = require('./field.js');
const { outline } = require('./path.js');

// Full steps end at whole multiples of STEP from a particle's birth.
const STEP = 1 / 120;
// How often a second a moving source is read to measure how far it travelled.
const TRAVEL_HZ = 240;
// How finely the drawing order tells births apart: under a microsecond in the longest loop.
const TICKS = 2 ** 32;
// How many seconds short of an event a moment may fall and still be at it.
// Times are summed and rounded (1/24 + 10/24 is not 11/24), so a film frame can
// miss its own event by a hair: up to about 2e-12 s in the hour-long films
// measured. This is some fifty times that, and far too short to move an event
// between frames. Only a `distance` birth can miss by more, where the source
// moves so little for its place that the place's own rounding shows.
const SLACK = 1e-10;
const MAX_BIRTHS = 1000000;
const MAX_DEPTH = 4;
const MAX_LENGTH = 3600;
const MAX_LIFE = 600;
// Past these a path has overflowed, or the curl field has no detail left.
const FAR = 1e100;
const FAR_CELLS = 1e9;

// ---- refusals ----

/** A value as a refusal shows it. Never throws, whatever it is given. */
function shown(v, inside = false) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'function') return 'a function';
  if (Array.isArray(v)) return inside || v.length > 4 ? `an array of ${v.length}` : `[${Array.from(v, (item) => shown(item, true)).join(', ')}]`;
  try { return String(v); } catch { return `a value of type ${typeof v}`; }
}

const mustBe = (Kind, at, must, got, where = '') => new Kind(`particles: ${at} must be ${must}, got ${shown(got)}${where}`);

// What a number may be, as a message says it and as a test.
const FINITE = ['a finite number', Number.isFinite];
const ABOVE = ['a number above 0', (v) => v > 0 && v < Infinity];
const NOT_BELOW = ['a number of 0 or more', (v) => v >= 0 && v < Infinity];
const SHARE = ['a number from 0 to 1', (v) => v >= 0 && v <= 1];
const whole = (low, high) => [`a whole number from ${low} to ${high}`, (v) => Number.isInteger(v) && v >= low && v <= high];
const upTo = (high) => [`a number of seconds above 0 and at most ${high}`, (v) => v > 0 && v <= high];

function number(at, v, [must, ok], where) {
  if (typeof v !== 'number') throw mustBe(TypeError, at, must, v, where);
  if (!ok(v)) throw mustBe(RangeError, at, must, v, where);
  return v;
}

const isPair = (v) => Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);

function pair(at, v, where) {
  if (!isPair(v)) throw mustBe(TypeError, at, '[x, y], two finite numbers', v, where);
  return [v[0], v[1]];
}

/** An object holding only `known` keys. `at` is its path, '' for the spec. */
function object(at, v, known) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw mustBe(TypeError, at || 'the spec', `an object with ${known.join(', ')}`, v);
  for (const key of Object.keys(v)) {
    if (!known.includes(key)) throw new TypeError(`particles: ${at ? `${at}.` : ''}${key} must be one of ${at || 'the spec'}'s options, ${known.join(', ')}, got an unknown one`);
  }
  return v;
}

function list(at, v, must) {
  if (!Array.isArray(v)) throw mustBe(TypeError, at, must, v);
  if (v.length === 0) throw mustBe(RangeError, at, must, v);
  return Array.from(v);
}

/** A number, or [low, high] a number is drawn from, as [low, high]. */
function range(at, v, kind) {
  if (!Array.isArray(v)) {
    number(at, v, [`${kind[0]}, or [low, high]`, kind[1]]);
    return [v, v];
  }
  if (v.length !== 2) throw mustBe(TypeError, at, 'a number or [low, high]', v);
  const [low, high] = [number(`${at}[0]`, v[0], kind), number(`${at}[1]`, v[1], kind)];
  if (low > high) throw mustBe(RangeError, at, '[low, high] with low no greater than high', v);
  return [low, high];
}

/** A number, or a function of u in [0, 1] whose every result is checked. */
function curve(at, v, kind) {
  if (typeof v === 'function') return (u) => number(at, v(u), kind, ` at ${u}`);
  number(at, v, [`${kind[0]}, or a function of u`, kind[1]]);
  return () => v;
}

const COLOUR = 'a colour: a non-empty string';

function colour(at, v) {
  const check = (c, where) => {
    if (typeof c !== 'string') throw mustBe(TypeError, at, COLOUR, c, where);
    if (c === '') throw mustBe(RangeError, at, COLOUR, c, where);
    return c;
  };
  if (typeof v === 'function') return (u) => check(v(u), ` at ${u}`);
  if (typeof v !== 'string') throw mustBe(TypeError, at, `${COLOUR}, or a function of u`, v);
  check(v);
  return () => v;
}

// ---- where particles leave ----

/**
 * A ring of points as a function of s: [x, y, heading] on its edge, s by
 * length along it, the heading square to the edge and away from the inside.
 */
function perimeter(at, points) {
  const edges = [];
  let total = 0;
  let area = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    const size = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const [x, y] = [p[0] - points[0][0], p[1] - points[0][1]];
    area += x * (q[1] - points[0][1]) - (q[0] - points[0][0]) * y;
    if (size === 0) return;
    edges.push({ p, q, from: total, size, heading: Math.atan2(q[1] - p[1], q[0] - p[0]) });
    total += size;
  });
  if (!(total <= FAR)) throw new RangeError(`particles: ${at} must be a ring of a finite length, got ${total}`);
  if (!(Math.abs(area) > 1e-12 * total * total)) throw new RangeError(`particles: ${at} must be a ring with an inside, got one with no area`);
  const outward = area > 0 ? -Math.PI / 2 : Math.PI / 2;
  return (s) => {
    const run = s * total;
    let k = 0;
    while (k < edges.length - 1 && run >= edges[k + 1].from) k++;
    const { p, q, from, size, heading } = edges[k];
    const t = Math.min(1, (run - from) / size);
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, heading + outward];
  };
}

const SHAPES = {
  point: [[], () => (s) => [0, 0, 2 * Math.PI * s]],
  cone: [['direction', 'angle', 'radius'], (at, { direction = 0, angle = 0, radius = 0 }) => {
    number(`${at}.direction`, direction, FINITE);
    number(`${at}.angle`, angle, ['a number of radians from 0 to 2 * Math.PI', (v) => v >= 0 && v <= 2 * Math.PI]);
    number(`${at}.radius`, radius, NOT_BELOW);
    return (s) => {
      const k = s - 0.5;
      return [-2 * radius * k * Math.sin(direction), 2 * radius * k * Math.cos(direction), direction + k * angle];
    };
  }],
  ring: [['radius'], (at, { radius }) => {
    number(`${at}.radius`, radius, ABOVE);
    return (s) => {
      const a = 2 * Math.PI * s;
      return [radius * Math.cos(a), radius * Math.sin(a), a];
    };
  }],
  rect: [['w', 'h'], (at, { w, h }) => {
    const x = number(`${at}.w`, w, ABOVE) / 2;
    const y = number(`${at}.h`, h, ABOVE) / 2;
    return perimeter(at, [[-x, -y], [x, -y], [x, y], [-x, y]]);
  }],
  polygon: [['points'], (at, { points }) => {
    const ring = list(`${at}.points`, points, 'a list of 3 or more [x, y] points');
    if (ring.length < 3) throw mustBe(RangeError, `${at}.points`, 'a list of 3 or more [x, y] points', points);
    return perimeter(`${at}.points`, ring.map((p, i) => pair(`${at}.points[${i}]`, p)));
  }],
};

const oneOf = (names) => names.map((name) => `'${name}'`).join(', ');

function shapeOf(at, v) {
  const type = v !== null && typeof v === 'object' ? v.type : undefined;
  if (typeof type !== 'string' || !Object.hasOwn(SHAPES, type)) {
    object(at, v, ['type', ...new Set(Object.values(SHAPES).flatMap(([keys]) => keys))]);
    throw mustBe(typeof type === 'string' ? RangeError : TypeError, `${at}.type`, `one of ${oneOf(Object.keys(SHAPES))}`, type);
  }
  const [keys, place] = SHAPES[type];
  return place(at, object(at, v, ['type', ...keys]));
}

/** Where on the shape a birth at b leaves, in [0, 1], or null when R says. */
function sweepOf(at, v, fit) {
  if (v === 'random') return null;
  if (typeof v === 'string') throw mustBe(RangeError, at, "'random' or { mode, period }", v);
  if (v === null || typeof v !== 'object') throw mustBe(TypeError, at, "'random' or { mode, period }", v);
  const { mode, period } = object(at, v, ['mode', 'period']);
  if (mode !== 'loop' && mode !== 'pingpong') throw mustBe(typeof mode === 'string' ? RangeError : TypeError, `${at}.mode`, "one of 'loop', 'pingpong'", mode);
  const cycle = fit(number(`${at}.period`, period, ABOVE));
  if (mode === 'pingpong') return palindrome(cycle, ease.linear);
  // A birth that rounds a hair short of a whole turn starts the next one.
  return (b) => Math.max(0, b / cycle - Math.floor(b / cycle + 1e-9));
}

// ---- when particles leave ----

/** Where `position` crosses each `gap` of travel, as { count, times() }. */
function crossings(position, gap, length, loop) {
  const n = Math.max(1, Math.ceil(length * TRAVEL_HZ - 1e-9));
  const when = (k) => (k === n ? length : k / TRAVEL_HZ);
  const run = new Float64Array(n + 1);
  let last = position(0);
  const first = last;
  let moved = 0;
  // What rounding added to the sum so far, taken off the next step (Kahan's
  // sum), or a few minutes of steps put births later than SLACK allows. 0 once
  // the sum overflows, so the refusal below shows Infinity.
  let extra = 0;
  for (let k = 1; k <= n; k++) {
    const next = position(when(k));
    if (next[0] !== last[0]) moved = Math.max(moved, Math.abs(first[0]));
    if (next[1] !== last[1]) moved = Math.max(moved, Math.abs(first[1]));
    const step = Math.hypot(next[0] - last[0], next[1] - last[1]) - extra;
    run[k] = run[k - 1] + step;
    extra = run[k] - run[k - 1] - step || 0;
    last = next;
  }
  const total = run[n];
  if (!(total <= FAR)) throw new RangeError(`particles: position must travel a finite distance, got ${total}`);
  const count = loop ? Math.round(total / gap) : Math.floor(total / gap + 1e-9);
  const spacing = loop ? total / count : gap;
  const hair = 1e-9 * spacing;
  return {
    count,
    times() {
      const out = new Float64Array(count);
      let k = 1;
      for (let i = 0; i < count; i++) {
        // Held to the end itself, or rounding could lose a birth there.
        const want = loop && i === count - 1 ? total : Math.min(total, (i + 1) * spacing);
        // Within coordinate and sum rounding, this reading has reached the
        // birth even if the source moves on. A wider hair counts only when the
        // source is resting, meaning its measured travel stops growing, which
        // can happen before it stops if its steps are smaller than the rounding
        // of its coordinates.
        const round = Math.min(hair, 4 * Number.EPSILON * (moved + 2 * want));
        while (run[k] < want - round && !(want - run[k] <= hair && run[k + 1] <= run[k])) k++;
        out[i] = when(k - 1) + (when(k) - when(k - 1)) * Math.min(1, (want - run[k - 1]) / (run[k] - run[k - 1]));
      }
      return out;
    },
  };
}

// ---- the spec ----

const SUB_KEYS = ['name', 'length', 'shape', 'sweep', 'rate', 'bursts', 'life', 'speed', 'size', 'sizeOverLife', 'alphaOverLife',
  'colourOverLife', 'gravity', 'limitSpeedOverLife', 'noise', 'curl', 'orbit', 'subs', 'ribbon'];
const TOP_KEYS = [...SUB_KEYS, 'loop', 'position', 'distance'];

/**
 * One emitter read into what the rest of the module uses. `parent` is null for
 * the spec itself, and { name, life, on } for a sub-emitter's.
 */
function compile(R, spec, path, parent, depth, shift) {
  object(path, spec, parent ? SUB_KEYS : TOP_KEYS);
  const at = (key) => (path ? `${path}.${key}` : key);
  const {
    name = parent ? parent.name : 'particles', loop = false, shape = { type: 'point' }, sweep = 'random', rate, bursts, distance,
    speed = 0, size = 1, sizeOverLife = 1, alphaOverLife = 1, colourOverLife = '#000000', gravity = [0, 0], position = [0, 0],
    limitSpeedOverLife: limit, noise, curl, orbit, subs = [], ribbon,
  } = spec;
  let { length } = spec;
  if (typeof name !== 'string') throw mustBe(TypeError, at('name'), 'a string', name);
  if (typeof loop !== 'boolean') throw mustBe(TypeError, at('loop'), 'true or false', loop);
  if (rate === undefined && bursts === undefined && distance === undefined) {
    throw new TypeError(`particles: ${path || 'the spec'} must be given at least one of ${parent ? 'rate and bursts' : 'rate, bursts and distance'}, got none`);
  }
  const life = range(at('life'), spec.life, upTo(MAX_LIFE));
  if (length === undefined && rate !== undefined && parent && parent.on === 'birth') length = parent.life[1];
  if (length !== undefined || loop || rate !== undefined || distance !== undefined) number(at('length'), length, upTo(MAX_LENGTH));

  const level = {
    name, loop, length, life,
    speed: range(at('speed'), speed, FINITE),
    size: range(at('size'), size, NOT_BELOW),
    sizeAt: curve(at('sizeOverLife'), sizeOverLife, NOT_BELOW),
    alphaAt: curve(at('alphaOverLife'), alphaOverLife, SHARE),
    colourAt: colour(at('colourOverLife'), colourOverLife),
    gravity: pair(at('gravity'), gravity),
    place: shapeOf(at('shape'), shape),
    sweep: sweepOf(at('sweep'), sweep, (period) => (loop ? length / Math.max(1, Math.round(length / period + 1e-9)) : period)),
    position: typeof position === 'function' ? (b) => pair('position', position(b), ` at ${b}`) : null,
  };
  if (!level.position) {
    const still = pair('position', position);
    level.position = () => still;
  }

  if (limit !== undefined) {
    const where = at('limitSpeedOverLife');
    const { speed: cap, drag = Infinity } = object(where, limit, ['speed', 'drag']);
    level.limit = {
      cap: curve(`${where}.speed`, cap, NOT_BELOW),
      drag: number(`${where}.drag`, drag, ['a number above 0, or Infinity', (v) => v > 0]),
    };
  }
  if (noise !== undefined) {
    const { amplitude, frequency } = object(at('noise'), noise, ['amplitude', 'frequency']);
    level.noise = {
      amplitude: number(`${at('noise')}.amplitude`, amplitude, NOT_BELOW),
      frequency: number(`${at('noise')}.frequency`, frequency, ABOVE),
      fields: [`${name}/noise x`, `${name}/noise y`],
    };
  }
  if (curl !== undefined) {
    const where = at('curl');
    const { scale, strength } = object(where, curl, ['scale', 'strength']);
    number(`${where}.scale`, scale, ABOVE);
    const gain = curve(`${where}.strength`, strength, FINITE);
    const field = `${name}/curl`;
    // Differentiated in lattice cells, so the flow is the strength at any scale.
    const turning = curlOf((i, j) => gradient2(R, shift.on ? i + shift.x : i, shift.on ? j + shift.y : j, field), 1e-3);
    level.curl = (x, y, u) => {
      const [i, j] = [x / scale, y / scale];
      if (!(Math.abs(i) <= FAR_CELLS && Math.abs(j) <= FAR_CELLS)) {
        throw new RangeError(`particles: ${where} must act within ${FAR_CELLS} of its cells from [0, 0], got a particle at [${x}, ${y}]`);
      }
      const [fx, fy] = turning(i, j);
      const k = 2 * gain(u);
      return [k * fx, k * fy];
    };
  }
  if (orbit !== undefined) level.orbit = curve(at('orbit'), orbit, FINITE);
  level.stepped = Boolean(level.limit || level.curl || typeof orbit === 'function');

  if (ribbon !== undefined) {
    const where = at('ribbon');
    const { seconds, width = 1, widthOverLength = 1, miterLimit = 4, samples = 24 } = object(where, ribbon, ['seconds', 'width', 'widthOverLength', 'miterLimit', 'samples']);
    level.ribbon = {
      seconds: number(`${where}.seconds`, seconds, upTo(MAX_LIFE)),
      width: number(`${where}.width`, width, NOT_BELOW),
      widthAt: curve(`${where}.widthOverLength`, widthOverLength, NOT_BELOW),
      miterLimit: number(`${where}.miterLimit`, miterLimit, ['a number of 1 or more', (v) => v >= 1 && v < Infinity]),
      samples: number(`${where}.samples`, samples, whole(2, 1024)),
      where,
    };
  }

  // Each way of emitting keeps its own slot, so adding one re-addresses none.
  level.streams = [];
  if (rate !== undefined) {
    number(at('rate'), rate, ABOVE);
    const count = loop ? Math.max(1, Math.round(length * rate + 1e-9)) : Math.max(1, Math.ceil(length * rate - 1e-9));
    level.streams.push({ slot: 0, count, last: loop ? length : (count - 1) / rate, times: () => Float64Array.from({ length: count }, (_, k) => (loop ? (k * length) / count : k / rate)) });
  }
  if (distance !== undefined) {
    number(at('distance'), distance, ABOVE);
    level.streams.push({ slot: 1, last: length, ...crossings(level.position, distance, length, loop) });
  }
  if (bursts !== undefined) {
    list(at('bursts'), bursts, 'a list of one or more { at, count }').forEach((burst, i) => {
      const where = `${at('bursts')}[${i}]`;
      const { at: moment, count } = object(where, burst, ['at', 'count']);
      number(`${where}.at`, moment, loop ? [`a number from 0 to below the loop's length, ${length}`, (v) => v >= 0 && v < length] : NOT_BELOW);
      number(`${where}.count`, count, ['a whole number of 1 or more', (v) => Number.isInteger(v) && v >= 1]);
      level.streams.push({ slot: 2 + i, count, last: moment, times: () => new Float64Array(count).fill(moment) });
    });
  }

  if (!Array.isArray(subs)) throw mustBe(TypeError, at('subs'), 'a list of { on, inherit, emitter }', subs);
  if (subs.length && depth === MAX_DEPTH) throw new RangeError(`particles: ${at('subs')} must be at most ${MAX_DEPTH} emitters deep, got a deeper one`);
  level.subs = Array.from(subs, (sub, i) => {
    const where = `${at('subs')}[${i}]`;
    const { on, inherit = 0, emitter } = object(where, sub, ['on', 'inherit', 'emitter']);
    if (on !== 'birth' && on !== 'death') throw mustBe(typeof on === 'string' ? RangeError : TypeError, `${where}.on`, "one of 'birth', 'death'", on);
    number(`${where}.inherit`, inherit, FINITE);
    return { on, inherit, level: compile(R, emitter, `${where}.emitter`, { name: `${name}/${i}`, life, on }, depth + 1, shift) };
  });

  const births = level.streams.reduce((sum, stream) => sum + stream.count, 0);
  level.total = births * (1 + level.subs.reduce((sum, sub) => sum + sub.level.total, 0));
  level.trails = Boolean(level.ribbon) || level.subs.some((sub) => sub.level.trails);
  level.last = level.streams.reduce((last, stream) => Math.max(last, stream.last), 0);
  level.keep = reach(level, 'keep', 0);
  level.keepTrails = reach(level, 'keepTrails', level.ribbon ? level.ribbon.seconds : 0);
  capped(level.total);
  return level;
}

/** How long after its birth a particle, its ribbon or anything that came from it can still show. */
function reach(level, kind, after) {
  return level.life[1] + level.subs.reduce((most, sub) => Math.max(most, (sub.on === 'death' ? sub.level.last : 0) + sub.level[kind]), after);
}

function capped(births) {
  if (births <= MAX_BIRTHS) return;
  throw new RangeError(`particles: rate, bursts and distance must make at most ${MAX_BIRTHS} births, counting sub-emitters and every cycle a loop reads, got ${births}`);
}

/** Every birth time, sorted within its stream, once the count is known to fit. */
function fill(level) {
  level.streams = level.streams.filter((stream) => stream.count > 0).map(({ slot, times }) => ({ slot, times: times() }));
  level.subs.forEach((sub) => fill(sub.level));
}

// ---- one particle ----

// One address from another and a position, as core/grow.js makes them, so what
// a particle draws depends on where it came from and not on how many there are.
function child(id, k) {
  let h = Math.imul(id ^ Math.imul(k + 1, 0x9e3779b1), 0x85ebca6b);
  h ^= h >>> 13;
  return Math.imul(h, 0xc2b2ae35) | 0;
}

const KEY_MUST = 'a safe integer or a non-empty string';

/** A 32-bit root address for one runtime instance of a compiled emitter. */
function instanceBase(who, key) {
  if (typeof key === 'number') {
    if (!Number.isSafeInteger(key)) throw mustBe(RangeError, `${who}'s key`, KEY_MUST, key);
    const lo = key | 0;
    const hi = Math.floor(key / 4294967296) | 0;
    return child(child(0x517cc1b7, lo), hi);
  }
  if (typeof key === 'string') {
    if (key === '') throw mustBe(RangeError, `${who}'s key`, KEY_MUST, key);
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
    return child(h | 0, key.length);
  }
  throw mustBe(TypeError, `${who}'s key`, KEY_MUST, key);
}

/**
 * A velocity with (gx, gy) added, held to a limit that goes from `first` to
 * `last`. What was above the limit keeps `old` of itself, along the way it was
 * going; what is added above it or taken from that keeps `fresh`.
 */
function held(first, last, vx, vy, gx, gy, old, fresh) {
  const before = Math.hypot(vx, vy);
  const left = Math.max(0, before - first) * old;
  const k = before > first ? (first + left) / before : 1;
  const x = vx * k + gx, y = vy * k + gy;
  const speed = Math.hypot(x, y);
  const over = speed - last;
  if (!(over > 0)) return [x, y];
  const most = (last + left + (over - left) * fresh) / speed;
  return [x * most, y * most];
}

/**
 * The state [x, y, vx, vy, angle] at `age`, the start of a step, moved on by
 * dt: path and own velocity before orbit and noise. What moves the path is read
 * at the start, middle and end of the whole step however little of it dt takes,
 * so a curve that jumps never makes the path jump.
 */
function advance(level, life, state, age, dt) {
  const x = state[0], y = state[1], vx = state[2], vy = state[3], angle = state[4];
  const step = Math.min(STEP, life - age);
  const at = (since) => Math.min(1, (age + since) / life);
  const gx = level.gravity[0], gy = level.gravity[1];
  const allX = gx * dt, allY = gy * dt;
  const halfX = allX / 2, halfY = allY / 2;
  let endX = vx + allX, endY = vy + allY;
  let mx = vx + halfX, my = vy + halfY;
  if (level.limit) {
    // What is above the limit falls as e^(-drag t) while gravity adds to it
    // evenly, so each has its own share left at the end and on average. All
    // are 0 for a hard cap. The last loses its digits in a weak drag, where
    // the start of its series is closer.
    const { cap, drag } = level.limit;
    const fall = drag * dt;
    const some = fall > 0 ? -Math.expm1(-fall) / fall : 1;
    const less = fall > 1e-4 ? (2 * (1 - some)) / fall : 1 - fall / 3;
    const middle = cap(at(step / 2));
    const end = held(cap(at(0)), cap(at(dt)), vx, vy, allX, allY, Math.exp(-fall), some);
    const mean = held(middle, middle, vx, vy, halfX, halfY, some, less);
    endX = end[0]; endY = end[1];
    mx = mean[0]; my = mean[1];
  }
  let dx = mx * dt, dy = my * dt;
  if (level.curl) {
    const a = level.curl(x, y, at(0));
    const b = level.curl(x + ((mx + a[0]) * dt) / 2, y + ((my + a[1]) * dt) / 2, at(step / 2));
    dx += b[0] * dt;
    dy += b[1] * dt;
  }
  let turned = 0;
  if (level.orbit) {
    const from = level.orbit(at(0)), to = level.orbit(at(step));
    turned = (from + ((to - from) * dt) / (2 * step)) * dt;
  }
  return [x + dx, y + dy, endX, endY, angle + turned];
}

/**
 * A particle's place and velocity at each of `ages`, which must not fall and
 * lie in [0, life]. One pass from its birth (or from the last full-step
 * checkpoint when advancing monotonically): a partial step to an age between
 * full steps never moves the state the next full step starts from, so a moment
 * is the same whoever asks and whatever was asked before it.
 */
function walk(R, level, p, ages, ckptMap) {
  const { id, life, pivot } = p;
  let state = p.start;
  let k = 0;
  if (ckptMap && level.stepped && ages.length > 0) {
    const saved = ckptMap.get(id);
    if (saved && saved.k * STEP <= ages[0] && saved.life === life
      && saved.s0 === state[0] && saved.s1 === state[1] && saved.s2 === state[2] && saved.s3 === state[3]) {
      state = saved.state;
      k = saved.k;
    }
  }
  // A particle reads its own pair of lattice rows from its own column, both
  // from its id, at its own height between them: the lattice repeats every
  // 65,536 cells, so rows and columns alone cannot tell every id apart.
  const column = id >>> 15;
  const row = level.noise ? 2 * (id & 0x7fff) + 0.25 + R(level.name, 'noise row', id) / 2 : 0;
  const offset = (age, axis) => {
    const { amplitude, frequency, fields } = level.noise;
    const fade = ease.bump(age / life);
    // gradient2 stays within half of sqrt(1/2) of its middle, so this stays within the amplitude.
    return fade === 0 ? 0 : amplitude * fade * Math.SQRT2 * (2 * gradient2(R, column + age * frequency, row, fields[axis]) - 1);
  };
  const out = ages.map((age) => {
    if (level.stepped) {
      while ((k + 1) * STEP <= age) {
        state = advance(level, life, state, k * STEP, STEP);
        k++;
      }
    }
    const since = age - k * STEP;
    const s = since > 0 ? advance(level, life, state, k * STEP, since) : state;
    const u = Math.min(1, age / life);
    let [x, y, vx, vy] = s;
    if (level.curl) {
      const [fx, fy] = level.curl(x, y, u);
      vx += fx;
      vy += fy;
    }
    if (level.orbit) {
      const [cos, sin] = [Math.cos(s[4]), Math.sin(s[4])];
      const [rx, ry] = [x - pivot[0], y - pivot[1]];
      const [ox, oy] = [cos * rx - sin * ry, sin * rx + cos * ry];
      const spin = level.orbit(u);
      [x, y] = [pivot[0] + ox, pivot[1] + oy];
      [vx, vy] = [cos * vx - sin * vy - spin * oy, sin * vx + cos * vy + spin * ox];
    }
    if (level.noise && age > 0 && age < life) {
      const d = 1e-5 * Math.min(life, 1 / level.noise.frequency);
      x += offset(age, 0);
      y += offset(age, 1);
      vx += (offset(age + d, 0) - offset(age - d, 0)) / (2 * d);
      vy += (offset(age + d, 1) - offset(age - d, 1)) / (2 * d);
    }
    if (![x, y, vx, vy].every((v) => Math.abs(v) <= FAR)) {
      throw new RangeError(`particles: the paths of ${shown(level.name)} must stay within ${FAR}, got one past it ${age} s after its birth; use smaller numbers`);
    }
    return { x, y, vx, vy };
  });
  if (ckptMap && level.stepped && k > 0) {
    if (!ckptMap.has(id) && ckptMap.size >= 4096) ckptMap.delete(ckptMap.keys().next().value);
    ckptMap.set(id, { k, state, life, s0: p.start[0], s1: p.start[1], s2: p.start[2], s3: p.start[3] });
  }
  return out;
}

/** The particle born at b in one stream, from a source at (x, y) lending it (vx, vy). */
function born(R, level, id, b, source) {
  const { name } = level;
  const draw = (property, [low, high]) => (low === high ? low : low + (high - low) * R(name, property, id));
  const [ox, oy, heading] = level.place(level.sweep ? level.sweep(b) : R(name, 'place', id));
  const life = draw('life', level.life);
  const speed = draw('speed', level.speed);
  let [vx, vy] = [Math.cos(heading) * speed + source.vx, Math.sin(heading) * speed + source.vy];
  if (level.limit && level.limit.drag === Infinity) [vx, vy] = held(Infinity, level.limit.cap(0), vx, vy, 0, 0, 0, 0);
  return { id, life, size: draw('size', level.size), pivot: [source.x, source.y], start: [source.x + ox, source.y + oy, vx, vy, 0] };
}

/**
 * Whether the moment `t` is at or past `event`. Every birth, end and seam is
 * decided here, so a death and the child born at it never disagree. No time is
 * rounded to it: between events, places and ages are exactly what they were.
 */
const reached = (t, event) => t >= event - SLACK;

/** The first index whose time `t` has not reached. */
function firstAfter(times, t) {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (reached(t, times[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Seeded particles by time: `particles(R, spec)`, with `R` from `rng(seed)`,
 * returns frozen `{ at(seconds, key), ribbons(seconds, key) }`.
 *
 * `at` lists every particle alive then, oldest first, as `{ emitter, id, x, y,
 * vx, vy, age, life, u, size, alpha, colour }`: alive from its birth to just
 * before `life`. `ribbons` lists the trail behind each particle that declares
 * one, as `{ emitter, id, age, life, u, alpha, colour, points, outline }`:
 * `points` from the particle back along its path, `outline` to fill with the
 * default nonzero rule. After its particle's death a ribbon's head stays and
 * its tail catches up. Optional `key` (a safe integer or non-empty string)
 * addresses an independent instance of the compiled emitter without recompiling
 * the spec; omitting `key` uses the emitter's default instance. Every list is
 * new, and no call changes another's answer.
 *
 * A spec emits by `rate` (a second), `bursts` (`[{ at, count }]`) and
 * `distance` (design units its `position` travels), for `length` seconds. With
 * `loop: true` the length is a cycle, as for `looped` in core/time.js: the
 * emission is fitted to it and particles born in every earlier cycle still in
 * reach are read, so frame 0 is as full as any other and the last frame leads
 * into it. docs/apis/piece-api.md has every key, its default and its unit.
 */
function particles(R, spec) {
  if (typeof R !== 'function') throw mustBe(TypeError, 'R', 'the function rng(seed) returns', R);
  const shift = { on: false, x: 0, y: 0 };
  const top = compile(R, spec, '', null, 0, shift);
  if (top.loop && top.total > 0) capped(top.total * (Math.ceil(top.keepTrails / top.length) + 1));
  fill(top);
  const ckptsByLevel = new WeakMap();
  const ckptFor = (level) => {
    if (!level.stepped) return null;
    let m = ckptsByLevel.get(level);
    if (!m) { m = new Map(); ckptsByLevel.set(level, m); }
    return m;
  };

  // Shows every particle of a level born in reach of `now`, and all that came
  // from each. `zero` is the level's second 0 on its cycle's clock, `base` is
  // where its ids start, `until` the moment its source stops and `sources`
  // what the source is at each of a list of births.
  function visit(level, now, zero, base, until, sources, trails, show) {
    const keep = trails ? level.keepTrails : level.keep;
    for (const { slot, times } of level.streams) {
      const stream = child(base, slot);
      const from = firstAfter(times, now - keep);
      let to = firstAfter(times, now);
      while (to > from && reached(times[to - 1], until)) to--;
      if (from >= to) continue;
      const found = sources(Array.from(times.subarray(from, to)));
      for (let k = from; k < to; k++) {
        const p = born(R, level, child(stream, k), times[k], found[k - from]);
        // Reached by a hair, a birth or a death is at 0, not below it.
        const age = Math.max(0, now - times[k]);
        const birth = zero + times[k];
        show(level, p, age, birth);
        level.subs.forEach((sub, i) => {
          if ((sub.on === 'death' && !reached(age, p.life)) || (trails && !sub.level.trails)) return;
          const since = sub.on === 'death' ? Math.max(0, age - p.life) : age;
          const lend = (s) => ({ x: s.x, y: s.y, vx: s.vx * sub.inherit, vy: s.vy * sub.inherit });
          let end = null;
          const follow = sub.on === 'birth'
            ? (births) => walk(R, level, p, births, ckptFor(level)).map(lend)
            : (births) => {
              end = end || lend(walk(R, level, p, [p.life], ckptFor(level))[0]);
              return births.map(() => end);
            };
          const stop = sub.on === 'birth' ? p.life : Infinity;
          visit(sub.level, since, sub.on === 'death' ? birth + p.life : birth, child(p.id, i), stop, follow, trails, show);
        });
      }
    }
  }

  // Oldest first, so a new particle never goes under one already drawn. The
  // order comes from births, not ages: an age is rounded anew at each moment,
  // so two born together could change places. A birth is a whole number of
  // ticks, TICKS to a cycle or a second. Different sums for one birth then come
  // to one tick, unless it lies within their rounding of a half tick, and a
  // cycle earlier is exactly TICKS less. Those born in one tick stay in the
  // order of their cycles and then of the walk from the top emitter, which the
  // sort keeps. None of it depends on the moment, so no two ever change places.
  function collect(who, seconds, key, trails, item) {
    if (!Number.isFinite(seconds)) throw mustBe(TypeError, `${who}'s time`, 'a finite number of seconds', seconds);
    const base = key === undefined ? 0 : instanceBase(who, key);
    const out = [];
    if (top.streams.length === 0 || (trails && !top.trails)) return out;
    const span = top.loop ? top.length : 1;
    const show = (cycle) => (level, p, age, birth) => {
      const made = item(level, p, age);
      if (made) out.push({ made, cycle, tick: Math.round((birth / span) * TICKS) - cycle * TICKS });
    };
    const source = (births) => births.map((b) => {
      const [x, y] = top.position(b);
      return { x, y, vx: 0, vy: 0 };
    });
    const prevOn = shift.on;
    const prevX = shift.x;
    const prevY = shift.y;
    if (key !== undefined) {
      const c = child(base, 0x7f4a7c15);
      shift.on = true;
      shift.x = c & 0xffff;
      shift.y = (c >>> 16) & 0xffff;
    } else {
      shift.on = false;
    }
    try {
      if (top.loop) {
        const { length } = top;
        const keep = trails ? top.keepTrails : top.keep;
        const r = seconds % length;
        const inside = r > 0 ? r : (r + length) % length;
        // A moment that all but fills the cycle has reached the next one's births.
        const now = reached(inside, length) ? inside - length : inside;
        // An earlier cycle's births are this one's, whole lengths older. The
        // newest birth of cycle c is at least now + (c - 1) * length old.
        for (let c = 0; !reached(now + (c - 1) * length, keep); c++) {
          visit(top, now + c * length, 0, base, Infinity, source, trails, show(c));
        }
      } else visit(top, seconds, 0, base, Infinity, source, trails, show(0));
    } finally {
      shift.on = prevOn;
      shift.x = prevX;
      shift.y = prevY;
    }
    return out.sort((a, b) => a.tick - b.tick || b.cycle - a.cycle).map(({ made }) => made);
  }

  const look = (level, u) => ({ alpha: level.alphaAt(u), colour: level.colourAt(u) });

  return Object.freeze({
    at: (seconds, key) => collect('at', seconds, key, false, (level, p, age) => {
      if (reached(age, p.life)) return null;
      const u = age / p.life;
      const size = p.size * level.sizeAt(u);
      if (!Number.isFinite(size)) throw new RangeError(`particles: the size of ${shown(level.name)} times its sizeOverLife must be finite, got ${size} at ${u}`);
      return { emitter: level.name, id: p.id, ...walk(R, level, p, [age], ckptFor(level))[0], age, life: p.life, u, size, ...look(level, u) };
    }),
    ribbons: (seconds, key) => collect('ribbons', seconds, key, true, (level, p, age) => {
      const { ribbon } = level;
      if (!ribbon || reached(age, p.life + ribbon.seconds)) return null;
      const head = reached(age, p.life) ? p.life : age;
      const tail = Math.max(0, age - ribbon.seconds);
      // Joints sit at fixed ages, so they stay put while the two ends move. One
      // that all but meets an end is left out: its direction would be rounding.
      const gap = ribbon.seconds / ribbon.samples;
      const ages = [tail];
      for (let k = Math.floor(tail / gap); k * gap < head - 1e-6 * gap; k++) {
        if (k * gap > tail + 1e-6 * gap) ages.push(k * gap);
      }
      ages.push(head);
      const points = [];
      for (const { x, y } of walk(R, level, p, ages, ckptFor(level)).reverse()) {
        const q = points[points.length - 1];
        if (!q || Math.hypot(x - q[0], y - q[1]) > 1e-9 * Math.max(1, Math.abs(x), Math.abs(y))) points.push([x, y]);
      }
      if (points.length < 2) return null;
      const widthAt = (q) => {
        const width = ribbon.width * ribbon.widthAt(Math.min(1, q));
        if (!(width <= FAR)) throw new RangeError(`particles: ${ribbon.where}.width times its widthOverLength must stay within ${FAR}, got ${width} at ${q}`);
        return width;
      };
      const u = head / p.life;
      return {
        emitter: level.name, id: p.id, age, life: p.life, u, ...look(level, u), points,
        outline: outline(points, widthAt, { cap: 'butt', miterLimit: ribbon.miterLimit }),
      };
    }),
  });
}

module.exports = { particles };
