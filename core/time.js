// Authored time: where a moment sits in a window, how a move gets there, and
// which shot a frame belongs to.
//
// The playhead is a piece's only clock, and nothing here knows what moves. A
// span places a moment inside a window, a rate shapes how a move accelerates, a
// tween fuses the two into one value, and a shot list puts every cut on a whole
// frame of the piece's own grid. A spring and a follower give a move weight:
// seconds since a cue in, a damped response out. A key track strings many
// values on one line with holds and breakdowns, stopping on each key or
// flowing through them, and a gait counts strides that
// the picture and the footsteps read alike. A beat grid puts bars and beats of
// a tempo on seconds and on the frames shots cut on, with the off-beats swung.
// A loop closes a motion on its own start, a palindrome goes there and back,
// and a cadence counts drawings a second at any frame rate.
// Transitions between shots are not here.

'use strict';

const { clamp01, unlerp, smoothstep, lerp } = require('./num.js');

/** A window runs forwards between finite ends. Equal ends are one instant. */
function checkWindow(who, a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) {
    throw new RangeError(`${who}: a window needs finite ends with start <= end, got [${a}, ${b}]`);
  }
}

/**
 * Where x sits in the window [a, b], as [0, 1], held at both ends.
 *
 * Any unit works when all three share it: playhead, seconds or frames. A
 * ZERO-LENGTH WINDOW IS A CUT: 0 before `a` and 1 from `a` on. `unlerp` answers
 * 0 there, which for time would be a change that never happens.
 */
function span(a, b, x) {
  checkWindow('span', a, b);
  if (!Number.isFinite(x)) throw new TypeError(`span: the moment must be a finite number, got ${x}`);
  if (a === b) return x < a ? 0 : 1;
  return unlerp(a, b, x);
}

// Outside (0, 1) a rate has a value rather than an extrapolation: exactly its
// start before the move and exactly its end after it, so nothing downstream
// has to clamp and the arithmetic cannot leave a move a hair short of 1.
const unit = (f) => (x) => (x <= 0 ? 0 : x >= 1 ? 1 : f(x));

// The conventional back-out constant: the move passes its mark by about 10%.
const OVERSHOOT = 1.70158;

/**
 * Named rate curves: how far a move has got for how much of its time has gone.
 * Each starts at 0 and arrives at 1, except `bump`, which goes out and comes
 * back. Frozen, because every piece in a page shares one table.
 */
const ease = Object.freeze({
  // Constant speed: a scan, a plotter, anything mechanical.
  linear: clamp01,
  // Cubic: leaves from rest and arrives at speed.
  in: unit((u) => u * u * u),
  // Cubic: leaves at speed and arrives at rest.
  out: unit((u) => { const v = 1 - u; return 1 - v * v * v; }),
  // Cubic: rest to rest, with most of the travel in the middle.
  inOut: unit((u) => { if (u < 0.5) return 4 * u * u * u; const v = 1 - u; return 1 - 4 * v * v * v; }),
  // Hermite smoothstep: a gentler rest to rest.
  smooth: (x) => smoothstep(0, 1, x),
  // Passes its mark and settles back onto it.
  back: unit((u) => { const v = u - 1; return 1 + v * v * ((OVERSHOOT + 1) * v + OVERSHOOT); }),
  // An event: out to 1 at the middle and back to 0, at rest at both ends and
  // at the peak. 0 outside the window, so it happens there and nowhere else.
  bump: (x) => {
    if (x <= 0 || x >= 1) return 0;
    const v = 1 - Math.abs(2 * x - 1);
    return v * v * (3 - 2 * v);
  },
});

/**
 * A window and a rate as one value: `tween(a, b, rate)(x)` is `rate(span(a, b, x))`.
 * The move can then sit in a table that `draw` and `sound` both read, instead
 * of being an expression written separately in each.
 */
function tween(a, b, rate) {
  checkWindow('tween', a, b);
  if (typeof rate !== 'function') throw new TypeError('tween: the rate must be a function of [0, 1], such as ease.out');
  return (x) => rate(span(a, b, x));
}

/**
 * The last index i with at[i] <= x, or -1 before the first. `at` never falls,
 * so of several equal entries the last one wins: the later key, the step that
 * starts there.
 */
function lastAtOrBefore(at, x) {
  let lo = -1;
  let hi = at.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (at[mid] <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * A key track: `keys([[at, value, rate], ...])(x)` passes through every value
 * at its `at` and moves between neighbours at the rate the earlier key names
 * (`ease.linear` when it names none), so each key carries the spacing chart to
 * the next.
 *
 * `at` shares a unit with `x`, frames or seconds, and never falls. Two keys
 * with one value are a hold. Two keys at one `at` are a cut: the earlier value
 * before it, the later from it on. The track holds its first value before the
 * first key and its last after the last. Each value is exact on its key.
 */
function keys(list) {
  if (!Array.isArray(list) || list.length === 0) throw new TypeError('keys: needs a non-empty list of [at, value] or [at, value, rate]');
  const at = [];
  const value = [];
  const rate = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!Array.isArray(item) || item.length < 2 || item.length > 3) {
      throw new TypeError(`keys: entry ${i} must be [at, value] or [at, value, rate]`);
    }
    const [x, v, r = ease.linear] = item;
    if (!Number.isFinite(x)) throw new TypeError(`keys: entry ${i} needs a finite time, got ${x}`);
    if (i > 0 && x < at[i - 1]) throw new RangeError(`keys: entry ${i} at ${x} comes before entry ${i - 1} at ${at[i - 1]}; list keys in time order`);
    if (!Number.isFinite(v)) throw new TypeError(`keys: entry ${i} needs a finite value, got ${v}`);
    if (typeof r !== 'function') throw new TypeError(`keys: entry ${i}'s rate must be a function of [0, 1], such as ease.out`);
    at.push(x); value.push(v); rate.push(r);
  }
  const last = at.length - 1;
  return Object.freeze((x) => {
    if (!Number.isFinite(x)) throw new TypeError(`keys: the moment must be a finite number, got ${x}`);
    const i = lastAtOrBefore(at, x);
    if (i < 0) return value[0];
    if (i === last) return value[last];
    // at[i] <= x < at[i + 1], so the window is never a cut here.
    return lerp(value[i], value[i + 1], rate[i]((x - at[i]) / (at[i + 1] - at[i])));
  });
}

/**
 * A key track that passes through its keys: `flow([[at, value], ...])(x)` is a
 * monotone cubic through every value, so a chain of poses reads as one move
 * that slows and speeds up across its keys instead of stopping on each.
 *
 * The slope at a key is the weighted harmonic mean of the straight slopes on
 * either side, the nearer key weighing more, and 0 where they differ in sign
 * or either is 0, so the track never passes outside its two neighbouring
 * values: no overshoot, and a hold stays still. It starts and ends at rest, as
 * does each side of a cut. With two keys it is `ease.smooth`.
 *
 * `at` and `value` are as for `keys`: one unit with `x`, never falling, each
 * value exact on its key, two keys at one `at` a cut. The track holds its first
 * value before the first key and its last after the last.
 */
function flow(list) {
  if (!Array.isArray(list) || list.length === 0) throw new TypeError('flow: needs a non-empty list of [at, value]');
  const at = [];
  const value = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!Array.isArray(item) || item.length !== 2) throw new TypeError(`flow: entry ${i} must be [at, value]; flow sets its own spacing, so a key takes no rate`);
    const [x, v] = item;
    if (!Number.isFinite(x)) throw new TypeError(`flow: entry ${i} needs a finite time, got ${x}`);
    if (i && x < at[i - 1]) throw new RangeError(`flow: entry ${i} at ${x} comes before entry ${i - 1} at ${at[i - 1]}; list keys in time order`);
    if (!Number.isFinite(v)) throw new TypeError(`flow: entry ${i} needs a finite value, got ${v}`);
    at.push(x); value.push(v);
  }
  const last = at.length - 1;
  // The straight slope of each segment; a cut has none and ends both its sides.
  const slope = [];
  for (let i = 0; i < last; i++) slope.push(at[i + 1] > at[i] ? (value[i + 1] - value[i]) / (at[i + 1] - at[i]) : null);
  const tangent = value.map((_, i) => {
    const a = slope[i - 1];
    const b = slope[i];
    if (a == null || b == null || a * b <= 0) return 0;
    const ha = at[i] - at[i - 1];
    const hb = at[i + 1] - at[i];
    const wa = 2 * hb + ha;
    const wb = hb + 2 * ha;
    return (wa + wb) / (wa / a + wb / b);
  });
  return Object.freeze((x) => {
    if (!Number.isFinite(x)) throw new TypeError(`flow: the moment must be a finite number, got ${x}`);
    const i = lastAtOrBefore(at, x);
    if (i < 0) return value[0];
    if (i >= last) return value[last];
    // at[i] <= x < at[i + 1], so the segment is never a cut here.
    const h = at[i + 1] - at[i];
    const u = (x - at[i]) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    const y = value[i] + (value[i + 1] - value[i]) * (3 * u2 - 2 * u3)
      + h * (tangent[i] * (u3 - 2 * u2 + u) + tangent[i + 1] * (u3 - u2));
    // The cubic stays between its two keys; this only removes rounding.
    return Math.min(Math.max(y, Math.min(value[i], value[i + 1])), Math.max(value[i], value[i + 1]));
  });
}

/**
 * A gait: `gait(start, lengths)(x)` counts strides. The whole part is the step
 * under way, from 0, and the fraction is how far through it the stride has got,
 * straight in time; each step begins on its contact. Before `start` it is 0 and
 * after the last step `lengths.length`: standing on a contact.
 *
 * `start` and each step's length share a unit with `x`, frames or seconds, and
 * lengths may differ, as when steps quicken. `contacts` is every contact in that
 * unit, `start` first and the end of the last step last, so the picture reads
 * the stride and the soundtrack puts a footfall on each contact from one list.
 */
function gait(start, lengths) {
  if (!Number.isFinite(start)) throw new TypeError(`gait: the start must be a finite number, got ${start}`);
  if (!Array.isArray(lengths) || lengths.length === 0) throw new TypeError('gait: needs a non-empty list of step lengths');
  const contacts = [start];
  for (let i = 0; i < lengths.length; i++) {
    const n = lengths[i];
    if (!Number.isFinite(n) || n <= 0) throw new RangeError(`gait: step ${i} must last a positive, finite time, got ${n}`);
    contacts.push(contacts[i] + n);
  }
  const steps = lengths.length;
  const stride = (x) => {
    if (!Number.isFinite(x)) throw new TypeError(`gait: the moment must be a finite number, got ${x}`);
    const i = lastAtOrBefore(contacts, x);
    if (i < 0) return 0;
    if (i >= steps) return steps;
    return i + (x - contacts[i]) / (contacts[i + 1] - contacts[i]);
  };
  stride.contacts = Object.freeze(contacts);
  return Object.freeze(stride);
}

/**
 * Which contacts of a gait are down: `gaitAt(walk, x, { count, duty, phases })`
 * reads the stride `walk(x)` as `count` contact channels (default 2) taking
 * turns. One cycle of all channels spans `count` steps of the gait; channel j
 * starts its cycle `phases[j]` of the way in (default j / count) and stays down
 * for `duty` of it (default 0.6, or one duty a channel), then swings to its
 * next anchor.
 *
 * Returns frozen `{ stride, step, phase, contacts }`, each contact
 * `{ index, planted, anchor, nextAnchor, u, duty, phase }`. A planted contact
 * holds `anchor` while `u` runs 0 to 1 through its stance; a swinging one leaves
 * `anchor` for `nextAnchor`, `u` its progress. Touch-down makes the next anchor
 * the planted one, so a planted anchor never changes while it is down.
 */
function gaitAt(walk, x, opts = {}) {
  if (typeof walk !== 'function' || !Array.isArray(walk.contacts) || walk.contacts.length < 2) {
    throw new TypeError('gaitAt: needs the gait function gait() returned');
  }
  if (!Number.isFinite(x)) throw new TypeError(`gaitAt: the moment must be a finite number, got ${x}`);
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError(`gaitAt: options must be { count, duty, phases }, got ${Array.isArray(opts) ? '[...]' : opts}`);
  }
  const { count, duty = 0.6, phases = null } = opts;
  let phaseList;
  if (phases !== null) {
    if (!Array.isArray(phases) || phases.length === 0) throw new TypeError(`gaitAt: phases must be a non-empty list of numbers in [0, 1), got ${phases}`);
    if (!phases.every((p) => Number.isFinite(p) && p >= 0 && p < 1)) {
      throw new RangeError(`gaitAt: phases must each be a finite number in [0, 1), got [${phases.join(', ')}]`);
    }
    if (count !== undefined && count !== phases.length) throw new RangeError(`gaitAt: count (${count}) must match phases.length (${phases.length})`);
    phaseList = phases.slice();
  } else {
    const n = count ?? 2;
    if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`gaitAt: count must be a whole number of contacts >= 1, got ${count}`);
    phaseList = Array.from({ length: n }, (_, j) => j / n);
  }
  const n = phaseList.length;
  const okDuty = (d) => Number.isFinite(d) && d > 0 && d < 1;
  const dutyList = Array.isArray(duty) ? duty.slice() : Array(n).fill(duty);
  if (dutyList.length !== n || !dutyList.every(okDuty)) {
    throw new RangeError(`gaitAt: duty must be a number in (0, 1) or a list of ${n} of them, got ${Array.isArray(duty) ? `[${duty.join(', ')}]` : duty}`);
  }
  const w = walk(x);
  const step = Math.floor(w);
  const cycle = w / n;
  const contacts = phaseList.map((p, j) => {
    const d = dutyList[j];
    const rel = cycle - p;
    const turn = Math.floor(rel);
    const frac = rel - turn;
    const planted = frac < d;
    return Object.freeze({
      index: j,
      planted,
      anchor: turn,
      nextAnchor: planted ? turn : turn + 1,
      u: planted ? frac / d : (frac - d) / (1 - d),
      duty: d,
      phase: p,
    });
  });
  return Object.freeze({ stride: w, step, phase: w - step, contacts: Object.freeze(contacts) });
}

/**
 * The drawing a frame shows when each drawing is held for `n` frames, 2 on
 * twos and 3 on threes: `{ seconds, index }`, the hold's first-frame time and
 * the drawing's count from 0. `clock` is the clock `draw` receives, or any
 * `{ frame, hz }`; a fractional frame, such as seconds times the rate, works too.
 * A still's clock, hz 0 at frame 0, shows the first drawing.
 */
function drawingAt(clock, n = 2) {
  const { frame, hz } = clock || {};
  if (!Number.isFinite(frame)) throw new TypeError(`drawingAt: needs a clock with a finite frame, got ${frame}`);
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`drawingAt: hold each drawing for a whole number of frames >= 1, got ${n}`);
  if (hz === 0 && frame === 0) return { seconds: 0, index: 0 };
  if (!Number.isFinite(hz) || hz <= 0) throw new RangeError(`drawingAt: needs a clock with a positive hz, or a still's (hz 0 at frame 0), got ${hz}`);
  // The nudge keeps a frame computed from seconds, 49.999999 for 50, in its hold.
  const index = Math.floor((frame + 1e-9) / n);
  return { seconds: (index * n) / hz, index };
}

function checkLength(who, length) {
  if (!Number.isFinite(length) || length <= 0) throw new RangeError(`${who}: the length must be a positive, finite time, got ${length}`);
}

/** Where x falls in a cycle of `length`, as [0, length), before 0 as after it. */
function wrapped(who, x, length) {
  if (!Number.isFinite(x)) throw new TypeError(`${who}: the moment must be a finite number, got ${x}`);
  const r = x % length;
  // A hair below 0 adds up to the whole length, so it wraps again.
  return r > 0 ? r : (r + length) % length;
}

/**
 * A motion closed into a loop: `looped(f, length, blend)(x)` is `f` read within
 * each cycle of `length`, and over the last `blend` of it (a quarter by
 * default) the value eases into `f` read one cycle earlier, which runs up to
 * `f(0)`. The last frame leads into the first with the position and the speed
 * `f` has at 0, whatever the frame rate. Outside the blend it is exactly `f`.
 *
 * `f` must answer a finite number on [-blend, length): it is read before 0. A
 * corner or a jump `f` has at 0 stays. An `f` that travels is carried back over
 * the blend, so it gains nothing a cycle.
 *
 * `length` and `x` share a unit. The length is the time the frames fill:
 * `clock.frames / clock.hz` in seconds, or `clock.frames` in frames. It is not
 * `clock.duration`, which need not hold a whole number of frames.
 */
function looped(f, length, blend = length / 4) {
  if (typeof f !== 'function') throw new TypeError('looped: the motion must be a function of time, such as a tween');
  checkLength('looped', length);
  if (!Number.isFinite(blend) || blend <= 0 || blend > length) {
    throw new RangeError(`looped: the blend must be above 0 and no longer than the loop, ${length}, got ${blend}`);
  }
  return Object.freeze((x) => {
    const u = wrapped('looped', x, length);
    const back = smoothstep(length - blend, length, u);
    return back === 0 ? f(u) : lerp(f(u), f(u - length), back);
  });
}

/**
 * There and back: `palindrome(length, rate)(x)` goes from 0 at the start of each
 * cycle to 1 half way and returns over the same values, so whatever it drives
 * comes back along its own path.
 *
 * `rate` shapes each way. The default, `ease.smooth`, rests at the turn and at
 * the seam; a rate that moves at its ends, such as `ease.linear`, turns a
 * corner at both. A cycle of an even number of frames draws the turn itself; on
 * an odd number the turn falls between two frames. `length` is as for `looped`.
 */
function palindrome(length, rate = ease.smooth) {
  checkLength('palindrome', length);
  if (typeof rate !== 'function') throw new TypeError('palindrome: the rate must be a function of [0, 1], such as ease.smooth');
  return Object.freeze((x) => rate(1 - Math.abs((2 * wrapped('palindrome', x, length)) / length - 1)));
}

/**
 * The drawing a frame shows at `rate` drawings a SECOND, whatever the frame
 * rate: `{ seconds, index }`, the drawing's own start and its count from 0.
 * `drawingAt` takes frames a drawing instead, so its drawings a second change
 * with `hz`. `clock` is as for `drawingAt`.
 *
 * A pose read at `seconds` and marks addressed by `index` are the same at each
 * instant two frame rates share: on a looping film, only when
 * `clock.frames / clock.hz` is equal; a film that does not loop needs no such
 * condition. Holds are as even as whole frames allow, but the end of a film
 * that does not loop can cut its last one short. `seconds` can fall between
 * frames. A rate above `hz` skips drawings.
 *
 * On a looping clock the rate becomes the nearest that fits a whole number of
 * drawings, at least one, in the loop's frames, so the last is not cut short
 * and `index` starts again at 0. Variants cycled with `index % k` show one twice
 * across the seam when the count leaves 1 over `k`; a `k` that divides the
 * count does not.
 */
function cadence(clock, rate) {
  const { frame, hz, loop, frames } = clock || {};
  if (!Number.isFinite(frame)) throw new TypeError(`cadence: needs a clock with a finite frame, got ${frame}`);
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError(`cadence: the rate must be a positive, finite number of drawings a second, got ${rate}`);
  if (hz === 0 && frame === 0) return { seconds: 0, index: 0 };
  if (!Number.isFinite(hz) || hz <= 0) throw new RangeError(`cadence: needs a clock with a positive hz, or a still's (hz 0 at frame 0), got ${hz}`);
  // The nudges are drawingAt's: a product a hair under a whole drawing is in it,
  // and one a hair under a half rounds alike at every frame rate.
  if (loop !== true) {
    const index = Math.floor((frame * rate) / hz + 1e-9);
    return { seconds: index / rate, index };
  }
  if (!Number.isSafeInteger(frames) || frames < 1) throw new RangeError(`cadence: a looping clock needs a whole number of frames >= 1, got ${frames}`);
  const count = Math.max(1, Math.round((rate * frames) / hz + 1e-9));
  const whole = Math.floor((frame * count) / frames + 1e-9);
  const index = ((whole % count) + count) % count;
  return { seconds: (index * frames) / (hz * count), index };
}

/**
 * Resolve a shot list onto a timeline's frames.
 *
 * `list` is [[name, seconds], ...] in playing order. Each cut lands on the frame
 * nearest its time, `round(hz * elapsed)`, so every boundary is a whole frame.
 * NOTHING IS COMPARED IN SECONDS: 0.1 + 0.2 is not 0.3, and a boundary summed in
 * seconds can land a float either side of a frame's time. Compared as integers,
 * a frame falls on the same side of a cut however the playhead arrived.
 *
 * `timeline` is anything with `hz` and `frames`: the clock `draw` receives or the
 * timeline `sound` receives, so picture and sound resolve the same cuts. The
 * shots must fill it exactly. Returns frozen `{ name, index, start, end }`,
 * with `end` exclusive; the frame at `start` is the cut into the shot.
 */
function shots(list, timeline) {
  if (!timeline || !Number.isFinite(timeline.hz) || timeline.hz <= 0
      || !Number.isSafeInteger(timeline.frames) || timeline.frames < 1) {
    throw new RangeError('shots: needs a timeline with a positive hz and whole frames; a still has no shots');
  }
  if (!Array.isArray(list) || list.length === 0) throw new TypeError('shots: needs a non-empty list of [name, seconds]');
  const out = [];
  let elapsed = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || !item[0]) {
      throw new TypeError(`shots: entry ${i} must be [name, seconds]`);
    }
    const [name, seconds] = item;
    // A name finds its shot, in cue tables and strips, so two shots cannot share one.
    if (out.some((shot) => shot.name === name)) throw new RangeError(`shots: "${name}" names two shots; give each shot its own name`);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new RangeError(`shots: "${name}" must last a positive, finite number of seconds, got ${seconds}`);
    }
    elapsed += seconds;
    const end = Math.round(elapsed * timeline.hz);
    if (end <= start) throw new RangeError(`shots: "${name}" (${seconds} s) holds no whole frame at ${timeline.hz} Hz`);
    out.push(Object.freeze({ name, index: i, start, end }));
    start = end;
  }
  if (start !== timeline.frames) {
    throw new RangeError(`shots: the list lasts ${start} frames (${elapsed} s at ${timeline.hz} Hz) and the timeline holds ${timeline.frames}`);
  }
  Object.freeze(out);
  shotStarts.set(out, out.map((shot) => shot.start));
  return out;
}

// The starts of each list shots() returned, read once: that list and its
// shots are frozen, so they cannot change under shotAt.
const shotStarts = new WeakMap();

/** The shot holding a whole frame, found by integer comparison. */
function shotAt(list, frame) {
  // The raw [name, seconds] list has no frames; without this it would answer
  // its first shot for every frame.
  if (!Array.isArray(list) || list.length === 0 || !Number.isInteger(list[0].start)) {
    throw new TypeError('shotAt: needs the list shots() returned');
  }
  if (!Number.isInteger(frame) || frame < list[0].start || frame >= list[list.length - 1].end) {
    throw new RangeError(`shotAt: ${frame} is not a whole frame of this shot list`);
  }
  const starts = shotStarts.get(list) || list.map((shot) => shot.start);
  return list[lastAtOrBefore(starts, frame)];
}

/**
 * A beat grid: `bars({ bpm, beats, start, swing })` places bars and beats of
 * one tempo in seconds and on frames. `bpm` is beats a minute, `beats` the
 * beats a bar (default 4), `start` the second bar 0 beat 0 sits at (default
 * 0) and `swing`, from 0 to 1, how far each off-beat is delayed: at 0 the
 * grid is straight, at 1 the off-beat sits two thirds through its beat, a
 * triplet swing. On-beats never move.
 *
 * `seconds(bar, beat)` is the second a bar and beat sit at; `beat` may be a
 * fraction (0.5 is the off-beat, 0.25 a sixteenth) and may pass the bar (bar 0
 * beat 5 at 4 beats a bar is bar 1 beat 1). `frame(bar, beat, hz)` is the
 * nearest whole frame at `hz`, rounded as `shots` rounds a cut, so a cut on a
 * bar line and a beat on it share one frame. The grid is frozen and carries
 * its four values, so `draw` and `sound` read one tempo.
 */
function bars(opts) {
  const { bpm, beats = 4, start = 0, swing = 0 } = opts || {};
  if (!Number.isFinite(bpm) || bpm <= 0) throw new RangeError(`bars: bpm must be a positive, finite number of beats a minute, got ${bpm}`);
  if (!Number.isSafeInteger(beats) || beats < 1) throw new RangeError(`bars: beats must be a whole number of beats a bar, 1 or more, got ${beats}`);
  if (!Number.isFinite(start) || start < 0) throw new RangeError(`bars: start must be a finite number of seconds, 0 or more, got ${start}`);
  if (!Number.isFinite(swing) || swing < 0 || swing > 1) throw new RangeError(`bars: swing must be from 0 to 1, got ${swing}`);
  // Where the off-beat sits in its beat: 0.5 straight, 2/3 at full swing.
  const half = 0.5 + swing / 6;
  const seconds = (bar, beat = 0) => {
    if (!Number.isFinite(bar) || !Number.isFinite(beat)) throw new TypeError(`bars: the bar and beat must be finite numbers, got ${bar}, ${beat}`);
    const n = bar * beats + beat;
    const whole = Math.floor(n);
    const f = n - whole;
    const swung = f <= 0.5 ? f * (half / 0.5) : half + (f - 0.5) * ((1 - half) / 0.5);
    return start + (whole + swung) * (60 / bpm);
  };
  const frame = (bar, beat, hz) => {
    if (!Number.isFinite(hz) || hz <= 0) throw new RangeError(`bars: hz must be a positive, finite frame rate, got ${hz}`);
    return Math.round(seconds(bar, beat) * hz);
  };
  return Object.freeze({ bpm, beats, start, swing, seconds, frame });
}

// A spring has settled once it stays within this fraction of its travel.
const SETTLE = 1e-3;
// Steps a second that `follow` takes from its cue, reading its driver once each.
const FOLLOW_HZ = 240;

/** Stiffness in 1/s², damping as a ratio (1 is critical), delay in seconds. */
function checkSpring(who, opts) {
  const { stiffness, damping, delay = 0 } = opts || {};
  if (!Number.isFinite(stiffness) || stiffness <= 0) {
    throw new RangeError(`${who}: stiffness must be a positive, finite number, got ${stiffness}`);
  }
  if (!Number.isFinite(damping) || damping <= 0) {
    throw new RangeError(`${who}: damping must be a positive, finite ratio, got ${damping}; 1 is critical`);
  }
  if (!Number.isFinite(delay) || delay < 0) {
    throw new RangeError(`${who}: delay must be a finite number of seconds >= 0, got ${delay}`);
  }
  return { w: Math.sqrt(stiffness), z: damping, delay };
}

/**
 * How a free damped oscillator, f'' + 2zw f' + w² f = 0, carries its offset f
 * and velocity g over `dt` seconds: out = [f from f, f from g, g from f, g from g].
 * Once the decay underflows every entry is exactly 0, so a large time cannot
 * meet a cosine of an overflowed angle and answer NaN.
 */
function carry(w, z, dt, out) {
  if (z < 1) {
    const s = z * w;
    const d = w * Math.sqrt(1 - z * z);
    const e = Math.exp(-s * dt);
    const c = Math.cos(d * dt);
    const n = Math.sin(d * dt) / d;
    out[0] = e * (c + s * n); out[1] = e * n; out[2] = -e * w * w * n; out[3] = e * (c - s * n);
  } else if (z === 1) {
    const e = Math.exp(-w * dt);
    out[0] = e * (1 + w * dt); out[1] = e * dt; out[2] = -e * w * w * dt; out[3] = e * (1 - w * dt);
  } else {
    // The slow root as w² over the fast one: -zw + q would cancel at high damping.
    const k = z + Math.sqrt(z * z - 1);
    const r1 = -w / k;
    const r2 = -w * k;
    const e1 = Math.exp(r1 * dt);
    const e2 = Math.exp(r2 * dt);
    out[0] = (r2 * e1 - r1 * e2) / (r2 - r1); out[1] = (e2 - e1) / (r2 - r1);
    out[2] = r1 * r2 * (e1 - e2) / (r2 - r1); out[3] = (r2 * e2 - r1 * e1) / (r2 - r1);
  }
  if (!(Math.abs(out[0]) + Math.abs(out[1]) + Math.abs(out[3]) > 0)) out.fill(0);
}

/**
 * A damped spring released at a cue: `spring(opts)(s)` is how far a part has
 * got towards its mark `s` seconds after the cue, from 0 at rest to 1.
 *
 * Under-damped (damping < 1) passes the mark and rings; critical (1) arrives
 * soonest without passing it; over-damped (> 1) creeps in. 0 before the cue and
 * through its delay. `settle` is the time since the cue from which the value
 * stays within 0.1% of the mark. `s < 0 ? 0 : 1 - spring(opts)(s)` is a part
 * kicked off its mark at the cue coming back to rest, a recoil.
 */
function spring(opts) {
  const { w, z, delay } = checkSpring('spring', opts);
  const m = new Float64Array(4);
  const at = (u) => { carry(w, z, u, m); return 1 - m[0]; };
  // The last time |1 - x| is SETTLE, found by bisection where it falls through
  // it once: from the last swing that reaches it to the next crossing of the
  // mark when the spring rings, otherwise from the release.
  let lo = 0;
  let hi = 1 / w;
  if (z < 1) {
    const d = w * Math.sqrt(1 - z * z);
    const swing = Math.floor(Math.log(1 / SETTLE) * d / (z * w * Math.PI));
    lo = swing * Math.PI / d;
    hi = lo + (Math.PI - Math.atan2(d, z * w)) / d;
  } else {
    while (1 - at(hi) > SETTLE) hi *= 2;
  }
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (Math.abs(1 - at(mid)) > SETTLE) lo = mid;
    else hi = mid;
  }
  const move = (s) => {
    if (!Number.isFinite(s)) throw new TypeError(`spring: the time since the cue must be a finite number, got ${s}`);
    return s <= delay ? 0 : at(s - delay);
  };
  move.settle = delay + hi;
  return Object.freeze(move);
}

/**
 * A part that follows a driver: `follow(driver, opts)(s)` is where a part hung
 * on a spring behind `driver`, read `delay` seconds late, sits `s` seconds after
 * the cue. It trails a moving driver, passes it when the driver stops and
 * settles on it.
 *
 * The part is at rest on its driver at the cue and sits on it before. Each call
 * steps from the cue at FOLLOW_HZ, taking the driver as straight between steps
 * and carrying the spring exactly across each, so its work grows with `s`.
 */
function follow(driver, opts) {
  if (typeof driver !== 'function') {
    throw new TypeError('follow: the driver must be a function of seconds since the cue, such as a tween or a spring');
  }
  const { w, z, delay } = checkSpring('follow', opts);
  const h = 1 / FOLLOW_HZ;
  const step = new Float64Array(4);
  const rest = new Float64Array(4);
  carry(w, z, h, step);
  return (s) => {
    if (!Number.isFinite(s)) throw new TypeError(`follow: the time since the cue must be a finite number, got ${s}`);
    if (s <= 0) return driver(s - delay);
    const n = Math.floor(s / h);
    const r = s - n * h;
    if (r > 0) carry(w, z, r, rest);
    let a = driver(-delay);
    let y = a;
    let v = 0;
    for (let i = 1; i <= (r > 0 ? n + 1 : n); i++) {
      const full = i <= n;
      const m = full ? step : rest;
      const next = driver((full ? i * h : s) - delay);
      const slope = (next - a) / (full ? h : r);
      // Drag holds a part moving at `slope` 2z/w seconds of travel behind.
      const lag = -2 * z * slope / w;
      const f = y - a - lag;
      const g = v - slope;
      y = next + lag + m[0] * f + m[1] * g;
      v = slope + m[2] * f + m[3] * g;
      a = next;
    }
    return y;
  };
}

/**
 * Superposed damped-spring impulse responses: `recoil(events, opts)(s)` sums
 * velocity kicks from `events` (`t` numbers or `{ t | at | seconds, weight | normalImpulse }`
 * in non-decreasing time order), normalized so a single unit-weight hit starts
 * at 0, peaks at 1 at `peakAt` seconds after the hit, rings when under-damped,
 * and settles within `settle` seconds: within 0.1% of rest from half of it,
 * easing continuously to exactly 0 at it. Empty `events` answers 0 everywhere.
 */
function recoil(events, opts) {
  if (!Array.isArray(events)) {
    throw new TypeError('recoil: events must be a list of impulse times or { t, weight } objects');
  }
  const { w, z, delay } = checkSpring('recoil', opts);
  const { scale = 1 } = opts || {};
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new RangeError(`recoil: scale must be a positive, finite number, got ${scale}`);
  }
  const at = new Float64Array(events.length);
  const weight = new Float64Array(events.length);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const rawT = typeof e === 'number' ? e : e && typeof e === 'object' ? (e.t ?? e.at ?? e.seconds) : Number.NaN;
    if (!Number.isFinite(rawT)) throw new TypeError(`recoil: event ${i} needs a finite time, got ${rawT}`);
    if (i > 0 && rawT < at[i - 1]) {
      throw new RangeError(`recoil: event ${i} at ${rawT} comes before event ${i - 1} at ${at[i - 1]}; list events in time order`);
    }
    const rawW = typeof e === 'number' ? 1
      : e.weight !== undefined ? e.weight
        : e.normalImpulse !== undefined ? e.normalImpulse / scale : 1;
    if (!Number.isFinite(rawW)) throw new TypeError(`recoil: event ${i} weight must be a finite number, got ${rawW}`);
    at[i] = rawT;
    weight[i] = rawW;
  }
  const m = new Float64Array(4);
  let dtPeak;
  if (z < 1) {
    const d = w * Math.sqrt(1 - z * z);
    dtPeak = Math.atan2(d, z * w) / d;
  } else if (z === 1) {
    dtPeak = 1 / w;
  } else {
    const k = z + Math.sqrt(z * z - 1);
    const r1 = -w / k;
    const r2 = -w * k;
    dtPeak = Math.log(r1 / r2) / (r2 - r1);
  }
  carry(w, z, dtPeak, m);
  const unitPeak = m[1];
  let hi;
  if (z < 1) {
    const d = w * Math.sqrt(1 - z * z);
    hi = Math.max(dtPeak, Math.log(1 / (SETTLE * d * unitPeak)) / (z * w));
  } else {
    let lo = dtPeak;
    hi = Math.max(dtPeak * 2, 2 / w);
    while ((carry(w, z, hi, m), m[1] / unitPeak) > SETTLE) hi *= 2;
    for (let i = 0; i < 64; i++) {
      const mid = 0.5 * (lo + hi);
      carry(w, z, mid, m);
      if (m[1] / unitPeak > SETTLE) lo = mid;
      else hi = mid;
    }
  }
  // From `hi`, where a kick is within SETTLE of rest, it eases to exactly 0 by
  // `2 * hi` (a smoothstep), so a heavy hit's tail never drops at a cut.
  const end = 2 * hi;
  const move = (s) => {
    if (!Number.isFinite(s)) throw new TypeError(`recoil: the moment must be a finite number, got ${s}`);
    if (at.length === 0) return 0;
    const u = s - delay;
    let sum = 0;
    for (let j = lastAtOrBefore(at, u); j >= 0; j--) {
      const dt = u - at[j];
      if (dt >= end) break;
      if (dt > 0 && weight[j] !== 0) {
        carry(w, z, dt, m);
        let k = m[1] / unitPeak;
        if (dt > hi) {
          const x = (end - dt) / hi;
          k *= x * x * (3 - 2 * x);
        }
        sum += weight[j] * k;
      }
    }
    return sum;
  };
  move.peakAt = delay + dtPeak;
  move.settle = delay + end;
  return Object.freeze(move);
}

// Canonical viseme weight targets: pure numeric articulation curves in [0, 1],
// independent of any face geometry or drawing style.
const VISEME_WEIGHTS = Object.freeze({
  REST: Object.freeze({ open: 0, wide: 0, round: 0, closure: 0, bite: 0, tongue: 0 }),
  MBP: Object.freeze({ open: 0, wide: 0, round: 0, closure: 1, bite: 0, tongue: 0 }),
  FV: Object.freeze({ open: 0.12, wide: 0.25, round: 0, closure: 0.2, bite: 1, tongue: 0 }),
  AA: Object.freeze({ open: 1, wide: 0.2, round: 0.05, closure: 0, bite: 0, tongue: 0.1 }),
  EH: Object.freeze({ open: 0.65, wide: 0.55, round: 0.05, closure: 0, bite: 0, tongue: 0.25 }),
  IY: Object.freeze({ open: 0.35, wide: 1, round: 0, closure: 0, bite: 0, tongue: 0.4 }),
  OH: Object.freeze({ open: 0.72, wide: 0, round: 0.85, closure: 0, bite: 0, tongue: 0.15 }),
  OO: Object.freeze({ open: 0.35, wide: 0, round: 1, closure: 0, bite: 0, tongue: 0.2 }),
  L: Object.freeze({ open: 0.42, wide: 0.2, round: 0.1, closure: 0, bite: 0, tongue: 1 }),
  SZ: Object.freeze({ open: 0.2, wide: 0.5, round: 0.15, closure: 0.15, bite: 0.15, tongue: 0.45 }),
  TDN: Object.freeze({ open: 0.28, wide: 0.25, round: 0.05, closure: 0.1, bite: 0, tongue: 0.65 }),
});

// Reference (F1, F2) centroids matching core/sound.js VOWELS for custom formant classification.
const FORMANT_CENTROIDS = [
  ['a', Math.log(730), Math.log(1090), 'AA'],
  ['e', Math.log(530), Math.log(1840), 'EH'],
  ['i', Math.log(270), Math.log(2290), 'IY'],
  ['o', Math.log(570), Math.log(840), 'OH'],
  ['u', Math.log(300), Math.log(870), 'OO'],
];

const VOWEL_TO_VISEME = { a: 'AA', e: 'EH', i: 'IY', o: 'OH', u: 'OO' };

const DIPHTHONGS = {
  AY: ['AA', 'IY'],
  AW: ['AA', 'OO'],
  OY: ['OH', 'IY'],
  EY: ['EH', 'IY'],
  OW: ['OH', 'OO'],
};

const PHONEME_INFO = {
  AA: { viseme: 'AA', kind: 'vowel' }, AE: { viseme: 'AA', kind: 'vowel' }, AH: { viseme: 'AA', kind: 'vowel' }, A: { viseme: 'AA', kind: 'vowel' },
  EH: { viseme: 'EH', kind: 'vowel' }, IH: { viseme: 'EH', kind: 'vowel' }, ER: { viseme: 'EH', kind: 'vowel' }, E: { viseme: 'EH', kind: 'vowel' },
  IY: { viseme: 'IY', kind: 'vowel' }, I: { viseme: 'IY', kind: 'vowel' },
  AO: { viseme: 'OH', kind: 'vowel' }, OH: { viseme: 'OH', kind: 'vowel' }, O: { viseme: 'OH', kind: 'vowel' },
  UW: { viseme: 'OO', kind: 'vowel' }, UH: { viseme: 'OO', kind: 'vowel' }, OO: { viseme: 'OO', kind: 'vowel' }, U: { viseme: 'OO', kind: 'vowel' },
  M: { viseme: 'MBP', kind: 'bilabial' }, B: { viseme: 'MBP', kind: 'bilabial' }, P: { viseme: 'MBP', kind: 'bilabial' }, MBP: { viseme: 'MBP', kind: 'bilabial' },
  F: { viseme: 'FV', kind: 'consonant' }, V: { viseme: 'FV', kind: 'consonant' }, FV: { viseme: 'FV', kind: 'consonant' },
  L: { viseme: 'L', kind: 'consonant' }, R: { viseme: 'L', kind: 'consonant' }, TH: { viseme: 'L', kind: 'consonant' }, DH: { viseme: 'L', kind: 'consonant' },
  S: { viseme: 'SZ', kind: 'consonant' }, Z: { viseme: 'SZ', kind: 'consonant' }, SH: { viseme: 'SZ', kind: 'consonant' },
  ZH: { viseme: 'SZ', kind: 'consonant' }, CH: { viseme: 'SZ', kind: 'consonant' }, JH: { viseme: 'SZ', kind: 'consonant' },
  J: { viseme: 'SZ', kind: 'consonant' }, SZ: { viseme: 'SZ', kind: 'consonant' },
  T: { viseme: 'TDN', kind: 'consonant' }, D: { viseme: 'TDN', kind: 'consonant' }, N: { viseme: 'TDN', kind: 'consonant' },
  K: { viseme: 'TDN', kind: 'consonant' }, G: { viseme: 'TDN', kind: 'consonant' }, NG: { viseme: 'TDN', kind: 'consonant' },
  HH: { viseme: 'TDN', kind: 'consonant' }, H: { viseme: 'TDN', kind: 'consonant' }, TDN: { viseme: 'TDN', kind: 'consonant' },
  W: { viseme: 'OO', kind: 'consonant' }, Y: { viseme: 'IY', kind: 'consonant' },
  REST: { viseme: 'REST', kind: 'pause' }, SIL: { viseme: 'REST', kind: 'pause' }, SP: { viseme: 'REST', kind: 'pause' }, PAU: { viseme: 'REST', kind: 'pause' },
};

const PAUSE_SHORT_MAX = 0.12;
const PAUSE_MED_MAX = 0.35;
const MAX_ANTICIPATION = 0.2;

function classifyFormantViseme(who, key, value) {
  if (typeof value === 'string') {
    const low = value.toLowerCase();
    if (Object.hasOwn(VOWEL_TO_VISEME, low)) return VOWEL_TO_VISEME[low];
    throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples, got ${JSON.stringify(value)}`);
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples`);
  }
  for (let i = 0; i < value.length; i++) {
    const f = value[i];
    if (!Array.isArray(f) || !Number.isFinite(f[0]) || f[0] <= 0) {
      throw new RangeError(`${who}: ${key} ${i} must start with a positive, finite frequency in hertz`);
    }
  }
  const lf1 = Math.log(value[0][0]);
  const hasF2 = value.length >= 2;
  const lf2 = hasF2 ? Math.log(value[1][0]) : 0;
  let best = 'AA';
  let bestDist = Infinity;
  for (const [, c1, c2, viseme] of FORMANT_CENTROIDS) {
    const d = hasF2 ? Math.hypot(lf1 - c1, lf2 - c2) : Math.abs(lf1 - c1);
    if (d < bestDist) { bestDist = d; best = viseme; }
  }
  return best;
}

function parsePhonemeToken(who, raw) {
  if (typeof raw !== 'string') throw new TypeError(`${who}: phoneme token must be a string, got ${String(raw)}`);
  const clean = raw.trim().toUpperCase().replace(/[012]$/, '');
  if (!clean) return null;
  if (Object.hasOwn(DIPHTHONGS, clean)) {
    const [from, to] = DIPHTHONGS[clean];
    return { kind: 'diphthong', from, to, phoneme: clean, weight: 2.2 };
  }
  if (Object.hasOwn(PHONEME_INFO, clean)) {
    const { viseme, kind } = PHONEME_INFO[clean];
    const weight = kind === 'vowel' ? 1.8 : kind === 'bilabial' ? 0.45 : kind === 'pause' ? 1.0 : 0.55;
    return { kind, viseme, phoneme: clean, weight };
  }
  throw new RangeError(`${who}: unknown phoneme token ${JSON.stringify(raw)}`);
}

// Compact ~60-rule deterministic English orthographic G2P fallback for `text` cues.
const G2P_VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const G2P_SOFT_NEXT = new Set(['e', 'i', 'y']);
const G2P_MULTI = [
  ['tion', ['SH', 'AH', 'N']],
  ['sion', ['ZH', 'AH', 'N']],
  ['ought', ['AO', 'T']],
  ['ough', ['OW']],
  ['augh', ['AO']],
  ['eigh', ['EY']],
  ['dge', ['JH']],
  ['tch', ['CH']],
  ['igh', ['AY']],
  ['sch', ['S', 'K']],
  ['ch', ['CH']],
  ['sh', ['SH']],
  ['th', ['TH']],
  ['ph', ['F']],
  ['wh', ['W']],
  ['ng', ['NG']],
  ['ck', ['K']],
  ['qu', ['K', 'W']],
  ['ee', ['IY']],
  ['ea', ['IY']],
  ['oo', ['UW']],
  ['ou', ['AW']],
  ['ow', ['OW']],
  ['oi', ['OY']],
  ['oy', ['OY']],
  ['ai', ['EY']],
  ['ay', ['EY']],
  ['au', ['AO']],
  ['aw', ['AO']],
  ['ei', ['EY']],
  ['ey', ['EY']],
  ['ie', ['IY']],
  ['oa', ['OW']],
  ['oe', ['OW']],
  ['ue', ['UW']],
  ['ui', ['UW']],
  ['eu', ['UW']],
  ['ew', ['UW']],
  ['ar', ['AA', 'R']],
  ['er', ['ER']],
  ['ir', ['ER']],
  ['or', ['AO', 'R']],
  ['ur', ['ER']],
];
const G2P_SINGLE = {
  a: ['AA'], b: ['B'], c: ['K'], d: ['D'], e: ['EH'], f: ['F'], g: ['G'],
  h: ['HH'], i: ['IH'], j: ['JH'], k: ['K'], l: ['L'], m: ['M'], n: ['N'],
  o: ['AO'], p: ['P'], q: ['K'], r: ['R'], s: ['S'], t: ['T'], u: ['AH'],
  v: ['V'], w: ['W'], x: ['K', 'S'], y: ['IH'], z: ['Z'],
};
const G2P_MAGIC_E = { a: 'EY', e: 'IY', i: 'AY', o: 'OW', u: 'UW' };

function wordToPhonemes(rawWord) {
  const w = rawWord.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return [];
  const len = w.length;
  const isVowel = (ch) => G2P_VOWELS.has(ch);
  let vowelCount = 0;
  for (let i = 0; i < len; i++) if (isVowel(w[i])) vowelCount++;
  const hasSilentFinalE = len >= 3 && w[len - 1] === 'e' && vowelCount >= 2
    && !['ee', 'oe', 'ue', 'ie', 'ye'].includes(w.slice(len - 2));
  const magicPos = hasSilentFinalE && !isVowel(w[len - 2]) && len >= 3 && Object.hasOwn(G2P_MAGIC_E, w[len - 3])
    && (len === 3 || !isVowel(w[len - 4])) ? len - 3 : -1;

  const out = [];
  let p = 0;
  while (p < len) {
    // Word-boundary silent clusters: kn-, wr-, gn-, -gn, -mb, gh.
    if (p === 0 && (w.startsWith('kn') || w.startsWith('gn'))) { out.push('N'); p += 2; continue; }
    if (p === 0 && w.startsWith('wr')) { out.push('R'); p += 2; continue; }
    if (p + 2 === len && w.endsWith('mb')) { out.push('M'); p += 2; continue; }
    if (p + 2 === len && w.endsWith('gn')) { out.push('N'); p += 2; continue; }
    if (w.startsWith('gh', p)) { if (p === 0) out.push('G'); p += 2; continue; }

    // Silent final e (after soft c/g has already read it as lookahead).
    if (hasSilentFinalE && p === len - 1) { p++; continue; }

    // Magic-e vowel lengthening (e.g. make, time, hope, cube, these).
    if (p === magicPos) { out.push(G2P_MAGIC_E[w[p]]); p++; continue; }

    // Ordered multi-graph rules (4-, 3- and 2-letter sequences).
    let matched = false;
    for (let r = 0; r < G2P_MULTI.length; r++) {
      const [pat, phones] = G2P_MULTI[r];
      if (w.startsWith(pat, p)) {
        for (const ph of phones) out.push(ph);
        p += pat.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const ch = w[p];
    const next = p + 1 < len ? w[p + 1] : '';

    // Soft c/g before e, i, y.
    if (ch === 'c' && G2P_SOFT_NEXT.has(next)) { out.push('S'); p++; continue; }
    if (ch === 'g' && G2P_SOFT_NEXT.has(next)) { out.push('JH'); p++; continue; }

    // Context-sensitive y, open-syllable final o/e/u.
    if (ch === 'y') {
      if (p === 0 && next && isVowel(next)) out.push('Y');
      else if (p === len - 1) out.push(vowelCount > 1 ? 'IY' : 'AY');
      else out.push('IH');
      p++;
      continue;
    }
    if (ch === 'o' && p === len - 1) { out.push('OW'); p++; continue; }
    if (ch === 'e' && p === len - 1 && vowelCount === 1) { out.push('IY'); p++; continue; }
    if (ch === 'u' && (p === len - 1 || (p + 2 < len && !isVowel(next) && isVowel(w[p + 2])))) {
      out.push('UW'); p++; continue;
    }

    // Collapse double consonants (e.g. ll, bb, tt, ss).
    if (!isVowel(ch) && next === ch) {
      for (const ph of G2P_SINGLE[ch]) out.push(ph);
      p += 2;
      continue;
    }

    for (const ph of G2P_SINGLE[ch]) out.push(ph);
    p++;
  }
  return out;
}

function textToUnits(who, text) {
  const units = [];
  const parts = text.trim().split(/([,.;:!?—]+|\s+)/).filter(Boolean);
  for (const part of parts) {
    if (/^\s+$/.test(part)) continue;
    if (/^[,.;:!?—]+$/.test(part)) {
      const strong = /[.!?]/.test(part);
      if (units.length > 0 && units[units.length - 1].kind !== 'pause') {
        units.push({ kind: 'pause', viseme: 'REST', phoneme: 'REST', pauseSec: strong ? 0.38 : 0.2, weight: strong ? 2.4 : 1.2 });
      }
      continue;
    }
    const clean = part.replace(/'/g, '');
    for (const ph of wordToPhonemes(clean)) {
      const parsed = parsePhonemeToken(who, ph);
      if (parsed) units.push(parsed);
    }
  }
  while (units.length > 0 && units[units.length - 1].kind === 'pause') units.pop();
  return units;
}

function cueToUnits(cue, index) {
  const who = `speechTrack: cue ${index}`;
  const hasPhonemes = cue.phonemes !== undefined;
  const hasFormants = cue.formants !== undefined;
  const hasText = cue.text !== undefined;
  if (!hasPhonemes && !hasFormants && !hasText) {
    throw new TypeError(`${who} must provide phonemes, formants or text`);
  }
  const onsetUnits = [];
  if (cue.onset !== undefined) {
    if (typeof cue.onset !== 'string' || !cue.onset.trim()) {
      throw new TypeError(`${who}: onset must be a non-empty phoneme string, got ${String(cue.onset)}`);
    }
    for (const tok of cue.onset.trim().split(/[\s,]+/)) {
      const parsed = parsePhonemeToken(who, tok);
      if (parsed) onsetUnits.push(parsed);
    }
  }
  const units = [];
  if (hasPhonemes) {
    const rawList = typeof cue.phonemes === 'string'
      ? cue.phonemes.trim().split(/[\s,]+/).filter(Boolean)
      : Array.isArray(cue.phonemes) ? cue.phonemes : null;
    if (!rawList || rawList.length === 0) {
      throw new TypeError(`${who}: phonemes must be a non-empty list or space-separated string of phoneme tokens`);
    }
    for (const tok of rawList) {
      const parsed = parsePhonemeToken(who, tok);
      if (parsed) units.push(parsed);
    }
  } else if (hasFormants) {
    const fromV = classifyFormantViseme(who, 'formants', cue.formants);
    const toV = cue.to !== undefined ? classifyFormantViseme(who, 'to', cue.to) : null;
    if (toV && toV !== fromV) {
      units.push({ kind: 'diphthong', from: fromV, to: toV, phoneme: `${fromV}_${toV}`, weight: 2.2 });
    } else {
      units.push({ kind: 'vowel', viseme: fromV, phoneme: fromV, weight: 1.8 });
    }
  } else {
    if (typeof cue.text !== 'string') throw new TypeError(`${who}: text must be a string, got ${String(cue.text)}`);
    for (const u of textToUnits(who, cue.text)) units.push(u);
  }
  return { onsetUnits, units };
}

// Allocate `totalFrames` across a contiguous run of non-pause units, honoring:
// - >= `hold` frames per emitted viseme segment
// - vowels outranking consonants (including MBP) in tight cues, while MBP outranks non-bilabial consonants
// - 60/40 nucleus/off-glide splits on diphthongs when allocated >= `2 * hold` frames.
function allocateClause(rawUnits, startFrame, totalFrames, hold, hz, level) {
  // Collapse consecutive identical non-diphthong visemes within the same clause,
  // preserving vowel (e.g. W + UW -> OO vowel) and bilabial status.
  const collapsed = [];
  for (const u of rawUnits) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.kind !== 'diphthong' && u.kind !== 'diphthong' && prev.viseme === u.viseme) {
      if (u.kind === 'vowel' && prev.kind !== 'vowel') {
        prev.kind = 'vowel';
        prev.phoneme = u.phoneme;
        prev.weight = Math.max(prev.weight, u.weight);
      } else if (u.kind === 'bilabial' && prev.kind === 'consonant') {
        prev.kind = 'bilabial';
      }
      continue;
    }
    collapsed.push({ ...u });
  }
  if (collapsed.length === 0) return [];

  const maxSlots = Math.max(1, Math.floor(totalFrames / hold));
  const kept = collapsed.slice();

  // If tight, drop weak non-bilabial consonants first, keeping vowels above bilabials so voiced syllables open.
  const dropPriority = (u) => {
    if (u.kind === 'consonant') return u.viseme === 'TDN' ? 1 : u.viseme === 'SZ' ? 2 : 3;
    if (u.kind === 'bilabial') return 4;
    if (u.kind === 'vowel' || u.kind === 'diphthong') return 5;
    return 3;
  };
  while (kept.length > maxSlots) {
    let worst = -1;
    let worstScore = Infinity;
    for (let i = 0; i < kept.length; i++) {
      const s = dropPriority(kept[i]);
      if (s < worstScore) { worstScore = s; worst = i; }
    }
    if (worst < 0) break;
    kept.splice(worst, 1);
  }

  // Decide which diphthongs have budget to split into 2 segments (>= 2 * hold frames each).
  const splitFlags = kept.map((u) => u.kind === 'diphthong');
  const minNeeded = () => kept.reduce((sum, _, i) => sum + (splitFlags[i] ? 2 * hold : hold), 0);
  while (minNeeded() > totalFrames) {
    const idx = splitFlags.lastIndexOf(true);
    if (idx < 0) break;
    splitFlags[idx] = false;
  }

  const mins = kept.map((_, i) => (splitFlags[i] ? 2 * hold : hold));
  const hasVowel = kept.some((u) => u.kind === 'vowel' || u.kind === 'diphthong');
  // Cap consonant duration when sharing a clause with vowels so stops stay crisp while vowels carry duration.
  const consCap = Math.max(hold, Math.round(0.09 * hz));
  const caps = kept.map((u) => (hasVowel && (u.kind === 'bilabial' || u.kind === 'consonant') ? consCap : Infinity));
  const alloc = mins.slice();
  let rem = Math.max(0, totalFrames - alloc.reduce((a, b) => a + b, 0));

  while (rem > 0) {
    let weightSum = 0;
    for (let i = 0; i < kept.length; i++) if (alloc[i] < caps[i]) weightSum += kept[i].weight;
    if (weightSum === 0) {
      // Every unit hit its cap (all-consonant or very long syllable); lift caps.
      for (let i = 0; i < caps.length; i++) caps[i] = Infinity;
      continue;
    }
    let given = 0;
    const fracs = [];
    for (let i = 0; i < kept.length; i++) {
      if (alloc[i] >= caps[i]) continue;
      const room = caps[i] - alloc[i];
      const exact = Math.min(room, (rem * kept[i].weight) / weightSum);
      const whole = Math.floor(exact);
      alloc[i] += whole;
      given += whole;
      if (alloc[i] < caps[i]) fracs.push([exact - whole, i]);
    }
    rem -= given;
    if (rem > 0 && given === 0) {
      fracs.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
      for (let k = 0; k < fracs.length && rem > 0; k++) {
        const idx = fracs[k][1];
        if (alloc[idx] < caps[idx]) { alloc[idx]++; rem--; }
      }
    }
  }

  const out = [];
  let cursor = startFrame;
  for (let i = 0; i < kept.length; i++) {
    const u = kept[i];
    const frames = alloc[i];
    if (u.kind === 'diphthong' && splitFlags[i] && frames >= 2 * hold) {
      const nucleus = Math.max(hold, Math.min(frames - hold, Math.round(frames * 0.6)));
      out.push({ viseme: u.from, phoneme: u.phoneme, startFrame: cursor, endFrame: cursor + nucleus, isVowel: true, isBilabial: false, level });
      out.push({ viseme: u.to, phoneme: u.phoneme, startFrame: cursor + nucleus, endFrame: cursor + frames, isVowel: true, isBilabial: false, level });
    } else if (u.kind === 'diphthong') {
      out.push({ viseme: u.from, phoneme: u.phoneme, startFrame: cursor, endFrame: cursor + frames, isVowel: true, isBilabial: false, level });
    } else {
      out.push({
        viseme: u.viseme,
        phoneme: u.phoneme,
        startFrame: cursor,
        endFrame: cursor + frames,
        isVowel: u.kind === 'vowel',
        isBilabial: u.kind === 'bilabial',
        level,
      });
    }
    cursor += frames;
  }
  return out;
}

/**
 * Deterministic frame-quantized viseme speech track: `speechTrack(cues, opts)(seconds)`
 * returns frozen `{ frame, viseme, open, wide, round, closure, bite, tongue, relax }`
 * weights in [0, 1] without assuming any face geometry or drawing style.
 *
 * `cues` are `{ at, length, level?, phonemes | formants (+ to, onset) | text }` in
 * non-decreasing `at` order. Enforces 60/40 diphthong splits, pre-vowel M/B/P bilabial
 * closures (`open: 0, closure: 1` for >= `hold` frames), `<= 200 ms` vowel anticipation,
 * 3-tier pause relaxation (`< 0.12 s` hold/coarticulate, `0.12..0.35 s` partial relax,
 * `>= 0.35 s` full neutral rest), and `>= hold`-frame minimum holds (default 2).
 */
function speechTrack(cues, opts = {}) {
  if (!Array.isArray(cues)) {
    throw new TypeError('speechTrack: cues must be a list of { at, length, phonemes | formants | text } objects');
  }
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError(`speechTrack: options must be { hz, hold, anticipation }, got ${Array.isArray(opts) ? '[...]' : opts}`);
  }
  const { hz = 24, hold = 2, anticipation = 0.12 } = opts;
  if (!Number.isFinite(hz) || hz <= 0) {
    throw new RangeError(`speechTrack: hz must be a positive, finite frame rate, got ${hz}`);
  }
  if (!Number.isSafeInteger(hold) || hold < 1) {
    throw new RangeError(`speechTrack: hold must be a whole number of frames >= 1, got ${hold}`);
  }
  if (!Number.isFinite(anticipation) || anticipation < 0 || anticipation > MAX_ANTICIPATION) {
    throw new RangeError(`speechTrack: anticipation must be a finite number of seconds in [0, 0.2], got ${anticipation}`);
  }

  const parsedCues = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (c === null || typeof c !== 'object' || Array.isArray(c)) {
      throw new TypeError(`speechTrack: cue ${i} must be an object`);
    }
    if (!Number.isFinite(c.at)) throw new TypeError(`speechTrack: cue ${i} needs a finite start time at, got ${c.at}`);
    if (c.at < 0) throw new RangeError(`speechTrack: cue ${i} start time at must be >= 0, got ${c.at}`);
    if (i > 0 && c.at < parsedCues[i - 1].at) {
      throw new RangeError(`speechTrack: cue ${i} at ${c.at} comes before cue ${i - 1} at ${parsedCues[i - 1].at}; list cues in time order`);
    }
    if (!Number.isFinite(c.length) || c.length <= 0) {
      throw new RangeError(`speechTrack: cue ${i} length must be a positive, finite number of seconds, got ${c.length}`);
    }
    const level = c.level === undefined ? 1 : c.level;
    if (!Number.isFinite(level) || level < 0 || level > 1) {
      throw new RangeError(`speechTrack: cue ${i} level must be a finite number in [0, 1], got ${level}`);
    }
    const { onsetUnits, units } = cueToUnits(c, i);
    parsedCues.push({ at: c.at, length: c.length, level, onsetUnits, units });
  }

  const events = [];
  for (let ci = 0; ci < parsedCues.length; ci++) {
    const c = parsedCues[ci];
    if (c.units.length === 0 && c.onsetUnits.length === 0) continue;
    const rawStart = Math.round(c.at * hz);
    const prevEnd = events.length > 0 ? events[events.length - 1].endFrame : -Infinity;
    const cueStart = Math.max(rawStart, prevEnd);
    const nextStart = ci + 1 < parsedCues.length ? Math.round(parsedCues[ci + 1].at * hz) : Infinity;
    let cueEnd = Math.max(cueStart + hold, Math.round((c.at + c.length) * hz));
    if (cueEnd > nextStart) cueEnd = nextStart;
    const totalFrames = cueEnd - cueStart;
    if (totalFrames < hold) continue;

    // Place pre-vowel `onset` immediately before `cueStart` so the vocal cue opens on its exact start frame.
    let fallbackOnset = [];
    if (c.onsetUnits.length > 0) {
      const onsetNeed = hold;
      const targetStart = cueStart - onsetNeed;
      const prevEv = events.length > 0 ? events[events.length - 1] : null;
      if (targetStart >= 0 && (!prevEv || prevEv.endFrame <= targetStart)) {
        for (const ev of allocateClause(c.onsetUnits, targetStart, onsetNeed, hold, hz, c.level)) events.push(ev);
      } else if (targetStart >= 0 && prevEv && prevEv.endFrame > targetStart && targetStart - prevEv.startFrame >= hold) {
        prevEv.endFrame = targetStart;
        for (const ev of allocateClause(c.onsetUnits, targetStart, onsetNeed, hold, hz, c.level)) events.push(ev);
      } else {
        fallbackOnset = c.onsetUnits;
      }
    }

    // Split cue units on explicit pause markers (from clause punctuation or REST tokens).
    const clauses = [];
    const pauses = [];
    let cur = [];
    for (const u of c.units) {
      if (u.kind === 'pause') {
        if (cur.length > 0) { clauses.push(cur); pauses.push(u.pauseSec || 0.2); cur = []; }
      } else {
        cur.push(u);
      }
    }
    if (cur.length > 0) clauses.push(cur);
    if (fallbackOnset.length > 0) {
      if (clauses.length === 0) clauses.push(fallbackOnset);
      else clauses[0] = [...fallbackOnset, ...clauses[0]];
    }
    if (clauses.length === 0) continue;

    if (clauses.length === 1 || clauses.length * hold > totalFrames) {
      const flat = clauses.length === 1 ? clauses[0] : clauses.flat();
      for (const ev of allocateClause(flat, cueStart, totalFrames, hold, hz, c.level)) events.push(ev);
    } else {
      const minClauseFrames = clauses.map(() => hold);
      const minSpeech = clauses.length * hold;
      const pauseFrames = pauses.map((sec) => Math.max(1, Math.round(sec * hz)));
      let pauseSum = pauseFrames.reduce((a, b) => a + b, 0);
      if (minSpeech + pauseSum > totalFrames) {
        const availPause = Math.max(0, totalFrames - minSpeech);
        const scale = pauseSum > 0 ? availPause / pauseSum : 0;
        for (let k = 0; k < pauseFrames.length; k++) pauseFrames[k] = Math.floor(pauseFrames[k] * scale);
        pauseSum = pauseFrames.reduce((a, b) => a + b, 0);
      }
      const speechBudget = totalFrames - pauseSum;
      const clauseWeights = clauses.map((cl) => cl.reduce((s, u) => s + u.weight, 0));
      const wSum = clauseWeights.reduce((a, b) => a + b, 0);
      const clauseFrames = minClauseFrames.slice();
      let rem = Math.max(0, speechBudget - minSpeech);
      for (let k = 0; k < clauses.length; k++) {
        const share = k === clauses.length - 1 ? rem : Math.floor((rem * clauseWeights[k]) / Math.max(1e-9, wSum));
        clauseFrames[k] += share;
        rem -= share;
      }
      let cursor = cueStart;
      for (let k = 0; k < clauses.length; k++) {
        for (const ev of allocateClause(clauses[k], cursor, clauseFrames[k], hold, hz, c.level)) events.push(ev);
        cursor += clauseFrames[k] + (k < pauseFrames.length ? pauseFrames[k] : 0);
      }
    }
  }

  const starts = events.map((e) => e.startFrame);
  const publicEvents = Object.freeze(events.map((e) => Object.freeze({
    viseme: e.viseme,
    phoneme: e.phoneme,
    startFrame: e.startFrame,
    endFrame: e.endFrame,
    start: e.startFrame / hz,
    end: e.endFrame / hz,
  })));

  const scaledWeights = (viseme, lvl) => {
    const w = VISEME_WEIGHTS[viseme];
    return {
      open: w.open * lvl,
      wide: w.wide * lvl,
      round: w.round * lvl,
      closure: w.closure * lvl,
      bite: w.bite * lvl,
      tongue: w.tongue * lvl,
    };
  };

  // Find the nearest upcoming vowel event within `antWindow` seconds (strictly <= 0.2 s),
  // stopping if a full-rest gap (>= 0.35 s) or another vowel comes first.
  const antWindow = anticipation;
  const upcomingVowel = (fromIndex, frame) => {
    if (antWindow <= 0) return null;
    for (let k = fromIndex; k < events.length; k++) {
      const ev = events[k];
      const dt = (ev.startFrame - frame) / hz;
      if (dt <= 0) continue;
      if (dt > antWindow + 1e-9) return null;
      if (k > fromIndex && (ev.startFrame - events[k - 1].endFrame) / hz >= PAUSE_MED_MAX) return null;
      if (ev.isVowel) return { ev, dt };
    }
    return null;
  };

  const applyAnticipation = (state, fromIndex, frame, blockOpen, allowPreOpen) => {
    const nextV = upcomingVowel(fromIndex, frame);
    if (!nextV) return;
    const u = clamp01(1 - nextV.dt / antWindow);
    if (u <= 0) return;
    const easeU = smoothstep(0, 1, u);
    const vw = scaledWeights(nextV.ev.viseme, nextV.ev.level);
    state.round = Math.max(state.round, vw.round * easeU * 0.8);
    state.wide = Math.max(state.wide, vw.wide * easeU * 0.8);
    if (!blockOpen && allowPreOpen) {
      state.open = Math.max(state.open, vw.open * easeU * 0.35);
      state.relax = state.relax * (1 - 0.5 * easeU);
    }
  };

  const sampleFrame = (frame) => {
    const base = { viseme: 'REST', open: 0, wide: 0, round: 0, closure: 0, bite: 0, tongue: 0, relax: 1 };
    if (events.length === 0) {
      return Object.freeze({ frame, ...base });
    }
    const idx = lastAtOrBefore(starts, frame);
    if (idx < 0) {
      // Before the first event: full rest, with <= 200 ms vowel anticipation into the opening vowel.
      applyAnticipation(base, 0, frame, false, true);
    } else {
      const prev = events[idx];
      if (frame < prev.endFrame) {
        // Inside an active viseme event.
        const w = scaledWeights(prev.viseme, prev.level);
        base.viseme = prev.viseme;
        base.open = w.open;
        base.wide = w.wide;
        base.round = w.round;
        base.closure = w.closure;
        base.bite = w.bite;
        base.tongue = w.tongue;
        base.relax = 0;
        if (!prev.isVowel) {
          applyAnticipation(base, idx + 1, frame, prev.isBilabial, false);
          if (prev.isBilabial) {
            base.open = 0;
            base.closure = prev.level;
          }
        }
      } else if (idx + 1 < events.length) {
        // Inter-event gap: 3-tier pause relaxation (< 0.12 s, 0.12..0.35 s, >= 0.35 s).
        const next = events[idx + 1];
        const gapFrames = next.startFrame - prev.endFrame;
        const gapSec = gapFrames / hz;
        const p = (frame - prev.endFrame + 0.5) / gapFrames;
        if (gapSec < PAUSE_SHORT_MAX) {
          const pw = scaledWeights(prev.viseme, prev.level);
          const nw = scaledWeights(next.viseme, next.level);
          const blend = smoothstep(0, 1, p);
          base.viseme = p < 0.5 ? prev.viseme : next.viseme;
          base.open = lerp(pw.open, nw.open, blend);
          base.wide = lerp(pw.wide, nw.wide, blend);
          base.round = lerp(pw.round, nw.round, blend);
          base.closure = lerp(pw.closure, nw.closure, blend);
          base.bite = lerp(pw.bite, nw.bite, blend);
          base.tongue = lerp(pw.tongue, nw.tongue, blend);
          base.relax = 0;
          applyAnticipation(base, idx + 1, frame, base.viseme === 'MBP', false);
        } else if (gapSec < PAUSE_MED_MAX) {
          const gFrac = (gapSec - PAUSE_SHORT_MAX) / (PAUSE_MED_MAX - PAUSE_SHORT_MAX);
          const peakRelax = 0.35 + 0.35 * gFrac;
          const arch = 0.65 + 0.35 * Math.sin(Math.PI * p);
          const relax = clamp01(peakRelax * arch);
          const keep = 1 - relax;
          const pw = scaledWeights(prev.viseme, prev.level);
          base.viseme = prev.viseme;
          base.open = pw.open * keep;
          base.wide = pw.wide * keep;
          base.round = pw.round * keep;
          base.closure = pw.closure * keep;
          base.bite = pw.bite * keep;
          base.tongue = pw.tongue * keep;
          base.relax = relax;
          applyAnticipation(base, idx + 1, frame, false, false);
        } else {
          // Long pause >= 0.35 s: full neutral rest, with <= 200 ms anticipation into the next vowel.
          applyAnticipation(base, idx + 1, frame, false, true);
        }
      }
      // After last event: stays full neutral rest (`base`).
    }
    return Object.freeze({
      frame,
      viseme: base.viseme,
      open: clamp01(base.open),
      wide: clamp01(base.wide),
      round: clamp01(base.round),
      closure: clamp01(base.closure),
      bite: clamp01(base.bite),
      tongue: clamp01(base.tongue),
      relax: clamp01(base.relax),
    });
  };

  const track = (seconds) => {
    if (!Number.isFinite(seconds)) {
      throw new TypeError(`speechTrack: the moment must be a finite number, got ${seconds}`);
    }
    return sampleFrame(Math.floor(seconds * hz + 1e-9));
  };
  track.hz = hz;
  track.hold = hold;
  track.events = publicEvents;
  return Object.freeze(track);
}

/**
 * Geometric (log-space) interpolation between two positive scales:
 * `expoScale(from, to, u)` holds a constant relative step ratio across uniform
 * steps of `u`, so a deep zoom (such as 1x to 50x or 1000x) spends equal time
 * on every doubling instead of leaping early and crawling late.
 *
 * `u` is not clamped, so overshoot rates such as `ease.back` or `cubicBezier`
 * carry past the endpoints cleanly. Exact `from` at `u === 0` or `from === to`,
 * and exact `to` at `u === 1`.
 */
function expoScale(from, to, u) {
  if (!Number.isFinite(from) || from <= 0) {
    throw new RangeError(`expoScale: from must be a positive, finite number, got ${from}`);
  }
  if (!Number.isFinite(to) || to <= 0) {
    throw new RangeError(`expoScale: to must be a positive, finite number, got ${to}`);
  }
  if (!Number.isFinite(u)) {
    throw new TypeError(`expoScale: u must be a finite number, got ${u}`);
  }
  if (u === 0 || from === to) return from;
  if (u === 1) return to;
  const ratio = to / from;
  if (Number.isFinite(ratio) && ratio > 0) return from * Math.pow(ratio, u);
  return Math.exp(Math.log(from) + u * (Math.log(to) - Math.log(from)));
}

/**
 * A custom cubic Bézier rate curve from (0, 0) to (1, 1) with control points
 * `(x1, y1)` and `(x2, y2)`: `cubicBezier(x1, y1, x2, y2)(u)` solves `Bx(s) = u`
 * and returns `By(s)`. Plugs directly into `tween()` and `keys()`.
 *
 * `x1` and `x2` must lie in `[0, 1]` so `Bx(s)` is strictly increasing; `y1`
 * and `y2` may lie outside `[0, 1]` for anticipation or overshoot. Clamps
 * `u <= 0` to `0` and `u >= 1` to `1`, matching `ease.*`. Frozen.
 */
function cubicBezier(x1, y1, x2, y2) {
  if (!Number.isFinite(x1) || x1 < 0 || x1 > 1) {
    throw new RangeError(`cubicBezier: x1 must be a finite number in [0, 1], got ${x1}`);
  }
  if (!Number.isFinite(x2) || x2 < 0 || x2 > 1) {
    throw new RangeError(`cubicBezier: x2 must be a finite number in [0, 1], got ${x2}`);
  }
  if (!Number.isFinite(y1)) {
    throw new TypeError(`cubicBezier: y1 must be a finite number, got ${y1}`);
  }
  if (!Number.isFinite(y2)) {
    throw new TypeError(`cubicBezier: y2 must be a finite number, got ${y2}`);
  }
  const linear = x1 === y1 && x2 === y2;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const curve = (u) => {
    if (!Number.isFinite(u)) {
      throw new TypeError(`cubicBezier: the moment must be a finite number, got ${u}`);
    }
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    if (linear) return u;
    let lo = 0;
    let hi = 1;
    let s = u;
    for (let i = 0; i < 80; i++) {
      const err = ((ax * s + bx) * s + cx) * s - u;
      if (err === 0) break;
      if (err < 0) lo = s;
      else hi = s;
      if (hi - lo <= 1e-14) break;
      const d = (3 * ax * s + 2 * bx) * s + cx;
      const next = d > 0 ? s - err / d : Number.NaN;
      if (next > lo && next < hi) {
        const ds = Math.abs(next - s);
        s = next;
        if (Math.abs(err) <= 1e-14 && ds <= 1e-13) break;
      } else {
        s = 0.5 * (lo + hi);
      }
    }
    return ((ay * s + by) * s + cy) * s;
  };
  return Object.freeze(curve);
}

const REMAP_MODES = new Set(['linear', 'smooth']);

/**
 * Analytical time remapping from a speed curve: `timeRemap(keys)` integrates a
 * piecewise speed schedule `[[at, speed], ...]` (with optional `'linear'` or
 * `'smooth'` mode per key, default `'linear'`) anchored at `sceneTime(0) = 0`.
 *
 * Speeds must be strictly positive, so scene time never runs backwards and has
 * an exact monotone inverse `remap.filmTimeOf(sceneTime)` for picture/sound cue
 * alignment. Holds the first speed before `keys[0]` and the last after
 * `keys[last]`. Two keys at one `at` make a step cut in speed. Frozen.
 */
function timeRemap(list) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new TypeError('timeRemap: needs a non-empty list of [at, speed] or [at, speed, mode]');
  }
  const at = [];
  const speed = [];
  const mode = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!Array.isArray(item) || item.length < 2 || item.length > 3) {
      throw new TypeError(`timeRemap: entry ${i} must be [at, speed] or [at, speed, mode]`);
    }
    const [t, v, m = 'linear'] = item;
    if (!Number.isFinite(t)) {
      throw new TypeError(`timeRemap: entry ${i} needs a finite time, got ${t}`);
    }
    if (i > 0 && t < at[i - 1]) {
      throw new RangeError(`timeRemap: entry ${i} at ${t} comes before entry ${i - 1} at ${at[i - 1]}; list keys in time order`);
    }
    if (!Number.isFinite(v) || v <= 0) {
      throw new RangeError(`timeRemap: entry ${i} speed must be a positive, finite number, got ${v}`);
    }
    if (!REMAP_MODES.has(m)) {
      throw new RangeError(`timeRemap: entry ${i} mode must be 'linear' or 'smooth', got ${m}`);
    }
    at.push(t);
    speed.push(v);
    mode.push(m);
  }
  const last = at.length - 1;
  // Antiderivative anchored at at[0] first, then shifted so raw(0) === 0.
  const segIntegral = (i, u) => {
    const dt = at[i + 1] - at[i];
    const v0 = speed[i];
    const dv = speed[i + 1] - v0;
    if (mode[i] === 'smooth') {
      const u2 = u * u;
      return dt * (v0 * u + dv * u2 * u * (1 - 0.5 * u));
    }
    return dt * (v0 * u + 0.5 * dv * u * u);
  };
  const cum = [0];
  for (let i = 0; i < last; i++) {
    const dt = at[i + 1] - at[i];
    cum.push(cum[i] + (dt > 0 ? 0.5 * (speed[i] + speed[i + 1]) * dt : 0));
  }
  const raw = (t) => {
    const i = lastAtOrBefore(at, t);
    if (i < 0) return speed[0] * (t - at[0]);
    if (i === last) return cum[last] + speed[last] * (t - at[last]);
    const u = (t - at[i]) / (at[i + 1] - at[i]);
    return cum[i] + segIntegral(i, u);
  };
  const offset = raw(0);
  const sceneAtKey = cum.map((c) => c - offset);

  const remap = (filmTime) => {
    if (!Number.isFinite(filmTime)) {
      throw new TypeError(`timeRemap: filmTime must be a finite number, got ${filmTime}`);
    }
    const i = lastAtOrBefore(at, filmTime);
    if (i < 0) return sceneAtKey[0] + speed[0] * (filmTime - at[0]);
    if (i === last) return sceneAtKey[last] + speed[last] * (filmTime - at[last]);
    const u = (filmTime - at[i]) / (at[i + 1] - at[i]);
    return sceneAtKey[i] + segIntegral(i, u);
  };

  remap.speedAt = (filmTime) => {
    if (!Number.isFinite(filmTime)) {
      throw new TypeError(`timeRemap.speedAt: filmTime must be a finite number, got ${filmTime}`);
    }
    const i = lastAtOrBefore(at, filmTime);
    if (i < 0) return speed[0];
    if (i === last) return speed[last];
    const u = (filmTime - at[i]) / (at[i + 1] - at[i]);
    const v0 = speed[i];
    const dv = speed[i + 1] - v0;
    return mode[i] === 'smooth' ? v0 + dv * u * u * (3 - 2 * u) : v0 + dv * u;
  };

  remap.filmTimeOf = (sceneTime) => {
    if (!Number.isFinite(sceneTime)) {
      throw new TypeError(`timeRemap.filmTimeOf: sceneTime must be a finite number, got ${sceneTime}`);
    }
    if (sceneTime <= sceneAtKey[0]) {
      return at[0] + (sceneTime - sceneAtKey[0]) / speed[0];
    }
    if (sceneTime >= sceneAtKey[last]) {
      return at[last] + (sceneTime - sceneAtKey[last]) / speed[last];
    }
    const i = lastAtOrBefore(sceneAtKey, sceneTime);
    const dt = at[i + 1] - at[i];
    const target = (sceneTime - sceneAtKey[i]) / dt;
    const v0 = speed[i];
    const v1 = speed[i + 1];
    const dv = v1 - v0;
    let u;
    if (mode[i] === 'linear') {
      const disc = Math.max(0, v0 * v0 + 2 * dv * target);
      u = (2 * target) / (v0 + Math.sqrt(disc));
    } else {
      let lo = 0;
      let hi = 1;
      u = clamp01(target / (0.5 * (v0 + v1)));
      const tol = 1e-14 * Math.min(v0, v1);
      for (let k = 0; k < 64; k++) {
        const u2 = u * u;
        const err = v0 * u + dv * u2 * u * (1 - 0.5 * u) - target;
        if (Math.abs(err) <= tol) break;
        if (err < 0) lo = u;
        else hi = u;
        if (hi - lo <= 1e-14) break;
        const d = v0 + dv * u2 * (3 - 2 * u);
        const next = d > 0 ? u - err / d : Number.NaN;
        if (next > lo && next < hi) u = next;
        else u = 0.5 * (lo + hi);
      }
    }
    return at[i] + clamp01(u) * dt;
  };

  return Object.freeze(remap);
}

/**
 * Velocity-continuous cubic Hermite carry across a cut: `matchedCut(opts)(t)`
 * carries an outgoing position and velocity across `[cut, cut + duration]` to
 * arrive at `to` with `endVelocity` (default `0`).
 *
 * Supply either explicit `{ cut, duration, from, to, velocity, endVelocity }`
 * or an outgoing `{ track, cut, duration, to, from?, velocity?, endVelocity?, eps? }`
 * from which `from = track(cut)` and left-hand `velocity = (track(cut) - track(cut - eps)) / eps`
 * are sampled. Returns `track(t)` (or `from`) before `cut`, the Hermite carry
 * inside `[cut, cut + duration]`, and `to` (or `to + endVelocity * (t - end)`)
 * afterwards. Frozen, with `cut`, `duration`, `from`, `to`, `velocity`,
 * `endVelocity` and `velocityAt(t)`.
 */
function matchedCut(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError(`matchedCut: options must be an object, got ${Array.isArray(opts) ? '[...]' : opts}`);
  }
  const { track, cut, duration, to, endVelocity = 0, eps = 1e-5 } = opts;
  let { from, velocity } = opts;
  if (!Number.isFinite(cut)) {
    throw new TypeError(`matchedCut: cut must be a finite number, got ${cut}`);
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError(`matchedCut: duration must be a positive, finite time, got ${duration}`);
  }
  if (track !== undefined) {
    if (typeof track !== 'function') {
      throw new TypeError('matchedCut: track must be a function of time');
    }
    if (!Number.isFinite(eps) || eps <= 0) {
      throw new RangeError(`matchedCut: eps must be a positive, finite step, got ${eps}`);
    }
    const atCut = track(cut);
    if (from === undefined) from = atCut;
    if (velocity === undefined) velocity = (atCut - track(cut - eps)) / eps;
  }
  if (!Number.isFinite(from)) {
    throw new TypeError(`matchedCut: from must be a finite number, got ${from}`);
  }
  if (!Number.isFinite(to)) {
    throw new TypeError(`matchedCut: to must be a finite number, got ${to}`);
  }
  if (!Number.isFinite(velocity)) {
    throw new TypeError(`matchedCut: velocity must be a finite number, got ${velocity}`);
  }
  if (!Number.isFinite(endVelocity)) {
    throw new TypeError(`matchedCut: endVelocity must be a finite number, got ${endVelocity}`);
  }
  const end = cut + duration;
  const carryFn = (t) => {
    if (!Number.isFinite(t)) {
      throw new TypeError(`matchedCut: the moment must be a finite number, got ${t}`);
    }
    if (t < cut) return track ? track(t) : from;
    if (t >= end) return endVelocity === 0 ? to : to + endVelocity * (t - end);
    const u = (t - cut) / duration;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    return h00 * from + h10 * duration * velocity + h01 * to + h11 * duration * endVelocity;
  };
  carryFn.cut = cut;
  carryFn.duration = duration;
  carryFn.from = from;
  carryFn.to = to;
  carryFn.velocity = velocity;
  carryFn.endVelocity = endVelocity;
  carryFn.velocityAt = (t) => {
    if (!Number.isFinite(t)) {
      throw new TypeError(`matchedCut.velocityAt: the moment must be a finite number, got ${t}`);
    }
    if (t < cut) return track ? (track(t) - track(t - eps)) / eps : 0;
    if (t >= end) return endVelocity;
    const u = (t - cut) / duration;
    const u2 = u * u;
    return (6 * (u2 - u) * (from - to)) / duration
      + (3 * u2 - 4 * u + 1) * velocity
      + (3 * u2 - 2 * u) * endVelocity;
  };
  return Object.freeze(carryFn);
}

module.exports = { span, ease, tween, keys, flow, gait, gaitAt, drawingAt, bars, shots, shotAt, spring, follow, recoil, looped, palindrome, cadence, speechTrack, expoScale, cubicBezier, timeRemap, matchedCut };
