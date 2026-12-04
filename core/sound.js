// Voices for any subject, a seeded room, and summing them two at a time.
//
// Web Audio adds up everything connected to one input. Installed Edge adds a
// node's three or more inputs in an order that changes between renders, and
// floats added in another order round differently, so one graph renders samples
// that differ in their last bits. Two inputs add up the same either way round,
// so a graph whose every input takes at most two renders the same bytes each
// time in one browser. `voice` and `room` hold to that inside, and their
// noise comes from the seed, so a soundtrack built from them renders the same
// bytes every time too.

'use strict';

const { noise2 } = require('./rand.js');
const { speechTrack } = require('./time.js');

/**
 * Connect every node in `nodes` to `into` through a balanced tree of gain nodes
 * at unity, each taking at most two inputs; `into` takes at most two of them, so
 * it must take no other input. The result is the sum one input would make,
 * always added in the same order. Each node's position in `nodes` fixes its
 * place in the tree; three or more nodes cost `nodes.length - 2` gain nodes.
 */
function sumInto(ctx, nodes, into) {
  let parts = nodes;
  if (nodes.length > 2) {
    const half = Math.ceil(nodes.length / 2);
    parts = [nodes.slice(0, half), nodes.slice(half)].map((part) => {
      if (part.length === 1) return part[0];
      const node = ctx.createGain();
      sumInto(ctx, part, node);
      return node;
    });
  }
  for (const n of parts) n.connect(into);
}

// -60 dB: where a decay counts as over. ln(1000) time constants reach it.
const QUIET = 1e-3;
const FALL = Math.log(1 / QUIET);
// Every layer ends on a linear fade this long from -60 dB, never a cut: a gain
// cut into silence is heard as a click, and a lossy codec smears it.
const FADE = 0.08;
// An ambience grain's fade from -60 dB is this long instead: already no click,
// and FADE would compute a 20 ms grain's sine for four times its ring.
const GRAIN_FADE = 0.005;

function need(who, name, v, ok, what) {
  if (!(typeof v === 'number' && Number.isFinite(v) && ok(v))) throw new RangeError(`${who}: ${name} must be ${what}, got ${String(v)}`);
}

// A group of keys such as `vibrato: { ... }`: an object, not null, a list or a number.
function group(who, name, v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new RangeError(`${who}: ${name} must be an object of its keys, got ${Array.isArray(v) ? 'a list' : String(v)}`);
}

// A list of [seconds, value] points in time order, each value passing `ok`.
function points(who, name, list, ok, what) {
  if (!Array.isArray(list) || list.length === 0) throw new RangeError(`${who}: ${name} must be a list of [seconds, value] points`);
  list.forEach((p, i) => {
    if (!Array.isArray(p)) throw new RangeError(`${who}: ${name} must be a list of [seconds, value] points`);
    need(who, `${name} time`, p[0], (v) => v >= (i ? list[i - 1][0] : 0), 'seconds, 0 or more and in order');
    need(who, `${name} value`, p[1], ok, what);
  });
}

// A rate of events that runs linearly between [seconds, rate] points and holds
// outside them, over its first `end` seconds: how many events it makes, and
// `at(share)`, the second by which `share` (0 to 1) of them have happened.
function density(list, end) {
  const last = list[list.length - 1];
  const spans = [[-Infinity, list[0][1], list[0][0], list[0][1]],
    ...list.slice(1).map(([t, r], i) => [list[i][0], list[i][1], t, r]), [last[0], last[1], Infinity, last[1]]];
  const parts = [];
  let total = 0;
  for (const [a, ra, b, rb] of spans) {
    const rate = (t) => (ra === rb ? ra : ra + ((rb - ra) * (t - a)) / (b - a));
    const [from, to] = [Math.max(a, 0), Math.min(b, end)];
    if (!(to > from)) continue;
    const part = { from, len: to - from, r0: rate(from), r1: rate(to) };
    part.area = ((part.r0 + part.r1) * part.len) / 2;
    total += part.area;
    parts.push(part);
  }
  const live = parts.filter((p) => p.area > 0);
  const at = (share) => {
    let rem = share * total;
    for (const [i, p] of live.entries()) {
      if (rem > p.area && i < live.length - 1) { rem -= p.area; continue; }
      // Solve r0 t + (r1 - r0) t^2 / (2 len) = rem in a form that holds when either term is 0.
      const slope = (p.r1 - p.r0) / (2 * p.len);
      const t = rem > 0 ? (2 * rem) / (p.r0 + Math.sqrt(Math.max(0, p.r0 * p.r0 + 4 * slope * rem))) : 0;
      return p.from + Math.min(t, p.len);
    }
    return 0;
  };
  return { total, at };
}

/**
 * One sound in three layers, started at `at` seconds on the context's clock,
 * for any subject: a transient, a body and a tail. Returns its output node, a
 * stereo panner; sum it with others through `sumInto`.
 *
 * - The **transient** is a burst of seeded noise through a band at `strike.colour`
 *   hertz, falling to -60 dB over `strike.length` seconds: the contact that starts
 *   the sound. Off at `strike.level` 0.
 * - The **body** is sine partials at `pitch` times each ratio in `partials`,
 *   `[ratio, level]` pairs, rising over `attack`, holding for `hold`, then each
 *   falling to -60 dB over `decay / ratio ** damp` seconds, so higher partials die
 *   sooner as they do in struck and plucked things (`damp` 0: all together).
 *   `detune` cents splits every partial into two, that far apart, which beat.
 *   A partial at level 0 builds no oscillator. A silent voice, at `level` or
 *   `velocity` 0, builds nothing at all. A silent body, every partial at level 0
 *   or the voice silent, may leave out `pitch`, and a tail over a silent body
 *   of a sounding voice then needs its own `tail.colour`.
 * - The **tail** is seeded noise through a wide band at `tail.colour` hertz
 *   (default `pitch`), rising with the body's attack while it falls to -60 dB
 *   over `tail.length` seconds from its start: the air a sound leaves. Off at
 *   `tail.level` 0. `tail.rise` seconds, when given, swells it over that long
 *   instead and starts its fall at the peak, so it lasts `rise + length`.
 *
 * Levels are linear; `level` scales all three and `pan` places the voice, or,
 * as `[[seconds, pan], ...]` in time order after `at`, moves it across the
 * field, linearly between them, holding the first before and the last after.
 * `velocity`, from 0 to 1, is how hard the sound is started: it scales the
 * level, and a softer start is also darker, as struck and blown things are:
 * each partial above the first is scaled again by `velocity ** ((ratio - 1) / 2)`,
 * and the transient by `velocity` again, its band lowered to `0.5 + velocity / 2`
 * of its colour. `vary`, from 0 to 1, makes each voice a little different from
 * the next, from its name: up to `vary` times 12 cents of pitch, 3 dB of level,
 * 20% of decay and 2 dB of each partial, as no two real strokes are alike.
 *
 * A note can move while it sounds. Each of these is off unless given, and its
 * times are seconds after `at`:
 * - `bend`, `[[seconds, cents], ...]` in time order: the body's pitch glides
 *   through those offsets, linearly in cents, holding the first before it and
 *   the last after it: a fall into the note, a rise, a sag as it dies.
 * - `vibrato`, `{ depth, rate, delay, rise }`: the body's pitch swings `depth`
 *   cents either way `rate` times a second (default 5), from `delay` seconds
 *   (default 0), growing to its full depth over `rise` (default 0.3). `vary`
 *   moves its rate by up to `vary` times 10%.
 * - `sweep`, `[[seconds, hertz], ...]` in time order: a low-pass over the whole
 *   voice whose corner moves through those frequencies, exponentially between
 *   them, so the sound opens and closes as it goes.
 * - `distance`, from 0 (near) to 1 (far): the voice is up to 15 dB quieter and
 *   heard through air, a low-pass from 16 kHz a little away down to 2 kHz at 1,
 *   as distance takes the highs first. Send a far voice more to the room.
 * - `fm`, `{ ratio, index }`: frequency modulation at audio rate. Each partial's
 *   pitch swings by `index` (0 to 20) times a modulator at `ratio` (default 1,
 *   above 0, at most 16) times that partial, which bends and swings with it, so
 *   the partial grows sidebands `ratio` times its frequency apart, more and
 *   louder as `index` grows: a whole ratio keeps its harmonics, a simple
 *   fraction such as 0.5 makes a series under it, and others clang. The
 *   swing follows the partial's envelope, so the sound darkens as it dies.
 *   Past half the sample rate, about `index + 1` sidebands up, they fold back.
 * - `highpass`, `{ peak, rest }`: a high-pass over the whole voice whose corner
 *   follows its envelope: from `rest` hertz (default 20) up to `peak` over the
 *   attack, held, then back to `rest` over `decay`, exponentially, so the attack
 *   is thin and the lows bloom as it dies. Butterworth: flat, no resonance.
 *
 * Every layer fades out over 80 ms from -60 dB and stops, so nothing clicks. The
 * noise and variation are `R(name, 'strike' | 'tail' | 'vary' | 'vibrato', index)`:
 * give each voice its own `name`.
 */
function voice(ctx, R, name, at, spec) {
  const who = `voice ${name}`;
  group(who, 'spec', spec);
  const {
    pitch, partials = [[1, 1]], detune = 0, attack = 0.005, hold = 0, decay = 1, damp = 0.5,
    strike = {}, tail = {}, level = 1, pan = 0, velocity = 1, vary = 0,
    bend, vibrato, sweep, distance = 0, fm, highpass, drive = 0, tremolo,
  } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'attack', attack, (v) => v > 0, 'seconds above 0');
  need(who, 'hold', hold, (v) => v >= 0, 'seconds, 0 or more');
  need(who, 'decay', decay, (v) => v > 0, 'seconds above 0');
  need(who, 'damp', damp, (v) => v >= 0, '0 or more');
  need(who, 'detune', detune, (v) => v >= 0, 'cents, 0 or more');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  if (Array.isArray(pan)) points(who, 'pan', pan, (v) => v >= -1 && v <= 1, 'from -1 to 1');
  else need(who, 'pan', pan, (v) => v >= -1 && v <= 1, 'from -1 to 1');
  need(who, 'velocity', velocity, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'vary', vary, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  if (!Array.isArray(partials) || partials.length === 0) throw new RangeError(`${who}: partials must be a list of [ratio, level] pairs`);
  partials.forEach((p, i) => {
    if (!Array.isArray(p)) throw new RangeError(`${who}: partial ${i} must be a [ratio, level] pair, got ${String(p)}`);
    need(who, `partial ${i} ratio`, p[0], (v) => v > 0, 'above 0');
    need(who, `partial ${i} level`, p[1], (v) => v >= 0, 'a linear level, 0 or more');
  });
  group(who, 'strike', strike);
  group(who, 'tail', tail);
  need(who, 'distance', distance, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  const nyquist = ctx.sampleRate / 2;
  if (bend !== undefined) points(who, 'bend', bend, () => true, 'cents');
  if (sweep !== undefined) points(who, 'sweep', sweep, (v) => v > 0 && v < nyquist, 'a frequency in hertz under half the sample rate');
  let fmRatio = 1, index = 0;
  if (fm !== undefined) {
    group(who, 'fm', fm);
    ({ ratio: fmRatio = 1, index } = fm);
    need(who, 'fm.ratio', fmRatio, (v) => v > 0 && v <= 16, 'above 0, at most 16');
    need(who, 'fm.index', index, (v) => v >= 0 && v <= 20, 'from 0 to 20');
  }
  if (highpass !== undefined) {
    group(who, 'highpass', highpass);
    const { peak, rest = 20 } = highpass;
    need(who, 'highpass.peak', peak, (v) => v > 0 && v < nyquist, 'a frequency in hertz under half the sample rate');
    need(who, 'highpass.rest', rest, (v) => v > 0 && v <= peak, 'a frequency in hertz above 0, at most highpass.peak');
  }
  need(who, 'drive', drive, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  if (tremolo !== undefined) {
    group(who, 'tremolo', tremolo);
    const { depth: tDepth, rate: tRate = 60, delay: tDelay = 0, rise: tRise = 0.02 } = tremolo;
    need(who, 'tremolo.depth', tDepth, (v) => v >= 0 && v <= 1, 'from 0 to 1');
    need(who, 'tremolo.rate', tRate, (v) => v > 0 && v <= 200, 'hertz above 0, at most 200');
    need(who, 'tremolo.delay', tDelay, (v) => v >= 0, 'seconds, 0 or more');
    need(who, 'tremolo.rise', tRise, (v) => v > 0, 'seconds above 0');
  }

  // This voice's own deviation, each in [-vary, vary].
  const dev = (k) => vary * (2 * R(name, 'vary', k) - 1);
  const cents = 12 * dev(0);
  const loud = level * velocity * 10 ** (0.15 * dev(1)) * 10 ** (-0.75 * distance);
  const fall = decay * (1 + 0.2 * dev(2));
  const layers = [];
  const top = at + attack + hold;

  // One slow oscillator swings every partial's pitch together.
  let lfo = null;
  let swing = null;
  if (vibrato !== undefined) {
    group(who, 'vibrato', vibrato);
    const { depth, rate = 5, delay = 0, rise = 0.3 } = vibrato;
    need(who, 'vibrato.depth', depth, (v) => v >= 0 && v <= 1200, 'cents from 0 to 1200');
    need(who, 'vibrato.rate', rate, (v) => v > 0 && v <= 20, 'hertz above 0, at most 20');
    need(who, 'vibrato.delay', delay, (v) => v >= 0, 'seconds, 0 or more');
    need(who, 'vibrato.rise', rise, (v) => v > 0, 'seconds above 0');
  }
  // A partial whose peak is 0, at its own level 0 or the voice's, builds nothing.
  const builds = (amount) => loud * amount !== 0;
  // A voice that builds no partial needs no pitch; one that builds any does.
  const sounding = partials.some((p) => builds(p[1]));
  if (pitch !== undefined || sounding) need(who, 'pitch', pitch, (v) => v > 0, 'a frequency in hertz above 0');
  if (vibrato !== undefined && sounding) {
    const { depth, rate = 5, delay = 0, rise = 0.3 } = vibrato;
    lfo = ctx.createOscillator();
    lfo.frequency.value = rate * (1 + 0.1 * vary * (2 * R(name, 'vibrato', 0) - 1));
    swing = ctx.createGain();
    swing.gain.value = 0;
    swing.gain.setValueAtTime(0, at + delay);
    swing.gain.linearRampToValueAtTime(depth, at + delay + rise);
    lfo.connect(swing);
    lfo.start(at + delay);
  }
  let end = at;

  for (const [i, [ratio, amount]] of partials.entries()) {
    // Its index still keys its variation when another partial is skipped.
    if (!builds(amount)) continue;
    const gone = top + fall / ratio ** damp;
    end = Math.max(end, gone + FADE);
    const env = ctx.createGain();
    const peak = loud * amount * 10 ** (0.1 * dev(3 + i)) * velocity ** (Math.max(0, ratio - 1) / 2);
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(peak, at + attack);
    env.gain.setValueAtTime(peak, top);
    env.gain.exponentialRampToValueAtTime(Math.max(peak * QUIET, 1e-9), gone);
    env.gain.linearRampToValueAtTime(0, gone + FADE);
    const spread = detune > 0 ? [-detune / 2, detune / 2] : [0];
    const oscs = spread.map((apart) => {
      const osc = ctx.createOscillator();
      osc.frequency.value = pitch * ratio;
      osc.detune.value = cents + apart;
      if (bend) {
        osc.detune.value = cents + apart + bend[0][1];
        osc.detune.setValueAtTime(cents + apart + bend[0][1], at);
        for (const [t, c] of bend) osc.detune.linearRampToValueAtTime(cents + apart + c, at + t);
      }
      if (swing) swing.connect(osc.detune);
      osc.start(at);
      osc.stop(gone + FADE);
      return osc;
    });
    // Two copies at half level each keep a partial's level where they agree.
    const into = oscs.length > 1 ? ctx.createGain() : env;
    if (oscs.length > 1) { into.gain.value = 0.5; into.connect(env); }
    sumInto(ctx, oscs, into);
    layers.push(env);
    if (index > 0) {
      // One modulator for both copies, moved as they are, so its ratio holds;
      // its swing in hertz is index times its frequency, shaped as the partial.
      const hz = pitch * ratio * fmRatio;
      const mod = ctx.createOscillator();
      mod.frequency.value = hz;
      mod.detune.value = cents + (bend ? bend[0][1] : 0);
      if (bend) {
        mod.detune.setValueAtTime(cents + bend[0][1], at);
        for (const [t, c] of bend) mod.detune.linearRampToValueAtTime(cents + c, at + t);
      }
      if (swing) swing.connect(mod.detune);
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(0, at);
      depth.gain.linearRampToValueAtTime(index * hz, at + attack);
      depth.gain.setValueAtTime(index * hz, top);
      depth.gain.exponentialRampToValueAtTime(index * hz * QUIET, gone);
      depth.gain.linearRampToValueAtTime(0, gone + FADE);
      mod.connect(depth);
      for (const osc of oscs) depth.connect(osc.frequency);
      mod.start(at);
      mod.stop(gone + FADE);
    }
  }
  if (lfo) lfo.stop(end);

  // `swell` 0: the fall runs from the start, under the rise; otherwise it waits
  // for the rise, and the layer lasts `rise + length`.
  const burst = (part, opts, rise, length, colour, q, touch, swell = 0) => {
    const amount = opts.level === undefined ? 0 : opts.level;
    need(who, `${part}.level`, amount, (v) => v >= 0, 'a linear level, 0 or more');
    if (amount === 0 || loud * touch === 0) return;
    need(who, `${part}.length`, length, (v) => v > 0, 'seconds above 0');
    need(who, `${part}.colour`, colour, (v) => v > 0 && v < ctx.sampleRate / 2, 'a frequency in hertz under half the sample rate');
    const rate = ctx.sampleRate;
    const n = Math.ceil((swell + length + FADE) * rate);
    const buf = ctx.createBuffer(1, n, rate);
    const data = buf.getChannelData(0);
    const riseN = rise * rate;
    const waitN = swell * rate;
    const fallN = length * rate;
    const fadeN = FADE * rate;
    for (let i = 0; i < n; i++) {
      // Rise linearly, fall to -60 dB by `length` after any swell, then fade to nothing.
      const up = riseN > 0 ? Math.min(1, i / riseN) : 1;
      const down = Math.exp((-FALL * Math.max(0, i - waitN)) / fallN);
      const out = i <= waitN + fallN ? 1 : Math.max(0, 1 - (i - waitN - fallN) / fadeN);
      data[i] = (2 * R(name, part, i) - 1) * up * down * out * loud * touch * amount;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = colour;
    band.Q.value = q;
    src.connect(band);
    src.start(at);
    layers.push(band);
  };
  burst('strike', strike, 0.002, strike.length === undefined ? 0.03 : strike.length,
    (strike.colour === undefined ? 3000 : strike.colour) * (0.5 + velocity / 2), 0.9, velocity);
  if (tail.rise !== undefined) need(who, 'tail.rise', tail.rise, (v) => v > 0, 'seconds above 0');
  burst('tail', tail, tail.rise === undefined ? attack : tail.rise, tail.length === undefined ? 1.5 : tail.length,
    tail.colour === undefined ? pitch : tail.colour, 0.6, 1, tail.rise);

  // The voice's own filters, in order: its high-pass, its sweep, then the air it crosses.
  const place = ctx.createStereoPanner();
  if (Array.isArray(pan)) {
    place.pan.value = pan[0][1];
    place.pan.setValueAtTime(pan[0][1], at);
    for (const [t, p] of pan) place.pan.linearRampToValueAtTime(p, at + t);
  } else place.pan.value = pan;
  const lowpass = (corner) => {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = corner;
    // Web Audio reads a low-pass Q in dB too: a linear 0.707 would peak 1.7 dB under the corner.
    f.Q.value = 20 * Math.log10(Math.SQRT1_2);
    return f;
  };
  const chain = [];
  if (tremolo !== undefined && tremolo.depth > 0 && layers.length > 0) {
    const { depth: tDepth, rate: tRate = 60, delay: tDelay = 0, rise: tRise = 0.02 } = tremolo;
    const am = ctx.createGain();
    am.gain.value = 1;
    am.gain.setValueAtTime(1, at + tDelay);
    am.gain.linearRampToValueAtTime(1 - tDepth / 2, at + tDelay + tRise);
    const tLfo = ctx.createOscillator();
    tLfo.frequency.value = tRate * (1 + 0.06 * vary * (2 * R(name, 'tremolo', 0) - 1));
    const tSwing = ctx.createGain();
    tSwing.gain.value = 0;
    tSwing.gain.setValueAtTime(0, at + tDelay);
    tSwing.gain.linearRampToValueAtTime(tDepth / 2, at + tDelay + tRise);
    tLfo.connect(tSwing);
    tSwing.connect(am.gain);
    tLfo.start(at + tDelay);
    tLfo.stop(Math.max(end, at + tDelay + tRise + FADE));
    chain.push(am);
  }
  if (highpass) {
    const { peak, rest = 20 } = highpass;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    // Web Audio reads a high-pass Q in dB: -3 dB is Butterworth, flat to its corner.
    f.Q.value = 20 * Math.log10(Math.SQRT1_2);
    f.frequency.value = rest;
    f.frequency.setValueAtTime(rest, at);
    f.frequency.exponentialRampToValueAtTime(peak, at + attack);
    f.frequency.setValueAtTime(peak, top);
    f.frequency.exponentialRampToValueAtTime(rest, top + fall);
    chain.push(f);
  }
  if (sweep) {
    const f = lowpass(sweep[0][1]);
    f.frequency.setValueAtTime(sweep[0][1], at);
    for (const [t, hz] of sweep) f.frequency.exponentialRampToValueAtTime(hz, at + t);
    chain.push(f);
  }
  if (distance > 0) chain.push(lowpass(Math.min(16000 * (1 / 8) ** distance, 0.45 * ctx.sampleRate)));
  if (drive > 0 && layers.length > 0) {
    const shaper = ctx.createWaveShaper();
    const g = 1 + 9 * drive, norm = Math.tanh(g);
    const curve = new Float32Array(1025);
    for (let i = 0; i < 1025; i++) curve[i] = Math.tanh(g * ((i / 512) - 1)) / norm;
    shaper.curve = curve;
    shaper.oversample = '4x';
    chain.push(shaper);
  }
  chain.push(place);
  sumInto(ctx, layers, chain[0]);
  for (let k = 1; k < chain.length; k++) chain[k - 1].connect(chain[k]);
  return place;
}

/**
 * The sound of a place, for any subject, started at `at` seconds and lasting
 * `length`: a bed of seeded noise in a band that never holds still, and a
 * texture of small seeded events in the same band, such as drops, bubbles,
 * crackle or distant steps. Returns a buffer source; sum it with voices
 * through `sumInto`. A place is mostly its events: keep the bed low and dark.
 *
 * The band is centred on `colour` hertz (default 800) and `band` octaves wide
 * (default 2). Its colour wanders up to `drift` octaves either way and each
 * side's bed level up to `drift` times 6 dB, smoothly, about `pace` times a
 * second (defaults 0.5 and 0.3), as wind, water and traffic do. `level` is the
 * bed's RMS at its colour, linear (default 0.05; 0 leaves it out). Each side is
 * its own noise, so the bed is wide rather than a point. `tint` is the bed's
 * noise before its band: 'white' (default), 'pink', 3 dB less each octave up,
 * or 'brown', 6 dB less above about sr / 1250 hertz (38 at 48 kHz) and flatter
 * below, so a wide bed sounds softer and less hissy; its level
 * is still its RMS. Grains are never tinted.
 *
 * `grains`, when given, adds `grains.rate` events a second at seeded times:
 * each a sine at a seeded pitch in the band, rising `grains.chirp` octaves
 * (default 0) as it falls to -60 dB over `grains.length` seconds (default
 * 0.02), as a closing bubble does, then fading out over 5 ms. Each is set at
 * `grains.level`, less a seeded 0 to `grains.spread` dB (default 12), at a
 * seeded place across the two sides. Its 1 ms rise meets its fall, so it peaks
 * under that level: by e^(-6.9 ms / length) from 6.9 ms up (-3 dB at 20 ms)
 * and by length / 18.8 ms below (-16 dB at 3 ms, -25.5 dB at 1 ms). Its sine
 * starts at 0, so a pitch whose quarter cycle outlasts the envelope's peak, at
 * 1 ms from 6.9 ms up and at length / 6.9 below, peaks lower still: under about
 * 250 Hz at any length, and higher for a shorter grain. Raise the level by as
 * much for a short grain. `grains.noise: true` makes each grain seeded noise
 * through a one-octave band at that pitch instead, gliding with the chirp, with
 * the same time, place and envelope and, its band full from its first sample,
 * the power of a sine held at its level: within 0.5 dB of the sine grain from
 * 1 kHz up at 2 ms and longer (0.9 dB under at 1 ms), above it at low pitch
 * where the sine barely rises (+13 dB for a 1 ms grain at 100 Hz, +5 dB at
 * 3 ms) and up to 1.3 dB under it around 300 Hz, where the sine's first peak
 * meets the envelope's: a dry tick where a sine reads as wet. `grains.rate` may
 * instead be a list of [seconds, events a second] points from the ambience's
 * start, as rain that builds and thins: the rate runs linearly between them
 * and holds outside them, and the events fall where it is dense. A plain
 * number keeps the uniform times it always gave.
 *
 * Everything rises over `fade` seconds (default 1, at least 80 ms) from silence
 * and falls back to silence over the same, so it never starts or stops on a cut.
 * The noise is `R(name, 'bed left' | 'bed right', index)`, apart from a room's, each event
 * `R(name, 'grain', 4 * event + 0..3)`, noise grains' one shared second of noise
 * (for grains over 0.895 s, a grain with its fade and 0.1 s more)
 * `R(name, 'grain noise', index)` read from `R(name, 'grain offset', event)`, and the wandering
 * `noise2(R, seconds * pace, row, name + ' drift')`.
 */
function ambience(ctx, R, name, at, spec) {
  const who = `ambience ${name}`;
  group(who, 'spec', spec);
  const { length, colour = 800, band = 2, level = 0.05, drift = 0.5, pace = 0.3, fade = 1, tint = 'white', grains } = spec;
  const sr = ctx.sampleRate;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'fade', fade, (v) => v >= FADE, `seconds, at least ${FADE}`);
  need(who, 'length', length, (v) => v >= 2 * fade, 'seconds, at least twice its fade');
  need(who, 'colour', colour, (v) => v > 0 && v < 0.45 * sr, 'a frequency in hertz under 0.45 of the sample rate');
  need(who, 'band', band, (v) => v > 0 && v <= 8, 'octaves above 0, at most 8');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  need(who, 'drift', drift, (v) => v >= 0 && v <= 2, 'octaves from 0 to 2');
  need(who, 'pace', pace, (v) => v > 0 && v <= 10, 'hertz above 0, at most 10');
  // How many 3 dB an octave the bed's noise falls by before its band-passes.
  const tilt = ['white', 'pink', 'brown'].indexOf(tint);
  if (tilt < 0) throw new RangeError(`${who}: tint must be 'white', 'pink' or 'brown', got ${String(tint)}`);

  const n = Math.ceil(length * sr);
  const buf = ctx.createBuffer(2, n, sr);
  // 1 / Q of each of two band-passes that together are `band` octaves wide.
  const k = (2 ** band - 1) / 2 ** (band / 2) / Math.sqrt(Math.SQRT2 - 1);
  const fadeN = fade * sr;
  const wander = (row, i) => 2 * noise2(R, (i / sr) * pace, row, `${name} drift`) - 1;
  const faded = (i) => (i >= fadeN && n - 1 - i >= fadeN ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * Math.min(i / fadeN, (n - 1 - i) / fadeN)));
  if (level > 0) ['bed left', 'bed right'].forEach((side, c) => {
    const data = buf.getChannelData(c);
    // Two state-variable band-passes in a row (Zavalishin's), stable at any corner and
    // steep enough that the band, not the hiss around it, is heard; retuned every 32 samples.
    const st = [0, 0, 0, 0];
    let a1 = 0, a2 = 0, a3 = 0, keep = 0, gain = 0;
    let power = 0;
    // Pink: the white noise plus three one-pole low-passes of it, whose spread
    // corners lean the sum about 3 dB an octave (measured from 100 Hz to 12.8 kHz
    // at 48 kHz). Brown: one leaky integrator of it, 6 dB an octave above about
    // sr / 1250. The level below sets either's loudness.
    const pole = [0, 0, 0];
    let leak = 0;
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) {
        const hz = Math.min(colour * 2 ** (drift * wander(0, i)), 0.45 * sr);
        const g = Math.tan((Math.PI * hz) / sr);
        a1 = 1 / (1 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
        // Equal loudness across its wandering: a wider band in hertz holds more power.
        // Pink holds the same power in each octave, brown more in a lower one.
        keep = Math.sqrt((colour / hz) ** (1 - tilt));
        gain = 10 ** (0.3 * drift * wander(1 + c, i));
      }
      let y = 2 * R(name, side, i) - 1;
      if (tilt === 1) {
        pole[0] = 0.99765 * pole[0] + 0.099046 * y;
        pole[1] = 0.963 * pole[1] + 0.2965164 * y;
        pole[2] = 0.57 * pole[2] + 1.0526913 * y;
        y = pole[0] + pole[1] + pole[2] + 0.1848 * y;
      } else if (tilt === 2) y = leak = 0.995 * leak + 0.1 * y;
      for (let j = 0; j < 4; j += 2) {
        const v3 = y - st[j + 1];
        const v1 = a1 * st[j] + a2 * v3;
        const v2 = st[j + 1] + a2 * st[j] + a3 * v3;
        st[j] = 2 * v1 - st[j];
        st[j + 1] = 2 * v2 - st[j + 1];
        y = k * v1;
      }
      y *= keep;
      power += y * y;
      data[i] = y * gain * faded(i);
    }
    const scale = power > 0 ? level / Math.sqrt(power / n) : 0;
    for (let i = 0; i < n; i++) data[i] *= scale;
  });

  if (grains !== undefined) {
    group(who, 'grains', grains);
    const { rate: many, length: ring = 0.02, chirp = 0, level: peak, spread = 12, noise = false } = grains;
    const curve = Array.isArray(many);
    if (curve) points(who, 'grains.rate', many, (v) => v >= 0 && v <= 2000, 'events a second from 0 to 2000');
    else need(who, 'grains.rate', many, (v) => v > 0 && v <= 2000, 'events a second above 0, at most 2000');
    need(who, 'grains.length', ring, (v) => v > 0 && v <= 2 && Math.ceil(v * sr) + Math.ceil(GRAIN_FADE * sr) < n,
      `seconds above 0, at most 2, and at least ${GRAIN_FADE} s shorter than the ambience`);
    need(who, 'grains.chirp', chirp, (v) => v >= -4 && v <= 4, 'octaves from -4 to 4');
    need(who, 'grains.level', peak, (v) => v >= 0, 'a linear level, 0 or more');
    need(who, 'grains.spread', spread, (v) => v >= 0 && v <= 60, 'dB from 0 to 60');
    if (typeof noise !== 'boolean') throw new RangeError(`${who}: grains.noise must be true or false, got ${String(noise)}`);
    const ringN = Math.ceil(ring * sr);
    const lastN = ringN + Math.ceil(GRAIN_FADE * sr);
    // Noise grains share one second of seeded noise, longer if a grain and its
    // 0.1 s of pre-roll outlast it, each read from its own seeded place.
    const preMax = Math.ceil(0.1 * sr);
    const hissN = Math.max(sr, lastN + preMax);
    const hiss = noise && Float32Array.from({ length: hissN }, (_, i) => 2 * R(name, 'grain noise', i) - 1);
    const riseN = Math.ceil(0.001 * sr);
    const fall = Math.exp(-FALL / ringN);
    const step = 2 ** (chirp / ringN);
    const [left, right] = [buf.getChannelData(0), buf.getChannelData(1)];
    // A plain rate places its events uniformly; a curve places them where it is dense.
    const count = Math.round(curve ? density(many, length).total : many * length);
    const place = curve && density(many, (n - lastN) / sr).at;
    for (let e = 0; e < count; e++) {
      const G = (k) => R(name, 'grain', 4 * e + k);
      const start = curve ? Math.min(n - lastN - 1, Math.floor(place(G(0)) * sr)) : Math.floor(G(0) * (n - lastN));
      // Its pitch sits in the band around the colour of the moment, and stays under the top once it has risen.
      const from = Math.min(colour * 2 ** (drift * wander(0, start) + band * (G(1) - 0.5)), (0.45 * sr) / 2 ** Math.max(0, chirp));
      const amp = peak * 10 ** ((-spread * G(2)) / 20);
      const [l, r] = [Math.cos((Math.PI / 2) * G(3)), Math.sin((Math.PI / 2) * G(3))];
      let hz = from, phase = 0, env = amp;
      // A noise grain is that noise through a one-octave band-pass at its pitch
      // (the bed's filter, 1 / Q = 1 / sqrt 2), scaled to a sine's power at its
      // level: seeded uniform noise (variance 1/3) through it, output v1 / sqrt 2,
      // has a variance of g a1 / (3 sqrt 2). The filter first runs two cycles of
      // its pitch (at most 0.1 s) on the noise before the grain, so the band is
      // full from the grain's first sample.
      const off = noise && Math.floor(R(name, 'grain offset', e) * hissN);
      let s1 = 0, s2 = 0, a1 = 0, a2 = 0, a3 = 0, keep = 0;
      const tune = () => {
        const g = Math.tan((Math.PI * hz) / sr);
        a1 = 1 / (1 + g * (g + Math.SQRT1_2));
        a2 = g * a1;
        a3 = g * a2;
        keep = Math.sqrt(3 / (Math.SQRT2 * g * a1));
      };
      const pass = (x) => {
        const v3 = x - s2;
        const v1 = a1 * s1 + a2 * v3;
        const v2 = s2 + a2 * s1 + a3 * v3;
        s1 = 2 * v1 - s1;
        s2 = 2 * v2 - s2;
        return v1;
      };
      if (noise) {
        tune();
        const preN = Math.min(preMax, Math.ceil((2 * sr) / hz));
        for (let i = -preN; i < 0; i++) pass(hiss[(off + i + hissN) % hissN]);
      }
      for (let i = 0; i < lastN; i++) {
        let wave;
        if (noise) {
          // Retuned as its pitch glides.
          if (chirp && i <= ringN) tune();
          wave = Math.SQRT1_2 * pass(hiss[(off + i) % hissN]) * keep;
        } else wave = Math.sin(phase);
        const v = env * (i < riseN ? i / riseN : 1) * (i <= ringN ? 1 : 1 - (i - ringN) / (lastN - ringN)) * faded(start + i) * wave;
        left[start + i] += l * v;
        right[start + i] += r * v;
        phase += (2 * Math.PI * hz) / sr;
        if (i < ringN) { hz *= step; env *= fall; }
      }
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.start(at);
  return src;
}

/**
 * A room a soundtrack plays in: a convolver whose impulse is seeded noise, one
 * independent channel each side, falling to -60 dB over `size` seconds after a
 * `predelay`, and darkening as it falls, from `bright` hertz to `dark`, as air
 * and walls take the highs first. `early` reflections land in its first 60 ms.
 * The impulse is `R(name, 'left' | 'right' | 'early', index)`, so another seed
 * is another room of the same size.
 *
 * Returns the convolver: feed it one send, or sum several into it with
 * `sumInto`, and connect it beside the dry signal. It is wet only. The browser
 * normalizes the impulse's mean power per sample and scales it inversely with
 * the sample rate, so a longer `size` plays louder while heard wet gain holds
 * flat across sample rates.
 */
function room(ctx, R, name, opts = {}) {
  const who = `room ${name}`;
  group(who, 'opts', opts);
  const { size = 1.6, predelay = 0.012, bright = 7000, dark = 900, early = 6 } = opts;
  const rate = ctx.sampleRate;
  need(who, 'size', size, (v) => v > 0 && v <= 10, 'seconds above 0, at most 10');
  need(who, 'predelay', predelay, (v) => v >= 0 && v <= 0.2, 'seconds from 0 to 0.2');
  need(who, 'bright', bright, (v) => v > 0 && v < rate / 2, 'a frequency in hertz under half the sample rate');
  need(who, 'dark', dark, (v) => v > 0 && v <= bright, 'a frequency in hertz above 0, at most bright');
  need(who, 'early', early, (v) => Number.isInteger(v) && v >= 0 && v <= 64, 'a whole number from 0 to 64');
  const start = Math.round(predelay * rate);
  const n = start + Math.ceil(size * rate);
  const buf = ctx.createBuffer(2, n, rate);
  ['left', 'right'].forEach((side, c) => {
    const data = buf.getChannelData(c);
    let y = 0;
    for (let i = start; i < n; i++) {
      const u = (i - start) / (n - start);
      // One pole whose corner slides from bright to dark as the room decays.
      const a = Math.exp((-2 * Math.PI * bright * (dark / bright) ** u) / rate);
      y = (1 - a) * (2 * R(name, side, i) - 1) + a * y;
      data[i] = y * Math.exp(-FALL * u);
    }
    for (let k = 0; k < early; k++) {
      const i = start + Math.floor(R(name, 'early', 3 * k + c) * 0.06 * rate);
      const sign = R(name, 'early', 3 * k + 2) < 0.5 ? -1 : 1;
      if (i < n) data[i] += sign * 0.3 * (1 - k / (early + 1));
    }
  });
  const conv = ctx.createConvolver();
  conv.buffer = buf;
  return conv;
}

/**
 * The frequency of MIDI note `note` in hertz, with A4 (note 69) at `a4` hertz
 * (default 440): 60 is middle C, 12 notes make an octave, and a fractional
 * note is cents (0.01 of a note). A scale held in a piece's state as degrees
 * over a root note number turns into a voice's `pitch` here.
 */
function hertz(note, a4 = 440) {
  need('hertz', 'note', note, () => true, 'a finite MIDI note number');
  need('hertz', 'a4', a4, (v) => v > 0, 'a frequency in hertz above 0');
  return a4 * 2 ** ((note - 69) / 12);
}

/**
 * A plucked string, or anything taut that rings when it is let go, started at
 * `at` seconds and rendered offline into a mono buffer: one period of seeded
 * noise circulates through a delay line whose every pass averages neighbouring
 * samples, so the highs die first and the pitch is the loop's length. Returns a
 * buffer source; sum it with voices through `sumInto`.
 *
 * `pitch` is in hertz, from 20 to an eighth of the sample rate; a fractional
 * all-pass tunes the loop exactly. The fundamental falls to -60 dB over `decay`
 * seconds (default 1, at most 30), its higher partials sooner, then the whole
 * fades out over 80 ms. Where the averaging alone would end a high note before
 * `decay`, the average leans towards the newer sample, so it takes less each pass
 * and the note still rings that long. `level` (default 1) is the peak of the
 * noise that starts it. The noise is `R(name, 'pluck', index)`, its mean removed.
 *
 * A Web Audio feedback loop must hold a delay of at least one 128-sample block,
 * 375 Hz at 48 kHz at the highest, which is why this renders offline.
 */
function pluck(ctx, R, name, at, spec) {
  const who = `pluck ${name}`;
  group(who, 'spec', spec);
  const { pitch, decay = 1, level = 1 } = spec;
  const sr = ctx.sampleRate;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'pitch', pitch, (v) => v >= 20 && v <= sr / 8, 'a frequency in hertz from 20 to an eighth of the sample rate');
  need(who, 'decay', decay, (v) => v > 0 && v <= 30, 'seconds above 0, at most 30');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const w = (2 * Math.PI * pitch) / sr;
  // The loss each period that brings the fundamental to -60 dB by `decay`.
  const loss = QUIET ** (1 / (pitch * decay));
  // Average (1 - s) of the newer sample with s of the older; s = 1/2 takes the
  // most, cos(w / 2) of the fundamental a pass, and a smaller s takes less.
  const q = (1 - loss * loss) / (2 * (1 - Math.cos(w)));
  const s = q < 0.25 ? (1 - Math.sqrt(1 - 4 * q)) / 2 : 0.5;
  const g = s < 0.5 ? 1 : loss / Math.cos(w / 2);
  // The loop's whole delay is one period: whole samples, the average's phase
  // delay, and an all-pass for what is left, between 0.5 and 1.5 samples.
  const rest = sr / pitch - Math.atan2(s * Math.sin(w), 1 - s + s * Math.cos(w)) / w;
  const N = Math.floor(rest - 0.5);
  const d = rest - N;
  const c = Math.sin((w * (1 - d)) / 2) / Math.sin((w * (1 + d)) / 2);
  const kick = Float64Array.from({ length: N }, (_, i) => 2 * R(name, 'pluck', i) - 1);
  const mean = kick.reduce((a, v) => a + v, 0) / N;
  const peak = kick.reduce((a, v) => Math.max(a, Math.abs(v - mean)), 0);
  const n = Math.ceil((decay + FADE) * sr);
  const y = new Float64Array(n);
  let u0 = 0, a0 = 0;
  for (let i = 0; i < n; i++) {
    const u = i >= N ? (1 - s) * y[i - N] + (i > N ? s * y[i - N - 1] : 0) : 0;
    const a = c * u + u0 - c * a0;
    [u0, a0] = [u, a];
    y[i] = (i < N && peak > 0 ? (level * (kick[i] - mean)) / peak : 0) + g * a;
  }
  const buf = ctx.createBuffer(1, n, sr);
  const data = buf.getChannelData(0);
  const fadeAt = decay * sr;
  for (let i = 0; i < n; i++) data[i] = y[i] * (i <= fadeAt ? 1 : 1 - (i - fadeAt) / (n - 1 - fadeAt));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.start(at);
  return src;
}

/**
 * How far music dips under the sounds something on screen causes, worked out
 * from the score: `[[seconds, gain], ...]` points in time order, linear gains
 * from 1 down, over the first `length` seconds. A film knows when every caused
 * sound starts before it renders, so nothing listens to the signal, and the dip
 * can start before the sound does.
 *
 * `events` are the caused sounds, each `{ at, length, level }`: `at` its start
 * in seconds, `length` how long it stays on top (default 0.1 s), `level` its
 * linear peak. An event asks for a dip as a compressor's side chain would: by
 * what its level passes `threshold` (default 0.05), in dB, less a `ratio`th of
 * it (default 2), and never more than `depth` dB (default 6). One with no
 * `level` asks for the whole `depth`; one at or under the threshold for none,
 * so a quiet detail does not pump the music.
 *
 * The dip follows what is asked in dB through a one-pole smoother with two
 * time constants, as a compressor's level detector does: it closes on a deeper
 * dip over `attack` seconds (default 0.03) and lets go over `release` (default
 * 0.35), 63% of the way in each. It starts `lead` seconds before each event
 * (default three attacks), so the music is already 95% down when the sound
 * lands. The points are `1 / rate` seconds apart (default 100 a second) and
 * left out wherever the gain rests.
 */
function ducking(events, opts = {}) {
  const who = 'ducking';
  if (!Array.isArray(events)) throw new RangeError(`${who}: events must be a list of { at, length, level }, got ${String(events)}`);
  group(who, 'opts', opts);
  const { length, depth = 6, threshold = 0.05, ratio = 2, attack = 0.03, release = 0.35, rate = 100 } = opts;
  const { lead = 3 * attack } = opts;
  need(who, 'length', length, (v) => v > 0, 'seconds above 0');
  need(who, 'depth', depth, (v) => v >= 0 && v <= 60, 'dB from 0 to 60');
  need(who, 'threshold', threshold, (v) => v > 0, 'a linear level above 0');
  need(who, 'ratio', ratio, (v) => v >= 1, '1 or more');
  need(who, 'attack', attack, (v) => v > 0, 'seconds above 0');
  need(who, 'release', release, (v) => v > 0, 'seconds above 0');
  need(who, 'lead', lead, (v) => v >= 0, 'seconds, 0 or more');
  need(who, 'rate', rate, (v) => v >= 10 && v <= 1000, 'points a second from 10 to 1000');
  const n = Math.ceil(length * rate - 1e-9) + 1;
  // What is asked at each point, in dB: the deepest dip of the events then on top.
  const asked = new Float64Array(n);
  events.forEach((e, i) => {
    group(who, `event ${i}`, e);
    const { at, length: on = 0.1, level } = e;
    need(who, `event ${i} at`, at, (v) => v >= 0, 'a time in seconds, 0 or later');
    need(who, `event ${i} length`, on, (v) => v >= 0, 'seconds, 0 or more');
    if (level !== undefined) need(who, `event ${i} level`, level, (v) => v >= 0, 'a linear level, 0 or more');
    const over = level === undefined ? Infinity : level > threshold ? 20 * Math.log10(level / threshold) * (1 - 1 / ratio) : 0;
    const dip = Math.min(depth, over);
    // At least the point nearest its start, so an event shorter than a step still asks.
    const from = Math.max(0, Math.min(Math.ceil((at - lead) * rate - 1e-9), Math.round(at * rate)));
    for (let k = from; k < n && k <= Math.max((at + on) * rate + 1e-9, Math.round(at * rate)); k++) asked[k] = Math.max(asked[k], dip);
  });
  const closes = Math.exp(-1 / (attack * rate)), opens = Math.exp(-1 / (release * rate));
  const gains = new Float64Array(n);
  let y = 0;
  for (let k = 0; k < n; k++) {
    const a = asked[k] > y ? closes : opens;
    y = a * y + (1 - a) * asked[k];
    // Under a thousandth of a dB the dip is over, so the music rests at 1.
    if (y < 1e-3 && asked[k] === 0) y = 0;
    gains[k] = 10 ** (-y / 20);
  }
  const out = [];
  for (let k = 0; k < n; k++) {
    if (k === 0 || gains[k] !== gains[k - 1] || (k + 1 < n && gains[k] !== gains[k + 1])) out.push([k / rate, gains[k]]);
  }
  return out;
}

/**
 * A gain that dips as `ducking(events, opts)` says, on the context's clock:
 * sum the music into it with `sumInto` and sum it with the caused sounds, so
 * the music steps back under each of them and returns. It takes at most two
 * inputs, as every sum here does. The render is offline, so the page and the
 * film hold the same dip.
 */
function duck(ctx, events, opts) {
  const g = ctx.createGain();
  ducking(events, opts).forEach(([t, v], i) => g.gain[i ? 'linearRampToValueAtTime' : 'setValueAtTime'](v, t));
  return g;
}

// A bank of two-pole resonators run over `x` in place of it: each `[hertz,
// seconds to -60 dB, gain]` rings at its frequency and dies over its time.
function ringing(x, sr, modes) {
  const out = new Float64Array(x.length);
  for (const [hz, decay, gain] of modes) {
    const r = Math.exp(-FALL / (decay * sr));
    const a1 = 2 * r * Math.cos((2 * Math.PI * hz) / sr), a2 = -r * r;
    // Scaled so a single impulse rings at about `gain`.
    const g = gain * Math.sin((2 * Math.PI * hz) / sr);
    let y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const y = a1 * y1 + a2 * y2 + x[i];
      y2 = y1; y1 = y;
      out[i] += g * y;
    }
  }
  return out;
}

// A mono buffer source of `y` with its peak at `level`, faded out over its last 80 ms.
function rendered(ctx, y, at, level) {
  const sr = ctx.sampleRate, n = y.length, fadeN = Math.min(n, Math.ceil(FADE * sr));
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(y[i]));
  const buf = ctx.createBuffer(1, n, sr);
  const data = buf.getChannelData(0);
  if (peak > 0) for (let i = 0; i < n; i++) data[i] = ((y[i] * level) / peak) * Math.min(1, (n - 1 - i) / fadeN);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.start(at);
  return src;
}

function modeList(who, name, list, nyquist) {
  if (!Array.isArray(list) || list.length === 0) throw new RangeError(`${who}: ${name} must be a list of [hertz, seconds, level] triples`);
  list.forEach((m, i) => {
    if (!Array.isArray(m)) throw new RangeError(`${who}: ${name} must be a list of [hertz, seconds, level] triples`);
    need(who, `${name} ${i} frequency`, m[0], (v) => v > 0 && v < nyquist, 'hertz under half the sample rate');
    need(who, `${name} ${i} decay`, m[1], (v) => v > 0 && v <= 30, 'seconds above 0, at most 30');
    need(who, `${name} ${i} level`, m[2] === undefined ? 1 : m[2], (v) => v >= 0, 'a linear level, 0 or more');
  });
  return list.map(([hz, decay, gain = 1]) => [hz, decay, gain]);
}

const MATERIAL_TD = { rubber: 10 ** 0.46, wood: 10 ** 0.5, glass: 10 ** 2.1, steel: 10 ** 2.65 };
const BAR_MODES = Array.from({ length: 16 }, (_, k) => ((2 * (k + 1) + 1) ** 2) / 9);
const BESSEL_MODES = [2.40483, 3.83171, 5.13562, 5.52008, 6.38016, 7.01559, 7.58834, 8.41724, 8.65373, 8.77148, 9.76102, 9.93611].map((z) => z / 2.40483);
const PLATE_MODES = [1, 2.081, 3.414, 3.893, 5.002, 5.952, 6.821, 8.282, 8.722, 9.865, 11.21, 12.55];
const MODAL_SHAPES = { bar: BAR_MODES, membrane: BESSEL_MODES, plate: PLATE_MODES };

/**
 * Physical `[hertz, seconds, level]` resonator triples for `impact`, `shaker` or
 * `friction`, from fundamental `pitch` Hz: material loss `td` sets each mode's
 * -60 dB decay to `ln(1000) * td / f` seconds (Klatzky, Pai & Krotkov 2000:
 * `rubber`, `wood`, `glass`, `steel`, or any numeric `td` such as `12` for a
 * damped or held metal prop), and `shape` picks flexural `bar` ((2n+1)^2/9),
 * circular `membrane` (Bessel j_mn / j_01), `plate` or custom `ratios`.
 */
function modes(pitch, opts = {}) {
  const who = 'modes';
  need(who, 'pitch', pitch, (v) => v > 0, 'a frequency in hertz above 0');
  group(who, 'opts', opts);
  const {
    material = 'wood', td: rawTd, shape = 'bar', ratios, count = 6,
    hardness = 0.6, detune = 0, maxHz = 20000, R = null, name = 'modes',
  } = opts;
  let td = rawTd;
  if (td !== undefined) need(who, 'td', td, (v) => v > 0 && v <= 10000, 'above 0, at most 10000');
  else if (Object.hasOwn(MATERIAL_TD, material)) td = MATERIAL_TD[material];
  else throw new RangeError(`${who}: material must be rubber, wood, glass or steel, got ${String(material)}`);
  let table = ratios;
  if (table !== undefined) {
    if (!Array.isArray(table) || table.length === 0) throw new RangeError(`${who}: ratios must be a non-empty list of mode ratios`);
    table.forEach((r, i) => need(who, `ratio ${i}`, r, (v) => v > 0, 'above 0'));
  } else if (Object.hasOwn(MODAL_SHAPES, shape)) table = MODAL_SHAPES[shape];
  else throw new RangeError(`${who}: shape must be bar, membrane or plate, got ${String(shape)}`);
  need(who, 'count', count, (v) => Number.isInteger(v) && v >= 1 && v <= 24, 'a whole number from 1 to 24');
  need(who, 'hardness', hardness, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'detune', detune, (v) => v >= 0 && v <= 1200, 'cents from 0 to 1200');
  need(who, 'maxHz', maxHz, (v) => v > 20, 'a frequency in hertz above 20');
  const slope = 1.6 - 1.2 * hardness;
  const out = [];
  for (let k = 0; k < Math.min(count, table.length); k++) {
    const spread = detune > 0 && typeof R === 'function' ? 2 ** (((2 * R(name, 'mode', k) - 1) * detune) / 1200) : 1;
    const f = pitch * table[k] * spread;
    if (f >= maxHz) continue;
    out.push([f, Math.min(30, Math.max(0.001, (FALL * td) / f)), (k + 1) ** -slope]);
  }
  if (!out.length) out.push([Math.min(pitch, maxHz * 0.95), Math.min(30, Math.max(0.001, (FALL * td) / pitch)), 1]);
  return out;
}

// 4x linear-oversampled tanh soft saturation in place, so sub-bass thumps gain
// audible upper harmonics (>= 400 Hz) without harsh foldback aliasing.
function saturate4x(y, drive) {
  if (!(drive > 0)) return y;
  const g = 1 + 9 * drive, inv = 1 / Math.tanh(g), n = y.length;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const cur = y[i], d = (cur - prev) * 0.25;
    const s0 = Math.tanh(g * (prev + d)) * inv;
    const s1 = Math.tanh(g * (prev + 2 * d)) * inv;
    const s2 = Math.tanh(g * (prev + 3 * d)) * inv;
    const s3 = Math.tanh(g * cur) * inv;
    prev = cur;
    y[i] = 0.25 * (s0 + s1 + s2 + s3);
  }
  return y;
}

/**
 * One hit on a thing that rings, started at `at` seconds and rendered offline
 * into a mono buffer: the sound of a contact, for any subject. Returns a buffer
 * source; sum it with voices through `sumInto`.
 *
 * Give `modes` as `[hertz, seconds, level]` triples, or give `pitch` with
 * optional `material` (`rubber`, `wood`, `glass`, `steel`), `td`, `shape`
 * (`bar`, `membrane`, `plate`), `ratios`, `count` and `detune` to build them via
 * `modes()`. Without `hardness`, the push is a raised-cosine pulse `contact`
 * seconds long (default 0.002, from 0.0002 to 0.05). With `hardness` (0 soft to
 * 1 hard), the push is a null-free Gaussian contact pulse whose -3 dB corner
 * moves from 300 Hz to 20 kHz, plus van den Doel micro-collision chatter over the
 * first 15 ms above `hardness` 0.7. Optional `sub` (0 to 1) adds an unpitched
 * pitch-dropping low thump for physical weight without bell ring, and `drive` (0
 * to 1) applies 4x-oversampled `tanh` saturation so low hits survive small
 * speakers.
 */
function impact(ctx, R, name, at, spec) {
  const who = `impact ${name}`;
  group(who, 'spec', spec);
  const {
    modes: rawModes, pitch, material, td, shape, ratios, count, detune,
    contact = 0.002, hardness, velocity = 1, rough = 0.1, sub = 0, drive = 0, level = 1,
  } = spec;
  const sr = ctx.sampleRate;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  if (hardness !== undefined) need(who, 'hardness', hardness, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'velocity', velocity, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'rough', rough, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'sub', sub, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'drive', drive, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const resolved = rawModes === undefined && pitch !== undefined
    ? modes(pitch, { material, td, shape, ratios, count, hardness: hardness ?? 0.6, detune, maxHz: sr * 0.48, R, name })
    : rawModes;
  const list = modeList(who, 'modes', resolved, sr / 2);

  let x, maxDecay = Math.max(...list.map((m) => m[1]));
  if (sub > 0) maxDecay = Math.max(maxDecay, 0.24);
  if (hardness === undefined) {
    need(who, 'contact', contact, (v) => v >= 0.0002 && v <= 0.05, 'seconds from 0.0002 to 0.05');
    const touch = contact * (2 - velocity);
    const pushN = Math.max(2, Math.round(touch * sr));
    const n = pushN + Math.ceil((maxDecay + FADE) * sr);
    x = new Float64Array(n);
    for (let i = 0; i < pushN; i++) x[i] = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / pushN)) * (1 - rough + rough * (2 * R(name, 'impact', i) - 1));
  } else {
    const effHard = hardness * (0.45 + 0.55 * velocity);
    const fc = 300 * (20000 / 300) ** effHard;
    const sigma = 0.1325 / fc;
    const half = Math.max(1, Math.ceil(3 * sigma * sr));
    const pulseLen = 2 * half + 1;
    const pulse = new Float64Array(pulseLen);
    let pSum = 0;
    for (let k = -half; k <= half; k++) {
      const v = Math.exp(-((k / sr) ** 2) / (2 * sigma * sigma));
      pulse[k + half] = v;
      pSum += v;
    }
    for (let k = 0; k < pulseLen; k++) pulse[k] /= pSum;
    const microN = hardness > 0.7 ? Math.round(0.015 * sr) : 1;
    const n = pulseLen + microN + Math.ceil((maxDecay + FADE) * sr);
    x = new Float64Array(n);
    for (let k = 0; k < pulseLen; k++) x[k] += pulse[k];
    if (hardness > 0.7) {
      const amt = (hardness - 0.7) / 0.3;
      for (let m = 0; m < Math.min(4, list.length); m++) {
        const f = list[m][0];
        for (let c = 1; c <= Math.floor(0.015 * f); c++) {
          const jit = 1 + 0.06 * (2 * R(name, 'chatter', 4 * c + m) - 1);
          const idx = Math.round(((c * jit) / f) * sr);
          if (idx > 0 && idx < microN) {
            const w = 0.35 * amt * (1 - idx / microN);
            for (let k = 0; k < pulseLen && idx + k < n; k++) x[idx + k] += w * pulse[k];
          }
        }
      }
    }
    const span = pulseLen + microN;
    for (let i = 0; i < span; i++) x[i] *= 1 - rough + rough * (2 * R(name, 'impact', i) - 1);
  }

  const y = ringing(x, sr, list);
  if (sub > 0) {
    let mPeak = 0;
    for (let i = 0; i < y.length; i++) mPeak = Math.max(mPeak, Math.abs(y[i]));
    const subAmp = mPeak > 0 ? (mPeak * sub) / (1 - sub * 0.5) : sub;
    const fBase = Math.min(110, Math.max(48, (pitch || list[0][0]) * 0.45));
    const riseN = Math.max(1, Math.round(0.008 * sr)), glideN = Math.round(0.06 * sr), decayN = Math.round(0.22 * sr);
    let phase = 0;
    for (let i = 0; i < Math.min(y.length, decayN + Math.ceil(FADE * sr)); i++) {
      const hz = fBase * (1 + 1.2 * Math.exp(-3 * (i / Math.max(1, glideN))));
      const env = (i < riseN ? i / riseN : 1) * Math.exp((-FALL * i) / decayN);
      y[i] += subAmp * env * Math.sin(phase);
      phase += (2 * Math.PI * hz) / sr;
    }
  }
  if (drive > 0) {
    let pk = 0;
    for (let i = 0; i < y.length; i++) pk = Math.max(pk, Math.abs(y[i]));
    if (pk > 0) {
      for (let i = 0; i < y.length; i++) y[i] /= pk;
      saturate4x(y, drive);
    }
  }
  return rendered(ctx, y, at, level * velocity);
}

// A number, or points read linearly and held outside them.
function curveOf(who, what, v, top, said) {
  if (!Array.isArray(v)) { need(who, what, v, (k) => k >= 0 && k <= top, said); return () => v; }
  points(who, what, v, (k) => k >= 0 && k <= top, said);
  return (t) => {
    const j = v.findIndex(([s]) => s > t);
    if (j === 0) return v[0][1];
    if (j < 0) return v[v.length - 1][1];
    const [[t0, v0], [t1, v1]] = [v[j - 1], v[j]];
    return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  };
}

/**
 * Many small things striking each other or a surface, started at `at` seconds
 * and lasting `length`, rendered offline into a mono buffer: rain on a roof,
 * gravel underfoot, grain poured, something shaken or crumpled, for any
 * subject. Returns a buffer source; sum it with voices through `sumInto`.
 *
 * Nothing is placed by hand. `rate` collisions a second happen at seeded
 * moments; each adds the energy the things hold then to a burst of seeded
 * noise that dies over `ring` seconds (default 0.01), and the bursts pass
 * through what is struck, its `modes` as `impact` takes them (default one
 * broad mode at 3 kHz). `energy` is how hard the things move: a number, or
 * `[[seconds, energy], ...]` points from the start, linear between them and
 * held outside, as rain builds or a shake dies (default 1). `rate` takes such
 * points too. Few collisions with a long ring are heard one by one; many with
 * a short ring fuse into a texture. The loudest moment peaks at `level`
 * (default 1), and the end fades out over 80 ms. The collisions are
 * `R(name, 'hit', sample)` and the noise `R(name, 'grit', sample)`.
 */
function shaker(ctx, R, name, at, spec) {
  const who = `shaker ${name}`;
  group(who, 'spec', spec);
  const { length, rate, ring = 0.01, energy = 1, modes = [[3000, 0.004, 1]], level = 1 } = spec;
  const sr = ctx.sampleRate;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'length', length, (v) => v >= FADE && v <= 600, `seconds from ${FADE} to 600`);
  need(who, 'ring', ring, (v) => v > 0 && v <= 2, 'seconds above 0, at most 2');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const list = modeList(who, 'modes', modes, sr / 2);
  const often = curveOf(who, 'rate', rate, 20000, 'collisions a second from 0 to 20000');
  const moves = curveOf(who, 'energy', energy, 1, 'from 0 to 1');
  const n = Math.ceil(length * sr);
  const x = new Float64Array(n);
  const dies = Math.exp(-FALL / (ring * sr));
  let loud = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (R(name, 'hit', i) < often(t) / sr) loud += moves(t);
    x[i] = loud * (2 * R(name, 'grit', i) - 1);
    loud *= dies;
  }
  return rendered(ctx, ringing(x, sr, list), at, level);
}

/**
 * What a score will do, read from its notes with no audio rendered, so `draw`
 * can move on it. `notes` are `[{ part, name, at, spec }]`: the `name`, `at` and
 * `spec` each note hands to `voice`, with the same `R`, and the `part` it belongs
 * to. `opt` is `{ hz, frames, grid }`, `grid` from `bars` of `core/time.js` and
 * optional. Returns:
 *
 * - `beats`, `[{ bar, beat, seconds, frame }]`, every beat of the grid in the film.
 * - `onsets`, `[{ part, name, at, frame, velocity }]` in time order, `frame` the
 *   nearest whole frame, rounded as `bars` and `shots` round.
 * - `energy`, `{ [part]: Float64Array(frames) }`: each frame's loudest moment of
 *   the part's body partials, as `voice` schedules them, its notes added as power.
 *
 * It follows attack, hold, each partial's decay, level, velocity, distance and
 * `vary`. Noise layers, filters, `fm`, `detune` beating and the room are not in
 * the curve, and a looping film's tail does not wrap.
 */
function scoreCurves(R, notes, opt = {}) {
  const who = 'scoreCurves';
  const { hz, frames, grid } = opt;
  need(who, 'hz', hz, (v) => v > 0, 'a frame rate above 0');
  if (!Number.isSafeInteger(frames) || frames < 1) throw new RangeError(`${who}: frames must be a whole number, 1 or more, got ${frames}`);
  if (!Array.isArray(notes)) throw new TypeError(`${who}: notes must be a list of { part, name, at, spec }`);
  const power = {};
  const onsets = [];
  notes.forEach((note, n) => {
    const label = `${who} note ${n}`;
    group(label, 'note', note);
    const { part, name, at, spec } = note;
    if (typeof part !== 'string' || !part) throw new TypeError(`${label}: part must be a name, got ${JSON.stringify(part)}`);
    need(label, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
    group(label, 'spec', spec);
    const { partials = [[1, 1]], attack = 0.005, hold = 0, decay = 1, damp = 0.5, level = 1, velocity = 1, vary = 0, distance = 0 } = spec;
    need(label, 'attack', attack, (v) => v > 0, 'seconds above 0');
    need(label, 'hold', hold, (v) => v >= 0, 'seconds, 0 or more');
    need(label, 'decay', decay, (v) => v > 0, 'seconds above 0');
    need(label, 'damp', damp, (v) => v >= 0, '0 or more');
    need(label, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
    need(label, 'velocity', velocity, (v) => v >= 0 && v <= 1, 'from 0 to 1');
    need(label, 'vary', vary, (v) => v >= 0 && v <= 1, 'from 0 to 1');
    need(label, 'distance', distance, (v) => v >= 0 && v <= 1, 'from 0 to 1');
    if (!Array.isArray(partials) || partials.length === 0) throw new RangeError(`${label}: partials must be a list of [ratio, level] pairs`);
    const curve = power[part] || (power[part] = new Float64Array(frames));
    onsets.push({ part, name, at, frame: Math.round(at * hz), velocity });
    // The same deviations `voice` draws, from the same addresses.
    const off = (k) => vary * (R(name, 'vary', k) * 2 - 1);
    const strength = level * velocity * 10 ** (0.15 * off(1) - 0.75 * distance);
    const fall = decay * (1 + 0.2 * off(2));
    const top = at + attack + hold;
    const bodies = partials.map(([ratio, amount], i) => ({
      peak: strength * amount * 10 ** (0.1 * off(3 + i)) * velocity ** (Math.max(0, ratio - 1) / 2),
      gone: top + fall / ratio ** damp,
    })).filter((b) => b.peak > 0);
    if (!bodies.length) return;
    const end = Math.max(...bodies.map((b) => b.gone)) + FADE;
    const last = Math.min(frames - 1, Math.ceil(end * hz));
    for (let f = Math.floor(at * hz); f <= last; f++) {
      // Every partial rises to `top` and falls after it, so a frame's loudest
      // moment is `top` when the frame holds it, or else its edge nearer `top`.
      const t = Math.min(Math.max(top, f / hz), (f + 1) / hz);
      for (const { peak, gone } of bodies) {
        const shape = t <= at ? 0
          : t < at + attack ? (t - at) / attack
            : t <= top ? 1
              : t < gone ? QUIET ** ((t - top) / (gone - top))
                : t < gone + FADE ? QUIET * (1 - (t - gone) / FADE) : 0;
        curve[f] += (peak * shape) ** 2;
      }
    }
  });
  const energy = {};
  for (const [part, curve] of Object.entries(power)) energy[part] = curve.map(Math.sqrt);
  onsets.sort((a, b) => a.at - b.at);
  const beats = [];
  if (grid) {
    for (let n = 0; Math.round(grid.seconds(0, n) * hz) < frames; n++) {
      beats.push({ bar: Math.floor(n / grid.beats), beat: n % grid.beats, seconds: grid.seconds(0, n), frame: Math.round(grid.seconds(0, n) * hz) });
    }
  }
  return { beats, onsets, energy };
}

// One-pole 20 Hz high-pass in place, removing steady glottal or waveguide DC offset.
function dcBlock(y, sr) {
  const r = Math.exp((-2 * Math.PI * 20) / sr);
  let x1 = 0, y1 = 0;
  for (let i = 0; i < y.length; i++) {
    const x = y[i];
    y1 = x - x1 + r * y1;
    x1 = x;
    y[i] = y1;
  }
  return y;
}

// 4-point 3rd-order Lagrange fractional delay read from a power-of-two ring buffer `buf`
// whose next write sits at `w` (`(w - 1) & mask` is 1 sample ago). Exact delay `d >= 2`.
function readLagrange(buf, mask, w, d) {
  const k = Math.max(2, Math.floor(d)), f = Math.max(0, d - k);
  const y0 = buf[(w - k + 1) & mask], y1 = buf[(w - k) & mask];
  const y2 = buf[(w - k - 1) & mask], y3 = buf[(w - k - 2) & mask];
  const f1 = f - 1, f2 = f - 2, fp1 = f + 1;
  return (-f * f1 * f2 * y0) / 6 + (fp1 * f1 * f2 * y1) / 2 - (fp1 * f * f2 * y2) / 2 + (fp1 * f * f1 * y3) / 6;
}

// Shared timing, pitch modulation (`bend`, `vibrato`, `vary`) and validation for sustained offline voices.
function sustained(who, R, name, at, sr, spec, defs) {
  const {
    pitch, attack = defs.attack, hold = defs.hold, decay = defs.decay,
    level = 1, velocity = 1, vary = 0, bend, vibrato,
  } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'pitch', pitch, (v) => v >= 20 && v <= sr / 8, 'a frequency in hertz from 20 to an eighth of the sample rate');
  need(who, 'attack', attack, (v) => v > 0 && v <= 10, 'seconds above 0, at most 10');
  need(who, 'hold', hold, (v) => v >= 0 && v <= 600, 'seconds from 0 to 600');
  need(who, 'decay', decay, (v) => v > 0 && v <= 30, 'seconds above 0, at most 30');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  need(who, 'velocity', velocity, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'vary', vary, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  if (bend !== undefined) points(who, 'bend', bend, () => true, 'cents');
  let vibDepth = 0, vibRate = 5, vibDelay = 0, vibRise = 0.3;
  if (vibrato !== undefined) {
    group(who, 'vibrato', vibrato);
    ({ depth: vibDepth, rate: vibRate = 5, delay: vibDelay = 0, rise: vibRise = 0.3 } = vibrato);
    need(who, 'vibrato.depth', vibDepth, (v) => v >= 0 && v <= 1200, 'cents from 0 to 1200');
    need(who, 'vibrato.rate', vibRate, (v) => v > 0 && v <= 20, 'hertz above 0, at most 20');
    need(who, 'vibrato.delay', vibDelay, (v) => v >= 0, 'seconds, 0 or more');
    need(who, 'vibrato.rise', vibRise, (v) => v > 0, 'seconds above 0');
    vibRate *= 1 + 0.1 * vary * (2 * R(name, 'vibrato', 0) - 1);
  }
  const varyAt = (k) => (R(name, 'vary', k) * 2 - 1) * vary;
  const baseCents = 12 * varyAt(0);
  const amp = level * velocity * 10 ** (0.15 * varyAt(1));
  const dec = decay * (1 + 0.15 * varyAt(2));
  const attackN = Math.max(1, Math.round(attack * sr));
  const topN = attackN + Math.round(hold * sr);
  const goneN = topN + Math.max(1, Math.round(dec * sr));
  const n = goneN + Math.ceil(FADE * sr);
  const bendAt = bend ? (t) => {
    const j = bend.findIndex(([s]) => s > t);
    if (j === 0) return bend[0][1];
    if (j < 0) return bend[bend.length - 1][1];
    const [[t0, c0], [t1, c1]] = [bend[j - 1], bend[j]];
    return c0 + ((c1 - c0) * (t - t0)) / (t1 - t0);
  } : () => 0;
  const hzAt = (i) => {
    const t = i / sr;
    const vib = vibDepth > 0 && t > vibDelay
      ? vibDepth * Math.min(1, (t - vibDelay) / vibRise) * Math.sin(2 * Math.PI * vibRate * (t - vibDelay)) : 0;
    return Math.min(sr / 8, Math.max(20, pitch * 2 ** ((baseCents + bendAt(t) + vib) / 1200)));
  };
  return { attack, hold, decay: dec, attackN, topN, goneN, n, amp, velocity, hzAt };
}

const VOWELS = {
  a: [[730, 80, 1], [1090, 90, 0.5], [2440, 120, 0.22], [3400, 150, 0.1]],
  e: [[530, 70, 1], [1840, 100, 0.45], [2480, 120, 0.2], [3500, 150, 0.08]],
  i: [[270, 60, 1], [2290, 100, 0.38], [3010, 120, 0.2], [3600, 150, 0.08]],
  o: [[570, 75, 1], [840, 85, 0.48], [2410, 120, 0.16], [3300, 150, 0.07]],
  u: [[300, 65, 1], [870, 80, 0.35], [2240, 110, 0.12], [3200, 140, 0.05]],
};

function formantSpec(who, key, v, sr) {
  if (typeof v === 'string') {
    if (!Object.hasOwn(VOWELS, v)) throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples, got ${JSON.stringify(v)}`);
    return VOWELS[v];
  }
  if (!Array.isArray(v) || v.length === 0) throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples`);
  return v.map((f, i) => {
    if (!Array.isArray(f)) throw new RangeError(`${who}: ${key} ${i} must be a [hertz, bandwidth, level] triple`);
    need(who, `${key} ${i} frequency`, f[0], (x) => x >= 50 && x < 0.45 * sr, 'hertz from 50 to 0.45 of the sample rate');
    need(who, `${key} ${i} bandwidth`, f[1], (x) => x >= 10 && x <= 4000, 'hertz from 10 to 4000');
    need(who, `${key} ${i} level`, f[2] === undefined ? 1 : f[2], (x) => x >= 0, 'a linear level, 0 or more');
    return [f[0], f[1], f[2] === undefined ? 1 : f[2]];
  });
}

/**
 * A resonant voice whose spectral peaks sit at fixed formant frequencies while
 * its fundamental `pitch` moves underneath: Phase-Aligned Formant (`mode: 'paf'`,
 * Puckette 1995, the default) or Fonction d'Onde Formantique (`mode: 'fof'`,
 * Rodet 1984), rendered offline into a mono buffer started at `at` seconds.
 *
 * `formants` is a vowel preset (`'a'`, `'e'`, `'i'`, `'o'`, `'u'`) or a list of
 * `[hertz, bandwidth, level]` triples; optional `to` glides them across
 * `attack + hold` to a second vowel or list of matching length. `jitter` (0 to
 * 0.05, default 0.004) perturbs each glottal period from `R(name, 'jitter', k)`
 * and `breath` (0 to 1, default 0.03) mixes formant-shaped aspiration from
 * `R(name, 'breath', sample)`.
 */
function formant(ctx, R, name, at, spec) {
  const who = `formant ${name}`;
  group(who, 'spec', spec);
  const sr = ctx.sampleRate;
  const s = sustained(who, R, name, at, sr, spec, { attack: 0.05, hold: 0.45, decay: 0.25 });
  const { formants = 'a', to, mode = 'paf', skirt = 0.001, jitter = 0.004, breath = 0.03 } = spec;
  if (mode !== 'paf' && mode !== 'fof') throw new RangeError(`${who}: mode must be 'paf' or 'fof', got ${String(mode)}`);
  need(who, 'skirt', skirt, (v) => v >= 0.0002 && v <= 0.02, 'seconds from 0.0002 to 0.02');
  need(who, 'jitter', jitter, (v) => v >= 0 && v <= 0.05, 'from 0 to 0.05');
  need(who, 'breath', breath, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  const fromF = formantSpec(who, 'formants', formants, sr);
  const toF = to === undefined ? null : formantSpec(who, 'to', to, sr);
  if (toF && toF.length !== fromF.length) throw new RangeError(`${who}: to must have ${fromF.length} formants to match formants, got ${toF.length}`);
  if (s.amp === 0) return rendered(ctx, new Float64Array(s.n), at, 0);

  const y = new Float64Array(s.n);
  const envAt = (i) => (i < s.attackN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / s.attackN)
    : i <= s.topN ? 1
      : i < s.goneN ? Math.exp((-FALL * (i - s.topN)) / (s.goneN - s.topN))
        : QUIET * Math.max(0, 1 - (i - s.goneN) / (s.n - 1 - s.goneN)));
  const bandsAt = (i) => {
    const u = toF ? Math.min(1, i / Math.max(1, s.topN)) : 0;
    return fromF.map(([f0, b0, a0], k) => {
      const tilt = s.velocity ** (0.35 * k);
      if (!toF) return [f0, b0, a0 * tilt];
      const [f1, b1, a1] = toF[k];
      return [f0 * (f1 / f0) ** u, b0 * (b1 / b0) ** u, (a0 + (a1 - a0) * u) * tilt];
    });
  };

  if (mode === 'paf') {
    // Poisson-kernel Phase-Aligned Formant: latching k, q at phi = 0 (where cos(2*pi*k*0) = 1
    // and slope = 0 for every integer k) gives exact formant peak A_m and -3 dB width bw.
    let phi = 0, pulse = 0, jit = 1 + jitter * (2 * R(name, 'jitter', 0) - 1);
    let latched = bandsAt(0).map(([fc, bw, a]) => {
      const f0 = s.hzAt(0) * jit, k = Math.max(0, Math.floor(fc / f0));
      return { k, q: fc / f0 - k, bw, a, f0 };
    });
    for (let i = 0; i < s.n; i++) {
      const f0 = Math.min(sr / 8, s.hzAt(i) * jit);
      if (phi >= 1) {
        phi -= 1;
        pulse++;
        jit = 1 + jitter * (2 * R(name, 'jitter', pulse) - 1);
        const fNext = Math.min(sr / 8, s.hzAt(i) * jit);
        latched = bandsAt(i).map(([fc, bw, a]) => {
          const k = Math.max(0, Math.floor(fc / fNext));
          return { k, q: fc / fNext - k, bw, a, f0: fNext };
        });
      }
      const c1 = Math.cos(2 * Math.PI * phi);
      let sum = 0;
      for (const { k, q, bw, a, f0: fRef } of latched) {
        if (a === 0) continue;
        const r = 2 ** (-fRef / bw);
        const bell = (1 - r * r) / (1 - 2 * r * c1 + r * r);
        const carrier = (1 - q) * Math.cos(2 * Math.PI * k * phi) + q * Math.cos(2 * Math.PI * (k + 1) * phi);
        sum += a * bell * carrier;
      }
      y[i] += sum * envAt(i);
      phi += f0 / sr;
    }
  } else {
    let theta = 1, pulse = 0, jit = 1 + jitter * (2 * R(name, 'jitter', 0) - 1);
    for (let i = 0; i < s.n; i++) {
      const f0 = Math.min(sr / 8, s.hzAt(i) * jit);
      const step = f0 / sr;
      if (theta >= 1) {
        const delta = Math.min(0.999, Math.max(0, (theta - 1) / step));
        theta -= 1;
        const bands = bandsAt(i);
        const skirtN = Math.max(1, Math.min(0.5 * (sr / f0), skirt * sr));
        for (const [fc, bw, a] of bands) {
          if (a === 0) continue;
          const len = Math.min(s.n - i, Math.ceil((FALL * sr) / (Math.PI * bw)));
          const rStep = Math.exp((-Math.PI * bw) / sr);
          const w = (2 * Math.PI * fc) / sr;
          const cStep = rStep * Math.cos(w), sStep = rStep * Math.sin(w);
          const r0 = Math.exp((-Math.PI * bw * delta) / sr);
          let re = r0 * Math.cos(w * delta), im = r0 * Math.sin(w * delta);
          const scale = a * ((Math.PI * bw) / sr);
          for (let m = 0; m < len; m++) {
            const u = m + delta;
            const sk = u < skirtN ? 0.5 - 0.5 * Math.cos((Math.PI * u) / skirtN) : 1;
            y[i + m] += scale * sk * im * envAt(i + m);
            [re, im] = [re * cStep - im * sStep, re * sStep + im * cStep];
          }
        }
        pulse++;
        jit = 1 + jitter * (2 * R(name, 'jitter', pulse) - 1);
      }
      theta += step;
    }
  }

  if (breath > 0) {
    const air = new Float64Array(s.n);
    for (let i = 0; i < s.n; i++) air[i] = (2 * R(name, 'breath', i) - 1) * envAt(i);
    const shaped = ringing(air, sr, fromF.slice(0, 2).map(([fc, bw, a]) => [fc, FALL / (Math.PI * bw), a]));
    let airPeak = 0, sigPeak = 0;
    for (let i = 0; i < s.n; i++) { airPeak = Math.max(airPeak, Math.abs(shaped[i])); sigPeak = Math.max(sigPeak, Math.abs(y[i])); }
    const g = airPeak > 0 && sigPeak > 0 ? (breath * sigPeak) / airPeak : 0;
    for (let i = 0; i < s.n; i++) y[i] += g * shaped[i];
  }

  return rendered(ctx, dcBlock(y, sr), at, s.amp);
}

/**
 * A sustained bowed-string digital waveguide (Smith 1986; McIntyre, Schumacher &
 * Woodhouse 1983), rendered offline into a mono buffer started at `at` seconds:
 * two fractional-delay string segments meet at fractional bridge distance
 * `position` (default 0.13, from 0.05 sul ponticello to 0.48 sul tasto) under a
 * nonlinear stick-slip bow reflection curve driven by `pressure` (default 0.5).
 * The string starts already slipping once per period, `attack` raises its
 * level, and `decay` does not change its tone while bowed. When the bow lifts
 * after `attack + hold`, the two segments join into one free loop that decays to
 * -60 dB over `decay` seconds.
 */
function bowed(ctx, R, name, at, spec) {
  const who = `bowed ${name}`;
  group(who, 'spec', spec);
  const sr = ctx.sampleRate;
  const s = sustained(who, R, name, at, sr, spec, { attack: 0.08, hold: 0.5, decay: 0.28 });
  const { position = 0.13, pressure = 0.5, rosin = 0.008, body = true } = spec;
  need(who, 'position', position, (v) => v >= 0.05 && v <= 0.48, 'a bridge fraction from 0.05 to 0.48');
  need(who, 'pressure', pressure, (v) => v >= 0.05 && v <= 1, 'from 0.05 to 1');
  need(who, 'rosin', rosin, (v) => v >= 0 && v <= 0.2, 'from 0 to 0.2');
  if (typeof body !== 'boolean') throw new RangeError(`${who}: body must be true or false, got ${String(body)}`);
  if (s.amp === 0) return rendered(ctx, new Float64Array(s.n), at, 0);

  let size = 16;
  const maxDelay = Math.ceil(sr / 18) + 8;
  while (size < maxDelay) size *= 2;
  const mask = size - 1;
  const bridgeLine = new Float64Array(size), nutLine = new Float64Array(size);
  const y = new Float64Array(s.n);
  const cutoff = Math.min(0.42 * sr, Math.max(2200, spec.pitch * (6 + 10 * s.velocity)));
  const aLp = Math.exp((-2 * Math.PI * cutoff) / sr);
  const liftN = Math.max(1, Math.min(Math.round(0.035 * sr), Math.round(0.3 * (s.goneN - s.topN))));
  // With the bow's speed as 1, the string changes speed by 1 / beta when it slips,
  // and the bow holds it up to the share `grip` of that. Too weak a hold lets the
  // string slip again within the period, sooner near the bridge (Schelleng 1973),
  // and too strong a one can leave the fundamental under a harmonic; this range,
  // found by measuring the voice across its settings, keeps clear of both.
  const start = sr / s.hzAt(0), beta = Math.max(position, 2 / start);
  const grip = 0.1 + 0.06 * pressure + Math.max(0, 0.12 - position);
  const offset = 0.03 + 0.07 * (1 - pressure), slope = ((0.96 ** -0.25 - offset) * beta) / grip;
  // Started from rest, the string settles on one slip or on several by chance, so it
  // starts in the one-slip motion (Helmholtz): one sawtooth wave each way.
  const saw = (t) => (1 - 2 * (t / start - Math.floor(t / start))) / (2 * beta);
  for (let k = 1; k < size; k++) {
    bridgeLine[size - k] = -saw((beta * start) / 2 - k);
    nutLine[size - k] = saw((-beta * start) / 2 - k);
  }
  let w = 0, lp = 0;

  for (let i = 0; i < s.n; i++) {
    const f0 = s.hzAt(i), w0 = (2 * Math.PI * f0) / sr;
    const tauLp = Math.atan2(aLp * Math.sin(w0), 1 - aLp * Math.cos(w0)) / w0;
    const hMag = (1 - aLp) / Math.sqrt(1 - 2 * aLp * Math.cos(w0) + aLp * aLp);
    const period = Math.max(5, sr / f0 - tauLp);
    const dBridge = Math.max(2, position * period), dNut = Math.max(2, period - dBridge);
    const rawB = readLagrange(bridgeLine, mask, w, dBridge);
    const rawN = readLagrange(nutLine, mask, w, dNut);
    lp = (1 - aLp) * rawB + aLp * lp;

    // Bowed, each end keeps 0.985 of a pass whatever `decay` is; let go, the string dies over `decay`.
    const bowContact = i <= s.topN ? 1 : Math.max(0, 1 - (i - s.topN) / liftN);
    const gBridge = bowContact > 0 ? 0.985 : Math.min(0.9995, QUIET ** (1 / (f0 * s.decay)) / hMag);
    const vbIn = -gBridge * lp, vnIn = -(bowContact > 0 ? 0.985 : 0.999) * rawN;

    const vBow = bowContact * (1 + rosin * (2 * R(name, 'rosin', i) - 1));
    const vDiff = vBow - (vbIn + vnIn);
    const rho = bowContact * Math.min(0.96, (Math.abs(slope * vDiff) + offset) ** -4);
    const dv = rho * vDiff;

    bridgeLine[w] = vnIn + dv;
    nutLine[w] = vbIn + dv;
    w = (w + 1) & mask;
    y[i] = lp;
  }

  dcBlock(y, sr);
  // One slip a period has nearly the same harmonics wherever the bow is, so nearer
  // the bridge than the default, a shelf over the third harmonic keeps it brighter.
  const edge = 50 * Math.max(0, 0.13 - position), aEdge = Math.exp((-2 * Math.PI * Math.min(0.42 * sr, 3 * spec.pitch)) / sr);
  let low = 0;
  for (let i = 0; i < s.n; i++) {
    low = (1 - aEdge) * y[i] + aEdge * low;
    y[i] = (y[i] + edge * (y[i] - low)) * (i < s.attackN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / s.attackN) : 1);
  }
  if (body) {
    const box = ringing(y, sr, [[275, 0.014, 0.35], [530, 0.011, 0.25], [1180, 0.008, 0.18]]);
    let yPeak = 0, bPeak = 0;
    for (let i = 0; i < s.n; i++) { yPeak = Math.max(yPeak, Math.abs(y[i])); bPeak = Math.max(bPeak, Math.abs(box[i])); }
    const mix = bPeak > 0 && yPeak > 0 ? (0.35 * yPeak) / bPeak : 0;
    for (let i = 0; i < s.n; i++) y[i] = 0.72 * y[i] + mix * box[i];
  }
  return rendered(ctx, y, at, s.amp);
}

/**
 * A sustained single-reed cylindrical-bore digital waveguide (Smith 1986),
 * rendered offline into a mono buffer started at `at` seconds: a half-period
 * bore delay line reflects with sign inversion and low-pass bell loss at its
 * open end and meets a pressure-controlled reed valve at its mouthpiece, whose
 * negative resistance keeps the blown bore oscillating (no breath noise needed),
 * so odd harmonics dominate as in a clarinet or chalumeau. The bore starts
 * already sounding its fundamental, and `attack` raises its level.
 */
function reed(ctx, R, name, at, spec) {
  const who = `reed ${name}`;
  group(who, 'spec', spec);
  const sr = ctx.sampleRate;
  const s = sustained(who, R, name, at, sr, spec, { attack: 0.04, hold: 0.5, decay: 0.18 });
  const { stiffness = 0.5, breath = 0.04 } = spec;
  need(who, 'stiffness', stiffness, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'breath', breath, (v) => v >= 0 && v <= 0.5, 'from 0 to 0.5');
  if (s.amp === 0) return rendered(ctx, new Float64Array(s.n), at, 0);

  let size = 16;
  const maxDelay = Math.ceil(sr / 36) + 8;
  while (size < maxDelay) size *= 2;
  const mask = size - 1;
  const bore = new Float64Array(size);
  const y = new Float64Array(s.n);
  const cutoff = Math.min(0.42 * sr, Math.max(1800, spec.pitch * (5 + 9 * s.velocity)));
  const aLp = Math.exp((-2 * Math.PI * cutoff) / sr);
  // The reed table: reflection rho(dp) = offset - slope * dp, clipped to [-1, 1],
  // for the pressure difference dp across the reed. Near dp = -pMouth the
  // small-signal gain d(rho * dp)/d(dp) = offset - 2 * slope * dp is above 1, the
  // reed's negative resistance, so the blown bore regenerates instead of dying.
  const offset = 0.68 + 0.06 * stiffness, slope = 0.32 - 0.06 * stiffness;
  const stopN = Math.max(1, Math.min(Math.round(0.03 * sr), Math.round(0.25 * (s.goneN - s.topN))));
  // From an empty bore the note grows out of the breath noise only once the breath
  // is strong, late, and on whichever odd harmonic the noise favours. So the breath
  // is full from the first sample and the bore starts swinging between its two
  // pressures, each half a period long: the fundamental. The attack raises its level.
  const mouth = 0.7 + 0.15 * s.velocity;
  let swing = mouth, other = 0;
  for (let k = 0; k < 64; k++) {
    const dp = -0.95 * swing - mouth;
    [other, swing] = [swing, mouth + Math.min(1, Math.max(-1, offset - slope * dp)) * dp];
  }
  // It starts midway through one swing: from a whole one, a short attack would thump.
  bore.fill(swing).fill(other, size - Math.round(sr / (4 * s.hzAt(0))));
  let w = 0, lp = swing;

  for (let i = 0; i < s.n; i++) {
    const f0 = s.hzAt(i), w0 = (2 * Math.PI * f0) / sr;
    const tauLp = Math.atan2(aLp * Math.sin(w0), 1 - aLp * Math.cos(w0)) / w0;
    const hMag = (1 - aLp) / Math.sqrt(1 - 2 * aLp * Math.cos(w0) + aLp * aLp);
    const blow = i <= s.topN ? 1 : Math.max(0, 1 - (i - s.topN) / stopN);
    const halfPeriod = Math.max(2, sr / (2 * f0) - tauLp);
    const raw = readLagrange(bore, mask, w, halfPeriod);
    lp = (1 - aLp) * raw + aLp * lp;

    // Blown, the bore keeps just under all of each pass; let go, it dies over `decay`.
    const gBell = blow > 0 ? 0.95 : Math.min(0.999, QUIET ** (1 / (2 * f0 * s.decay)) / hMag);
    const pIn = -gBell * lp;

    let pOut = pIn;
    if (blow > 0) {
      const pMouth = blow * mouth * (1 + breath * (2 * R(name, 'breath', i) - 1));
      const dp = pIn - pMouth;
      const rho = Math.min(1, Math.max(-1, offset - slope * dp));
      pOut = pMouth + rho * dp;
    }
    bore[w] = pOut;
    w = (w + 1) & mask;
    y[i] = raw;
  }

  dcBlock(y, sr);
  for (let i = 0; i < s.attackN; i++) y[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / s.attackN);
  return rendered(ctx, y, at, s.amp);
}

/**
 * Continuous dry stick-slip friction (Burridge-Knopoff spring-slider), started
 * at `at` seconds and lasting `length`, rendered offline into a mono buffer:
 * elastic deflection builds at `speed * stiffness` until it crosses a seeded
 * static-friction threshold scaled by `pressure` and `rough`, then snaps back
 * through `modes` (as `impact` takes them), turning discrete creaks at low
 * speed into a tonal squeak or scrape as `speed` rises, and falling silent
 * wherever `speed` or `pressure` is 0.
 */
function friction(ctx, R, name, at, spec) {
  const who = `friction ${name}`;
  group(who, 'spec', spec);
  const {
    length, speed, pressure = 0.5, rough = 0.25, stiffness = 220,
    modes = [[900, 0.018, 1], [2100, 0.009, 0.5]], level = 1,
  } = spec;
  const sr = ctx.sampleRate;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'length', length, (v) => v >= FADE && v <= 600, `seconds from ${FADE} to 600`);
  need(who, 'rough', rough, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'stiffness', stiffness, (v) => v >= 5 && v <= 5000, 'from 5 to 5000');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const list = modeList(who, 'modes', modes, sr / 2);
  const speedAt = curveOf(who, 'speed', speed, 1, 'from 0 to 1');
  const pressAt = curveOf(who, 'pressure', pressure, 1, 'from 0 to 1');

  const n = Math.ceil(length * sr);
  const x = new Float64Array(n);
  let strain = 0, slips = 0;
  let asperity = Math.max(0.15, 1 + rough * 1.4 * (R(name, 'stick', 0) - 0.5));

  for (let i = 0; i < n; i++) {
    const t = i / sr, v = speedAt(t), p = pressAt(t);
    if (v <= 0 || p <= 0) continue;
    strain += (v * stiffness) / sr;
    const thresh = (0.3 + 0.7 * p) * asperity;
    if (strain >= thresh) {
      const drop = strain * (0.65 + 0.25 / (1 + 2 * v));
      strain -= drop;
      slips++;
      asperity = Math.max(0.15, 1 + rough * 1.4 * (R(name, 'stick', slips) - 0.5));
      // A slip near the end is cut short, not squeezed into fewer, taller samples.
      const pulseN = Math.max(2, Math.round(sr * (0.0004 + 0.001 * p)));
      for (let k = 0; k < pulseN && i + k < n; k++) {
        x[i + k] += (drop * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / pulseN))) / pulseN * 16;
      }
    }
    if (rough > 0) x[i] += 0.04 * rough * v * p * (2 * R(name, 'grit', i) - 1);
  }
  // Slips push one way, so their sum carries DC: ring the pulses' change, which sums to 0.
  for (let i = n - 1; i > 0; i--) x[i] -= x[i - 1];
  return rendered(ctx, dcBlock(ringing(x, sr, list), sr), at, level);
}

/**
 * Minnaert acoustic bubble foley (Minnaert 1933; van den Doel 2005), rendered
 * offline into a mono buffer started at `at` seconds: a bubble of `radius`
 * millimetres (0.2 to 25, default 2.5) rings at `3260 / radius` hertz, damps at
 * radiation-plus-thermal rate `d0 = pi * f0 * (0.013 + 0.00045 * sqrt(f0))`, and
 * chirps upward as `f0 * (1 + rise * d0 * t)` while closing (`rise` 0 to 1,
 * default 0.15). With `length` and `rate` given, scatters a seeded stream of
 * bubbles whose radii follow a power law across `radius` (`[minMm, maxMm]` or a
 * fixed mm) and whose `rate` may be a number or `[[seconds, rate], ...]`.
 */
function bubble(ctx, R, name, at, spec) {
  const who = `bubble ${name}`;
  group(who, 'spec', spec);
  const { radius = spec.rate === undefined ? 2.5 : [0.8, 5], rise = 0.15, length, rate, level = 1 } = spec;
  const sr = ctx.sampleRate;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'rise', rise, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');

  const addOne = (dst, start, rMm, amp) => {
    const f0 = Math.min(0.45 * sr, 3260 / rMm);
    const d0 = Math.PI * f0 * (0.013 + 0.00045 * Math.sqrt(f0));
    const ringN = Math.ceil((FALL / d0) * sr);
    const fadeN = Math.ceil(GRAIN_FADE * sr);
    const end = Math.min(dst.length - start, ringN + fadeN);
    const attackN = Math.max(1, Math.round(0.0008 * sr));
    let phase = 0;
    for (let i = 0; i < end; i++) {
      const t = i / sr;
      const hz = Math.min(0.45 * sr, f0 * (1 + rise * d0 * t));
      const up = i < attackN ? i / attackN : 1;
      const down = Math.exp(-d0 * t);
      const tail = i <= ringN ? 1 : 1 - (i - ringN) / fadeN;
      dst[start + i] += amp * up * down * tail * Math.sin(phase);
      phase += (2 * Math.PI * hz) / sr;
    }
  };

  if (rate === undefined) {
    if (length !== undefined) throw new RangeError(`${who}: rate is required when length is given`);
    need(who, 'radius', radius, (v) => v >= 0.2 && v <= 25 && 3260 / v < 0.48 * sr, 'millimetres from 0.2 to 25 under Nyquist');
    const f0 = 3260 / radius;
    const d0 = Math.PI * f0 * (0.013 + 0.00045 * Math.sqrt(f0));
    const n = Math.ceil((FALL / d0 + FADE) * sr);
    const y = new Float64Array(n);
    addOne(y, 0, radius, 1);
    return rendered(ctx, y, at, level);
  }

  need(who, 'length', length, (v) => v >= FADE && v <= 600, `seconds from ${FADE} to 600`);
  const curve = Array.isArray(rate);
  if (curve) points(who, 'rate', rate, (v) => v >= 0 && v <= 2000, 'events a second from 0 to 2000');
  else need(who, 'rate', rate, (v) => v >= 0 && v <= 2000, 'events a second from 0 to 2000');
  let rMin, rMax;
  if (Array.isArray(radius)) {
    if (radius.length !== 2) throw new RangeError(`${who}: radius range must be [minMm, maxMm]`);
    need(who, 'radius min', radius[0], (v) => v >= 0.2 && v <= 25, 'millimetres from 0.2 to 25');
    need(who, 'radius max', radius[1], (v) => v >= radius[0] && v <= 25, 'millimetres from radius min to 25');
    [rMin, rMax] = radius;
  } else {
    need(who, 'radius', radius, (v) => v >= 0.2 && v <= 25, 'millimetres from 0.2 to 25');
    rMin = rMax = radius;
  }

  const n = Math.ceil(length * sr);
  const y = new Float64Array(n);
  // Bubbles fall across the whole length, where the rate says; a late one's
  // ring is cut short under the closing fade.
  const counted = curve ? density(rate, length) : null;
  const count = Math.round(curve ? counted.total : rate * length);
  for (let e = 0; e < count; e++) {
    const u0 = R(name, 'bubble', 3 * e);
    const u1 = R(name, 'bubble', 3 * e + 1);
    const u2 = R(name, 'bubble', 3 * e + 2);
    const start = Math.min(n - 2, Math.floor((curve ? counted.at(u0) : u0 * length) * sr));
    const rMm = rMin === rMax ? rMin : rMin * (rMax / rMin) ** (u1 ** 1.6);
    const amp = (rMm / rMax) ** 1.1 * (0.35 + 0.65 * u2);
    addOne(y, start, rMm, amp);
  }
  return rendered(ctx, y, at, level);
}

function nextPrime(n) {
  let k = Math.max(2, Math.round(n));
  if (k > 2 && k % 2 === 0) k++;
  for (;; k += 2) {
    let ok = true;
    for (let d = 3; d * d <= k; d += 2) if (k % d === 0) { ok = false; break; }
    if (ok) return k;
  }
}

/**
 * Depth-coupled stereo room reverberator combining a seeded Filtered Velvet
 * Noise early reflection cluster with an 8-channel unitary Walsh-Hadamard
 * Feedback Delay Network (Jot & Chaigne 1991; Välimäki et al. 2013), returned
 * as an unnormalized `ConvolverNode` (`conv.normalize = false`).
 *
 * `z` (0 near to 1 far, default 0) couples scene depth to room acoustics: as `z`
 * grows, the initial time-delay gap (`predelay`, default 0.024 s) contracts by
 * `1 - 0.75 * z`, early velvet reflections darken and step back relative to the
 * constant diffuse FDN tail, and with `dry: true` (default `false`) the impulse
 * includes the distance-attenuated (`-15 * z` dB) and air-absorbed (`16000 / 8^z`
 * Hz) direct arrival at sample 0 so Direct-to-Reverberant Ratio falls
 * monotonically with depth.
 *
 * At `level` 1 and 48 kHz the 100% wet output sits level with `room()` at size
 * 1.8, its wet energy about 10 dB under the direct arrival. Because the impulse
 * normalises sum-of-squares over samples, heard wet gain rises with the sample
 * rate (~3 dB from 48 to 96 kHz), whereas `room()` holds flat across rates. Its
 * energy below 600 Hz is held whatever `bright`, `dark` and `size` are, so a
 * dark or small space loses highs instead of gaining low-mids.
 */
function reverb(ctx, R, name, opts = {}) {
  const who = `reverb ${name}`;
  group(who, 'opts', opts);
  const {
    size = 1.8, predelay = 0.024, bright = 7500, dark = 900,
    density: velvetRate = 2000, z = 0, dry = false, level = 1,
  } = opts;
  const sr = ctx.sampleRate;
  need(who, 'size', size, (v) => v > 0 && v <= 10, 'seconds above 0, at most 10');
  need(who, 'predelay', predelay, (v) => v >= 0 && v <= 0.2, 'seconds from 0 to 0.2');
  need(who, 'bright', bright, (v) => v > 0 && v < sr / 2, 'a frequency in hertz under half the sample rate');
  need(who, 'dark', dark, (v) => v > 0 && v <= bright, 'a frequency in hertz above 0, at most bright');
  need(who, 'density', velvetRate, (v) => v >= 200 && v <= 10000, 'pulses a second from 200 to 10000');
  need(who, 'z', z, (v) => v >= 0 && v <= 1, 'depth from 0 to 1');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  if (typeof dry !== 'boolean') throw new RangeError(`${who}: dry must be true or false, got ${String(dry)}`);

  const start = Math.round(predelay * (1 - 0.75 * z) * sr);
  const fadeN = Math.ceil(FADE * sr);
  const tailN = Math.ceil(size * sr) + fadeN;
  const n = start + tailN;
  const buf = ctx.createBuffer(2, n, sr);
  const [outL, outR] = [buf.getChannelData(0), buf.getChannelData(1)];

  // 1. 8-channel unitary Walsh-Hadamard FDN with mutually coprime prime delays
  // and Jot one-pole absorbent loop filters, excited by a 25 ms velvet diffuser.
  const baseMs = [19.1, 22.9, 27.3, 32.1, 37.7, 44.1, 51.3, 59.9];
  const roomScale = 0.75 + 0.25 * Math.min(2, size);
  const delays = [];
  for (let k = 0; k < 8; k++) {
    const target = ((baseMs[k] * roomScale) / 1000) * sr + (R(name, 'fdn delay', k) - 0.5) * 0.0012 * sr;
    let p = nextPrime(Math.max(17, target));
    while (delays.includes(p)) p = nextPrime(p + 2);
    delays.push(p);
  }
  const lines = delays.map((len) => new Float64Array(len));
  const ptrs = new Int32Array(8);
  const filtState = new Float64Array(8);
  const rtRatio = Math.min(1, Math.max(0.08, Math.sqrt(dark / bright)));
  const bGain = new Float64Array(8), pPole = new Float64Array(8);
  for (let k = 0; k < 8; k++) {
    const g0 = QUIET ** (delays[k] / (sr * size));
    const gPi = QUIET ** (delays[k] / (sr * size * rtRatio));
    const p = (g0 - gPi) / (g0 + gPi);
    pPole[k] = p;
    bGain[k] = g0 * (1 - p);
  }

  // Velvet-noise diffuser burst (25 ms) into the 8 FDN lines, low-passed at `bright`.
  const diffN = Math.min(tailN, Math.max(8, Math.round(0.025 * sr)));
  const cell = Math.max(2, Math.round(sr / velvetRate));
  const excite = Array.from({ length: 8 }, () => new Float64Array(diffN));
  const aBright = Math.exp((-2 * Math.PI * bright) / sr);
  for (let k = 0; k < 8; k++) {
    let lp = 0;
    const raw = new Float64Array(diffN);
    for (let m = 0; m * cell < diffN; m++) {
      const span = Math.min(cell, diffN - m * cell);
      const idx = m * cell + Math.floor(R(name, `fdn velvet ${k}`, 2 * m) * span);
      raw[idx] = R(name, `fdn velvet ${k}`, 2 * m + 1) < 0.5 ? -1 : 1;
    }
    for (let i = 0; i < diffN; i++) {
      lp = (1 - aBright) * raw[i] + aBright * lp;
      excite[k][i] = lp * Math.exp((-2 * i) / diffN);
    }
  }

  const fdnL = new Float64Array(tailN), fdnR = new Float64Array(tailN);
  const d = new Float64Array(8), f = new Float64Array(8);
  const s8 = 1 / Math.sqrt(8);
  // Wet energy is normalised below 600 Hz, so `bright`, `dark` and `size` take
  // highs away or move them in time instead of lifting the low-mids.
  const aLow = Math.exp((-2 * Math.PI * 600) / sr);
  let fdnEnergy = 0, lowL = 0, lowR = 0;
  const riseTau = 0.012 * sr;
  for (let i = 0; i < tailN; i++) {
    for (let k = 0; k < 8; k++) {
      const v = lines[k][ptrs[k]];
      d[k] = v;
      filtState[k] = bGain[k] * v + pPole[k] * filtState[k];
      f[k] = filtState[k];
    }
    // Fast 8-point Walsh-Hadamard butterfly (unitary 1/sqrt(8) scaling).
    const a0 = f[0] + f[1], a1 = f[0] - f[1], a2 = f[2] + f[3], a3 = f[2] - f[3];
    const a4 = f[4] + f[5], a5 = f[4] - f[5], a6 = f[6] + f[7], a7 = f[6] - f[7];
    const c0 = a0 + a2, c1 = a1 + a3, c2 = a0 - a2, c3 = a1 - a3;
    const c4 = a4 + a6, c5 = a5 + a7, c6 = a4 - a6, c7 = a5 - a7;
    const m0 = (c0 + c4) * s8, m1 = (c1 + c5) * s8, m2 = (c2 + c6) * s8, m3 = (c3 + c7) * s8;
    const m4 = (c0 - c4) * s8, m5 = (c1 - c5) * s8, m6 = (c2 - c6) * s8, m7 = (c3 - c7) * s8;
    const mixed = [m0, m1, m2, m3, m4, m5, m6, m7];
    for (let k = 0; k < 8; k++) {
      lines[k][ptrs[k]] = mixed[k] + (i < diffN ? excite[k][i] : 0);
      ptrs[k] = ptrs[k] + 1 === delays[k] ? 0 : ptrs[k] + 1;
    }
    const swell = 1 - Math.exp(-i / riseTau);
    const l = 0.5 * swell * (d[0] + d[2] + d[4] + d[6]);
    const r = 0.5 * swell * (d[1] - d[3] + d[5] - d[7]);
    fdnL[i] = l;
    fdnR[i] = r;
    lowL = (1 - aLow) * l + aLow * lowL;
    lowR = (1 - aLow) * r + aLow * lowR;
    fdnEnergy += 0.5 * (lowL * lowL + lowR * lowR);
  }
  // Calibrated so 100% wet averages level with room() at size 1.8 below 4 kHz at 48 kHz.
  const fdnScale = fdnEnergy > 0 ? (level * 0.082) / Math.sqrt(fdnEnergy) : 0;

  // 2. Stereo Filtered Velvet Noise early reflection cluster (first 80 ms),
  // progressively low-passed and coupled to depth `z`.
  const earlyN = Math.min(tailN, Math.round(0.08 * sr));
  const earlyL = new Float64Array(earlyN), earlyR = new Float64Array(earlyN);
  const earlyTop = Math.min(0.45 * sr, bright * 0.35 ** z);
  const earlyFloor = Math.min(earlyTop, dark);
  let earlyRefEnergy = 0;
  [earlyL, earlyR].forEach((arr, c) => {
    const raw = new Float64Array(earlyN);
    const key = c === 0 ? 'velvet left' : 'velvet right';
    for (let m = 0; m * cell < earlyN; m++) {
      const span = Math.min(cell, earlyN - m * cell);
      const idx = m * cell + Math.floor(R(name, key, 2 * m) * span);
      raw[idx] = (R(name, key, 2 * m + 1) < 0.5 ? -1 : 1) * Math.exp((-2.2 * idx) / earlyN);
    }
    // Reference z=0 energy uses `bright -> dark` so `z` genuinely darkens and attenuates early energy.
    let lpZ = 0, lp0 = 0, low0 = 0;
    for (let i = 0; i < earlyN; i++) {
      const u = i / earlyN;
      const aZ = Math.exp((-2 * Math.PI * earlyTop * (earlyFloor / earlyTop) ** u) / sr);
      const a0 = Math.exp((-2 * Math.PI * bright * (dark / bright) ** u) / sr);
      lpZ = (1 - aZ) * raw[i] + aZ * lpZ;
      lp0 = (1 - a0) * raw[i] + a0 * lp0;
      low0 = (1 - aLow) * lp0 + aLow * low0;
      arr[i] = lpZ;
      earlyRefEnergy += 0.5 * low0 * low0;
    }
  });
  const earlyScale = earlyRefEnergy > 0 ? (level * 0.0615 * (1 - 0.55 * z)) / Math.sqrt(earlyRefEnergy) : 0;

  const fadeStart = tailN - fadeN;
  for (let i = 0; i < tailN; i++) {
    const endFade = i <= fadeStart ? 1 : 1 - (i - fadeStart) / Math.max(1, fadeN - 1);
    outL[start + i] = (fdnScale * fdnL[i] + (i < earlyN ? earlyScale * earlyL[i] : 0)) * endFade;
    outR[start + i] = (fdnScale * fdnR[i] + (i < earlyN ? earlyScale * earlyR[i] : 0)) * endFade;
  }

  // 3. Optional depth-staged direct path at sample 0: inverse-distance gain and air low-pass.
  if (dry && level > 0) {
    const gDry = level * 10 ** (-0.75 * z);
    const fAir = Math.min(0.45 * sr, 16000 * (1 / 8) ** z);
    const aAir = z === 0 ? 0 : Math.exp((-2 * Math.PI * fAir) / sr);
    const airN = aAir === 0 ? 1 : Math.min(n, Math.ceil(Math.log(1e-7) / Math.log(aAir)));
    let p = 1 - aAir;
    for (let i = 0; i < airN; i++) {
      const v = gDry * p;
      outL[i] += v;
      outR[i] += v;
      p *= aAir;
    }
  }

  const conv = ctx.createConvolver();
  conv.normalize = false;
  conv.buffer = buf;
  return conv;
}

/**
 * Aeroacoustic wind and object swings (Selfridge, Moffat & Reiss 2017), started
 * at `at` seconds and lasting `length`, rendered offline into a stereo (or mono)
 * buffer: brown-noise obstacle wake high-passed at `colour * u(t)` scaling in
 * intensity with the eighth power of air speed `u(t)`, plus an optional narrow
 * Strouhal Aeolian `whistle` at `whistle * u(t)` and `2f` drag harmonic (-20 dB)
 * scaling with the sixth power of `u(t)`. Pass `speed` as a `[[seconds, speed],
 * ...]` curve for an object swing or whoosh tied to motion, or a steady speed
 * modulated by seeded gusts (`gust`, `pace`).
 */
// Linear up to 0.5, then a tanh knee toward 1, so a louder input comes out no
// quieter and nothing leaves -1..1.
function softLimit(v) {
  const a = Math.abs(v);
  return a <= 0.5 ? v : Math.sign(v) * (0.5 + 0.5 * Math.tanh((a - 0.5) / 0.5));
}

function wind(ctx, R, name, at, spec) {
  const who = `wind ${name}`;
  group(who, 'spec', spec);
  const sr = ctx.sampleRate;
  const isCurve = Array.isArray(spec.speed);
  const {
    length, speed = 0.6, colour = 260, gust = isCurve ? 0 : 0.2, pace = 0.35,
    whistle = 0, whistleLevel = 0.25, q = 35, stereo = true, level = 1,
    fade = isCurve ? Math.min(0.02, (spec.length || 0.2) * 0.2) : Math.min(0.2, (spec.length || 0.5) * 0.25),
  } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'length', length, (v) => v >= 0.02 && v <= 600, 'seconds from 0.02 to 600');
  const speedAt = curveOf(who, 'speed', speed, 4, 'from 0 to 4');
  need(who, 'colour', colour, (v) => v >= 20 && v < 0.45 * sr, 'a frequency in hertz from 20 to 0.45 of the sample rate');
  need(who, 'gust', gust, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  need(who, 'pace', pace, (v) => v > 0 && v <= 10, 'hertz above 0, at most 10');
  need(who, 'whistle', whistle, (v) => v === 0 || (v >= 40 && v < 0.22 * sr), '0 or a frequency from 40 to 0.22 of the sample rate');
  need(who, 'whistleLevel', whistleLevel, (v) => v >= 0 && v <= 2, 'a linear level from 0 to 2');
  need(who, 'q', q, (v) => v >= 2 && v <= 120, 'from 2 to 120');
  need(who, 'fade', fade, (v) => v >= 0 && v <= length / 2, 'seconds from 0 to half the length');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  if (typeof stereo !== 'boolean') throw new RangeError(`${who}: stereo must be true or false, got ${String(stereo)}`);

  const n = Math.ceil(length * sr);
  const chCount = stereo ? 2 : 1;
  const buf = ctx.createBuffer(chCount, n, sr);
  const fadeN = Math.round(fade * sr), tailFadeN = Math.min(n, Math.ceil(Math.min(FADE, length * 0.25) * sr));
  const uArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const w = gust > 0 ? 1 + gust * (2 * noise2(R, t * pace, 0, `${name} gust`) - 1) : 1;
    uArr[i] = Math.max(0.02, speedAt(t) * Math.max(0.05, w));
  }

  // Wake per channel: brown noise high-passed via TPT SVF at colour * u(t), amplitude * u^4.5 (I ~ u^8).
  const wakeNorm = 0.28 * Math.sqrt(colour / 260);
  for (let c = 0; c < chCount; c++) {
    const out = buf.getChannelData(c);
    const key = c === 0 ? 'wake left' : 'wake right';
    let leak = 0, s1 = 0, s2 = 0, g = 0, a1 = 0, a2 = 0, a3 = 0;
    const damp = Math.SQRT2;
    for (let i = 0; i < n; i++) {
      const u = uArr[i];
      if (i % 16 === 0) {
        const fc = Math.min(0.45 * sr, Math.max(20, colour * u));
        g = Math.tan((Math.PI * fc) / sr);
        a1 = 1 / (1 + g * (g + damp));
        a2 = g * a1;
        a3 = g * a2;
      }
      leak = 0.995 * leak + 0.1 * (2 * R(name, key, i) - 1);
      const v3 = leak - s2;
      const v1 = a1 * s1 + a2 * v3;
      const v2 = s2 + a2 * s1 + a3 * v3;
      s1 = 2 * v1 - s1;
      s2 = 2 * v2 - s2;
      const hp = leak - damp * v1 - v2;
      out[i] = level * wakeNorm * hp * u ** 4.5;
    }
  }

  // Optional Strouhal vortex whistle (lift at f = whistle * u, drag at 2f at 0.1 amplitude, I ~ u^6).
  if (whistle > 0 && whistleLevel > 0) {
    let l1 = 0, l2 = 0, d1 = 0, d2 = 0, gl = 0, al1 = 0, al2 = 0, al3 = 0, gd = 0, ad1 = 0, ad2 = 0, ad3 = 0;
    const k = 1 / q;
    const wScale = level * whistleLevel * Math.sqrt((3 * q * sr) / (Math.PI * whistle)) * 0.25 * (chCount === 2 ? Math.SQRT1_2 : 1);
    const left = buf.getChannelData(0), right = chCount === 2 ? buf.getChannelData(1) : null;
    for (let i = 0; i < n; i++) {
      const u = uArr[i];
      if (i % 16 === 0) {
        const f1 = Math.min(0.45 * sr, Math.max(30, whistle * u));
        const f2 = Math.min(0.46 * sr, Math.max(60, 2 * whistle * u));
        gl = Math.tan((Math.PI * f1) / sr); al1 = 1 / (1 + gl * (gl + k)); al2 = gl * al1; al3 = gl * al2;
        gd = Math.tan((Math.PI * f2) / sr); ad1 = 1 / (1 + gd * (gd + k)); ad2 = gd * ad1; ad3 = gd * ad2;
      }
      const src = 2 * R(name, 'whistle', i) - 1;
      const vl3 = src - l2, vl1 = al1 * l1 + al2 * vl3, vl2 = l2 + al2 * l1 + al3 * vl3;
      l1 = 2 * vl1 - l1; l2 = 2 * vl2 - l2;
      const vd3 = src - d2, vd1 = ad1 * d1 + ad2 * vd3, vd2 = d2 + ad2 * d1 + ad3 * vd3;
      d1 = 2 * vd1 - d1; d2 = 2 * vd2 - d2;
      const tone = wScale * (k * vl1 + 0.1 * k * vd1) * u ** 2.5;
      left[i] += tone;
      if (right) right[i] += tone;
    }
  }

  for (let c = 0; c < chCount; c++) {
    const out = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      const up = fadeN > 0 && i < fadeN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeN) : 1;
      const down = i >= n - tailFadeN ? (n - 1 - i) / Math.max(1, tailFadeN - 1) : 1;
      out[i] = softLimit(out[i] * up * down);
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.start(at);
  return src;
}

const APU_CPU = 1789773;
const APU_DUTIES = [0.125, 0.25, 0.5, 0.75];
const APU_NOISE_RATES = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068].map((p) => APU_CPU / p);
const LFSR_CACHE = new Map();

function apuLfsr(mode) {
  if (LFSR_CACHE.has(mode)) return LFSR_CACHE.get(mode);
  const tap = mode === 'short' ? 6 : 1;
  const bits = [];
  let state = 1;
  do {
    bits.push((state & 1) ? -1 : 1);
    const fb = (state ^ (state >> tap)) & 1;
    state = (state >> 1) | (fb << 14);
  } while (state !== 1);
  const mean = bits.reduce((s, v) => s + v, 0) / bits.length;
  const prefix = new Float64Array(bits.length + 1);
  for (let i = 0; i < bits.length; i++) prefix[i + 1] = prefix[i] + (bits[i] - mean);
  const res = { len: bits.length, prefix, total: prefix[bits.length] };
  LFSR_CACHE.set(mode, res);
  return res;
}

function polyBlep(t, dt) {
  if (t < dt) { const u = t / dt; return u + u - u * u - 1; }
  if (t > 1 - dt) { const u = (t - 1) / dt; return u * u + u + u + 1; }
  return 0;
}

/**
 * Band-limited 8-bit console chip voice (NES/Famicom APU specification),
 * rendered offline into a mono buffer started at `at` seconds over `length`:
 * `wave` `'pulse'` (duties 0.125, 0.25, 0.5, 0.75 via polyBLEP), `'triangle'`
 * (32-step staircase harmonics) or `'noise'` (area-sampled 15-bit LFSR in
 * `'long'` 32767-step white or `'short'` 93-step metallic mode), with optional
 * 11-bit timer pitch quantization (`quantize`), frame-counter rate stepping
 * (`stepHz`, default 60), 4-bit volume steps (`steps`, default 16) and console
 * output filtering (`'famicom'`, `'nes'` or `'raw'`).
 */
function chip(ctx, R, name, at, spec) {
  const who = `chip ${name}`;
  group(who, 'spec', spec);
  const sr = ctx.sampleRate;
  const {
    length, wave = 'pulse', pitch = 440, duty = 0.5, mode = 'long',
    quantize = true, stepHz = 60, steps = 16, attack = 0.002, decay = spec.length ?? 0.2,
    console: model = 'famicom', level = 1,
  } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'length', length, (v) => v >= 0.005 && v <= 600, 'seconds from 0.005 to 600');
  if (!['pulse', 'triangle', 'noise'].includes(wave)) throw new RangeError(`${who}: wave must be pulse, triangle or noise, got ${String(wave)}`);
  if (!['long', 'short'].includes(mode)) throw new RangeError(`${who}: mode must be long or short, got ${String(mode)}`);
  if (!['famicom', 'nes', 'raw'].includes(model)) throw new RangeError(`${who}: console must be famicom, nes or raw, got ${String(model)}`);
  need(who, 'duty', duty, (v) => v > 0 && v < 1, 'above 0 and below 1');
  need(who, 'stepHz', stepHz, (v) => v >= 0 && v <= 1000, 'from 0 to 1000');
  need(who, 'steps', steps, (v) => Number.isInteger(v) && (v === 0 || (v >= 2 && v <= 256)), '0 or a whole number from 2 to 256');
  need(who, 'attack', attack, (v) => v >= 0 && v <= 10, 'seconds from 0 to 10');
  need(who, 'decay', decay, (v) => v > 0 && v <= 600, 'seconds above 0, at most 600');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  if (typeof quantize !== 'boolean') throw new RangeError(`${who}: quantize must be true or false, got ${String(quantize)}`);
  const pitchAt = curveOf(who, 'pitch', pitch, wave === 'noise' ? APU_CPU : sr * 0.45, 'a positive frequency in hertz');
  if (!Array.isArray(pitch)) need(who, 'pitch', pitch, (v) => v > 0, 'a frequency in hertz above 0');

  const snapFreq = (f) => {
    if (!quantize) return f;
    if (wave === 'pulse') { const t = Math.min(2047, Math.max(8, Math.round(APU_CPU / (16 * Math.max(1, f)) - 1))); return APU_CPU / (16 * (t + 1)); }
    if (wave === 'triangle') { const t = Math.min(2047, Math.max(0, Math.round(APU_CPU / (32 * Math.max(1, f)) - 1))); return APU_CPU / (32 * (t + 1)); }
    let best = APU_NOISE_RATES[0], dist = Infinity;
    const lf = Math.log(Math.max(1, f));
    for (const r of APU_NOISE_RATES) { const d = Math.abs(lf - Math.log(r)); if (d < dist) { dist = d; best = r; } }
    return best;
  };

  const dSnap = APU_DUTIES.reduce((a, b) => (Math.abs(b - duty) < Math.abs(a - duty) ? b : a));
  const n = Math.ceil(length * sr);
  const y = new Float64Array(n);
  const frameStep = stepHz > 0 ? sr / stepHz : 0;
  const attackN = Math.round(attack * sr), decayN = Math.max(1, Math.round(decay * sr));
  const lfsr = wave === 'noise' ? apuLfsr(mode) : null;
  let phase = 0;
  let noisePos = lfsr ? Math.floor(R(name, 'chip', 0) * lfsr.len) : 0;

  const lfsrIntegral = (x) => {
    const whole = Math.floor(x / lfsr.len);
    const rest = x - whole * lfsr.len;
    const idx = Math.floor(rest), frac = rest - idx;
    const interp = lfsr.prefix[idx] + frac * (lfsr.prefix[idx + 1] - lfsr.prefix[idx]);
    return whole * lfsr.total + interp;
  };

  let curFreq = snapFreq(pitchAt(0)), curEnv = 1;
  for (let i = 0; i < n; i++) {
    // The attack ramps every sample, so a sound starts on its first samples and
    // one shorter than a step frame still sounds; stepping holds after it.
    if (frameStep === 0 || i <= attackN || Math.floor(i / frameStep) !== Math.floor((i - 1) / frameStep)) {
      const t = i / sr;
      curFreq = snapFreq(Math.max(1, pitchAt(t)));
      let env = i < attackN ? (i + 1) / Math.max(1, attackN) : Math.max(0, 1 - (i - attackN) / decayN);
      if (steps >= 2) env = Math.round(Math.min(1, Math.max(0, env)) * (steps - 1)) / (steps - 1);
      curEnv = env;
    }
    let s = 0;
    if (wave === 'pulse') {
      const dt = Math.min(0.48, curFreq / sr);
      s = (phase < dSnap ? 1 : -1) - (2 * dSnap - 1) + polyBlep(phase, dt) - polyBlep((phase + 1 - dSnap) % 1, dt);
      phase = (phase + dt) % 1;
    } else if (wave === 'triangle') {
      const dt = Math.min(0.48, curFreq / sr);
      for (let k = 1; k <= 63 && k * curFreq < 0.47 * sr; k += 2) {
        const zoh = Math.sin((Math.PI * k) / 32) / ((Math.PI * k) / 32);
        const sign = ((k - 1) >> 1) & 1 ? -1 : 1;
        s += sign * (8 / (Math.PI * Math.PI * k * k)) * zoh * Math.sin(2 * Math.PI * k * phase);
      }
      phase = (phase + dt) % 1;
    } else {
      const step = curFreq / sr;
      const next = noisePos + step;
      s = (lfsrIntegral(next) - lfsrIntegral(noisePos)) / Math.max(step, 1e-12);
      noisePos = next;
    }
    y[i] = curEnv * s;
  }

  // Console analogue output filter stages (NESdev APU Mixer).
  const hp1 = (arr, fc) => {
    const r = Math.exp((-2 * Math.PI * fc) / sr);
    let x1 = 0, y1 = 0;
    for (let i = 0; i < arr.length; i++) { const x0 = arr[i]; y1 = x0 - x1 + r * y1; x1 = x0; arr[i] = y1; }
  };
  const lp1 = (arr, fc) => {
    const a = Math.exp((-2 * Math.PI * fc) / sr);
    let y1 = 0;
    for (let i = 0; i < arr.length; i++) { y1 = (1 - a) * arr[i] + a * y1; arr[i] = y1; }
  };
  if (model === 'famicom') hp1(y, 37);
  else if (model === 'nes') { hp1(y, 90); hp1(y, 440); lp1(y, 14000); }

  // Short click-free closing taper (5 ms or tenth of buffer) so short arcade blips stay crisp.
  const endFade = Math.min(Math.max(2, Math.floor(n / 6)), Math.ceil(GRAIN_FADE * sr));
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(y[i]));
  const buf = ctx.createBuffer(1, n, sr);
  const out = buf.getChannelData(0);
  if (peak > 0) {
    for (let i = 0; i < n; i++) {
      const tail = i >= n - endFade ? (n - 1 - i) / Math.max(1, endFade - 1) : 1;
      out[i] = ((y[i] * level) / peak) * tail;
    }
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.start(at);
  return src;
}

/**
 * Render a list of causal contact/slip cues (`{ name, at, pan, wet, impact }` or
 * `{ name, at, pan, wet, friction }`) on `ctx`, panning each source across the
 * stereo field (constant `pan` or `[[seconds, pan], ...]` offsets from `at`),
 * feeding optional `opts.room` (`room` or `reverb` convolver) at each cue's
 * `wet` share, and summing everything two-at-a-time into `opts.into` (or a new
 * `GainNode`). Returns `{ node, duck }`.
 */
function foley(ctx, R, cues, opts = {}) {
  const who = 'foley';
  if (!Array.isArray(cues)) throw new RangeError(`${who}: cues must be a list of impact or friction cues`);
  group(who, 'opts', opts);
  const { room: space = null, into = null, duration = Infinity, roomConnected = false } = opts;
  if (duration !== Infinity) need(who, 'duration', duration, (v) => v > 0, 'seconds above 0');
  const dry = [], sends = [], duckList = [];
  cues.forEach((c, i) => {
    const label = `${who}: cue ${i}`;
    group(label, 'cue', c);
    if (typeof c.name !== 'string' || c.name.length === 0) throw new RangeError(`${label}: name must be a non-empty string`);
    need(label, 'at', c.at, (v) => v >= 0, 'a time in seconds, 0 or later');
    const hasImpact = c.impact !== undefined;
    const hasFriction = c.friction !== undefined;
    if (hasImpact === hasFriction) throw new RangeError(`${label} must hold impact or friction`);
    const wet = c.wet ?? 0;
    need(label, 'wet', wet, (v) => v >= 0 && v <= 1, 'from 0 to 1');
    const pan = c.pan ?? 0;
    if (Array.isArray(pan)) points(label, 'pan', pan, (v) => v >= -1 && v <= 1, 'from -1 to 1');
    else need(label, 'pan', pan, (v) => v >= -1 && v <= 1, 'from -1 to 1');
    if (c.at >= duration) return;

    const src = hasImpact ? impact(ctx, R, c.name, c.at, c.impact) : friction(ctx, R, c.name, c.at, c.friction);
    const panner = ctx.createStereoPanner();
    if (Array.isArray(pan)) {
      panner.pan.value = pan[0][1];
      panner.pan.setValueAtTime(pan[0][1], c.at);
      for (const [dt, p] of pan) panner.pan.linearRampToValueAtTime(p, c.at + dt);
    } else {
      panner.pan.value = pan;
    }
    src.connect(panner);
    dry.push(panner);
    if (space && wet > 0) {
      const send = ctx.createGain();
      send.gain.value = wet;
      panner.connect(send);
      sends.push(send);
    }
    duckList.push(Object.freeze({
      at: c.at,
      length: hasImpact ? Math.max(0.06, c.impact.contact ?? 0.1) : c.friction.length,
      level: hasImpact ? (c.impact.level ?? 1) * (c.impact.velocity ?? 1) : (c.friction.level ?? 1),
    }));
  });

  const out = into || ctx.createGain();
  const parts = [];
  if (dry.length) {
    const drySum = ctx.createGain();
    sumInto(ctx, dry, drySum);
    parts.push(drySum);
  }
  if (space && sends.length) {
    sumInto(ctx, sends, space);
    if (!roomConnected) parts.push(space);
  }
  if (parts.length) sumInto(ctx, parts, out);
  return Object.freeze({ node: out, duck: Object.freeze(duckList) });
}

// Default sample rate used to validate formant frequency ceiling (0.45 * sr = 21600 Hz)
// when `formantVisemes` runs without an AudioContext.
const DEFAULT_FORMANT_SR = 48000;

function checkFormantCueValue(who, key, value) {
  if (typeof value === 'string') {
    const low = value.toLowerCase();
    if (Object.hasOwn(VOWELS, low)) return low;
    throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples, got ${JSON.stringify(value)}`);
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples`);
  }
  const ceiling = 0.45 * DEFAULT_FORMANT_SR;
  return value.map((f, i) => {
    if (!Array.isArray(f)) throw new RangeError(`${who}: ${key} ${i} must be a [hertz, bandwidth, level] triple`);
    need(who, `${key} ${i} frequency`, f[0], (x) => x >= 50 && x < ceiling, `hertz from 50 to under ${ceiling}`);
    need(who, `${key} ${i} bandwidth`, f[1], (x) => x >= 10 && x <= 4000, 'hertz from 10 to 4000');
    need(who, `${key} ${i} level`, f[2] === undefined ? 1 : f[2], (x) => x >= 0, 'a linear level, 0 or more');
    return [f[0], f[1], f[2] === undefined ? 1 : f[2]];
  });
}

/**
 * Frame-locked viseme track coupled to `formant()` vocal cues: takes an array of
 * flat cues `{ at, formants, to, attack, hold, decay, length, onset, text, phonemes, level }`
 * or `{ at, spec, onset, length }` objects (matching `scoreCurves` style), validates
 * vowel presets (`'a'..'u'`) and custom `[F1, bw, level]` formant triples against
 * `formant()`'s frequency/bandwidth rules, preserves `to` as a 60/40 glide and
 * `onset` as a pre-vowel closure, and delegates classification and timing to
 * `speechTrack(mapped, opts)`.
 */
function formantVisemes(cues, opts = {}) {
  const who = 'formantVisemes';
  if (!Array.isArray(cues)) {
    throw new TypeError(`${who}: cues must be a list of formant cue objects`);
  }
  group(who, 'opts', opts);
  const mapped = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const label = `${who}: cue ${i}`;
    group(label, 'cue', c);
    need(label, 'at', c.at, (v) => v >= 0, 'a time in seconds, 0 or later');
    if (i > 0 && c.at < cues[i - 1].at) {
      throw new RangeError(`${label} at ${c.at} comes before cue ${i - 1} at ${cues[i - 1].at}; list cues in time order`);
    }
    const spec = c.spec !== undefined ? c.spec : c;
    if (c.spec !== undefined) group(label, 'spec', spec);
    let length;
    if (c.length !== undefined) {
      need(label, 'length', c.length, (v) => v > 0, 'seconds above 0');
      length = c.length;
    } else {
      const attack = spec.attack === undefined ? 0.05 : spec.attack;
      const hold = spec.hold === undefined ? 0.45 : spec.hold;
      need(label, 'attack', attack, (v) => v > 0 && v <= 10, 'seconds above 0, at most 10');
      need(label, 'hold', hold, (v) => v >= 0 && v <= 600, 'seconds from 0 to 600');
      length = attack + hold;
    }
    const rawLevel = c.level !== undefined ? c.level : spec.level;
    const rawVel = c.velocity !== undefined ? c.velocity : spec.velocity;
    if (rawLevel !== undefined) need(label, 'level', rawLevel, (v) => v >= 0, 'a linear level, 0 or more');
    if (rawVel !== undefined) need(label, 'velocity', rawVel, (v) => v >= 0 && v <= 1, 'from 0 to 1');
    const level = Math.min(1, (rawLevel === undefined ? 1 : rawLevel) * (rawVel === undefined ? 1 : rawVel));
    const onset = c.onset !== undefined ? c.onset : spec.onset;
    if (onset !== undefined && (typeof onset !== 'string' || !onset.trim())) {
      throw new TypeError(`${label}: onset must be a non-empty phoneme string, got ${String(onset)}`);
    }
    const phonemes = c.phonemes !== undefined ? c.phonemes : spec.phonemes;
    const text = c.text !== undefined ? c.text : spec.text;
    const entry = { at: c.at, length, level };
    if (onset !== undefined) entry.onset = onset;
    if (phonemes !== undefined) {
      entry.phonemes = phonemes;
    } else if (text !== undefined) {
      entry.text = text;
    } else {
      const rawFormants = spec.formants !== undefined ? spec.formants : (c.formants !== undefined ? c.formants : 'a');
      entry.formants = checkFormantCueValue(label, 'formants', rawFormants);
      const rawTo = spec.to !== undefined ? spec.to : c.to;
      if (rawTo !== undefined) entry.to = checkFormantCueValue(label, 'to', rawTo);
    }
    mapped.push(entry);
  }
  return speechTrack(mapped, opts);
}

// Validate an offline sample array (`Float32Array`, `Float64Array` or `Array` of finite numbers).
function validateSignal(who, signal) {
  if (!(signal instanceof Float32Array || signal instanceof Float64Array || Array.isArray(signal))) {
    const got = signal === null ? 'null' : typeof signal === 'object' ? (signal.constructor && signal.constructor.name) || 'object' : String(signal);
    throw new RangeError(`${who}: signal must be a Float32Array, Float64Array or Array of finite samples, got ${got}`);
  }
  for (let i = 0; i < signal.length; i++) {
    const v = signal[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new RangeError(`${who}: signal[${i}] must be a finite number, got ${String(v)}`);
    }
  }
}

function validateSr(who, sr) {
  need(who, 'sr', sr, (v) => v >= 8000 && v <= 384000, 'a sample rate in hertz from 8000 to 384000');
}

// 2nd- or 4th-order Butterworth Zavalishin TPT state-variable low-pass or high-pass filter.
function butterworthSvf(x, sr, fc, mode, order) {
  const n = x.length;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = x[i];
  const damps = order === 4 ? [2 * Math.cos(Math.PI / 8), 2 * Math.sin(Math.PI / 8)] : [Math.SQRT2];
  const g = Math.tan((Math.PI * fc) / sr);
  for (const k of damps) {
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    let ic1 = 0, ic2 = 0;
    for (let i = 0; i < n; i++) {
      const v0 = y[i];
      const v3 = v0 - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      y[i] = mode === 'lp' ? v2 : v0 - k * v1 - v2;
    }
  }
  return y;
}

// Zero-phase look-ahead peak envelope of `|x|` with half-window `win`:
// sliding max followed by sliding mean guarantees `smooth[i] >= |x[i]|` everywhere
// with smooth O(1 / (2 * win + 1)) gain transitions and no sample-by-sample waveshaping.
function lookaheadPeak(x, win) {
  const n = x.length;
  const maxBuf = new Float64Array(n);
  const dqIdx = new Int32Array(n);
  const dqVal = new Float64Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n + win; i++) {
    if (i < n) {
      const a = Math.abs(x[i]);
      while (tail > head && dqVal[tail - 1] <= a) tail--;
      dqIdx[tail] = i;
      dqVal[tail] = a;
      tail++;
    }
    const outIdx = i - win;
    if (outIdx >= 0) {
      const lo = outIdx - win;
      while (head < tail && dqIdx[head] < lo) head++;
      maxBuf[outIdx] = dqVal[head];
    }
  }
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + maxBuf[i];
  const smooth = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - win);
    const hi = Math.min(n - 1, i + win);
    smooth[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  }
  return smooth;
}

const VIRTUAL_BASS_MAX_GAIN = 6;

/**
 * Psychoacoustic missing-fundamental virtual-bass processor, offline on a mono
 * sample array: removes DC and infrasonic drift (< 20 Hz), extracts sub-bass
 * below `cutoff` Hz (default 110, from 30 to `min(400, 0.2 * sr)`), tracks its
 * envelope (5 ms attack, 60 ms release), synthesizes alias-free even and odd
 * harmonics (`2f`, `3f`, `4f`) band-shaped between `max(1.15 * cutoff, 80)` Hz
 * and `min(0.45 * sr, 4.5 * cutoff)` Hz, calibrates the harmonic bus toward
 * `strength * 0.75 * lowRms` capped at `strength * 6` (`strength` default 0.5,
 * from 0 to 1), sums it into `signal`, and applies zero-phase look-ahead gain
 * reduction (10 ms half-window) wherever the summed envelope exceeds `inPeak`,
 * keeping output peak within input headroom without waveshaping dry mids/highs.
 * Returns a fresh `Float32Array`.
 */
function virtualBass(signal, sr, opts = {}) {
  const who = 'virtualBass';
  validateSignal(who, signal);
  validateSr(who, sr);
  group(who, 'opts', opts);
  const { cutoff = 110, strength = 0.5 } = opts;
  const maxCutoff = Math.min(400, 0.2 * sr);
  need(who, 'cutoff', cutoff, (v) => v >= 30 && v <= maxCutoff, `a frequency in hertz from 30 to ${maxCutoff}`);
  need(who, 'strength', strength, (v) => v >= 0 && v <= 1, 'from 0 to 1');

  const n = signal.length;
  if (n === 0 || strength === 0) return Float32Array.from(signal);

  let inPeak = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) {
    const v = signal[i];
    mean += v;
    const a = Math.abs(v);
    if (a > inPeak) inPeak = a;
  }
  if (inPeak === 0) return new Float32Array(n);
  mean /= n;

  const ac = new Float64Array(n);
  for (let i = 0; i < n; i++) ac[i] = signal[i] - mean;
  const subBand = butterworthSvf(ac, sr, 20, 'hp', 2);
  const low = butterworthSvf(subBand, sr, cutoff, 'lp', 4);
  const atk = Math.exp(-1 / (0.005 * sr));
  const rel = Math.exp(-1 / (0.06 * sr));
  const raw = new Float64Array(n);
  let env = 0, lowPower = 0;
  for (let i = 0; i < n; i++) {
    const v = low[i];
    lowPower += v * v;
    const a = Math.abs(v);
    env = a > env ? atk * env + (1 - atk) * a : rel * env + (1 - rel) * a;
    const u = Math.tanh(v / Math.max(env, 1e-4));
    const u2 = u * u;
    raw[i] = env * (0.65 * u2 + 0.45 * u2 * u + 0.25 * u2 * u2);
  }
  const lowRms = Math.sqrt(lowPower / n);

  const hpFc = Math.max(1.15 * cutoff, 80);
  const lpFc = Math.min(0.45 * sr, 4.5 * cutoff);
  const shaped = butterworthSvf(butterworthSvf(raw, sr, hpFc, 'hp', 4), sr, lpFc, 'lp', 2);

  let harmPower = 0;
  for (let i = 0; i < n; i++) harmPower += shaped[i] * shaped[i];
  const harmRms = Math.sqrt(harmPower / n);
  const maxHarmGain = strength * VIRTUAL_BASS_MAX_GAIN;
  const harmGain = harmRms > 1e-12 && lowRms > 1e-12
    ? Math.min(maxHarmGain, (strength * 0.75 * lowRms) / harmRms)
    : 0;

  const summed = new Float64Array(n);
  let sumPeak = 0;
  for (let i = 0; i < n; i++) {
    const y = signal[i] + harmGain * shaped[i];
    summed[i] = y;
    const a = Math.abs(y);
    if (a > sumPeak) sumPeak = a;
  }

  const out = new Float32Array(n);
  if (sumPeak <= inPeak) {
    for (let i = 0; i < n; i++) out[i] = summed[i];
  } else {
    const envPeak = lookaheadPeak(summed, Math.max(1, Math.round(0.01 * sr)));
    for (let i = 0; i < n; i++) {
      const g = envPeak[i] > inPeak ? inPeak / envPeak[i] : 1;
      out[i] = summed[i] * g;
    }
  }
  return out;
}

/**
 * Mono-safe Mid/Side Haas delay stereo widener, offline on a mono sample array:
 * keeps the dry input as Mid (`M = signal`), high-passes the Side branch above
 * `bassMono` Hz (default 150, 0 to disable, or 20 to `min(1000, 0.45 * sr)`),
 * delays it by `delay` seconds (default 0.012, from 0 to 0.04) with linear
 * fractional interpolation, scales by `side * width` (`width` default 0.5, from
 * 0 to 1; `side` `1` or `-1`, default `1`), and decodes `left = M + S`,
 * `right = M - S` into `{ left, right }` `Float32Array`s. Mono downmix
 * `0.5 * (left + right)` cancels `S` to `Float32` precision with zero mono
 * comb-filtering. On stereo playback, each individual channel sums `M` with a
 * delayed copy (a feedforward comb with notches every `1 / delay` Hz that
 * deepen at high `width`), and per-channel peaks can exceed input peak (up to
 * roughly `1 + width` times input peak, or slightly more near high-pass
 * transients); leave headroom or attenuate the stereo bus before mastering.
 */
function haasWidth(signal, sr, opts = {}) {
  const who = 'haasWidth';
  validateSignal(who, signal);
  validateSr(who, sr);
  group(who, 'opts', opts);
  const { delay = 0.012, width = 0.5, bassMono = 150, side = 1 } = opts;
  need(who, 'delay', delay, (v) => v >= 0 && v <= 0.04, 'seconds from 0 to 0.04');
  need(who, 'width', width, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  const maxBassMono = Math.min(1000, 0.45 * sr);
  need(who, 'bassMono', bassMono, (v) => v === 0 || (v >= 20 && v <= maxBassMono), `0 or a frequency in hertz from 20 to ${maxBassMono}`);
  if (side !== 1 && side !== -1) throw new RangeError(`${who}: side must be 1 or -1, got ${String(side)}`);

  const n = signal.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  if (n === 0 || width === 0) {
    for (let i = 0; i < n; i++) {
      left[i] = signal[i];
      right[i] = signal[i];
    }
    return { left, right };
  }

  const sideSrc = bassMono > 0 ? butterworthSvf(signal, sr, bassMono, 'hp', 2) : signal;
  const d = delay * sr;
  const dInt = Math.floor(d);
  const frac = d - dInt;
  for (let i = 0; i < n; i++) {
    const idx = i - dInt;
    const s0 = idx >= 0 ? sideSrc[idx] : 0;
    const s1 = idx - 1 >= 0 ? sideSrc[idx - 1] : 0;
    const delayed = s0 + frac * (s1 - s0);
    const mid = signal[i];
    const haasSide = side * width * delayed;
    left[i] = mid + haasSide;
    right[i] = mid - haasSide;
  }
  return { left, right };
}

/**
 * Mono-safe seeded Schroeder all-pass stereo decorrelator, offline on a mono
 * sample array: keeps the dry input as Mid (`M = signal`), high-passes the Side
 * branch above `bassMono` Hz (default 150, 0 to disable, or 20 to
 * `min(1000, 0.45 * sr)`), cascades `stages` (default 4, integer 1 to 8) unitary
 * Schroeder all-pass filters with base delays spanning `0.25 * spread` to
 * `1.5 * spread` (`spread` default 0.012, from 0.002 to 0.04) perturbed +/-15%
 * from `R(name, 'decorrelate delay', k)` and rounded up to mutually distinct
 * primes (effective delays roughly `0.21 * spread` to `1.73 * spread` plus
 * prime rounding), with alternating-sign gains in `[0.45, 0.72]` from
 * `R(name, 'decorrelate gain', k)`, scales by `width` (default 0.7, from 0 to
 * 1), and decodes `left = M + S`, `right = M - S` into `{ left, right }`
 * `Float32Array`s. Mono downmix `0.5 * (left + right)` preserves `signal` to
 * `Float32` precision with zero mono comb-notch collapse. On stereo playback,
 * summing `M` with the phase-shifted Side branch introduces milder per-channel
 * all-pass coloration and per-channel peaks can grow well above the input peak
 * (up to ~2.5-3x on broadband peaks at high `width` and `stages`); leave
 * headroom or attenuate the stereo bus before mastering.
 */
function decorrelate(signal, sr, R, name, opts = {}) {
  const who = typeof name === 'string' && name.length > 0 ? `decorrelate ${name}` : 'decorrelate';
  validateSignal(who, signal);
  validateSr(who, sr);
  if (typeof R !== 'function') throw new RangeError(`${who}: R must be a seeded random function, got ${String(R)}`);
  if (typeof name !== 'string' || name.length === 0) throw new RangeError('decorrelate: name must be a non-empty string');
  group(who, 'opts', opts);
  const { stages = 4, width = 0.7, bassMono = 150, spread = 0.012 } = opts;
  need(who, 'stages', stages, (v) => Number.isInteger(v) && v >= 1 && v <= 8, 'a whole number from 1 to 8');
  need(who, 'width', width, (v) => v >= 0 && v <= 1, 'from 0 to 1');
  const maxBassMono = Math.min(1000, 0.45 * sr);
  need(who, 'bassMono', bassMono, (v) => v === 0 || (v >= 20 && v <= maxBassMono), `0 or a frequency in hertz from 20 to ${maxBassMono}`);
  need(who, 'spread', spread, (v) => v >= 0.002 && v <= 0.04, 'seconds from 0.002 to 0.04');

  const n = signal.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  if (n === 0 || width === 0) {
    for (let i = 0; i < n; i++) {
      left[i] = signal[i];
      right[i] = signal[i];
    }
    return { left, right };
  }

  const sideBuf = bassMono > 0 ? butterworthSvf(signal, sr, bassMono, 'hp', 2) : Float64Array.from(signal);
  const delays = [];
  const gains = [];
  for (let k = 0; k < stages; k++) {
    const frac = stages === 1 ? 0.5 : k / (stages - 1);
    const baseSec = spread * (0.25 + 1.25 * frac);
    const jitter = 1 + 0.15 * (2 * R(name, 'decorrelate delay', k) - 1);
    let d = nextPrime(Math.max(3, Math.round(baseSec * jitter * sr)));
    while (delays.includes(d)) d = nextPrime(d + 2);
    delays.push(d);
    const mag = 0.45 + 0.27 * R(name, 'decorrelate gain', k);
    gains.push(k % 2 === 0 ? mag : -mag);
  }

  for (let k = 0; k < stages; k++) {
    const len = delays[k];
    const g = gains[k];
    const ring = new Float64Array(len);
    let p = 0;
    for (let i = 0; i < n; i++) {
      const delayed = ring[p];
      const v = sideBuf[i] - g * delayed;
      sideBuf[i] = g * v + delayed;
      ring[p] = v;
      p = p + 1 === len ? 0 : p + 1;
    }
  }

  for (let i = 0; i < n; i++) {
    const mid = signal[i];
    const decorSide = width * sideBuf[i];
    left[i] = mid + decorSide;
    right[i] = mid - decorSide;
  }
  return { left, right };
}

module.exports = {
  sumInto, voice, ambience, room, reverb, pluck, formant, formantVisemes, bowed, reed,
  hertz, ducking, duck, modes, impact, shaker, friction, bubble, wind, chip, foley, scoreCurves,
  virtualBass, haasWidth, decorrelate,
};
