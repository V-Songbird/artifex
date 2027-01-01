/*@LAYOUT_INDEX*/
// A sound learned from a recording, made again as a new take at every event.
//   signal         filter, varispeed, stretch, fade, both, envelope, swell
//   sing/imitate   lasting tones and band levels, filled with new seeded noise
//   retake         each part of a sound changed on its own and joined again
//   HOP/decibels   how a shape is packed: one character a level, by band
//   imitation      the voice a piece's sound() calls; tools/sound.js shares the rest
// A signal is a list of Float64Array channels at 48000 Hz.

'use strict';

const SR = 48000, TAU = Math.PI * 2;
const JOIN = 0.004; // seconds two neighbouring parts share while one fades out: over more, what goes on through both is heard twice

const gain = (d) => 10 ** (d / 20), semis = (v) => 2 ** (v / 12), each = (sig, fn) => sig.map(fn);
const round = (v, digits = 2) => Number(v.toFixed(digits));
/** One channel that stands for the sound: the middle, or the louder side when the two cancel out. */
function mono(sig) {
  if (sig.length === 1) return sig[0];
  const middle = sig[0].map((v, i) => (v + sig[1][i]) / 2), [left, right] = sig.map(power);
  return power(middle) < 0.1 * Math.max(left, right) ? sig[left >= right ? 0 : 1] : middle;
}

/** One second-order section: 'low', 'high', 'band', 'lowshelf' or 'highshelf'. */
function filter(sig, kind, hz, { q = 0.7071, boost = 0 } = {}) {
  const w = (TAU * Math.min(hz, SR * 0.47)) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (boost / 40), s = 2 * Math.sqrt(A) * al;
  const [b0, b1, b2, a0, a1, a2] = {
    low: [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al],
    high: [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al],
    band: [al, 0, -al, 1 + al, -2 * c, 1 - al],
    lowshelf: [A * (A + 1 - (A - 1) * c + s), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - s), A + 1 + (A - 1) * c + s, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - s],
    highshelf: [A * (A + 1 + (A - 1) * c + s), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - s), A + 1 - (A - 1) * c + s, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - s],
  }[kind].map((v, _, all) => v / all[3]);
  return each(sig, (x) => {
    const y = new Float64Array(x.length);
    for (let i = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0; i < x.length; i++) {
      const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  });
}

/** Tape speed: pitch and length move together. */
function varispeed(sig, rate) {
  if (rate === 1) return sig;
  const src = rate > 1 ? filter(filter(sig, 'low', (SR * 0.45) / rate), 'low', (SR * 0.45) / rate) : sig;
  return each(src, (x) => {
    const n = Math.max(1, Math.round(x.length / rate)), y = new Float64Array(n), at = (k) => x[Math.min(x.length - 1, Math.max(0, k))];
    for (let i = 0; i < n; i++) {
      const p = i * rate, k = Math.floor(p), f = p - k, a = at(k - 1), b = at(k), c = at(k + 1), d = at(k + 2);
      y[i] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
    }
    return y;
  });
}

/**
 * Length without pitch: overlapped windows, each taken where it best continues
 * the last. The first `hold` seconds, the attack, are copied as they are.
 */
function stretch(sig, ratio, hold = 0) {
  if (ratio === 1) return sig;
  const n = sig[0].length, total = Math.max(1, Math.round(n * ratio));
  const keep = Math.min(Math.round(hold * SR), Math.floor(Math.min(n, total) / 4)), rest = Math.min(n, total) - keep;
  // Under 5 ms there is no window to repeat, and no pitch to hear move.
  if (rest < 256) return varispeed(sig, n / total);
  let N = 2048;
  while (N * 2 > rest) N /= 2;
  const x = mono(sig), H = N / 2, seek = Math.min(480, N / 4), body = (total - keep) / (n - keep);
  const out = each(sig, () => new Float64Array(total + N)), sum = new Float64Array(total + N);
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * (i + 0.5)) / N));
  const put = (from, to, first) => {
    for (let i = 0; i < N && to + i < total + N; i++) {
      const w = first && i < H ? 1 : win[i], s = from + i;
      sum[to + i] += w;
      if (s >= 0 && s < n) sig.forEach((ch, c) => { out[c][to + i] += ch[s] * w; });
    }
  };
  let last = keep;
  put(keep, keep, true);
  for (let to = keep + H; to < total; to += H) {
    // No window reads the held attack again, or past the end of the sound, which would stop it dead: the last ones end where it ends.
    const far = n - Math.min(N, total - to), aim = Math.min(far, keep + Math.round((to - keep) / body)), next = last + H;
    let best = 0, score = -Infinity;
    for (let d = Math.max(-seek, keep - aim); d <= Math.min(seek, far - aim); d += 4) {
      let dot = 0, e = 1e-9;
      for (let i = 0; i < H; i += 4) { const a = x[aim + d + i] || 0; dot += a * (x[next + i] || 0); e += a * a; }
      if (dot / Math.sqrt(e) > score) { score = dot / Math.sqrt(e); best = d; }
    }
    last = aim + best;
    put(last, to, false);
  }
  return each(sig, (ch, c) => Float64Array.from({ length: total }, (_, i) => (i < keep ? ch[i] : out[c][i] / Math.max(0.05, sum[i]))));
}

const fade = (sig, inS, outS) => each(sig, (x) => x.map((v, i) => v * Math.min(1, i / Math.max(1, inS * SR), (x.length - 1 - i) / Math.max(1, outS * SR))));

const reversed = (x) => x.slice().reverse();
/** Filtered forwards and backwards, so nothing moves in time. */
const both = (x, kind, hz, q) => reversed(filter([reversed(filter([x], kind, hz, { q })[0])], kind, hz, { q })[0]);
const BANDS = Array.from({ length: 52 }, (_, k) => 36 * (19000 / 36) ** (k / 51)), WIDE = BANDS[1] / BANDS[0] - 1, SPARSE = 16;
/** The level of a band around `hz` at every sample. Plain loops: this runs for every band of every take. */
function envelope(x, hz) {
  const square = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) square[i] = x[i] * x[i];
  const e = both(square, 'low', Math.min(420, Math.max(12, hz * WIDE * 0.9)), 0.6);
  for (let i = 0; i < e.length; i++) e[i] = Math.sqrt(Math.max(0, e[i]));
  return e;
}
function power(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return s; }

const STEP = 240; // samples from one point of a tone to the next
/** How a line leaves off at either end: 25 ms on the way it was going, down to nothing. Stopped at once, a tone clicks. */
function ending(line, way) {
  const end = way < 0 ? line[0] : line.at(-1), turn = Math.max(-0.08, Math.min(0.08, Math.log2(end[1] / (way < 0 ? line[3] : line.at(-4))[1]) / 3));
  return [1, 2, 3, 4, 5].map((k) => [end[0] + way * k * STEP, end[1] * 2 ** (turn * k), end[2] * Math.cos((k * Math.PI) / 10)]);
}

/** The tones sung again by sines, each from a new phase. */
function sing(tracks, n, R) {
  const out = new Float64Array(n);
  tracks.forEach((t, j) => {
    let turn = TAU * R('tone', 'phase', j);
    const own = 1 + 0.004 * (2 * R('tone', 'tune', j) - 1), points = [...ending(t, -1).reverse(), ...t, ...ending(t, 1)];
    for (let k = 1; k < points.length; k++) for (let i = 0; i < STEP; i++) {
      const u = i / STEP, at = points[k - 1][0] + i;
      turn += (TAU * own * (points[k - 1][1] + (points[k][1] - points[k - 1][1]) * u)) / SR;
      if (at >= 0 && at < n) out[at] += Math.sin(turn) * (points[k - 1][2] + (points[k][2] - points[k - 1][2]) * u);
    }
  });
  return out;
}

/** Level over 10 ms at every sample. */
function swell(x) {
  const n = x.length, W = 240, s = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) s[i + 1] = s[i] + x[i] * x[i];
  return Float64Array.from({ length: n }, (_, i) => { const a = Math.max(0, i - W), b = Math.min(n, i + W); return Math.sqrt(Math.max(0, s[b] - s[a]) / (b - a)); });
}

/** A new sound with that shape, holding no sample of the recording. */
function imitate(shape, R) {
  const { n, loud } = shape, noise = Float64Array.from({ length: n }, (_, i) => 2 * R('noise', 'n', i) - 1), out = new Float64Array(n);
  // Each band leans up to 2 dB by seed, neighbours together.
  const lean = (k) => { const p = k / 7, j = Math.floor(p), u = p - j; return 2 * ((1 - u) * (2 * R('lean', 'b', j) - 1) + u * (2 * R('lean', 'b', j + 1) - 1)); };
  shape.bands.forEach((sparse, k) => {
    const hz = BANDS[k], e = new Float64Array(n);
    for (let i = 0; i < n; i++) { const p = i / SPARSE, j = Math.floor(p); e[i] = sparse[j] + (sparse[j + 1] - sparse[j]) * (p - j); }
    // Each band takes the noise from another place: the same noise in two bands adds up to more than either.
    const from = Math.floor(((k * 0.618034) % 1) * n), turned = new Float64Array(n);
    turned.set(noise.subarray(from));
    turned.set(noise.subarray(0, from), n - from);
    const carrier = both(turned, 'band', hz, 0.62 / WIDE), own = envelope(carrier, hz), floor = 0.25 * Math.sqrt(power(own) / n);
    // Filtering again keeps each band's fast changes inside the band.
    for (let i = 0; i < n; i++) carrier[i] = (carrier[i] * e[i]) / Math.max(own[i], floor, 1e-9);
    const kept = both(carrier, 'band', hz, 0.4 / WIDE);
    const g = Math.sqrt(power(e) / (power(kept) || 1)) * gain(lean(k));
    for (let i = 0; i < n; i++) out[i] += kept[i] * g;
  });
  if (shape.tracks.length) sing(shape.tracks, n, R).forEach((v, i) => { out[i] += v; });
  // Narrow low bands start to swell before a hit: never louder than the recording was then.
  const now = swell(out), sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + Math.min(1, (1.3 * Math.max(loud[i], loud[Math.max(0, i - 190)], loud[Math.min(n - 1, i + 60)])) / (now[i] + 1e-9));
  // It may start in mid-swing where the recording did not, so its first half millisecond is eased in.
  return out.map((v, i) => { const a = Math.max(0, i - 48), b = Math.min(n, i + 48); return (v * Math.min(1, i / 24) * (sum[b] - sum[a])) / (b - a); });
}

/**
 * `sig` cut at `parts`, each part varied by `pick(name, lo, hi)`, a seeded number
 * in a range, and joined again. `pitch` and `length` are asked of the whole take and
 * applied part by part, so each attack stays whole and each start is known.
 * Returns the sound, what was done to each part and the sample each starts at.
 */
function retake(sig, parts, R, pitch, length) {
  const pick = (name, lo, hi) => lo + (hi - lo) * R(name, 'take', 0), join = Math.round(JOIN * SR);
  const order = parts.map((_, i) => i);
  for (const twin of new Set(parts.map((p) => p.twin))) {
    const slots = order.filter((i) => parts[i].twin === twin), shuffled = [...slots].sort((a, b) => R('order', 'k', a) - R('order', 'k', b));
    slots.forEach((slot, k) => { order[slot] = shuffled[k]; });
  }
  let at = 0;
  const pieces = order.map((from, i) => {
    const p = parts[from], hit = p.kind === 'hit', last = i === order.length - 1;
    const change = { semitones: pick(`pitch ${i}`, -2, 2), length: pick(`length ${i}`, 0.88, 1.16), low: pick(`low ${i}`, -3, 3), high: pick(`high ${i}`, -3, 3), level: pick(`level ${i}`, -3, 1) };
    // A struck thing gets smaller or larger, so its pitch and length move together; a long sound glides.
    // Longer by the join, whose end fades under the next part: nothing of the part that used to follow comes along.
    const long = p.to - p.from, rate = semis(change.semitones + pitch), want = (long * change.length * length) / (hit ? semis(change.semitones) : 1) + (last ? 0 : join);
    let piece = varispeed(stretch(sig.map((ch) => ch.slice(p.from, p.to)), (want * rate) / long, hit ? 0.05 : 0), rate);
    piece = filter(filter(piece, 'lowshelf', 260, { boost: change.low }), 'highshelf', 3200, { boost: change.high });
    piece = fade(piece, i ? 0.002 : 0, last ? 0.03 : JOIN).map((ch) => ch.map((v) => v * gain(change.level)));
    const start = at, lasts = Math.max(1, piece[0].length - (last ? 0 : join));
    at += lasts;
    return { piece, start, done: { part: from + 1, kind: p.kind, at: round(start / SR, 3), ...Object.fromEntries(Object.entries({ ...change, length: lasts / long / length }).map(([k, v]) => [k, round(v)])) } };
  });
  const total = pieces.reduce((m, p) => Math.max(m, p.start + p.piece[0].length), 0);
  const out = sig.map((_, c) => { const y = new Float64Array(total); for (const p of pieces) p.piece[c].forEach((v, i) => { y[p.start + i] += v; }); return y; });
  return { sig: out, parts: pieces.map((p) => p.done), starts: pieces.map((p) => p.start) };
}

// A packed shape keeps each band as often as that band can change, four times the corner of the
// filter that measured it, and each level as one character: 1 dB a step, 85 of them under the loudest.
const LEVELS = Array.from({ length: 87 }, (_, i) => String.fromCharCode(40 + i)).filter((c) => c !== '\\').join('');
const HOP = BANDS.map((hz) => SPARSE * Math.max(1, Math.round(SR / (4 * Math.min(420, Math.max(12, hz * WIDE * 0.9))) / SPARSE))), LOUD_HOP = 64;
/** How many levels hold `n` samples, one every `hop`, with one past the end to draw the last line to. */
const held = (n, hop) => Math.ceil(n / hop) + 2;
const CODE = new Map([...LEVELS].map((c, i) => [c.charCodeAt(0), i ? gain(i - LEVELS.length + 1) : 0]));

/** `count` levels of a packed list from sample `from` on, one every `step` samples, on straight lines between those it holds. */
function levels(text, start, hop, top, from, count, step) {
  const at = (k) => CODE.get(text.charCodeAt(start + k)) * top;
  return Float32Array.from({ length: count }, (_, i) => { const p = (from + i * step) / hop, j = Math.floor(p); return at(j) + (at(j + 1) - at(j)) * (p - j); });
}

/** The shape between two samples of a packed one, as `imitate` takes it. */
function unpack(shape, from, to) {
  const n = to - from, bands = [];
  let start = 0;
  for (const hop of HOP) {
    bands.push(levels(shape.bands, start, hop, shape.top, from, Math.ceil(n / SPARSE) + 1, SPARSE));
    start += held(shape.samples, hop);
  }
  const tracks = shape.tones.map(([first, hz, db]) => hz.map((v, i) => [first + i * STEP - from, v, gain(db[i])]).filter(([at]) => at > -STEP && at < n + STEP)).filter((line) => line.length > 3);
  return { n, tracks, loud: levels(shape.loud, 0, LOUD_HOP, shape.peak, from, n, 1), bands };
}

const say = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));
function need(who, key, v, ok, what) { if (!ok) throw new RangeError(`${who}: ${key} must be ${what}, got ${say(v)}`); }

/** Why `shape` is not a learned sound, or null. */
function fault(shape) {
  if (!shape || typeof shape !== 'object' || !['art sound shape 1', 'artifex sound shape 1'].includes(shape.kind)) return 'it is not one';
  const n = shape.samples;
  if (!Number.isSafeInteger(n) || n < 1 || !(shape.peak > 0) || !(shape.top > 0) || !Array.isArray(shape.parts) || !shape.parts.length || !Array.isArray(shape.tones)) return 'its numbers are damaged';
  for (const [key, size] of [['loud', held(n, LOUD_HOP)], ['bands', HOP.reduce((s, hop) => s + held(n, hop), 0)]]) {
    if (typeof shape[key] !== 'string' || shape[key].length !== size) return `its ${key} hold ${shape[key]?.length} levels, not ${size}`;
    for (let i = 0; i < size; i++) if (!CODE.has(shape[key].charCodeAt(i))) return `its ${key} hold a character that is no level`;
  }
  return null;
}
const checked = new WeakSet();

/**
 * A new take of a sound learned from a recording, heard at `at` seconds, for any subject. Returns a
 * mono buffer source; pan it, or place it with `spatial`, and sum it with others through `sumInto`.
 *
 * `shape` is the module that `art sound <recording.wav> --shape` wrote. It holds how loud each
 * narrow band was and which tones lasted, and no sample of the recording: each take fills that with
 * new noise from `R`, then gives every part its own pitch (up to 2 semitones either way), length,
 * tone and level. Another `name` is another take, so give each event its own: 'step 0', 'step 1'.
 * The same name, seed and spec give the same samples.
 *
 * - `at` is when a sound is heard, not when the recording begins: its first sound, or the one that
 *   `event` counts from 0 in the starts the command listed, such as the slam after a creak. What
 *   comes before it plays before `at`, and what would fall before the film starts is left out.
 * - `single` plays one sound of the recording instead of the whole, such as one step of a walk:
 *   the one `event` names, or a seeded one of its strikes. It ends where the recording's next
 *   sound starts, so one that goes on through the next is cut short.
 * - `pitch` in semitones (-24 to 24) and `length` as a ratio (0.25 to 4) apply to the whole take.
 * - `level` is where the recording's own loudest sample would sit, linear (default 1); takes land a
 *   few dB either side of it.
 */
function imitation(ctx, R, name, at, spec) {
  const who = `imitation ${name}`;
  need(who, 'spec', spec, spec && typeof spec === 'object', 'an object');
  const { shape, single = false, event, pitch = 0, length = 1, level = 1 } = spec;
  need(who, 'at', at, Number.isFinite(at) && at >= 0, 'a time in seconds, 0 or later');
  need(who, 'single', single, typeof single === 'boolean', 'true or false');
  need(who, 'pitch', pitch, Number.isFinite(pitch) && pitch >= -24 && pitch <= 24, 'semitones from -24 to 24');
  need(who, 'length', length, Number.isFinite(length) && length >= 0.25 && length <= 4, 'a ratio from 0.25 to 4');
  need(who, 'level', level, Number.isFinite(level) && level >= 0, 'a linear level, 0 or more');
  if (!checked.has(shape)) {
    const why = fault(shape);
    if (why) throw new RangeError(`${who}: shape must be the module that art sound --shape wrote, as in require('./door.sound.js'); ${why}`);
    checked.add(shape);
  }
  let parts = shape.parts.map((p, i, all) => ({ ...p, to: i + 1 < all.length ? all[i + 1].from : shape.samples }));
  const found = parts.filter((p) => p.kind !== 'opening'), strikes = found.filter((p) => p.main);
  if (event !== undefined) need(who, 'event', event, Number.isInteger(event) && event >= 0 && event < found.length, found.length ? `a whole number from 0 to ${found.length - 1}, one of the sounds found in the recording` : 'left out, since no sound was found to start in the recording');
  if (single && event === undefined && !strikes.length) throw new RangeError(`${who}: single needs a struck sound, and none was found in this recording; leave single out to play all of it`);
  const heard = event !== undefined ? found[event] : single ? strikes[Math.floor(R(name, 'single', 0) * strikes.length)] : found[0] || parts[0];
  if (single) parts = [heard];
  const own = (entity, key, i) => R(`${name} ${entity}`, key, i), { from } = parts[0];
  const made = retake([imitate(unpack(shape, from, parts.at(-1).to), own)], parts.map((p) => ({ ...p, from: p.from - from, to: p.to - from })), own, pitch, length);
  const lead = made.starts[parts.indexOf(heard)], start = Math.round(at * SR) - lead, cut = Math.max(0, -start);
  const y = made.sig[0], buffer = ctx.createBuffer(1, y.length - cut, SR), data = buffer.getChannelData(0), g = level / shape.peak;
  for (let i = 0; i < data.length; i++) data[i] = y[i + cut] * g * (cut ? Math.min(1, i / 96) : 1);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.start((start + cut) / SR);
  return source;
}

/** What tools/sound.js shares with `imitation`, so a take in a WAV and one in a film are made the same way. */
const DSP = { SR, TAU, gain, each, round, mono, filter, varispeed, both, BANDS, WIDE, SPARSE, STEP, envelope, power, sing, swell, imitate, retake, LEVELS, HOP, LOUD_HOP, held };

module.exports = { imitation, DSP };
