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
  if (bend !== undefined) points(who, 'bend', bend, (v) => Math.abs(v) <= 12000, 'cents from -12000 to 12000');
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
    // Two zero-delay state-variable band-passes in a row, stable at any corner and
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

const { PI, sin, cos, exp, min, max, abs, sqrt, tanh, atan2, log, log10, sign, round, ceil, floor } = Math;
const TAU = 2 * PI, F64 = Float64Array, F32 = Float32Array;
const span = (w, k, v, a, b, u = '') => need(w, k, v, (x) => x >= a && x <= b, `${u ? u + ' ' : ''}from ${a} to ${b}`);
const posMax = (w, k, v, b, u = 'seconds') => need(w, k, v, (x) => x > 0 && x <= b, `${u ? u + ' ' : ''}above 0, at most ${b}`);
const boolReq = (w, k, v) => { if (typeof v !== 'boolean') throw new RangeError(`${w}: ${k} must be true or false, got ${String(v)}`); };
const peakAbs = (a, len = a.length) => {
  let p = 0;
  for (let i = 0; i < len; i++) {
    const v = abs(a[i]);
    if (v > p) p = v;
    else if (v !== v) return NaN;
  }
  return p;
};
const cosPulse = (len, pLen) => {
  const x = new F64(len);
  for (let i = 0; i < min(len, pLen); i++) x[i] = 0.5 - 0.5 * cos((TAU * i) / pLen);
  return x;
};
const pinkGen = () => {
  let a = 0, b = 0, c = 0;
  return (w) => { a = 0.99765 * a + 0.099046 * w; b = 0.963 * b + 0.2965164 * w; c = 0.57 * c + 1.0526913 * w; return a + b + c + 0.1848 * w; };
};
const svfCoeffs = (fc, k, sr) => { const g = Math.tan((PI * fc) / sr), a1 = 1 / (1 + g * (g + k)); return [a1, g * a1, g * g * a1]; };
const svfBox = (fc, k, sr) => {
  let [a1, a2, a3] = svfCoeffs(fc, k, sr), s1 = 0, s2 = 0;
  return {
    tune(f) { [a1, a2, a3] = svfCoeffs(f, k, sr); },
    bp(x) { const v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3; s1 = 2 * v1 - s1; s2 = 2 * v2 - s2; return k * v1; },
    lpBp(x, wL, wB) { const v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3; s1 = 2 * v1 - s1; s2 = 2 * v2 - s2; return wL * v2 + wB * k * v1; },
    hp(x) { const v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3; s1 = 2 * v1 - s1; s2 = 2 * v2 - s2; return x - k * v1 - v2; },
  };
};
const lerpPts = (pts, t) => {
  const j = pts.findIndex(([s]) => s > t);
  if (j === 0) return pts[0][1];
  if (j < 0) return pts[pts.length - 1][1];
  const [[t0, v0], [t1, v1]] = [pts[j - 1], pts[j]];
  return v0 + ((v1 - v0) * (t - t0)) / max(1e-9, t1 - t0);
};
const lerpPtsIn = (pts, t) => {
  const j = pts.findIndex(([s]) => s >= t);
  if (j === 0) return pts[0][1];
  if (j < 0) return pts[pts.length - 1][1];
  if (pts[j][0] === t) return pts[j][1];
  const [[t0, v0], [t1, v1]] = [pts[j - 1], pts[j]];
  return v0 + ((v1 - v0) * (t - t0)) / max(1e-9, t1 - t0);
};
const driveDc = (a, drive, sr) => {
  if (drive > 0) { const p = peakAbs(a); if (p > 0) { for (let i = 0; i < a.length; i++) a[i] /= p; saturate4x(a, drive); } }
  return dcBlock(a, sr);
};
const mixRing = (dst, ex, sr, mList, gain, refLen = 0) => {
  const r = ringing(ex, sr, mList), len = ex.length, rPk = peakAbs(r, len);
  const ref = refLen > 0 ? peakAbs(dst, min(dst.length, refLen)) : 1;
  const g = rPk > 0 && ref > 0 ? (gain * ref) / rPk : 0;
  for (let i = 0; i < len; i++) dst[i] += g * r[i];
};
function renderedChannels(ctx, l, r, at, pkTgt, fadeSec = FADE) {
  const sr = ctx.sampleRate, n = l.length, fN = min(n, max(1, ceil(fadeSec * sr)));
  const pk = max(peakAbs(l), r ? peakAbs(r) : 0);
  if (!Number.isFinite(pk)) throw new RangeError('sound: rendered sample is not finite');
  const buf = ctx.createBuffer(r ? 2 : 1, n, sr);
  const oL = buf.getChannelData(0), oR = r ? buf.getChannelData(1) : null;
  if (pk > 0 && pkTgt > 0) {
    const g = pkTgt / pk;
    for (let i = 0; i < n; i++) {
      const w = g * (i >= n - fN ? (n - 1 - i) / max(1, fN - 1) : 1);
      oL[i] = l[i] * w; if (oR) oR[i] = r[i] * w;
    }
  }
  const src = ctx.createBufferSource(); src.buffer = buf; src.start(at); return src;
}

function pluck(ctx, R, name, at, spec) {
  const who = `pluck ${name}`, sr = ctx.sampleRate;
  group(who, 'spec', spec);
  const { pitch, decay = 1, level = 1 } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'pitch', pitch, (v) => v >= 20 && v <= sr / 8, 'a frequency in hertz from 20 to an eighth of the sample rate');
  posMax(who, 'decay', decay, 30); need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const w = (TAU * pitch) / sr, loss = QUIET ** (1 / (pitch * decay));
  const q = (1 - loss * loss) / (2 * (1 - cos(w))), s = q < 0.25 ? (1 - sqrt(1 - 4 * q)) / 2 : 0.5, g = s < 0.5 ? 1 : loss / cos(w / 2);
  const rest = sr / pitch - atan2(s * sin(w), 1 - s + s * cos(w)) / w, N = floor(rest - 0.5), d = rest - N;
  const c = sin((w * (1 - d)) / 2) / sin((w * (1 + d)) / 2);
  const kick = F64.from({ length: N }, (_, i) => 2 * R(name, 'pluck', i) - 1);
  const mean = kick.reduce((a, v) => a + v, 0) / N, peak = kick.reduce((a, v) => max(a, abs(v - mean)), 0);
  const n = ceil((decay + FADE) * sr), y = new F64(n);
  for (let i = 0, u0 = 0, a0 = 0; i < n; i++) {
    const u = i >= N ? (1 - s) * y[i - N] + (i > N ? s * y[i - N - 1] : 0) : 0, a = c * u + u0 - c * a0;
    u0 = u; a0 = a; y[i] = (i < N && peak > 0 ? (level * (kick[i] - mean)) / peak : 0) + g * a;
  }
  const buf = ctx.createBuffer(1, n, sr), data = buf.getChannelData(0), fadeAt = decay * sr;
  for (let i = 0; i < n; i++) data[i] = y[i] * (i <= fadeAt ? 1 : 1 - (i - fadeAt) / (n - 1 - fadeAt));
  const src = ctx.createBufferSource(); src.buffer = buf; src.start(at); return src;
}

function ducking(events, opts = {}) {
  const who = 'ducking';
  if (!Array.isArray(events)) throw new RangeError(`${who}: events must be a list of { at, length, level }, got ${String(events)}`);
  group(who, 'opts', opts);
  const { length, depth = 6, threshold = 0.05, ratio = 2, attack = 0.03, release = 0.35, rate = 100 } = opts, { lead = 3 * attack } = opts;
  need(who, 'length', length, (v) => v > 0, 'seconds above 0'); span(who, 'depth', depth, 0, 60, 'dB');
  need(who, 'threshold', threshold, (v) => v > 0, 'a linear level above 0'); need(who, 'ratio', ratio, (v) => v >= 1, '1 or more');
  need(who, 'attack', attack, (v) => v > 0, 'seconds above 0'); need(who, 'release', release, (v) => v > 0, 'seconds above 0');
  need(who, 'lead', lead, (v) => v >= 0, 'seconds, 0 or more'); span(who, 'rate', rate, 10, 1000, 'points a second');
  const n = ceil(length * rate - 1e-9) + 1, asked = new F64(n);
  events.forEach((e, i) => {
    group(who, `event ${i}`, e);
    const { at, length: on = 0.1, level } = e;
    need(who, `event ${i} at`, at, (v) => v >= 0, 'a time in seconds, 0 or later');
    need(who, `event ${i} length`, on, (v) => v >= 0, 'seconds, 0 or more');
    if (level !== undefined) need(who, `event ${i} level`, level, (v) => v >= 0, 'a linear level, 0 or more');
    const dip = min(depth, level === undefined ? Infinity : level > threshold ? 20 * log10(level / threshold) * (1 - 1 / ratio) : 0);
    const from = max(0, min(ceil((at - lead) * rate - 1e-9), round(at * rate)));
    for (let k = from; k < n && k <= max((at + on) * rate + 1e-9, round(at * rate)); k++) asked[k] = max(asked[k], dip);
  });
  const closes = exp(-1 / (attack * rate)), opens = exp(-1 / (release * rate)), gains = new F64(n), out = [];
  for (let k = 0, y = 0; k < n; k++) {
    const a = asked[k] > y ? closes : opens;
    y = a * y + (1 - a) * asked[k];
    if (y < 1e-3 && asked[k] === 0) y = 0;
    gains[k] = 10 ** (-y / 20);
  }
  for (let k = 0; k < n; k++) if (k === 0 || gains[k] !== gains[k - 1] || (k + 1 < n && gains[k] !== gains[k + 1])) out.push([k / rate, gains[k]]);
  return out;
}

function duck(ctx, events, opts) {
  const g = ctx.createGain();
  ducking(events, opts).forEach(([t, v], i) => g.gain[i ? 'linearRampToValueAtTime' : 'setValueAtTime'](v, t));
  return g;
}

function ringing(x, sr, modes) {
  const out = new F64(x.length);
  for (const [hz, decay, gain] of modes) {
    const r = exp(-FALL / (decay * sr)), a1 = 2 * r * cos((TAU * hz) / sr), a2 = -r * r, g = gain * sin((TAU * hz) / sr);
    for (let i = 0, y1 = 0, y2 = 0; i < x.length; i++) { const y = a1 * y1 + a2 * y2 + x[i]; y2 = y1; y1 = y; out[i] += g * y; }
  }
  return out;
}

function rendered(ctx, y, at, level) {
  const sr = ctx.sampleRate, n = y.length, fadeN = min(n, ceil(FADE * sr)), peak = peakAbs(y);
  if (!Number.isFinite(peak)) throw new RangeError('sound: rendered sample is not finite');
  const buf = ctx.createBuffer(1, n, sr), data = buf.getChannelData(0);
  if (peak > 0) for (let i = 0; i < n; i++) data[i] = ((y[i] * level) / peak) * min(1, (n - 1 - i) / fadeN);
  const src = ctx.createBufferSource(); src.buffer = buf; src.start(at); return src;
}

function modeList(who, name, list, nyquist) {
  if (!Array.isArray(list) || !list.length) throw new RangeError(`${who}: ${name} must be a list of [hertz, seconds, level] triples`);
  list.forEach((m, i) => {
    if (!Array.isArray(m)) throw new RangeError(`${who}: ${name} must be a list of [hertz, seconds, level] triples`);
    need(who, `${name} ${i} frequency`, m[0], (v) => v > 0 && v < nyquist, 'hertz under half the sample rate');
    posMax(who, `${name} ${i} decay`, m[1], 30);
    need(who, `${name} ${i} level`, m[2] === undefined ? 1 : m[2], (v) => v >= 0, 'a linear level, 0 or more');
  });
  return list.map(([hz, decay, gain = 1]) => [hz, decay, gain]);
}

const MATERIAL_TD = { rubber: 10 ** 0.46, wood: 10 ** 0.5, glass: 10 ** 2.1, steel: 10 ** 2.65 };
const BAR_MODES = Array.from({ length: 16 }, (_, k) => ((2 * (k + 1) + 1) ** 2) / 9);
const BESSEL_MODES = [2.40483, 3.83171, 5.13562, 5.52008, 6.38016, 7.01559, 7.58834, 8.41724, 8.65373, 8.77148, 9.76102, 9.93611].map((z) => z / 2.40483);
const PLATE_MODES = [1, 2.081, 3.414, 3.893, 5.002, 5.952, 6.821, 8.282, 8.722, 9.865, 11.21, 12.55];
const MODAL_SHAPES = { bar: BAR_MODES, membrane: BESSEL_MODES, plate: PLATE_MODES };

function modes(pitch, opts = {}) {
  const who = 'modes';
  need(who, 'pitch', pitch, (v) => v > 0, 'a frequency in hertz above 0');
  group(who, 'opts', opts);
  const { material = 'wood', td: rawTd, shape = 'bar', ratios, count = 6, hardness = 0.6, detune = 0, maxHz = 20000, R = null, name = 'modes' } = opts;
  let td = rawTd;
  if (td !== undefined) posMax(who, 'td', td, 10000, '');
  else if (Object.hasOwn(MATERIAL_TD, material)) td = MATERIAL_TD[material];
  else throw new RangeError(`${who}: material must be rubber, wood, glass or steel, got ${String(material)}`);
  let table = ratios;
  if (table !== undefined) {
    if (!Array.isArray(table) || !table.length) throw new RangeError(`${who}: ratios must be a non-empty list of mode ratios`);
    table.forEach((r, i) => need(who, `ratio ${i}`, r, (v) => v > 0, 'above 0'));
  } else if (Object.hasOwn(MODAL_SHAPES, shape)) table = MODAL_SHAPES[shape];
  else throw new RangeError(`${who}: shape must be bar, membrane or plate, got ${String(shape)}`);
  need(who, 'count', count, (v) => Number.isInteger(v) && v >= 1 && v <= 24, 'a whole number from 1 to 24');
  span(who, 'hardness', hardness, 0, 1); span(who, 'detune', detune, 0, 1200, 'cents');
  need(who, 'maxHz', maxHz, (v) => v > 20, 'a frequency in hertz above 20');
  const slope = 1.6 - 1.2 * hardness, out = [];
  for (let k = 0; k < min(count, table.length); k++) {
    const f = pitch * table[k] * (detune > 0 && typeof R === 'function' ? 2 ** (((2 * R(name, 'mode', k) - 1) * detune) / 1200) : 1);
    if (f < maxHz) out.push([f, min(30, max(0.001, (FALL * td) / f)), (k + 1) ** -slope]);
  }
  if (!out.length) out.push([min(pitch, maxHz * 0.95), min(30, max(0.001, (FALL * td) / pitch)), 1]);
  return out;
}

function saturate4x(y, drive) {
  if (!(drive > 0)) return y;
  const g = 1 + 9 * drive, inv = 1 / tanh(g), n = y.length;
  for (let i = 0, prev = 0; i < n; i++) {
    const cur = y[i], d = (cur - prev) * 0.25;
    y[i] = 0.25 * (tanh(g * (prev + d)) + tanh(g * (prev + 2 * d)) + tanh(g * (prev + 3 * d)) + tanh(g * cur)) * inv;
    prev = cur;
  }
  return y;
}

function impact(ctx, R, name, at, spec) {
  const who = `impact ${name}`, sr = ctx.sampleRate;
  group(who, 'spec', spec);
  const { modes: rawModes, pitch, material, td, shape, ratios, count, detune, contact = 0.002, hardness, velocity = 1, rough = 0.1, sub = 0, drive = 0, level = 1 } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  if (hardness !== undefined) span(who, 'hardness', hardness, 0, 1);
  for (const [k, v] of [['velocity', velocity], ['rough', rough], ['sub', sub], ['drive', drive]]) span(who, k, v, 0, 1);
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const list = modeList(who, 'modes', rawModes === undefined && pitch !== undefined ? modes(pitch, { material, td, shape, ratios, count, hardness: hardness ?? 0.6, detune, maxHz: sr * 0.48, R, name }) : rawModes, sr / 2);
  let x, maxDecay = max(...list.map((m) => m[1]), sub > 0 ? 0.24 : 0);
  if (hardness === undefined) {
    span(who, 'contact', contact, 0.0002, 0.05, 'seconds');
    const pushN = max(2, round(contact * (2 - velocity) * sr));
    x = new F64(pushN + ceil((maxDecay + FADE) * sr));
    for (let i = 0; i < pushN; i++) x[i] = (0.5 - 0.5 * cos((TAU * i) / pushN)) * (1 - rough + rough * (2 * R(name, 'impact', i) - 1));
  } else {
    const effHard = hardness * (0.45 + 0.55 * velocity), sigma = 0.1325 / (300 * (20000 / 300) ** effHard), half = max(1, ceil(3 * sigma * sr));
    const pLen = 2 * half + 1, pulse = new F64(pLen);
    let pSum = 0;
    for (let k = -half; k <= half; k++) { const v = exp(-((k / sr) ** 2) / (2 * sigma * sigma)); pulse[k + half] = v; pSum += v; }
    for (let k = 0; k < pLen; k++) pulse[k] /= pSum;
    const microN = hardness > 0.7 ? round(0.015 * sr) : 1, n = pLen + microN + ceil((maxDecay + FADE) * sr);
    x = new F64(n);
    for (let k = 0; k < pLen; k++) x[k] += pulse[k];
    if (hardness > 0.7) {
      const amt = (hardness - 0.7) / 0.3;
      for (let m = 0; m < min(4, list.length); m++) {
        const f = list[m][0];
        for (let c = 1; c <= floor(0.015 * f); c++) {
          const idx = round(((c * (1 + 0.06 * (2 * R(name, 'chatter', 4 * c + m) - 1))) / f) * sr);
          if (idx > 0 && idx < microN) { const w = 0.35 * amt * (1 - idx / microN); for (let k = 0; k < pLen && idx + k < n; k++) x[idx + k] += w * pulse[k]; }
        }
      }
    }
    for (let i = 0; i < pLen + microN; i++) x[i] *= 1 - rough + rough * (2 * R(name, 'impact', i) - 1);
  }
  const y = ringing(x, sr, list);
  if (sub > 0) {
    const mPeak = peakAbs(y), subAmp = mPeak > 0 ? (mPeak * sub) / (1 - sub * 0.5) : sub, fBase = min(110, max(48, (pitch || list[0][0]) * 0.45));
    const riseN = max(1, round(0.008 * sr)), glideN = round(0.06 * sr), decayN = round(0.22 * sr);
    for (let i = 0, ph = 0; i < min(y.length, decayN + ceil(FADE * sr)); i++) {
      y[i] += subAmp * (i < riseN ? i / riseN : 1) * exp((-FALL * i) / decayN) * sin(ph);
      ph += (TAU * fBase * (1 + 1.2 * exp(-3 * (i / max(1, glideN))))) / sr;
    }
  }
  if (drive > 0) { const pk = peakAbs(y); if (pk > 0) { for (let i = 0; i < y.length; i++) y[i] /= pk; saturate4x(y, drive); } }
  return rendered(ctx, y, at, level * velocity);
}

function curveOf(who, what, v, top, said) {
  if (!Array.isArray(v)) { need(who, what, v, (k) => k >= 0 && k <= top, said); return () => v; }
  points(who, what, v, (k) => k >= 0 && k <= top, said);
  return (t) => lerpPts(v, t);
}

function shaker(ctx, R, name, at, spec) {
  const who = `shaker ${name}`, sr = ctx.sampleRate;
  group(who, 'spec', spec);
  const { length, rate, ring = 0.01, energy = 1, modes = [[3000, 0.004, 1]], level = 1 } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  span(who, 'length', length, FADE, 600, 'seconds'); posMax(who, 'ring', ring, 2);
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const list = modeList(who, 'modes', modes, sr / 2), often = curveOf(who, 'rate', rate, 20000, 'collisions a second from 0 to 20000'), moves = curveOf(who, 'energy', energy, 1, 'from 0 to 1');
  const n = ceil(length * sr), x = new F64(n), dies = exp(-FALL / (ring * sr));
  for (let i = 0, loud = 0; i < n; i++) {
    const t = i / sr;
    if (R(name, 'hit', i) < often(t) / sr) loud += moves(t);
    x[i] = loud * (2 * R(name, 'grit', i) - 1); loud *= dies;
  }
  return rendered(ctx, ringing(x, sr, list), at, level);
}

function scoreCurves(R, notes, opt = {}) {
  const who = 'scoreCurves', { hz, frames, grid } = opt;
  need(who, 'hz', hz, (v) => v > 0, 'a frame rate above 0');
  if (!Number.isSafeInteger(frames) || frames < 1) throw new RangeError(`${who}: frames must be a whole number, 1 or more, got ${frames}`);
  if (!Array.isArray(notes)) throw new TypeError(`${who}: notes must be a list of { part, name, at, spec }`);
  const power = {}, onsets = [];
  notes.forEach((note, n) => {
    const label = `${who} note ${n}`;
    group(label, 'note', note);
    const { part, name, at, spec } = note;
    if (typeof part !== 'string' || !part) throw new TypeError(`${label}: part must be a name, got ${JSON.stringify(part)}`);
    need(label, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
    group(label, 'spec', spec);
    const { partials = [[1, 1]], attack = 0.005, hold = 0, decay = 1, damp = 0.5, level = 1, velocity = 1, vary = 0, distance = 0 } = spec;
    need(label, 'attack', attack, (v) => v > 0, 'seconds above 0'); need(label, 'hold', hold, (v) => v >= 0, 'seconds, 0 or more');
    need(label, 'decay', decay, (v) => v > 0, 'seconds above 0'); need(label, 'damp', damp, (v) => v >= 0, '0 or more');
    need(label, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
    for (const [k, v] of [['velocity', velocity], ['vary', vary], ['distance', distance]]) span(label, k, v, 0, 1);
    if (!Array.isArray(partials) || !partials.length) throw new RangeError(`${label}: partials must be a list of [ratio, level] pairs`);
    const curve = power[part] || (power[part] = new F64(frames));
    onsets.push({ part, name, at, frame: round(at * hz), velocity });
    const off = (k) => vary * (R(name, 'vary', k) * 2 - 1), strength = level * velocity * 10 ** (0.15 * off(1) - 0.75 * distance);
    const fall = decay * (1 + 0.2 * off(2)), top = at + attack + hold;
    const bodies = partials.map(([ratio, amount], i) => ({ peak: strength * amount * 10 ** (0.1 * off(3 + i)) * velocity ** (max(0, ratio - 1) / 2), gone: top + fall / ratio ** damp })).filter((b) => b.peak > 0);
    if (!bodies.length) return;
    const last = min(frames - 1, ceil((max(...bodies.map((b) => b.gone)) + FADE) * hz));
    for (let f = floor(at * hz); f <= last; f++) {
      const t = min(max(top, f / hz), (f + 1) / hz);
      for (const { peak, gone } of bodies) {
        const shape = t <= at ? 0 : t < at + attack ? (t - at) / attack : t <= top ? 1 : t < gone ? QUIET ** ((t - top) / (gone - top)) : t < gone + FADE ? QUIET * (1 - (t - gone) / FADE) : 0;
        curve[f] += (peak * shape) ** 2;
      }
    }
  });
  const energy = {};
  for (const [part, curve] of Object.entries(power)) energy[part] = curve.map(sqrt);
  onsets.sort((a, b) => a.at - b.at);
  const beats = [];
  if (grid) for (let n = 0; round(grid.seconds(0, n) * hz) < frames; n++) beats.push({ bar: floor(n / grid.beats), beat: n % grid.beats, seconds: grid.seconds(0, n), frame: round(grid.seconds(0, n) * hz) });
  return { beats, onsets, energy };
}

function dcBlock(y, sr) {
  const r = exp((-TAU * 20) / sr);
  for (let i = 0, x1 = 0, y1 = 0; i < y.length; i++) { const x = y[i]; y1 = x - x1 + r * y1; x1 = x; y[i] = y1; }
  return y;
}

function readLagrange(buf, mask, w, d) {
  const k = max(2, floor(d)), f = max(0, d - k), f1 = f - 1, f2 = f - 2, fp1 = f + 1;
  return (-f * f1 * f2 * buf[(w - k + 1) & mask]) / 6 + (fp1 * f1 * f2 * buf[(w - k) & mask]) / 2 - (fp1 * f * f2 * buf[(w - k - 1) & mask]) / 2 + (fp1 * f * f1 * buf[(w - k - 2) & mask]) / 6;
}

function sustained(who, R, name, at, sr, spec, defs) {
  group(who, 'spec', spec);
  const { pitch, attack = defs.attack, hold = defs.hold, decay = defs.decay, level = 1, velocity = 1, vary = 0, bend, vibrato } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'pitch', pitch, (v) => v >= 20 && v <= sr / 8, 'a frequency in hertz from 20 to an eighth of the sample rate');
  posMax(who, 'attack', attack, 10); span(who, 'hold', hold, 0, 600, 'seconds'); posMax(who, 'decay', decay, 30);
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  span(who, 'velocity', velocity, 0, 1); span(who, 'vary', vary, 0, 1);
  if (bend !== undefined) points(who, 'bend', bend, (v) => Math.abs(v) <= 12000, 'cents from -12000 to 12000');
  let vibDepth = 0, vibRate = 5, vibDelay = 0, vibRise = 0.3;
  if (vibrato !== undefined) {
    group(who, 'vibrato', vibrato); ({ depth: vibDepth, rate: vibRate = 5, delay: vibDelay = 0, rise: vibRise = 0.3 } = vibrato);
    span(who, 'vibrato.depth', vibDepth, 0, 1200, 'cents'); posMax(who, 'vibrato.rate', vibRate, 20, 'hertz');
    need(who, 'vibrato.delay', vibDelay, (v) => v >= 0, 'seconds, 0 or more'); need(who, 'vibrato.rise', vibRise, (v) => v > 0, 'seconds above 0');
    vibRate *= 1 + 0.1 * vary * (2 * R(name, 'vibrato', 0) - 1);
  }
  const varyAt = (k) => (R(name, 'vary', k) * 2 - 1) * vary, baseCents = 12 * varyAt(0), amp = level * velocity * 10 ** (0.15 * varyAt(1)), dec = decay * (1 + 0.15 * varyAt(2));
  const attackN = max(1, round(attack * sr)), topN = attackN + round(hold * sr), goneN = topN + max(1, round(dec * sr)), n = goneN + ceil(FADE * sr);
  const hzAt = (i) => {
    const t = i / sr, vib = vibDepth > 0 && t > vibDelay ? vibDepth * min(1, (t - vibDelay) / vibRise) * sin(TAU * vibRate * (t - vibDelay)) : 0;
    return min(sr / 8, max(20, pitch * 2 ** ((baseCents + (bend ? lerpPts(bend, t) : 0) + vib) / 1200)));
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
  if (!Array.isArray(v) || !v.length) throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples`);
  return v.map((f, i) => {
    if (!Array.isArray(f)) throw new RangeError(`${who}: ${key} ${i} must be a [hertz, bandwidth, level] triple`);
    need(who, `${key} ${i} frequency`, f[0], (x) => x >= 50 && x < 0.45 * sr, 'hertz from 50 to 0.45 of the sample rate');
    span(who, `${key} ${i} bandwidth`, f[1], 10, 4000, 'hertz');
    const lv = f[2] === undefined ? 1 : f[2];
    need(who, `${key} ${i} level`, lv, (x) => x >= 0, 'a linear level, 0 or more');
    return [f[0], f[1], lv];
  });
}

function formant(ctx, R, name, at, spec) {
  const who = `formant ${name}`, sr = ctx.sampleRate, s = sustained(who, R, name, at, sr, spec, { attack: 0.05, hold: 0.45, decay: 0.25 });
  const { formants = 'a', to, mode = 'paf', skirt = 0.001, jitter = 0.004, breath = 0.03 } = spec;
  if (mode !== 'paf' && mode !== 'fof') throw new RangeError(`${who}: mode must be 'paf' or 'fof', got ${String(mode)}`);
  span(who, 'skirt', skirt, 0.0002, 0.02, 'seconds'); span(who, 'jitter', jitter, 0, 0.05); span(who, 'breath', breath, 0, 1);
  const fromF = formantSpec(who, 'formants', formants, sr), toF = to === undefined ? null : formantSpec(who, 'to', to, sr);
  if (toF && toF.length !== fromF.length) throw new RangeError(`${who}: to must have ${fromF.length} formants to match formants, got ${toF.length}`);
  if (!s.amp) return rendered(ctx, new F64(s.n), at, 0);
  const y = new F64(s.n);
  const envAt = (i) => (i < s.attackN ? 0.5 - 0.5 * cos((PI * i) / s.attackN) : i <= s.topN ? 1 : i < s.goneN ? exp((-FALL * (i - s.topN)) / (s.goneN - s.topN)) : QUIET * max(0, 1 - (i - s.goneN) / (s.n - 1 - s.goneN)));
  const bandsAt = (i) => {
    const u = toF ? min(1, i / max(1, s.topN)) : 0;
    return fromF.map(([f0, b0, a0], k) => { const tilt = s.velocity ** (0.35 * k); if (!toF) return [f0, b0, a0 * tilt]; const [f1, b1, a1] = toF[k]; return [f0 * (f1 / f0) ** u, b0 * (b1 / b0) ** u, (a0 + (a1 - a0) * u) * tilt]; });
  };
  if (mode === 'paf') {
    let phi = 0, pulse = 0, jit = 1 + jitter * (2 * R(name, 'jitter', 0) - 1);
    const latch = (i) => { const fn = min(sr / 8, s.hzAt(i) * jit); return bandsAt(i).map(([fc, bw, a]) => { const k = max(0, floor(fc / fn)); return { k, q: fc / fn - k, bw, a, f0: fn }; }); };
    let latched = latch(0);
    for (let i = 0; i < s.n; i++) {
      const f0 = min(sr / 8, s.hzAt(i) * jit);
      if (phi >= 1) { phi -= 1; pulse++; jit = 1 + jitter * (2 * R(name, 'jitter', pulse) - 1); latched = latch(i); }
      const c1 = cos(TAU * phi);
      let sum = 0;
      for (const { k, q, bw, a, f0: fRef } of latched) { if (!a) continue; const r = 2 ** (-fRef / bw); sum += a * ((1 - r * r) / (1 - 2 * r * c1 + r * r)) * ((1 - q) * cos(TAU * k * phi) + q * cos(TAU * (k + 1) * phi)); }
      y[i] += sum * envAt(i); phi += f0 / sr;
    }
  } else {
    let theta = 1, pulse = 0, jit = 1 + jitter * (2 * R(name, 'jitter', 0) - 1);
    for (let i = 0; i < s.n; i++) {
      const f0 = min(sr / 8, s.hzAt(i) * jit), step = f0 / sr;
      if (theta >= 1) {
        const delta = min(0.999, max(0, (theta - 1) / step)), skirtN = max(1, min(0.5 * (sr / f0), skirt * sr));
        theta -= 1;
        for (const [fc, bw, a] of bandsAt(i)) {
          if (!a) continue;
          const len = min(s.n - i, ceil((FALL * sr) / (PI * bw))), rStep = exp((-PI * bw) / sr), w = (TAU * fc) / sr, cStep = rStep * cos(w), sStep = rStep * sin(w);
          const r0 = exp((-PI * bw * delta) / sr), scale = a * ((PI * bw) / sr);
          let re = r0 * cos(w * delta), im = r0 * sin(w * delta);
          for (let m = 0; m < len; m++) { const u = m + delta; y[i + m] += scale * (u < skirtN ? 0.5 - 0.5 * cos((PI * u) / skirtN) : 1) * im * envAt(i + m); [re, im] = [re * cStep - im * sStep, re * sStep + im * cStep]; }
        }
        pulse++; jit = 1 + jitter * (2 * R(name, 'jitter', pulse) - 1);
      }
      theta += step;
    }
  }
  if (breath > 0) {
    const air = F64.from({ length: s.n }, (_, i) => (2 * R(name, 'breath', i) - 1) * envAt(i));
    mixRing(y, air, sr, fromF.slice(0, 2).map(([fc, bw, a]) => [fc, FALL / (PI * bw), a]), breath, s.n);
  }
  return rendered(ctx, dcBlock(y, sr), at, s.amp);
}

/**
 * A sustained bowed-string digital waveguide, rendered offline into a mono buffer started at `at` seconds:
 * two fractional-delay string segments meet at fractional bridge distance
 * `position` (default 0.13, from 0.05 sul ponticello to 0.48 sul tasto) under a
 * nonlinear stick-slip bow reflection curve driven by `pressure` (default 0.5).
 * The string starts already slipping once per period, `attack` raises its
 * level, and `decay` does not change its tone while bowed. When the bow lifts
 * after `attack + hold`, the two segments join into one free loop that decays to
 * -60 dB over `decay` seconds.
 */
function bowed(ctx, R, name, at, spec) {
  const who = `bowed ${name}`, sr = ctx.sampleRate, s = sustained(who, R, name, at, sr, spec, { attack: 0.08, hold: 0.5, decay: 0.28 });
  const { position = 0.13, pressure = 0.5, rosin = 0.008, body = true } = spec;
  span(who, 'position', position, 0.05, 0.48, 'a bridge fraction'); span(who, 'pressure', pressure, 0.05, 1); span(who, 'rosin', rosin, 0, 0.2); boolReq(who, 'body', body);
  if (!s.amp) return rendered(ctx, new F64(s.n), at, 0);
  let size = 16;
  while (size < ceil(sr / 18) + 8) size *= 2;
  const mask = size - 1, bridgeLine = new F64(size), nutLine = new F64(size), y = new F64(s.n);
  const aLp = exp((-TAU * min(0.42 * sr, max(2200, spec.pitch * (6 + 10 * s.velocity)))) / sr);
  const liftN = max(1, min(round(0.035 * sr), round(0.3 * (s.goneN - s.topN))));
  const start = sr / s.hzAt(0), beta = max(position, 2 / start);
  const grip = 0.1 + 0.06 * pressure + Math.max(0, 0.12 - position);
  const offset = 0.03 + 0.07 * (1 - pressure), slope = ((0.96 ** -0.25 - offset) * beta) / grip;
  const saw = (t) => (1 - 2 * (t / start - floor(t / start))) / (2 * beta);
  for (let k = 1; k < size; k++) {
    bridgeLine[size - k] = -saw((beta * start) / 2 - k);
    nutLine[size - k] = saw((-beta * start) / 2 - k);
  }
  for (let i = 0, w = 0, lp = 0; i < s.n; i++) {
    const f0 = s.hzAt(i), w0 = (TAU * f0) / sr, tauLp = atan2(aLp * sin(w0), 1 - aLp * cos(w0)) / w0;
    const hMag = (1 - aLp) / sqrt(1 - 2 * aLp * cos(w0) + aLp * aLp), period = max(5, sr / f0 - tauLp);
    const dBridge = max(2, position * period), rawB = readLagrange(bridgeLine, mask, w, dBridge), rawN = readLagrange(nutLine, mask, w, max(2, period - dBridge));
    lp = (1 - aLp) * rawB + aLp * lp;
    const bowContact = i <= s.topN ? 1 : max(0, 1 - (i - s.topN) / liftN);
    const gBridge = bowContact > 0 ? 0.985 : Math.min(0.9995, QUIET ** (1 / (f0 * s.decay)) / hMag);
    const vbIn = -gBridge * lp, vnIn = -(bowContact > 0 ? 0.985 : 0.999) * rawN;
    const vDiff = bowContact * (1 + rosin * (2 * R(name, 'rosin', i) - 1)) - (vbIn + vnIn);
    const dv = bowContact * min(0.96, (abs(slope * vDiff) + offset) ** -4) * vDiff;
    bridgeLine[w] = vnIn + dv; nutLine[w] = vbIn + dv; w = (w + 1) & mask; y[i] = lp;
  }
  dcBlock(y, sr);
  const edge = 50 * max(0, 0.13 - position), aEdge = exp((-TAU * min(0.42 * sr, 3 * spec.pitch)) / sr);
  for (let i = 0, low = 0; i < s.n; i++) {
    low = (1 - aEdge) * y[i] + aEdge * low;
    y[i] = (y[i] + edge * (y[i] - low)) * (i < s.attackN ? 0.5 - 0.5 * cos((PI * i) / s.attackN) : 1);
  }
  if (body) {
    const box = ringing(y, sr, [[275, 0.014, 0.35], [530, 0.011, 0.25], [1180, 0.008, 0.18]]);
    const yPeak = peakAbs(y), bPeak = peakAbs(box), mix = bPeak > 0 && yPeak > 0 ? (0.35 * yPeak) / bPeak : 0;
    for (let i = 0; i < s.n; i++) y[i] = 0.72 * y[i] + mix * box[i];
  }
  return rendered(ctx, y, at, s.amp);
}

function reed(ctx, R, name, at, spec) {
  const who = `reed ${name}`, sr = ctx.sampleRate, s = sustained(who, R, name, at, sr, spec, { attack: 0.04, hold: 0.5, decay: 0.18 });
  const { stiffness = 0.5, breath = 0.04 } = spec;
  span(who, 'stiffness', stiffness, 0, 1); span(who, 'breath', breath, 0, 0.5);
  if (!s.amp) return rendered(ctx, new F64(s.n), at, 0);
  let size = 16;
  while (size < ceil(sr / 36) + 8) size *= 2;
  const mask = size - 1, bore = new F64(size), y = new F64(s.n);
  const aLp = exp((-TAU * min(0.42 * sr, max(1800, spec.pitch * (5 + 9 * s.velocity)))) / sr);
  const offset = 0.68 + 0.06 * stiffness, slope = 0.32 - 0.06 * stiffness, stopN = max(1, min(round(0.03 * sr), round(0.25 * (s.goneN - s.topN))));
  const mouth = 0.7 + 0.15 * s.velocity;
  let swing = mouth, other = 0;
  for (let k = 0; k < 64; k++) { const dp = -0.95 * swing - mouth; [other, swing] = [swing, mouth + min(1, max(-1, offset - slope * dp)) * dp]; }
  bore.fill(swing).fill(other, size - Math.round(sr / (4 * s.hzAt(0))));
  let w = 0, lp = swing;
  for (let i = 0; i < s.n; i++) {
    const f0 = s.hzAt(i), w0 = (TAU * f0) / sr, tauLp = atan2(aLp * sin(w0), 1 - aLp * cos(w0)) / w0;
    const hMag = (1 - aLp) / sqrt(1 - 2 * aLp * cos(w0) + aLp * aLp), blow = i <= s.topN ? 1 : max(0, 1 - (i - s.topN) / stopN);
    const raw = readLagrange(bore, mask, w, max(2, sr / (2 * f0) - tauLp));
    lp = (1 - aLp) * raw + aLp * lp;
    const pIn = -(blow > 0 ? 0.95 : min(0.999, QUIET ** (1 / (2 * f0 * s.decay)) / hMag)) * lp;
    let pOut = pIn;
    if (blow > 0) { const pM = blow * mouth * (1 + breath * (2 * R(name, 'breath', i) - 1)), dp = pIn - pM; pOut = pM + min(1, max(-1, offset - slope * dp)) * dp; }
    bore[w] = pOut; w = (w + 1) & mask; y[i] = raw;
  }
  dcBlock(y, sr);
  for (let i = 0; i < s.attackN; i++) y[i] *= 0.5 - 0.5 * cos((PI * i) / s.attackN);
  return rendered(ctx, y, at, s.amp);
}

function friction(ctx, R, name, at, spec) {
  const who = `friction ${name}`, sr = ctx.sampleRate;
  group(who, 'spec', spec);
  const { length, speed, pressure = 0.5, rough = 0.25, stiffness = 220, modes = [[900, 0.018, 1], [2100, 0.009, 0.5]], level = 1 } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  span(who, 'length', length, FADE, 600, 'seconds'); span(who, 'rough', rough, 0, 1); span(who, 'stiffness', stiffness, 5, 5000);
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const list = modeList(who, 'modes', modes, sr / 2), speedAt = curveOf(who, 'speed', speed, 1, 'from 0 to 1'), pressAt = curveOf(who, 'pressure', pressure, 1, 'from 0 to 1');
  const n = ceil(length * sr), x = new F64(n);
  let strain = 0, slips = 0, asp = max(0.15, 1 + rough * 1.4 * (R(name, 'stick', 0) - 0.5));
  for (let i = 0; i < n; i++) {
    const t = i / sr, v = speedAt(t), p = pressAt(t);
    if (v <= 0 || p <= 0) continue;
    strain += (v * stiffness) / sr;
    if (strain >= (0.3 + 0.7 * p) * asp) {
      const drop = strain * (0.65 + 0.25 / (1 + 2 * v)), pN = max(2, round(sr * (0.0004 + 0.001 * p)));
      strain -= drop; slips++; asp = max(0.15, 1 + rough * 1.4 * (R(name, 'stick', slips) - 0.5));
      for (let k = 0; k < pN && i + k < n; k++) x[i + k] += (drop * (0.5 - 0.5 * cos((TAU * k) / pN))) / pN * 16;
    }
    if (rough > 0) x[i] += 0.04 * rough * v * p * (2 * R(name, 'grit', i) - 1);
  }
  for (let i = n - 1; i > 0; i--) x[i] -= x[i - 1];
  return rendered(ctx, dcBlock(ringing(x, sr, list), sr), at, level);
}

function bubble(ctx, R, name, at, spec) {
  const who = `bubble ${name}`, sr = ctx.sampleRate;
  group(who, 'spec', spec);
  const isStream = spec.rate !== undefined;
  const { radius = isStream ? [2.2, 11] : 2.5, rise = 0.15, depth = isStream ? 0.45 : 0.25, length, rate, stereo = false, level = 1 } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  span(who, 'rise', rise, 0, 1); span(who, 'depth', depth, 0, 1);
  const pop = spec.pop === undefined ? (rise > 0 ? 0.28 * (1 - 0.75 * depth) : 0) : spec.pop;
  span(who, 'pop', pop, 0, 1); boolReq(who, 'stereo', stereo);
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  const addOne = (dstL, dstR, start, rMm, amp, tag, panAng = PI / 4) => {
    if (start >= dstL.length - 2) return;
    const f0 = min(0.45 * sr, 3260 / rMm), dBase = PI * f0 * (0.013 + 0.00045 * sqrt(f0));
    const d0 = dBase * (1 + 1.85 * pop * (1 - depth));
    const ringN = ceil((FALL / d0) * sr), fadeN = ceil(GRAIN_FADE * sr), end = min(dstL.length - start, ringN + fadeN);
    const atkN = max(1, round(min(0.002, 0.32 / f0 + 0.0005) * sr));
    const fcWater = min(0.44 * sr, max(340, f0 * (5.4 - 3.1 * depth) + 1350 * (1 - depth))), aLp = exp((-TAU * fcWater) / sr);
    const cavFlt = svfBox(min(0.4 * sr, max(110, f0 * 0.62)), 0.75, sr);
    const cavGain = 0.24 * (0.3 + 0.7 * depth) * min(1, rMm / 2), cavTau = min(1.8 / d0, max(0.0025, 2.3 / f0));
    const uPop = pop > 0 ? R(name, 'bub rim', tag) : 0;
    const popFltA = pop > 0 ? svfBox(min(0.42 * sr, 2200 + 3600 * uPop + min(2500, f0 * 0.8)), 0.75, sr) : null;
    const popFltB = pop > 0 ? svfBox(min(0.44 * sr, 5500 + 4300 * R(name, 'bub rim', tag + 1)), 0.95, sr) : null;
    const popAt = round(min(ringN * 0.22, 0.0045 * sr)), popLen = max(5, round((0.0016 + 0.002 * uPop) * sr)), popStop = min(ringN, popAt + popLen * 4);
    const pnk = pinkGen(), gL = dstR ? amp * cos(panAng) : amp, gR = dstR ? amp * sin(panAng) : 0;
    let lp = 0;
    for (let i = 0, ph = 0; i < end; i++) {
      const t = i / sr, u = d0 * t;
      const chirp = rise === 0 ? 1 : 1 + rise * (1 - exp(-0.95 * ((dBase * t) ** 1.15)));
      const env = (i < atkN ? 0.5 - 0.5 * cos((PI * i) / atkN) : 1) * exp(-u) * (i <= ringN ? 1 : 1 - (i - ringN) / fadeN);
      let raw = (1 - 0.4 * pop * (1 - depth)) * env * (sin(ph) + 0.075 * (0.35 + 0.65 * depth) * sin(2 * ph));
      if (t < cavTau * 3.2) {
        const wn = pnk(2 * R(name, 'bub cav', tag * 97 + i) - 1);
        raw += cavGain * exp(-t / cavTau) * (i < atkN ? i / atkN : 1) * cavFlt.lpBp(wn, 0.4, 0.9);
      }
      lp = (1 - aLp) * raw + aLp * lp;
      let s = lp;
      if (popFltA && i >= popAt && i < popStop) {
        const kp = (i - popAt) / popLen, pEnv = kp < 1 ? 0.5 - 0.5 * cos(PI * kp) : exp(-2.4 * (kp - 1));
        const wn = 2 * R(name, 'bub pop', tag * 53 + i - popAt) - 1;
        s += pop * pEnv * (1.02 * popFltA.bp(wn) + 0.82 * popFltB.bp(wn));
      }
      dstL[start + i] += gL * s; if (dstR) dstR[start + i] += gR * s;
      ph += (TAU * min(0.45 * sr, f0 * chirp)) / sr;
    }
  };
  if (!isStream) {
    if (length !== undefined) throw new RangeError(`${who}: rate is required when length is given`);
    need(who, 'radius', radius, (v) => v >= 0.2 && v <= 25 && 3260 / v < 0.48 * sr, 'millimetres from 0.2 to 25 under Nyquist');
    const f0 = 3260 / radius, d0 = PI * f0 * (0.013 + 0.00045 * sqrt(f0)) * (1 + 1.85 * pop * (1 - depth));
    const n = ceil((FALL / d0 + FADE) * sr), yL = new F64(n), yR = stereo ? new F64(n) : null;
    addOne(yL, yR, 0, radius, 1, 0, PI / 4);
    return stereo ? renderedChannels(ctx, yL, yR, at, level) : rendered(ctx, yL, at, level);
  }
  span(who, 'length', length, FADE, 600, 'seconds');
  const curve = Array.isArray(rate);
  if (curve) points(who, 'rate', rate, (v) => v >= 0 && v <= 2000, 'events a second from 0 to 2000');
  else span(who, 'rate', rate, 0, 2000, 'events a second');
  let rMin, rMax;
  if (Array.isArray(radius)) {
    if (radius.length !== 2) throw new RangeError(`${who}: radius range must be [minMm, maxMm]`);
    span(who, 'radius min', radius[0], 0.2, 25, 'millimetres');
    need(who, 'radius max', radius[1], (v) => v >= radius[0] && v <= 25, 'millimetres from radius min to 25');
    [rMin, rMax] = radius;
  } else { span(who, 'radius', radius, 0.2, 25, 'millimetres'); rMin = rMax = radius; }
  const n = ceil(length * sr), yL = new F64(n), yR = stereo ? new F64(n) : null;
  const counted = curve ? density(rate, length) : null, count = round(curve ? counted.total : rate * length);
  for (let e = 0; e < count; e++) {
    const u0 = R(name, 'bubble', 3 * e), u1 = R(name, 'bubble', 3 * e + 1), u2 = R(name, 'bubble', 3 * e + 2);
    const rMm = rMin === rMax ? rMin : rMin * (rMax / rMin) ** (u1 ** 1.12);
    const s0 = min(n - 2, floor((curve ? counted.at(u0) : u0 * length) * sr));
    const a0 = (rMm / rMax) ** 0.95 * (0.35 + 0.65 * u2), ang = (PI / 2) * (0.18 + 0.64 * R(name, 'bub pan', e));
    addOne(yL, yR, s0, rMm, a0, 2 * e, ang);
    if (rMm > rMin * 1.15 && R(name, 'bub wake', 2 * e) < 0.34) {
      const s1 = s0 + round((0.014 + 0.032 * R(name, 'bub wake', 2 * e + 1)) * sr);
      if (s1 < n - 8) addOne(yL, yR, s1, max(rMin, rMm * (0.48 + 0.32 * u2)), a0 * 0.48, 2 * e + 1, ang);
    }
  }
  return stereo ? renderedChannels(ctx, yL, yR, at, level) : rendered(ctx, yL, at, level);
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
 * Feedback Delay Network, returned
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
  const who = `reverb ${name}`, sr = ctx.sampleRate;
  group(who, 'opts', opts);
  const { size = 1.8, predelay = 0.024, bright = 7500, dark = 900, density: velvetRate = 2000, z = 0, dry = false, level = 1 } = opts;
  posMax(who, 'size', size, 10); span(who, 'predelay', predelay, 0, 0.2, 'seconds');
  need(who, 'bright', bright, (v) => v > 0 && v < sr / 2, 'a frequency in hertz under half the sample rate');
  need(who, 'dark', dark, (v) => v > 0 && v <= bright, 'a frequency in hertz above 0, at most bright');
  span(who, 'density', velvetRate, 200, 10000, 'pulses a second'); span(who, 'z', z, 0, 1, 'depth');
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more'); boolReq(who, 'dry', dry);

  const start = round(predelay * (1 - 0.75 * z) * sr), fadeN = ceil(FADE * sr), tailN = ceil(size * sr) + fadeN, n = start + tailN;
  const buf = ctx.createBuffer(2, n, sr), [outL, outR] = [buf.getChannelData(0), buf.getChannelData(1)];
  const baseMs = [19.1, 22.9, 27.3, 32.1, 37.7, 44.1, 51.3, 59.9], roomScale = 0.75 + 0.25 * min(2, size), delays = [];
  for (let k = 0; k < 8; k++) {
    let p = nextPrime(max(17, ((baseMs[k] * roomScale) / 1000) * sr + (R(name, 'fdn delay', k) - 0.5) * 0.0012 * sr));
    while (delays.includes(p)) p = nextPrime(p + 2);
    delays.push(p);
  }
  const lines = delays.map((len) => new F64(len)), ptrs = new Int32Array(8), filtState = new F64(8);
  const rtRatio = min(1, max(0.08, sqrt(dark / bright))), bGain = new F64(8), pPole = new F64(8);
  for (let k = 0; k < 8; k++) {
    const g0 = QUIET ** (delays[k] / (sr * size)), gPi = QUIET ** (delays[k] / (sr * size * rtRatio)), p = (g0 - gPi) / (g0 + gPi);
    pPole[k] = p; bGain[k] = g0 * (1 - p);
  }
  const diffN = min(tailN, max(8, round(0.025 * sr))), cell = max(2, round(sr / velvetRate));
  const excite = Array.from({ length: 8 }, () => new F64(diffN)), aBright = exp((-TAU * bright) / sr);
  for (let k = 0; k < 8; k++) {
    const raw = new F64(diffN);
    for (let m = 0; m * cell < diffN; m++) {
      const sp = min(cell, diffN - m * cell), idx = m * cell + floor(R(name, `fdn velvet ${k}`, 2 * m) * sp);
      raw[idx] = R(name, `fdn velvet ${k}`, 2 * m + 1) < 0.5 ? -1 : 1;
    }
    for (let i = 0, lp = 0; i < diffN; i++) { lp = (1 - aBright) * raw[i] + aBright * lp; excite[k][i] = lp * exp((-2 * i) / diffN); }
  }
  const fdnL = new F64(tailN), fdnR = new F64(tailN), d = new F64(8), f = new F64(8), s8 = 1 / sqrt(8), aLow = exp((-TAU * 600) / sr), riseTau = 0.012 * sr;
  let fdnEnergy = 0, lowL = 0, lowR = 0;
  for (let i = 0; i < tailN; i++) {
    for (let k = 0; k < 8; k++) { const v = lines[k][ptrs[k]]; d[k] = v; f[k] = filtState[k] = bGain[k] * v + pPole[k] * filtState[k]; }
    const a0 = f[0] + f[1], a1 = f[0] - f[1], a2 = f[2] + f[3], a3 = f[2] - f[3], a4 = f[4] + f[5], a5 = f[4] - f[5], a6 = f[6] + f[7], a7 = f[6] - f[7];
    const c0 = a0 + a2, c1 = a1 + a3, c2 = a0 - a2, c3 = a1 - a3, c4 = a4 + a6, c5 = a5 + a7, c6 = a4 - a6, c7 = a5 - a7;
    const mixed = [(c0 + c4) * s8, (c1 + c5) * s8, (c2 + c6) * s8, (c3 + c7) * s8, (c0 - c4) * s8, (c1 - c5) * s8, (c2 - c6) * s8, (c3 - c7) * s8];
    for (let k = 0; k < 8; k++) { lines[k][ptrs[k]] = mixed[k] + (i < diffN ? excite[k][i] : 0); ptrs[k] = ptrs[k] + 1 === delays[k] ? 0 : ptrs[k] + 1; }
    const swell = 1 - exp(-i / riseTau), l = 0.5 * swell * (d[0] + d[2] + d[4] + d[6]), r = 0.5 * swell * (d[1] - d[3] + d[5] - d[7]);
    fdnL[i] = l; fdnR[i] = r; lowL = (1 - aLow) * l + aLow * lowL; lowR = (1 - aLow) * r + aLow * lowR;
    fdnEnergy += 0.5 * (lowL * lowL + lowR * lowR);
  }
  const fdnScale = fdnEnergy > 0 ? (level * 0.082) / Math.sqrt(fdnEnergy) : 0;
  const earlyN = min(tailN, round(0.08 * sr)), earlyL = new F64(earlyN), earlyR = new F64(earlyN);
  const earlyTop = min(0.45 * sr, bright * 0.35 ** z), earlyFloor = min(earlyTop, dark);
  let earlyRefEnergy = 0;
  [earlyL, earlyR].forEach((arr, c) => {
    const raw = new F64(earlyN), key = c === 0 ? 'velvet left' : 'velvet right';
    for (let m = 0; m * cell < earlyN; m++) {
      const sp = min(cell, earlyN - m * cell), idx = m * cell + floor(R(name, key, 2 * m) * sp);
      raw[idx] = (R(name, key, 2 * m + 1) < 0.5 ? -1 : 1) * exp((-2.2 * idx) / earlyN);
    }
    let lpZ = 0, lp0 = 0, low0 = 0;
    for (let i = 0; i < earlyN; i++) {
      const u = i / earlyN, aZ = exp((-TAU * earlyTop * (earlyFloor / earlyTop) ** u) / sr), a0 = exp((-TAU * bright * (dark / bright) ** u) / sr);
      lpZ = (1 - aZ) * raw[i] + aZ * lpZ; lp0 = (1 - a0) * raw[i] + a0 * lp0; low0 = (1 - aLow) * lp0 + aLow * low0; arr[i] = lpZ;
      earlyRefEnergy += 0.5 * low0 * low0;
    }
  });
  const earlyScale = earlyRefEnergy > 0 ? (level * 0.0615 * (1 - 0.55 * z)) / Math.sqrt(earlyRefEnergy) : 0;
  const fadeStart = tailN - fadeN;
  for (let i = 0; i < tailN; i++) {
    const endFade = i <= fadeStart ? 1 : 1 - (i - fadeStart) / max(1, fadeN - 1);
    outL[start + i] = (fdnScale * fdnL[i] + (i < earlyN ? earlyScale * earlyL[i] : 0)) * endFade;
    outR[start + i] = (fdnScale * fdnR[i] + (i < earlyN ? earlyScale * earlyR[i] : 0)) * endFade;
  }
  if (dry && level > 0) {
    const gDry = level * 10 ** (-0.75 * z), aAir = z === 0 ? 0 : exp((-TAU * min(0.45 * sr, 16000 * (1 / 8) ** z)) / sr);
    const airN = aAir === 0 ? 1 : min(n, ceil(log(1e-7) / log(aAir)));
    for (let i = 0, p = 1 - aAir; i < airN; i++, p *= aAir) { const v = gDry * p; outL[i] += v; outR[i] += v; }
  }
  const conv = ctx.createConvolver(); conv.normalize = false; conv.buffer = buf; return conv;
}

/**
 * Aeroacoustic wind and object swings, started
 * at `at` seconds and lasting `length`, rendered offline into a stereo (or mono)
 * buffer: brown-noise obstacle wake high-passed at `colour * u(t)` scaling in
 * intensity with the eighth power of air speed `u(t)`, plus an optional narrow
 * Strouhal Aeolian `whistle` at `whistle * u(t)` and `2f` drag harmonic (-20 dB)
 * scaling with the sixth power of `u(t)`. Pass `speed` as a `[[seconds, speed],
 * ...]` curve for an object swing or whoosh tied to motion, or a steady speed
 * modulated by seeded gusts (`gust`, `pace`).
 */
function softLimit(v) { const a = abs(v); return a <= 0.5 ? v : sign(v) * (0.5 + 0.5 * tanh((a - 0.5) / 0.5)); }

function wind(ctx, R, name, at, spec) {
  const who = `wind ${name}`, sr = ctx.sampleRate, isC = Array.isArray(spec.speed);
  group(who, 'spec', spec);
  const { length, speed = 0.6, colour = 260, gust = isC ? 0 : 0.2, pace = 0.35, whistle = 0, whistleLevel = 0.25, q = 35, stereo = true, level = 1, fade = isC ? min(0.02, (spec.length || 0.2) * 0.2) : min(0.2, (spec.length || 0.5) * 0.25) } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later'); span(who, 'length', length, 0.02, 600, 'seconds');
  const speedAt = curveOf(who, 'speed', speed, 4, 'from 0 to 4');
  need(who, 'colour', colour, (v) => v >= 20 && v < 0.45 * sr, 'a frequency in hertz from 20 to 0.45 of the sample rate');
  span(who, 'gust', gust, 0, 1); posMax(who, 'pace', pace, 10, 'hertz');
  need(who, 'whistle', whistle, (v) => v === 0 || (v >= 40 && v < 0.22 * sr), '0 or a frequency from 40 to 0.22 of the sample rate');
  span(who, 'whistleLevel', whistleLevel, 0, 2, 'a linear level'); span(who, 'q', q, 2, 120);
  span(who, 'fade', fade, 0, length / 2, 'seconds'); need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more'); boolReq(who, 'stereo', stereo);

  const n = ceil(length * sr), chs = stereo ? 2 : 1, buf = ctx.createBuffer(chs, n, sr);
  const fadeN = round(fade * sr), tFN = min(n, ceil(min(FADE, length * 0.25) * sr));
  const uArr = F64.from({ length: n }, (_, i) => { const t = i / sr; return max(0.02, speedAt(t) * max(0.05, gust > 0 ? 1 + gust * (2 * noise2(R, t * pace, 0, `${name} gust`) - 1) : 1)); });
  const wNorm = 0.28 * sqrt(colour / 260);
  for (let c = 0; c < chs; c++) {
    const out = buf.getChannelData(c), key = c === 0 ? 'wake left' : 'wake right', flt = svfBox(colour, Math.SQRT2, sr);
    for (let i = 0, leak = 0; i < n; i++) {
      const u = uArr[i];
      if ((i & 15) === 0) flt.tune(min(0.45 * sr, max(20, colour * u)));
      leak = 0.995 * leak + 0.1 * (2 * R(name, key, i) - 1);
      out[i] = level * wNorm * flt.hp(leak) * u ** 4.5;
    }
  }
  if (whistle > 0 && whistleLevel > 0) {
    const k = 1 / q, fL = svfBox(whistle, k, sr), fD = svfBox(2 * whistle, k, sr);
    const wSc = level * whistleLevel * sqrt((3 * q * sr) / (PI * whistle)) * 0.25 * (chs === 2 ? Math.SQRT1_2 : 1);
    const l = buf.getChannelData(0), r = chs === 2 ? buf.getChannelData(1) : null;
    for (let i = 0; i < n; i++) {
      const u = uArr[i];
      if ((i & 15) === 0) { fL.tune(min(0.45 * sr, max(30, whistle * u))); fD.tune(min(0.46 * sr, max(60, 2 * whistle * u))); }
      const s = 2 * R(name, 'whistle', i) - 1, tone = wSc * (fL.bp(s) + 0.1 * fD.bp(s)) * u ** 2.5;
      l[i] += tone; if (r) r[i] += tone;
    }
  }
  for (let c = 0; c < chs; c++) {
    const out = buf.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] = softLimit(out[i] * (fadeN > 0 && i < fadeN ? 0.5 - 0.5 * cos((PI * i) / fadeN) : 1) * (i >= n - tFN ? (n - 1 - i) / max(1, tFN - 1) : 1));
  }
  const src = ctx.createBufferSource(); src.buffer = buf; src.start(at); return src;
}

const APU_CPU = 1789773, APU_DUTIES = [0.125, 0.25, 0.5, 0.75];
const APU_NOISE_RATES = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068].map((p) => APU_CPU / p);
const LFSR_CACHE = new Map();

function apuLfsr(mode) {
  if (LFSR_CACHE.has(mode)) return LFSR_CACHE.get(mode);
  const tap = mode === 'short' ? 6 : 1, bits = [];
  let st = 1;
  do { bits.push((st & 1) ? -1 : 1); st = (st >> 1) | (((st ^ (st >> tap)) & 1) << 14); } while (st !== 1);
  const mean = bits.reduce((s, v) => s + v, 0) / bits.length, prefix = new F64(bits.length + 1);
  for (let i = 0; i < bits.length; i++) prefix[i + 1] = prefix[i] + (bits[i] - mean);
  const res = { len: bits.length, prefix, total: prefix[bits.length] };
  LFSR_CACHE.set(mode, res); return res;
}

function polyBlep(t, dt) {
  if (t < dt) { const u = t / dt; return u + u - u * u - 1; }
  if (t > 1 - dt) { const u = (t - 1) / dt; return u * u + u + u + 1; }
  return 0;
}

function chip(ctx, R, name, at, spec) {
  const who = `chip ${name}`, sr = ctx.sampleRate;
  group(who, 'spec', spec);
  const { length, wave = 'pulse', pitch = 440, duty = 0.5, mode = 'long', quantize = true, stepHz = 60, steps = 16, attack = 0.002, decay = spec.length ?? 0.2, console: model = 'famicom', level = 1 } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later'); span(who, 'length', length, 0.005, 600, 'seconds');
  if (!['pulse', 'triangle', 'noise'].includes(wave)) throw new RangeError(`${who}: wave must be pulse, triangle or noise, got ${String(wave)}`);
  if (!['long', 'short'].includes(mode)) throw new RangeError(`${who}: mode must be long or short, got ${String(mode)}`);
  if (!['famicom', 'nes', 'raw'].includes(model)) throw new RangeError(`${who}: console must be famicom, nes or raw, got ${String(model)}`);
  need(who, 'duty', duty, (v) => v > 0 && v < 1, 'above 0 and below 1'); span(who, 'stepHz', stepHz, 0, 1000);
  need(who, 'steps', steps, (v) => Number.isInteger(v) && (v === 0 || (v >= 2 && v <= 256)), '0 or a whole number from 2 to 256');
  span(who, 'attack', attack, 0, 10, 'seconds'); posMax(who, 'decay', decay, 600);
  need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more'); boolReq(who, 'quantize', quantize);
  const pitchAt = curveOf(who, 'pitch', pitch, wave === 'noise' ? APU_CPU : sr * 0.45, 'a positive frequency in hertz');
  if (!Array.isArray(pitch)) need(who, 'pitch', pitch, (v) => v > 0, 'a frequency in hertz above 0');
  const snapF = (f) => {
    if (!quantize) return f;
    if (wave === 'pulse') return APU_CPU / (16 * (min(2047, max(8, round(APU_CPU / (16 * max(1, f)) - 1))) + 1));
    if (wave === 'triangle') return APU_CPU / (32 * (min(2047, max(0, round(APU_CPU / (32 * max(1, f)) - 1))) + 1));
    let best = APU_NOISE_RATES[0], dist = Infinity;
    const lf = log(max(1, f));
    for (const r of APU_NOISE_RATES) { const d = abs(lf - log(r)); if (d < dist) { dist = d; best = r; } }
    return best;
  };
  const dSnap = APU_DUTIES.reduce((a, b) => (abs(b - duty) < abs(a - duty) ? b : a)), n = ceil(length * sr), y = new F64(n);
  const fStep = stepHz > 0 ? sr / stepHz : 0, atkN = round(attack * sr), decN = max(1, round(decay * sr)), lfsr = wave === 'noise' ? apuLfsr(mode) : null;
  let phase = 0, nPos = lfsr ? floor(R(name, 'chip', 0) * lfsr.len) : 0, curF = snapF(pitchAt(0)), curE = 1;
  const lInt = (x) => { const wh = floor(x / lfsr.len), rs = x - wh * lfsr.len, ix = floor(rs); return wh * lfsr.total + lfsr.prefix[ix] + (rs - ix) * (lfsr.prefix[ix + 1] - lfsr.prefix[ix]); };
  for (let i = 0; i < n; i++) {
    if (fStep === 0 || i <= atkN || floor(i / fStep) !== floor((i - 1) / fStep)) {
      curF = snapF(max(1, pitchAt(i / sr)));
      let e = i < atkN ? (i + 1) / max(1, atkN) : max(0, 1 - (i - atkN) / decN);
      if (steps >= 2) e = round(min(1, max(0, e)) * (steps - 1)) / (steps - 1);
      curE = e;
    }
    let s = 0;
    if (wave === 'pulse') {
      const dt = min(0.48, curF / sr);
      s = (phase < dSnap ? 1 : -1) - (2 * dSnap - 1) + polyBlep(phase, dt) - polyBlep((phase + 1 - dSnap) % 1, dt);
      phase = (phase + dt) % 1;
    } else if (wave === 'triangle') {
      for (let k = 1; k <= 63 && k * curF < 0.47 * sr; k += 2) s += (((k - 1) >> 1) & 1 ? -1 : 1) * (8 / (PI * PI * k * k)) * (sin((PI * k) / 32) / ((PI * k) / 32)) * sin(TAU * k * phase);
      phase = (phase + min(0.48, curF / sr)) % 1;
    } else { const st = curF / sr, nx = nPos + st; s = (lInt(nx) - lInt(nPos)) / max(st, 1e-12); nPos = nx; }
    y[i] = curE * s;
  }
  const hp1 = (fc) => { const r = exp((-TAU * fc) / sr); for (let i = 0, x1 = 0, y1 = 0; i < n; i++) { const x0 = y[i]; y1 = x0 - x1 + r * y1; x1 = x0; y[i] = y1; } };
  const lp1 = (fc) => { const a = exp((-TAU * fc) / sr); for (let i = 0, y1 = 0; i < n; i++) { y1 = (1 - a) * y[i] + a * y1; y[i] = y1; } };
  if (model === 'famicom') hp1(37); else if (model === 'nes') { hp1(90); hp1(440); lp1(14000); }
  return renderedChannels(ctx, y, null, at, level, min(max(2, floor(n / 6)), ceil(GRAIN_FADE * sr)) / sr);
}

function spatialPlan(who, spec, sr = 48000) {
  group(who, 'spec', spec);
  const {
    at = 0, distance = 0, refDistance = 1, rolloff = 1,
    mass = 1, refMass = 1, massScale = 0.38, airHz = 18000,
    pan = 0, level = 1, wet, sample, duration, dt = 0.05,
  } = spec;
  need(who, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  need(who, 'refDistance', refDistance, (v) => v > 0, 'a positive reference distance');
  span(who, 'rolloff', rolloff, 0, 4);
  need(who, 'mass', mass, (v) => v > 0, 'a positive emitter mass or scale');
  need(who, 'refMass', refMass, (v) => v > 0, 'a positive reference mass or scale');
  span(who, 'massScale', massScale, 0, 1);
  const maxAir = min(22000, 0.45 * sr);
  need(who, 'airHz', airHz, (v) => v >= 200 && v <= maxAir, `a frequency in hertz from 200 to ${maxAir}`);
  const hasFn = sample !== undefined || typeof distance === 'function' || typeof pan === 'function';
  if (sample !== undefined && typeof sample !== 'function') throw new TypeError(`${who}: sample must be a function, got ${String(sample)}`);
  const rawDistPts = Array.isArray(distance) ? (points(who, 'distance', distance, (v) => v >= 0, '0 or more'), distance) : null;
  let distPts = null, panPts = null, lvlPts = null, wetPts = null;
  if (hasFn) {
    posMax(who, 'duration', duration, 600); posMax(who, 'dt', dt, duration);
    const hasDistFn = sample !== undefined || typeof distance === 'function';
    const tsExactSet = new Set([0, duration]);
    if (rawDistPts) for (const [t] of rawDistPts) if (t <= duration) tsExactSet.add(t);
    const tsExact = [...tsExactSet].sort((a, b) => a - b);
    const stepFn = max(dt, 1e-5, duration / 120000), st = max(1, ceil(duration / stepFn - 1e-9)), ts = [...tsExact];
    for (let k = 1; k < st; k++) {
      const t = min(duration, k * stepFn);
      if (t < duration - 1e-9 && !tsExact.some((e) => abs(e - t) <= 1e-9)) ts.push(t);
    }
    ts.sort((a, b) => a - b);
    let sampleGaveDist = false;
    if (hasDistFn) distPts = [];
    for (const t of ts) {
      const s = sample ? sample(t) : null;
      if (sample && (s === null || (typeof s !== 'number' && typeof s !== 'object'))) {
        throw new TypeError(`${who}: sample(${t}) must return a distance number or { distance, pan?, level?, wet? }`);
      }
      if (hasDistFn) {
        if (typeof s === 'number' || (s && s.distance !== undefined)) sampleGaveDist = true;
        const d = typeof s === 'number' ? s : (s && s.distance !== undefined ? s.distance : (typeof distance === 'function' ? distance(t) : (rawDistPts ? lerpPts(rawDistPts, t) : distance)));
        need(who, `distance at ${t}`, d, (v) => v >= 0, '0 or more');
        distPts.push([t, d]);
      }
      const p = s && typeof s === 'object' && s.pan !== undefined ? s.pan : (typeof pan === 'function' ? pan(t) : undefined);
      if (p !== undefined) {
        need(who, `pan at ${t}`, p, (v) => v >= -1 && v <= 1, 'from -1 to 1');
        (panPts ||= []).push([t, p]);
      }
      if (s && typeof s === 'object' && s.level !== undefined) {
        need(who, `level at ${t}`, s.level, (v) => v >= 0, 'a linear level, 0 or more');
        (lvlPts ||= []).push([t, s.level]);
      }
      if (s && typeof s === 'object' && s.wet !== undefined) {
        span(who, `wet at ${t}`, s.wet, 0, 1);
        (wetPts ||= []).push([t, s.wet]);
      }
    }
    if (sample && !sampleGaveDist && typeof distance !== 'function') distPts = rawDistPts;
    else if (sample && rawDistPts) for (const [t, d] of rawDistPts) if (t > duration) distPts.push([t, d]);
  } else {
    posMax(who, 'dt', dt, 600);
  }
  if (!distPts && rawDistPts) distPts = rawDistPts;
  else if (!distPts) need(who, 'distance', distance, (v) => v >= 0, '0 or more');
  if (!panPts && Array.isArray(pan)) { points(who, 'pan', pan, (v) => v >= -1 && v <= 1, 'from -1 to 1'); panPts = pan; }
  else if (!panPts && typeof pan !== 'function') span(who, 'pan', pan, -1, 1);
  if (!lvlPts && Array.isArray(level)) { points(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more'); lvlPts = level; }
  else if (!lvlPts) need(who, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  if (!wetPts && wet !== undefined) {
    if (Array.isArray(wet)) { points(who, 'wet', wet, (v) => v >= 0 && v <= 1, 'from 0 to 1'); wetPts = wet; }
    else span(who, 'wet', wet, 0, 1);
  }
  const massGain = min(4, (mass / refMass) ** massScale);
  const highpassHz = mass < refMass ? min(1400, max(20, 85 * (refMass / mass) ** 0.33)) : 0;
  const evalWith = (lerp) => (t) => {
    const d = distPts ? lerp(distPts, t) : distance, ratio = d / refDistance;
    const lv = lvlPts ? lerp(lvlPts, t) : level;
    const gain = lv * massGain * (1 + ratio) ** (-rolloff);
    const lowpassHz = min(maxAir, max(260, airHz / (1 + 0.65 * ratio)));
    const p = panPts ? lerp(panPts, t) : (typeof pan === 'number' ? pan : 0);
    const w = wetPts ? lerp(wetPts, t) : (wet !== undefined ? wet : min(0.75, 0.08 + 0.45 * (1 - 1 / (1 + ratio))));
    return { distance: d, gain, lowpassHz, highpassHz, pan: p, wet: w };
  };
  const evalAt = evalWith(lerpPts), evalIn = evalWith(lerpPtsIn);
  const exactSet = new Set([0]), stepTimes = new Set();
  for (const pts of [distPts, panPts, lvlPts, wetPts]) {
    if (!pts) continue;
    for (let i = 0; i < pts.length; i++) {
      exactSet.add(pts[i][0]);
      if (i > 0 && pts[i][0] === pts[i - 1][0] && pts[i][1] !== pts[i - 1][1]) stepTimes.add(pts[i][0]);
    }
  }
  const exact = [...exactSet].sort((a, b) => a - b);
  const nearExact = (t) => {
    let lo = 0, hi = exact.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, diff = exact[mid] - t;
      if (abs(diff) <= 1e-9) return true;
      if (diff < 0) lo = mid + 1; else hi = mid - 1;
    }
    return false;
  };
  const subGrid = [];
  if (distPts) {
    for (let i = 1; i < distPts.length; i++) {
      const [t0, d0] = distPts[i - 1], [t1, d1] = distPts[i], seg = t1 - t0;
      if (d0 !== d1 && seg > dt + 1e-9) {
        const step = max(dt, 1e-5, seg / 120000), st = ceil(seg / step - 1e-9);
        for (let k = 1; k < st; k++) {
          const t = t0 + k * step;
          if (t < t1 - 1e-9 && !nearExact(t)) subGrid.push(t);
        }
      }
    }
  }
  const times = subGrid.length ? [...exact, ...subGrid].sort((a, b) => a - b) : exact;
  return { at, massGain, highpassHz, times, stepTimes, hasDistCurve: Boolean(distPts), hasPan: Boolean(panPts) || pan !== 0, evalAt, evalIn };
}

/**
 * Couple any Web Audio source node to camera distance, emitter mass/scale, air
 * high-frequency absorption, stereo pan and optional distance-dependent room send.
 */
function spatial(ctx, source, spec = {}) {
  const who = 'spatial';
  if (!ctx || typeof ctx.createGain !== 'function') throw new TypeError(`${who}: ctx must be an AudioContext`);
  if (!source || typeof source.connect !== 'function') throw new TypeError(`${who}: source must be an AudioNode`);
  const plan = spatialPlan(who, spec, ctx.sampleRate);
  const { room: space = null, sends = null } = spec;
  if (space !== null && (typeof space !== 'object' || typeof space.connect !== 'function')) throw new TypeError(`${who}: room must be an AudioNode or null`);
  if (sends !== null && !Array.isArray(sends)) throw new TypeError(`${who}: sends must be an Array or null`);
  const butterworthQ = 20 * log10(Math.SQRT1_2);
  let head = source;
  if (plan.highpassHz > 0) {
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.Q.value = butterworthQ; hp.frequency.value = plan.highpassHz;
    hp.frequency.setValueAtTime(plan.highpassHz, plan.at);
    head.connect(hp); head = hp;
  }
  const s0 = plan.evalAt(plan.times[0]);
  if (plan.hasDistCurve || s0.distance > 0) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = butterworthQ; lp.frequency.value = s0.lowpassHz;
    lp.frequency.setValueAtTime(s0.lowpassHz, plan.at + plan.times[0]);
    for (let k = 1; k < plan.times.length; k++) {
      const t = plan.times[k], when = plan.at + t;
      lp.frequency.exponentialRampToValueAtTime(max(20, plan.evalIn(t).lowpassHz), when);
      if (plan.stepTimes.has(t)) lp.frequency.setValueAtTime(max(20, plan.evalAt(t).lowpassHz), when);
    }
    head.connect(lp); head = lp;
  }
  const g = ctx.createGain();
  g.gain.value = s0.gain; g.gain.setValueAtTime(s0.gain, plan.at + plan.times[0]);
  for (let k = 1; k < plan.times.length; k++) {
    const t = plan.times[k], when = plan.at + t;
    g.gain.linearRampToValueAtTime(plan.evalIn(t).gain, when);
    if (plan.stepTimes.has(t)) g.gain.setValueAtTime(plan.evalAt(t).gain, when);
  }
  head.connect(g); head = g;
  if (plan.hasPan) {
    const p = ctx.createStereoPanner();
    p.pan.value = s0.pan; p.pan.setValueAtTime(s0.pan, plan.at + plan.times[0]);
    for (let k = 1; k < plan.times.length; k++) {
      const t = plan.times[k], when = plan.at + t;
      p.pan.linearRampToValueAtTime(plan.evalIn(t).pan, when);
      if (plan.stepTimes.has(t)) p.pan.setValueAtTime(plan.evalAt(t).pan, when);
    }
    head.connect(p); head = p;
  }
  if (space || sends) {
    const ws = ctx.createGain();
    ws.gain.value = s0.wet; ws.gain.setValueAtTime(s0.wet, plan.at + plan.times[0]);
    for (let k = 1; k < plan.times.length; k++) {
      const t = plan.times[k], when = plan.at + t;
      ws.gain.linearRampToValueAtTime(plan.evalIn(t).wet, when);
      if (plan.stepTimes.has(t)) ws.gain.setValueAtTime(plan.evalAt(t).wet, when);
    }
    head.connect(ws);
    if (sends) sends.push(ws);
    else ws.connect(space);
  }
  return head;
}
spatial.at = (spec = {}, t = 0, sr = 48000) => {
  need('spatial.at', 't', t, (v) => v >= 0, 'seconds, 0 or more');
  validateSr('spatial.at', sr);
  return spatialPlan('spatial.at', spec, sr).evalAt(t);
};

const FOLEY_KINDS = ['impact', 'friction', 'drum', 'texture', 'bubble'];

function foley(ctx, R, cues, opts = {}) {
  const who = 'foley';
  if (!Array.isArray(cues)) throw new RangeError(`${who}: cues must be a list of impact, friction, drum, texture or bubble cues`);
  group(who, 'opts', opts);
  const { room: space = null, sends: extSends = null, into = null, duration = Infinity, roomConnected = false, refDistance = 1, refMass = 1, rolloff = 1, airHz = 18000 } = opts;
  if (extSends !== null && !Array.isArray(extSends)) throw new TypeError(`${who}: sends must be an Array or null`);
  if (duration !== Infinity) need(who, 'duration', duration, (v) => v > 0, 'seconds above 0');
  need(who, 'refDistance', refDistance, (v) => v > 0, 'a positive reference distance');
  need(who, 'refMass', refMass, (v) => v > 0, 'a positive reference mass or scale');
  span(who, 'rolloff', rolloff, 0, 4);
  const dry = [], sends = extSends || [], wantWet = Boolean(space || extSends), duckList = [];
  cues.forEach((c, i) => {
    const label = `${who}: cue ${i}`;
    group(label, 'cue', c);
    if (typeof c.name !== 'string' || !c.name.length) throw new RangeError(`${label}: name must be a non-empty string`);
    need(label, 'at', c.at, (v) => v >= 0, 'a time in seconds, 0 or later');
    const kinds = FOLEY_KINDS.filter((k) => c[k] !== undefined);
    if (kinds.length !== 1) throw new RangeError(`${label} must hold impact or friction (or drum, texture or bubble)`);
    const k = kinds[0], hasSpatial = c.distance !== undefined || c.mass !== undefined;
    const wet = c.wet ?? (hasSpatial ? undefined : 0), pan = c.pan ?? 0;
    if (wet !== undefined) span(label, 'wet', wet, 0, 1);
    if (Array.isArray(pan)) points(label, 'pan', pan, (v) => v >= -1 && v <= 1, 'from -1 to 1');
    else span(label, 'pan', pan, -1, 1);
    let spPlan = null;
    if (hasSpatial) {
      spPlan = spatialPlan(label, {
        at: c.at, distance: c.distance ?? 0, refDistance, rolloff,
        mass: c.mass ?? refMass, refMass, airHz, pan, ...(wet !== undefined ? { wet } : {}),
      }, ctx.sampleRate);
    }
    if (c.at >= duration) return;
    const src = k === 'impact' ? impact(ctx, R, c.name, c.at, c.impact)
      : k === 'friction' ? friction(ctx, R, c.name, c.at, c.friction)
        : k === 'drum' ? drum(ctx, R, c.name, c.at, c.drum)
          : k === 'texture' ? texture(ctx, R, c.name, c.at, c.texture)
            : bubble(ctx, R, c.name, c.at, c.bubble);
    if (hasSpatial) {
      const node = spatial(ctx, src, {
        at: c.at, distance: c.distance ?? 0, refDistance, rolloff,
        mass: c.mass ?? refMass, refMass, airHz, pan,
        ...(wantWet ? { sends, ...(wet !== undefined ? { wet } : {}) } : {}),
      });
      dry.push(node);
    } else {
      const p = ctx.createStereoPanner();
      if (Array.isArray(pan)) { p.pan.value = pan[0][1]; p.pan.setValueAtTime(pan[0][1], c.at); for (const [dt, pv] of pan) p.pan.linearRampToValueAtTime(pv, c.at + dt); }
      else p.pan.value = pan;
      src.connect(p); dry.push(p);
      if (wantWet && wet > 0) { const s = ctx.createGain(); s.gain.value = wet; p.connect(s); sends.push(s); }
    }
    const cs = c[k];
    const dLen = k === 'impact' ? max(0.06, cs.contact ?? 0.1) : k === 'drum' ? max(0.06, cs.decay ?? 0.16) : k === 'bubble' && cs.rate === undefined ? max(0.04, 0.1 * (cs.radius ?? 2.5) / 2.5) : cs.length;
    const spGain = spPlan ? spPlan.times.reduce((m, t) => max(m, spPlan.evalIn(t).gain, spPlan.evalAt(t).gain), 0) : 1;
    duckList.push(Object.freeze({ at: c.at, length: dLen, level: (cs.level ?? 1) * (k === 'impact' || k === 'drum' ? (cs.velocity ?? 1) : 1) * spGain }));
  });
  const out = into || ctx.createGain(), parts = [];
  if (dry.length) { const ds = ctx.createGain(); sumInto(ctx, dry, ds); parts.push(ds); }
  if (space && !extSends && sends.length) { sumInto(ctx, sends, space); if (!roomConnected) parts.push(space); }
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
  if (!Array.isArray(value) || !value.length) throw new RangeError(`${who}: ${key} must be one of a, e, i, o, u or a list of [hertz, bandwidth, level] triples`);
  const ceiling = 0.45 * DEFAULT_FORMANT_SR;
  return value.map((f, i) => {
    if (!Array.isArray(f)) throw new RangeError(`${who}: ${key} ${i} must be a [hertz, bandwidth, level] triple`);
    need(who, `${key} ${i} frequency`, f[0], (x) => x >= 50 && x < ceiling, `hertz from 50 to under ${ceiling}`);
    span(who, `${key} ${i} bandwidth`, f[1], 10, 4000, 'hertz');
    const lv = f[2] === undefined ? 1 : f[2];
    need(who, `${key} ${i} level`, lv, (x) => x >= 0, 'a linear level, 0 or more');
    return [f[0], f[1], lv];
  });
}

function formantVisemes(cues, opts = {}) {
  const who = 'formantVisemes';
  if (!Array.isArray(cues)) throw new TypeError(`${who}: cues must be a list of formant cue objects`);
  group(who, 'opts', opts);
  const mapped = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i], label = `${who}: cue ${i}`;
    group(label, 'cue', c);
    need(label, 'at', c.at, (v) => v >= 0, 'a time in seconds, 0 or later');
    if (i > 0 && c.at < cues[i - 1].at) throw new RangeError(`${label} at ${c.at} comes before cue ${i - 1} at ${cues[i - 1].at}; list cues in time order`);
    const spec = c.spec !== undefined ? c.spec : c;
    if (c.spec !== undefined) group(label, 'spec', spec);
    let length;
    if (c.length !== undefined) { need(label, 'length', c.length, (v) => v > 0, 'seconds above 0'); length = c.length; }
    else {
      const attack = spec.attack ?? 0.05, hold = spec.hold ?? 0.45;
      posMax(label, 'attack', attack, 10); span(label, 'hold', hold, 0, 600, 'seconds');
      length = attack + hold;
    }
    const rawLevel = c.level ?? spec.level, rawVel = c.velocity ?? spec.velocity;
    if (rawLevel !== undefined) need(label, 'level', rawLevel, (v) => v >= 0, 'a linear level, 0 or more');
    if (rawVel !== undefined) span(label, 'velocity', rawVel, 0, 1);
    const entry = { at: c.at, length, level: min(1, (rawLevel ?? 1) * (rawVel ?? 1)) };
    const onset = c.onset ?? spec.onset, phonemes = c.phonemes ?? spec.phonemes, text = c.text ?? spec.text;
    if (onset !== undefined && (typeof onset !== 'string' || !onset.trim())) throw new TypeError(`${label}: onset must be a non-empty phoneme string, got ${String(onset)}`);
    if (onset !== undefined) entry.onset = onset;
    if (phonemes !== undefined) entry.phonemes = phonemes;
    else if (text !== undefined) entry.text = text;
    else {
      entry.formants = checkFormantCueValue(label, 'formants', spec.formants ?? c.formants ?? 'a');
      const rawTo = spec.to ?? c.to;
      if (rawTo !== undefined) entry.to = checkFormantCueValue(label, 'to', rawTo);
    }
    mapped.push(entry);
  }
  return speechTrack(mapped, opts);
}

function validateSignal(who, signal) {
  if (!(signal instanceof F32 || signal instanceof F64 || Array.isArray(signal))) {
    const got = signal === null ? 'null' : typeof signal === 'object' ? (signal.constructor && signal.constructor.name) || 'object' : String(signal);
    throw new RangeError(`${who}: signal must be a Float32Array, Float64Array or Array of finite samples, got ${got}`);
  }
  for (let i = 0; i < signal.length; i++) if (typeof signal[i] !== 'number' || !Number.isFinite(signal[i])) throw new RangeError(`${who}: signal[${i}] must be a finite number, got ${String(signal[i])}`);
}

function validateSr(who, sr) { span(who, 'sr', sr, 8000, 384000, 'a sample rate in hertz'); }

function butterworthSvf(x, sr, fc, mode, order) {
  const n = x.length, y = F64.from(x), damps = order === 4 ? [2 * cos(PI / 8), 2 * sin(PI / 8)] : [Math.SQRT2];
  for (const k of damps) {
    const flt = svfBox(fc, k, sr);
    for (let i = 0; i < n; i++) y[i] = mode === 'lp' ? flt.lpBp(y[i], 1, 0) : flt.hp(y[i]);
  }
  return y;
}

function lookaheadPeak(x, win) {
  const n = x.length, maxBuf = new F64(n), dqI = new Int32Array(n), dqV = new F64(n);
  for (let i = 0, h = 0, t = 0; i < n + win; i++) {
    if (i < n) { const a = abs(x[i]); while (t > h && dqV[t - 1] <= a) t--; dqI[t] = i; dqV[t++] = a; }
    const o = i - win;
    if (o >= 0) { while (h < t && dqI[h] < o - win) h++; maxBuf[o] = dqV[h]; }
  }
  const pf = new F64(n + 1), sm = new F64(n);
  for (let i = 0; i < n; i++) pf[i + 1] = pf[i] + maxBuf[i];
  for (let i = 0; i < n; i++) { const lo = max(0, i - win), hi = min(n - 1, i + win); sm[i] = (pf[hi + 1] - pf[lo]) / (hi - lo + 1); }
  return sm;
}

const VIRTUAL_BASS_MAX_GAIN = 6;

function virtualBass(signal, sr, opts = {}) {
  const who = 'virtualBass';
  validateSignal(who, signal); validateSr(who, sr); group(who, 'opts', opts);
  const { cutoff = 110, strength = 0.5 } = opts, maxCutoff = min(400, 0.2 * sr);
  span(who, 'cutoff', cutoff, 30, maxCutoff, 'a frequency in hertz'); span(who, 'strength', strength, 0, 1);
  const n = signal.length;
  if (!n || !strength) return F32.from(signal);
  let inPeak = 0, mean = 0;
  for (let i = 0; i < n; i++) { const v = signal[i]; mean += v; const a = abs(v); if (a > inPeak) inPeak = a; }
  if (!inPeak) return new F32(n);
  mean /= n;
  const low = butterworthSvf(butterworthSvf(F64.from(signal, (v) => v - mean), sr, 20, 'hp', 2), sr, cutoff, 'lp', 4);
  const atk = exp(-1 / (0.005 * sr)), rel = exp(-1 / (0.06 * sr)), raw = new F64(n);
  let env = 0, lowPower = 0;
  for (let i = 0; i < n; i++) {
    const v = low[i], a = abs(v);
    lowPower += v * v; env = a > env ? atk * env + (1 - atk) * a : rel * env + (1 - rel) * a;
    const u = tanh(v / max(env, 1e-4)), u2 = u * u;
    raw[i] = env * (0.65 * u2 + 0.45 * u2 * u + 0.25 * u2 * u2);
  }
  const lowRms = sqrt(lowPower / n), shaped = butterworthSvf(butterworthSvf(raw, sr, max(1.15 * cutoff, 80), 'hp', 4), sr, min(0.45 * sr, 4.5 * cutoff), 'lp', 2);
  let harmPower = 0;
  for (let i = 0; i < n; i++) harmPower += shaped[i] * shaped[i];
  const harmRms = sqrt(harmPower / n);
  const maxHarmGain = strength * VIRTUAL_BASS_MAX_GAIN;
  const harmGain = harmRms > 1e-12 && lowRms > 1e-12
    ? Math.min(maxHarmGain, (strength * 0.75 * lowRms) / harmRms)
    : 0;
  const summed = new F64(n), out = new F32(n);
  let sumPeak = 0;
  for (let i = 0; i < n; i++) { const y = signal[i] + harmGain * shaped[i]; summed[i] = y; const a = abs(y); if (a > sumPeak) sumPeak = a; }
  if (sumPeak <= inPeak) { for (let i = 0; i < n; i++) out[i] = summed[i]; }
  else {
    const envPeak = lookaheadPeak(summed, max(1, round(0.01 * sr)));
    for (let i = 0; i < n; i++) {
      const g = envPeak[i] > inPeak ? inPeak / envPeak[i] : 1;
      out[i] = summed[i] * g;
    }
  }
  return out;
}

function haasWidth(signal, sr, opts = {}) {
  const who = 'haasWidth';
  validateSignal(who, signal); validateSr(who, sr); group(who, 'opts', opts);
  const { delay = 0.012, width = 0.5, bassMono = 150, side = 1 } = opts, maxBM = min(1000, 0.45 * sr);
  span(who, 'delay', delay, 0, 0.04, 'seconds'); span(who, 'width', width, 0, 1);
  need(who, 'bassMono', bassMono, (v) => v === 0 || (v >= 20 && v <= maxBM), `0 or a frequency in hertz from 20 to ${maxBM}`);
  if (side !== 1 && side !== -1) throw new RangeError(`${who}: side must be 1 or -1, got ${String(side)}`);
  const n = signal.length, left = new F32(n), right = new F32(n);
  if (!n || !width) { for (let i = 0; i < n; i++) left[i] = right[i] = signal[i]; return { left, right }; }
  const sideSrc = bassMono > 0 ? butterworthSvf(signal, sr, bassMono, 'hp', 2) : signal, d = delay * sr, dInt = floor(d), frac = d - dInt;
  for (let i = 0; i < n; i++) {
    const idx = i - dInt, delayed = (idx >= 0 ? sideSrc[idx] : 0) + frac * ((idx > 0 ? sideSrc[idx - 1] : 0) - (idx >= 0 ? sideSrc[idx] : 0)), mid = signal[i];
    const haasSide = side * width * delayed;
    left[i] = mid + haasSide;
    right[i] = mid - haasSide;
  }
  return { left, right };
}

function decorrelate(signal, sr, R, name, opts = {}) {
  const who = typeof name === 'string' && name.length > 0 ? `decorrelate ${name}` : 'decorrelate';
  validateSignal(who, signal); validateSr(who, sr);
  if (typeof R !== 'function') throw new RangeError(`${who}: R must be a seeded random function, got ${String(R)}`);
  if (typeof name !== 'string' || !name.length) throw new RangeError('decorrelate: name must be a non-empty string');
  group(who, 'opts', opts);
  const { stages = 4, width = 0.7, bassMono = 150, spread = 0.012 } = opts, maxBM = min(1000, 0.45 * sr);
  need(who, 'stages', stages, (v) => Number.isInteger(v) && v >= 1 && v <= 8, 'a whole number from 1 to 8');
  span(who, 'width', width, 0, 1); span(who, 'spread', spread, 0.002, 0.04, 'seconds');
  need(who, 'bassMono', bassMono, (v) => v === 0 || (v >= 20 && v <= maxBM), `0 or a frequency in hertz from 20 to ${maxBM}`);
  const n = signal.length, left = new F32(n), right = new F32(n);
  if (!n || !width) { for (let i = 0; i < n; i++) left[i] = right[i] = signal[i]; return { left, right }; }
  const sideBuf = bassMono > 0 ? butterworthSvf(signal, sr, bassMono, 'hp', 2) : F64.from(signal), delays = [];
  for (let k = 0; k < stages; k++) {
    const baseSec = spread * (0.25 + 1.25 * (stages === 1 ? 0.5 : k / (stages - 1))) * (1 + 0.15 * (2 * R(name, 'decorrelate delay', k) - 1));
    let d = nextPrime(max(3, round(baseSec * sr)));
    while (delays.includes(d)) d = nextPrime(d + 2);
    delays.push(d);
    const mag = 0.45 + 0.27 * R(name, 'decorrelate gain', k), g = k % 2 === 0 ? mag : -mag, ring = new F64(d);
    for (let i = 0, p = 0; i < n; i++) { const dl = ring[p], v = sideBuf[i] - g * dl; sideBuf[i] = g * v + dl; ring[p] = v; p = p + 1 === d ? 0 : p + 1; }
  }
  for (let i = 0; i < n; i++) {
    const mid = signal[i];
    const decorSide = width * sideBuf[i];
    left[i] = mid + decorSide;
    right[i] = mid - decorSide;
  }
  return { left, right };
}

/** Sample kinematic speed `|dx/dt|` of `sampleFn(t)` over `0 .. duration` into `[[t, v], ...]`. */
function motionCurve(duration, dt, sampleFn, opts = {}) {
  const w = 'motionCurve';
  posMax(w, 'duration', duration, 600); posMax(w, 'dt', dt, duration);
  if (typeof sampleFn !== 'function') throw new TypeError(`${w}: sampleFn must be a function, got ${String(sampleFn)}`);
  group(w, 'opts', opts);
  const { max: mx = 'peak', scale = 1, smooth = 0, clamp = true } = opts;
  if (mx !== 'peak' && mx !== null) need(w, 'max', mx, (v) => v > 0, "'peak', null or a number above 0");
  need(w, 'scale', scale, (v) => v >= 0, '0 or more'); span(w, 'smooth', smooth, 0, 10, 'seconds'); boolReq(w, 'clamp', clamp);
  const ts = [], st = max(1, ceil(duration / dt - 1e-9));
  for (let k = 0; k < st; k++) ts.push(min(duration, k * dt));
  ts.push(duration);
  let dm = 0;
  const pos = ts.map((t, k) => {
    const r = sampleFn(t);
    if (typeof r === 'number') {
      if (!Number.isFinite(r)) throw new RangeError(`${w}: sampleFn(${t}) must be finite, got ${r}`);
      if (k && dm !== 1) throw new RangeError(`${w}: sampleFn(${t}) changed dimension from ${dm} to 1`);
      dm = 1; return [r];
    }
    if (Array.isArray(r) || r instanceof Float32Array || r instanceof F64) {
      if (!r.length) throw new RangeError(`${w}: sampleFn(${t}) returned an empty vector`);
      if (k && r.length !== dm) throw new RangeError(`${w}: sampleFn(${t}) changed dimension from ${dm} to ${r.length}`);
      dm = r.length;
      const v = new F64(dm);
      for (let d = 0; d < dm; d++) {
        if (typeof r[d] !== 'number' || !Number.isFinite(r[d])) throw new RangeError(`${w}: sampleFn(${t})[${d}] must be finite, got ${r[d]}`);
        v[d] = r[d];
      }
      return v;
    }
    throw new TypeError(`${w}: sampleFn(${t}) must return a finite number or vector, got ${String(r)}`);
  });
  const m = ts.length;
  let sp = new F64(m);
  for (let k = 0; k < m; k++) {
    const i0 = k ? k - 1 : 0, i1 = k < m - 1 ? k + 1 : m - 1, dT = ts[i1] - ts[i0];
    if (dT > 0) { let s = 0; for (let d = 0; d < dm; d++) s += (pos[i1][d] - pos[i0][d]) ** 2; sp[k] = sqrt(s) / dT; }
  }
  if (smooth > 0 && m > 1) {
    const a = exp(-dt / smooth), fw = new F64(m), bw = new F64(m);
    fw[0] = sp[0]; for (let k = 1; k < m; k++) fw[k] = a * fw[k - 1] + (1 - a) * sp[k];
    bw[m - 1] = fw[m - 1]; for (let k = m - 2; k >= 0; k--) bw[k] = a * bw[k + 1] + (1 - a) * fw[k];
    sp = bw;
  }
  let den = 1;
  {
    const max = mx;
  if (max === 'peak') {
    const pk = peakAbs(sp); den = pk > 1e-12 ? pk : 0;
  } else if (typeof max === 'number') den = max;
  }
  return ts.map((t, k) => {
    let v = den === 0 ? 0 : (sp[k] / den) * scale;
    if (v < 1e-12) v = 0;
    if (clamp && mx !== null) v = min(scale, max(0, v));
    return [t, v];
  });
}

/** Dispersive struck string, felt-hammered course or electro-mechanical tine. */
function struck(ctx, R, name, at, spec) {
  const w = `struck ${name}`, sr = ctx.sampleRate;
  group(w, 'spec', spec);
  const {
    pitch, inharmonicity = 0.00035, hardness = 0.45, velocity = 0.8, strings = 3, detune = 2.2,
    attack = 0.0018, decay = 2.2, afterDecay = decay * 2.6, bridge = 0.24, damp = 0.85,
    strikePos = 0.122, thump = 0.18, body = true, tine = 0, bark = 0, tremolo, length, release = 0.14,
    stereo = true, spread = 0.35, bend, vary = 0, level = 1,
  } = spec;
  need(w, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  span(w, 'pitch', pitch, 20, 0.42 * sr, 'a frequency in hertz'); span(w, 'inharmonicity', inharmonicity, 0, 0.05);
  need(w, 'strings', strings, (v) => Number.isInteger(v) && v >= 1 && v <= 3, 'a whole number from 1 to 3');
  span(w, 'detune', detune, 0, 50, 'cents'); span(w, 'attack', attack, 0.0003, 1, 'seconds');
  posMax(w, 'decay', decay, 30); posMax(w, 'afterDecay', afterDecay, 60);
  span(w, 'bridge', bridge, 0, 0.8); span(w, 'damp', damp, 0, 4); span(w, 'strikePos', strikePos, 0.04, 0.48);
  for (const [k, v] of [['hardness', hardness], ['velocity', velocity], ['thump', thump], ['tine', tine], ['bark', bark], ['spread', spread], ['vary', vary]]) span(w, k, v, 0, 1);
  boolReq(w, 'body', body); boolReq(w, 'stereo', stereo);
  if (length !== undefined) posMax(w, 'length', length, 60);
  need(w, 'release', release, (v) => v > 0.005 && v <= 10, 'seconds from 0.005 to 10');
  if (bend !== undefined) points(w, 'bend', bend, (v) => Math.abs(v) <= 12000, 'cents from -12000 to 12000');
  need(w, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');
  let tD = 0, tR = 4.5, tS = true;
  if (tremolo !== undefined) {
    group(w, 'tremolo', tremolo); ({ depth: tD, rate: tR = 4.5, stereo: tS = true } = tremolo);
    span(w, 'tremolo.depth', tD, 0, 1); posMax(w, 'tremolo.rate', tR, 30, 'hertz'); boolReq(w, 'tremolo.stereo', tS);
  }
  const vs = (k) => vary * (2 * R(name, 'struck vary', k) - 1), amp = level * velocity * 10 ** (0.12 * vs(1));
  const spanT = length !== undefined ? length + release : min(18, max(decay, bridge > 0 ? afterDecay : decay));
  const n = max(64, ceil((spanT + FADE) * sr));
  if (!amp) return renderedChannels(ctx, new F64(n), stereo ? new F64(n) : null, at, 0);
  const bC = 8 * vs(0), dSc = 1 + 0.14 * vs(2), bRat = 2 ** (bC / 1200), eh = min(1, max(0, hardness * (0.36 + 0.64 * velocity)));
  const fcH = pitch * (1.7 + 22 * eh ** 1.55), rPow = 1.4 - 0.55 * eh, atkN = max(1, round(attack * sr));
  const dmpN = length !== undefined ? round(length * sr) : n + 1, relR = FALL / (release * sr), dmpM = exp(-relR), nyq = 0.44 * sr;
  const bMul = bend ? F64.from({ length: n }, (_, i) => 2 ** ((bC + lerpPts(bend, i / sr)) / 1200)) : null;
  const mid = new F64(n), side = stereo ? new F64(n) : null;
  const c1 = detune * (0.75 + 0.35 * R(name, 'struck string', 0)), c2 = detune * (0.75 + 0.35 * R(name, 'struck string', 1)), cp = detune * (0.45 + 0.2 * R(name, 'struck string', 0));
  const sC = strings === 1 ? [0] : strings === 2 ? [-cp, cp] : [0, -c1, c2], sP = strings === 1 ? [0] : strings === 2 ? [-1, 1] : [0, -1, 1], sN = 1 / sqrt(strings);

  for (let m = 1; m <= 34; m++) {
    const stiffRatio = m * Math.sqrt(1 + inharmonicity * m * m);
    const fB = pitch * stiffRatio;
    if (fB * bRat >= nyq) break;
    const aM = (m ** -0.62) * (0.22 + 0.78 * abs(sin(PI * m * strikePos))) * (1 + (fB / fcH) ** 2) ** -rPow * (1 + 0.08 * (2 * R(name, 'struck partial', m) - 1) * vary);
    if (aM < 8e-5) continue;
    const st1 = exp(-FALL / max(1, (decay * dSc / m ** damp) * sr)), st2 = exp(-FALL / max(1, (afterDecay * dSc / m ** (0.68 * damp)) * sr));
    const bShare = bridge * m ** -0.35;
    const sAmt = side && fB > 150 ? spread * 0.42 * min(1, (fB - 150) / 500) : 0;
    for (let u = 0; u < strings; u++) {
      const fS = fB * 2 ** (sC[u] / 1200);
      if (fS * bRat >= nyq) continue;
      let ph = m === 1 ? 0 : TAU * R(name, 'struck phase', m * 4 + u);
      const w0 = (TAU * fS) / sr, dP = w0 * bRat, pS = sAmt * sP[u];
      let e1 = (1 - bShare) * aM * sN, e2 = bShare * aM * sN, dm = 1;
      for (let i = 0; i < n; i++) {
        const es = e1 + e2;
        if (es * dm < 2e-6 && i > atkN) break;
        const v = (i < atkN ? 0.5 - 0.5 * cos((PI * i) / atkN) : 1) * es * dm * sin(ph);
        mid[i] += v; if (side && pS) side[i] += pS * v;
        ph += bMul ? w0 * bMul[i] : dP; e1 *= st1; e2 *= st2; if (i >= dmpN) dm *= dmpM;
      }
    }
  }
  if (bark > 0) {
    const gB = 1 + 2.8 * bark * (0.35 + 0.65 * velocity), iB = 1 / tanh(gB), as = 0.14 * bark * velocity;
    for (let i = 0; i < n; i++) mid[i] = (tanh(gB * (mid[i] + as * mid[i] * mid[i])) - 0.25 * tanh(gB * as * mid[i] * mid[i])) * iB;
  }
  if (tine > 0) {
    for (const [r, ra, td] of [[6.27, 0.34, 0.42], [11.85, 0.11 * eh, 0.18]]) {
      const ft = pitch * r * bRat;
      if (ft >= nyq) continue;
      const st = exp(-FALL / (max(0.06, decay * td) * sr)), dP = (TAU * ft) / sr;
      for (let i = 0, ph = 0, e = tine * ra * (0.4 + 0.6 * velocity); i < n && e > 2e-6; i++, ph += dP, e *= st) {
        mid[i] += (i < atkN ? i / atkN : 1) * e * (i >= dmpN ? exp(-relR * (i - dmpN)) : 1) * sin(ph);
      }
    }
  }
  if (thump > 0) {
    const kL = min(n, round(0.09 * sr)), pN = max(4, round((0.0045 - 0.0024 * eh) * sr)), ex = cosPulse(kL, pN);
    for (let i = 0; i < min(kL, pN); i++) ex[i] *= 0.9 + 0.1 * (2 * R(name, 'struck knock', i) - 1);
    const wd = ringing(ex, sr, [[96, 0.026, 1], [205, 0.016, 0.55], [430, 0.009, 0.24 * (0.4 + 0.6 * eh)]]);
    const aLp = exp((-TAU * min(0.4 * sr, 480 + 950 * eh)) / sr);
    for (let i = 0, lp = 0; i < kL; i++) { lp = (1 - aLp) * wd[i] + aLp * lp; wd[i] = lp; }
    const wP = peakAbs(wd, kL), mP = peakAbs(mid, min(n, round(0.08 * sr))), g = wP > 0 && mP > 0 ? (thump * 0.28 * mP) / wP : 0;
    for (let i = 0; i < kL; i++) mid[i] += g * wd[i];
  }
  if (body) {
    const bd = ringing(mid, sr, [[118, 0.032, 0.28], [252, 0.022, 0.22], [540, 0.014, 0.14]]);
    const yP = peakAbs(mid), bP = peakAbs(bd), g = bP > 0 && yP > 0 ? (0.18 * yP) / bP : 0;
    for (let i = 0; i < n; i++) mid[i] = 0.88 * mid[i] + g * bd[i];
  }
  dcBlock(mid, sr);
  if (!stereo) return renderedChannels(ctx, mid, null, at, amp);
  dcBlock(side, sr);
  const l = new F64(n), r = new F64(n), tp0 = TAU * R(name, 'struck trem', 0);
  for (let i = 0; i < n; i++) {
    let lv = mid[i] + side[i], rv = mid[i] - side[i];
    if (tD > 0) { const m = sin(tp0 + (TAU * tR * i) / sr); lv *= 1 - 0.5 * tD * (1 - m); rv *= 1 - 0.5 * tD * (1 - (tS ? -m : m)); }
    l[i] = lv; r[i] = rv;
  }
  return renderedChannels(ctx, l, r, at, amp);
}

/** Band-limited polyBLEP subtractive synthesizer with ZDF 2/4-pole resonant filter. */
function subtractive(ctx, R, name, at, spec) {
  const w = `subtractive ${name}`, sr = ctx.sampleRate;
  group(w, 'spec', spec);
  const {
    pitch, wave = 'saw', duty = 0.5, pwm = 0, pwmRate = 1.2, unison = 1, detune = 12,
    spread = unison > 1 ? 0.5 : 0, stereo = unison > 1 && spread > 0, sub = 0, noise: breath = 0,
    filterType = 'lowpass', poles = 4, cutoff = 1200, q = 1.2, envAmount = 2.2, keyTrack = 0.5,
    velTrack = 0.55, filterEnv = {}, drive = 0.08, formant: bellF,
    attack = 0.01, decay = 0.25, sustain = 0.65, hold = 0.35, release = 0.22,
    length, bend, vibrato, velocity = 0.8, vary = 0, level = 1,
  } = spec;
  need(w, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  span(w, 'pitch', pitch, 20, 0.42 * sr, 'a frequency in hertz');
  if (!['saw', 'pulse', 'triangle', 'sine'].includes(wave)) throw new RangeError(`${w}: wave must be saw, pulse, triangle or sine, got ${String(wave)}`);
  span(w, 'duty', duty, 0.05, 0.95); span(w, 'pwm', pwm, 0, 0.42); posMax(w, 'pwmRate', pwmRate, 30, 'hertz');
  need(w, 'unison', unison, (v) => Number.isInteger(v) && v >= 1 && v <= 7, 'a whole number from 1 to 7');
  span(w, 'detune', detune, 0, 100, 'cents'); boolReq(w, 'stereo', stereo); span(w, 'noise', breath, 0, 0.5);
  if (!['lowpass', 'bandpass', 'highpass'].includes(filterType)) throw new RangeError(`${w}: filterType must be lowpass, bandpass or highpass, got ${String(filterType)}`);
  if (poles !== 2 && poles !== 4) throw new RangeError(`${w}: poles must be 2 or 4, got ${String(poles)}`);
  need(w, 'cutoff', cutoff, (v) => v >= 20 && v < 0.46 * sr, 'a frequency in hertz from 20 to 0.46 of the sample rate');
  span(w, 'q', q, 0.5, 18); span(w, 'envAmount', envAmount, -6, 6, 'octaves');
  group(w, 'filterEnv', filterEnv);
  const { attack: fA = 0.008, decay: fD = 0.28, sustain: fS = 0.2, release: fR = release } = filterEnv;
  for (const [k, v, hi] of [['filterEnv.attack', fA, 10], ['filterEnv.decay', fD, 30], ['filterEnv.release', fR, 30], ['attack', attack, 10], ['decay', decay, 30], ['release', release, 30]]) posMax(w, k, v, hi);
  for (const [k, v] of [['spread', spread], ['sub', sub], ['keyTrack', keyTrack], ['velTrack', velTrack], ['filterEnv.sustain', fS], ['drive', drive], ['sustain', sustain], ['velocity', velocity], ['vary', vary]]) span(w, k, v, 0, 1);
  span(w, 'hold', hold, 0, 600, 'seconds');
  if (length !== undefined) posMax(w, 'length', length, 600);
  if (bend !== undefined) points(w, 'bend', bend, (v) => Math.abs(v) <= 12000, 'cents from -12000 to 12000');
  let vD = 0, vR = 5, vDl = 0, vRs = 0.25;
  if (vibrato !== undefined) {
    group(w, 'vibrato', vibrato); ({ depth: vD, rate: vR = 5, delay: vDl = 0, rise: vRs = 0.25 } = vibrato);
    span(w, 'vibrato.depth', vD, 0, 1200, 'cents'); posMax(w, 'vibrato.rate', vR, 20, 'hertz');
    need(w, 'vibrato.delay', vDl, (v) => v >= 0, 'seconds, 0 or more'); need(w, 'vibrato.rise', vRs, (v) => v > 0, 'seconds above 0');
  }
  let pks = null;
  if (bellF !== undefined) {
    const ls = Array.isArray(bellF) && typeof bellF[0] === 'number' ? [bellF] : bellF;
    if (!Array.isArray(ls) || !ls.length) throw new RangeError(`${w}: formant must be [hz, q, gainDb] or a list of them`);
    pks = ls.map((e, i) => {
      if (!Array.isArray(e) || e.length < 2) throw new RangeError(`${w}: formant ${i} must be [hz, q, gainDb]`);
      need(w, `formant ${i} hz`, e[0], (v) => v >= 60 && v < 0.45 * sr, 'hertz from 60 to 0.45 of the sample rate');
      span(w, `formant ${i} q`, e[1], 0.4, 20); const gDb = e[2] ?? 4; span(w, `formant ${i} gainDb`, gDb, -18, 18, 'dB');
      return [e[0], e[1], gDb];
    });
  }
  need(w, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');

  const vs = (k) => vary * (2 * R(name, 'sub vary', k) - 1), amp = level * velocity * 10 ** (0.12 * vs(1));
  const gSec = length !== undefined ? max(attack, length) : attack + (sustain > 0 ? decay + hold : decay);
  const n = max(64, ceil((gSec + (sustain > 0 || length !== undefined ? release : 0) + FADE) * sr));
  if (!amp) return renderedChannels(ctx, new F64(n), stereo ? new F64(n) : null, at, 0);

  const bC = 10 * vs(0), eVb = vR * (1 + 0.08 * vs(2)), pw0 = TAU * R(name, 'sub pwm', 0);
  const phs = new F64(unison), tri = new F64(unison), dts = new F64(unison), pns = new F64(unison);
  for (let u = 0; u < unison; u++) {
    const p = unison === 1 ? 0 : (2 * u) / (unison - 1) - 1;
    dts[u] = p * detune * (1 + 0.06 * (2 * R(name, 'sub detune', u) - 1));
    phs[u] = unison === 1 ? 0 : R(name, 'sub phase', u); pns[u] = p;
  }
  const uN = 1 / sqrt(unison + (sub > 0 ? sub * sub : 0));
  const adsr = (t, a, d, s, r) => {
    if (t < a) return 0.5 - 0.5 * cos((PI * t) / a);
    const tg = s > 0 ? s : QUIET;
    if (t <= gSec) { const u = (t - a) / d; return u >= 1 ? tg : tg + (1 - tg) * exp(-4.5 * u); }
    const g0 = gSec < a ? 0.5 - 0.5 * cos((PI * gSec) / a) : (s > 0 ? s + (1 - s) * exp((-4.5 * (gSec - a)) / d) : QUIET);
    return g0 * exp((-FALL * (t - gSec)) / r);
  };
  const mid = new F64(n), side = stereo ? new F64(n) : null, sAmt = side ? spread * 0.65 * min(1, max(0, (pitch - 90) / 180)) : 0, pnk = pinkGen();
  let sPh = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, vb = vD > 0 && t > vDl ? vD * min(1, (t - vDl) / vRs) * sin(TAU * eVb * (t - vDl)) : 0;
    const fC = min(0.44 * sr, max(18, pitch * 2 ** ((bC + (bend ? lerpPts(bend, t) : 0) + vb) / 1200)));
    const cd = pwm > 0 ? min(0.95, max(0.05, duty + pwm * sin(pw0 + TAU * pwmRate * t))) : duty;
    let mS = 0, sS = 0;
    for (let u = 0; u < unison; u++) {
      const dt = min(0.46 * sr, fC * 2 ** (dts[u] / 1200)) / sr, ph = phs[u];
      let v;
      if (wave === 'saw') v = (2 * ph - 1) - polyBlep(ph, dt);
      else if (wave === 'pulse') v = (ph < cd ? 1 : -1) - (2 * cd - 1) + polyBlep(ph, dt) - polyBlep((ph + 1 - cd) % 1, dt);
      else if (wave === 'triangle') { tri[u] = 0.9992 * tri[u] + 4 * dt * ((ph < 0.5 ? 1 : -1) + polyBlep(ph, dt) - polyBlep((ph + 0.5) % 1, dt)); v = tri[u]; }
      else v = sin(TAU * ph);
      phs[u] = (ph + dt) % 1; mS += v; if (side) sS += pns[u] * v;
    }
    if (sub > 0) { mS += sub * sin(TAU * sPh); sPh = (sPh + (0.5 * fC) / sr) % 1; }
    if (breath > 0) mS += breath * 0.22 * pnk(2 * R(name, 'sub breath', i) - 1);
    mid[i] = mS * uN; if (side) side[i] = sS * uN * sAmt;
  }
  const baseCut = cutoff * (pitch / 261.6256) ** keyTrack * 2 ** (velTrack * (velocity - 0.5) * 1.6), kD = 1 / q, stg = poles === 4 ? 2 : 1;
  for (const arr of side ? [mid, side] : [mid]) {
    const ic1 = new F64(stg), ic2 = new F64(stg);
    let a1 = 0, a2 = 0, a3 = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 7) === 0) {
        const fEnv = adsr(i / sr, fA, fD, fS, fR);
        const fc = Math.min(0.45 * sr, Math.max(20, baseCut * 2 ** (envAmount * fEnv)));
        [a1, a2, a3] = svfCoeffs(fc, kD, sr);
      }
      let x = arr[i];
      for (let st = 0; st < stg; st++) {
        const s1 = q > 2.2 ? tanh(ic1[st] * 0.85) / 0.85 : ic1[st], v3 = x - ic2[st];
        const v1 = a1 * s1 + a2 * v3, v2 = ic2[st] + a2 * s1 + a3 * v3;
        ic1[st] = 2 * v1 - s1; ic2[st] = 2 * v2 - ic2[st];
        x = filterType === 'lowpass' ? v2 : filterType === 'bandpass' ? kD * v1 : x - kD * v1 - v2;
      }
      arr[i] = x;
    }
    for (const [f0, pq, gDb] of pks || []) {
      const A = 10 ** (gDb / 40), w0 = (TAU * f0) / sr, al = sin(w0) / (2 * pq), cw = cos(w0), a0 = 1 + al / A;
      const b0 = (1 + al * A) / a0, b1 = (-2 * cw) / a0, b2 = (1 - al * A) / a0, a2 = (1 - al / A) / a0;
      for (let i = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0; i < n; i++) {
        const x = arr[i], y = b0 * x + b1 * x1 + b2 * x2 - b1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; arr[i] = y;
      }
    }
  }
  for (let i = 0; i < n; i++) { const e = adsr(i / sr, attack, decay, sustain, release); mid[i] *= e; if (side) side[i] *= e; }
  if (!stereo) return renderedChannels(ctx, driveDc(mid, drive, sr), null, at, amp);
  const l = new F64(n), r = new F64(n);
  for (let i = 0; i < n; i++) { l[i] = mid[i] + side[i]; r[i] = mid[i] - side[i]; }
  const pk = max(peakAbs(l), peakAbs(r));
  if (drive > 0 && pk > 0) { for (let i = 0; i < n; i++) { l[i] /= pk; r[i] /= pk; } saturate4x(l, drive); saturate4x(r, drive); }
  return renderedChannels(ctx, dcBlock(l, sr), dcBlock(r, sr), at, amp);
}

const HAT_RATIOS = [1, 1.342, 1.653, 1.952, 2.356, 2.793];

/** Multi-layer drum kit synthesiser (`kind`: `'kick'`, `'snare'`, `'hat'`). */
function drum(ctx, R, name, at, spec) {
  const w = `drum ${name}`, sr = ctx.sampleRate;
  group(w, 'spec', spec);
  const { kind, open = 0 } = spec;
  if (!['kick', 'snare', 'hat'].includes(kind)) throw new RangeError(`${w}: kind must be 'kick', 'snare' or 'hat', got ${String(kind)}`);
  span(w, 'open', open, 0, 1);
  const defPitch = kind === 'kick' ? 52 : kind === 'snare' ? 185 : 4200;
  const defDecay = kind === 'kick' ? 0.38 : kind === 'snare' ? 0.22 : 0.065 + 0.38 * open;
  const defDrive = kind === 'kick' ? 0.22 : kind === 'snare' ? 0.1 : 0.04;
  const { pitch = defPitch, decay = defDecay, tone = 0.5, velocity = 0.85, punch = 0.65, click = 0.32, snap = 0.55, wires = 0.6, drive = defDrive, vary = 0, level = 1 } = spec;
  need(w, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later');
  const pb = kind === 'kick' ? [22, 420] : kind === 'snare' ? [60, 1400] : [200, 0.44 * sr];
  span(w, 'pitch', pitch, pb[0], pb[1], 'a frequency in hertz'); span(w, 'decay', decay, 0.015, 8, 'seconds');
  for (const [k, v] of [['tone', tone], ['velocity', velocity], ['punch', punch], ['click', click], ['snap', snap], ['wires', wires], ['drive', drive], ['vary', vary]]) span(w, k, v, 0, 1);
  need(w, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');

  const vs = (k) => vary * (2 * R(name, 'drum vary', k) - 1), f0 = pitch * 2 ** ((14 * vs(0)) / 1200), dec = decay * (1 + 0.14 * vs(1));
  const amp = level * velocity * 10 ** (0.1 * vs(2)), fTail = min(FADE, max(0.012, dec * 0.35)), n = max(64, ceil((dec + fTail) * sr)), y = new F64(n);
  if (!amp) return renderedChannels(ctx, y, null, at, 0, fTail);
  const et = min(1, max(0, tone * (0.45 + 0.55 * velocity)));

  if (kind === 'kick') {
    const rN = max(1, round(0.0012 * sr));
    for (let i = 0, p1 = 0, p2 = 0; i < n; i++) {
      const t = i / sr, hz = min(0.42 * sr, f0 * (1 + (2.1 + 3.6 * punch) * exp(-t / 0.0068) + (0.55 + 0.85 * punch) * exp(-t / 0.042)));
      y[i] = (i < rN ? i / rN : 1) * exp((-FALL * t) / dec) * sin(p1) + 0.16 * exp((-FALL * t) / min(dec * 0.25, 0.055)) * sin(p2);
      p1 += (TAU * hz) / sr; p2 += (TAU * min(0.44 * sr, 1.593 * hz)) / sr;
    }
    if (click > 0) {
      const cL = min(n, round(0.022 * sr)), pL = max(3, round(0.0022 * sr)), ex = cosPulse(cL, pL), fb = 750 + 2400 * et;
      for (let i = 0; i < min(cL, pL); i++) ex[i] *= 0.85 + 0.15 * (2 * R(name, 'kick beater', i) - 1);
      mixRing(y, ex, sr, [[fb, 0.006, 1], [fb * 0.48, 0.011, 0.65]], click * 0.45 * (0.4 + 0.6 * velocity));
    }
  } else if (kind === 'snare') {
    const hd = min(dec * 0.78, 0.22);
    for (let i = 0, p1 = 0, p2 = 0, p3 = 0; i < n; i++) {
      const t = i / sr, b = 1 + 0.34 * exp(-t / 0.0085);
      y[i] = 0.72 * exp((-FALL * t) / hd) * sin(p1) + 0.36 * exp((-FALL * t) / (hd * 0.62)) * sin(p2) + 0.2 * exp((-FALL * t) / (hd * 0.42)) * sin(p3);
      p1 += (TAU * min(0.44 * sr, f0 * b)) / sr; p2 += (TAU * min(0.44 * sr, f0 * 1.593 * b)) / sr; p3 += (TAU * min(0.44 * sr, f0 * 2.136 * b)) / sr;
    }
    if (snap > 0) mixRing(y, cosPulse(min(n, round(0.025 * sr)), max(2, round(0.0014 * sr))), sr, [[min(0.42 * sr, f0 * 2.75), 0.014, 1], [1950 + 1400 * et, 0.005, 0.75]], snap * 0.52);
    if (wires > 0) {
      const pnk = pinkGen(), rt = new F64(n), wR = max(1, round(0.003 * sr));
      const f1 = svfBox(min(0.42 * sr, 1450 + 700 * et), 0.9, sr), f2 = svfBox(min(0.42 * sr, 4200 + 2600 * et), 0.75, sr), aT = exp((-TAU * min(0.43 * sr, 7200 + 4200 * et)) / sr);
      for (let i = 0, lp = 0; i < n; i++) {
        const pk = pnk(2 * R(name, 'snare wire', i) - 1);
        lp = (1 - aT) * (0.58 * f1.bp(pk) + 0.42 * f2.bp(pk)) + aT * lp;
        rt[i] = lp * (i < wR ? i / wR : 1) * exp((-FALL * (i / sr)) / dec) * (1 + 0.35 * abs(y[i]));
      }
      const rP = peakAbs(rt), g = rP > 0 ? (wires * 0.68) / rP : 0;
      for (let i = 0; i < n; i++) y[i] += g * rt[i];
    }
  } else {
    const bHz = min(0.14 * sr, max(200, f0 * 0.42));
    const ph = F64.from({ length: 6 }, (_, k) => TAU * R(name, 'hat phase', k));
    const dPh = F64.from({ length: 6 }, (_, k) => (TAU * min(0.44 * sr, bHz * HAT_RATIOS[k] * (1 + 0.012 * (2 * R(name, 'hat ratio', k) - 1)))) / sr);
    const fHp = svfBox(min(0.38 * sr, 2400 + 2000 * (1 - open) + 1200 * et), 1.1, sr), fAir = svfBox(min(0.42 * sr, 6800 + 3600 * et), 0.85, sr);
    const aS = exp((-TAU * min(0.44 * sr, 10500 + 3000 * et)) / sr), rN = max(2, round(0.0022 * sr));
    for (let i = 0, p0 = 0, p1 = 0, lp = 0; i < n; i++) {
      const t = i / sr;
      for (let k = 0; k < 6; k++) ph[k] += dPh[k];
      const m0 = sin(ph[0] + 0.85 * sin(ph[3])), m1 = sin(ph[1] + 0.75 * sin(ph[4])), m2 = sin(ph[2] + 0.65 * sin(ph[5]));
      const wn = 2 * R(name, 'hat air', i) - 1; p0 = 0.963 * p0 + 0.2965164 * wn; p1 = 0.57 * p1 + 1.0526913 * wn;
      lp = (1 - aS) * (0.55 * fHp.hp(0.38 * (m0 + m1 + m2) + 0.18 * (m0 * m1 + m1 * m2)) + 0.45 * fAir.bp(p0 + p1 + 0.1848 * wn)) + aS * lp;
      y[i] = lp * (i < rN ? 0.5 - 0.5 * cos((PI * i) / rN) : 1) * (0.45 * exp((-FALL * t) / min(dec, 0.032 + 0.04 * open)) + 0.55 * exp((-FALL * t) / dec));
    }
    if (click > 0) mixRing(y, cosPulse(min(n, round(0.012 * sr)), max(4, round(0.0024 * sr))), sr, [[min(0.42 * sr, 1850 + 1150 * et), 0.006, 1]], click * 0.28, round(0.02 * sr));
  }
  return renderedChannels(ctx, driveDc(y, drive, sr), null, at, amp, fTail);
}

/** Broadband stereo/mono natural textures (`kind`: `'rain'`, `'water'`, `'air'`, `'ember'`). */
function texture(ctx, R, name, at, spec) {
  const w = `texture ${name}`, sr = ctx.sampleRate;
  group(w, 'spec', spec);
  const { kind, length } = spec;
  if (!['rain', 'water', 'air', 'ember'].includes(kind)) throw new RangeError(`${w}: kind must be 'rain', 'water', 'air' or 'ember', got ${String(kind)}`);
  need(w, 'at', at, (v) => v >= 0, 'a time in seconds, 0 or later'); span(w, 'length', length, FADE, 600, 'seconds');
  const { intensity = 0.5, rate, colour = kind === 'rain' ? 1350 : kind === 'water' ? 680 : kind === 'air' ? 380 : 950, tone = 0.5, stereo = true, fade = min(0.25, length * 0.2), level = 1 } = spec;
  const intAt = curveOf(w, 'intensity', intensity, 1, 'from 0 to 1'), rateFn = rate === undefined ? null : curveOf(w, 'rate', rate, 2000, 'events a second from 0 to 2000');
  need(w, 'colour', colour, (v) => v >= 40 && v < 0.44 * sr, 'a frequency in hertz from 40 to 0.44 of the sample rate');
  span(w, 'tone', tone, 0, 1); boolReq(w, 'stereo', stereo); span(w, 'fade', fade, 0, length / 2, 'seconds'); need(w, 'level', level, (v) => v >= 0, 'a linear level, 0 or more');

  const n = ceil(length * sr), chs = Array.from({ length: stereo ? 2 : 1 }, () => new F64(n));
  const fN = round(fade * sr), eFN = min(n, max(fN, ceil(min(FADE, length * 0.25) * sr)));
  const iEnv = F64.from({ length: n }, (_, i) => intAt(i / sr)), mInt = peakAbs(iEnv);
  if (!level || !mInt) return renderedChannels(ctx, chs[0], stereo ? chs[1] : null, at, 0, eFN / sr);

  const aT = exp((-TAU * min(0.43 * sr, kind === 'rain' ? 4200 + 4800 * tone : kind === 'water' ? 2400 + 3400 * tone : kind === 'air' ? 900 + 1800 * tone : 1600 + 2200 * tone)) / sr);
  const bW = kind === 'ember' ? 0.28 : kind === 'rain' ? 0.58 : kind === 'water' ? 0.68 : 1, kW = kind === 'air' ? 1.35 : 1.15;
  for (let c = 0; c < chs.length; c++) {
    const dst = chs[c], key = c === 0 ? 'tex bed L' : 'tex bed R', pnk = pinkGen(), fa = svfBox(colour, kW, sr), fb = svfBox(colour, kW, sr);
    for (let i = 0, br = 0, p0 = 0, lp = 0, sw = 1; i < n; i++) {
      if ((i & 31) === 0) {
        const t = i / sr, w1 = 2 * noise2(R, t * (kind === 'water' ? 0.85 : 0.35), c * 2, `${name} tex drift`) - 1, w2 = 2 * noise2(R, t * (kind === 'water' ? 1.9 : 0.6), c * 2 + 1, `${name} tex drift`) - 1;
        fa.tune(min(0.42 * sr, max(40, colour * 0.55 * 2 ** (0.45 * w1))));
        fb.tune(min(0.42 * sr, max(70, colour * (kind === 'air' ? 1.15 : 1.75) * 2 ** (0.55 * w2 + 0.4 * (tone - 0.5)))));
        sw = 0.82 + 0.28 * (0.5 + 0.5 * w1);
      }
      const wn = 2 * R(name, key, i) - 1;
      let b;
      if (kind === 'air' || kind === 'ember') { br = 0.994 * br + 0.105 * wn; p0 = 0.963 * p0 + 0.2965164 * wn; b = 0.72 * br + 0.28 * p0; }
      else b = pnk(wn);
      lp = (1 - aT) * (kind === 'air' ? fa.lpBp(b, 0.65, 0) + 0.35 * fb.bp(b) : 0.52 * fa.bp(b) + 0.48 * fb.bp(b)) + aT * lp;
      dst[i] = bW * sw * lp * (iEnv[i] ** 0.85);
    }
  }
  if (kind !== 'air') {
    const bR = kind === 'rain' ? 110 : kind === 'water' ? 28 : 16, rP = pinkGen();
    const res = F64.from({ length: sr }, (_, i) => rP(2 * R(name, 'tex event noise', i) - 1) * 0.45), st = max(1, ceil(length / 0.01));
    const dist = density(Array.from({ length: st + 1 }, (_, k) => { const t = min(length, (k * length) / st), iv = intAt(t); return [t, rateFn ? rateFn(t) : bR * (0.15 + 1.35 * iv ** 1.2) * (iv > 0 ? 1 : 0)]; }), length);
    const cnt = min(round(dist.total), ceil(length * 2000)), eW = kind === 'rain' ? 0.52 : kind === 'water' ? 0.46 : 0.85, kE = kind === 'water' ? 0.95 : 1.15;
    for (let e = 0; e < cnt; e++) {
      const u0 = R(name, 'tex ev', 5 * e), u1 = R(name, 'tex ev', 5 * e + 1), u2 = R(name, 'tex ev', 5 * e + 2), u3 = R(name, 'tex ev', 5 * e + 3), u4 = R(name, 'tex ev', 5 * e + 4);
      const s0 = min(n - 8, max(0, floor(dist.at(u0) * sr))), loc = iEnv[s0];
      if (loc <= 0) continue;
      const dur = kind === 'rain' ? 0.0035 + 0.0075 * u1 ** 1.5 : kind === 'water' ? 0.014 + 0.032 * u1 : 0.0012 + 0.0038 * u1 ** 2;
      const eL = min(n - s0, max(6, round(dur * sr))), rL = max(2, round((kind === 'water' ? 0.28 : 0.14) * eL));
      const fE = min(0.38 * sr, kind === 'rain' ? (380 + 2100 * u2) * (0.75 + 0.5 * tone) : kind === 'water' ? (240 + 1150 * u2) * (0.8 + 0.45 * tone) : (520 + 2200 * u2) * (0.75 + 0.5 * tone));
      const flt = svfBox(fE, kE, sr), off = floor(u4 * sr), amp = eW * loc * (0.22 + 0.78 * u1 ** 1.2);
      const ang = (PI / 2) * (0.12 + 0.76 * u3), gL = stereo ? cos(ang) : 1, gR = stereo ? sin(ang) : 0;
      for (let m = -12; m < eL; m++) {
        const y = flt.bp(res[(off + m + sr) % sr]);
        if (m >= 0) { const s = amp * (m < rL ? 0.5 - 0.5 * cos((PI * m) / rL) : 1) * exp((-4.8 * m) / eL) * y; chs[0][s0 + m] += gL * s; if (stereo) chs[1][s0 + m] += gR * s; }
      }
    }
  }
  for (const d of chs) { dcBlock(d, sr); for (let i = 0; i < fN; i++) d[i] *= 0.5 - 0.5 * cos((PI * i) / fN); }
  return renderedChannels(ctx, chs[0], stereo ? chs[1] : null, at, level * mInt, eFN / sr);
}

module.exports = {
  sumInto, voice, ambience, room, reverb, pluck, struck, subtractive, formant, formantVisemes, bowed, reed,
  hertz, ducking, duck, modes, impact, drum, shaker, friction, bubble, wind, texture, chip, spatial, foley, motionCurve, scoreCurves,
  virtualBass, haasWidth, decorrelate,
};
