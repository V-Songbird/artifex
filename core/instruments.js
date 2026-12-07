// Acoustic and synthesised voices a score calls by name, each built from how
// the thing makes its sound: which partials a bar, a string or a pipe has, how
// it is started, how it dies, what moves while it sounds. Each is a recipe for
// `voice`, `pluck`, `struck`, `subtractive`, `drum`, `formant`, `bowed` or
// `reed` of core/sound.js, so a piece can take one and change it.
//
// Nothing here knows what kind of art a piece makes.
'use strict';

const { voice, pluck, struck, subtractive, drum, formant, bowed, reed } = require('./sound.js');

// Cents between two partials that beat `hz` times a second at `pitch`.
const beat = (pitch, hz) => 1200 * Math.log2(1 + hz / pitch);

const RECIPES = {
  // A steel plate over a tuned box: the box keeps the fundamental and little
  // else of the plate's own inharmonic modes; a hard, small hammer.
  celesta: ({ pitch, length }) => ({ pitch, partials: [[1, 1], [2, 0.16], [2.76, 0.1], [5.4, 0.05]], attack: 0.002, hold: 0, decay: 1.1 * length, damp: 1.1,
    strike: { colour: Math.min(9000, pitch * 6), length: 0.012, level: 0.18 } }),
  // An aluminium bar cut so its modes sit at 1, 4 and 10; it rings long, and
  // the turning discs in its pipes make it swell and fade about five times a
  // second, drawn here as two partials that beat.
  vibraphone: ({ pitch, length }) => ({ pitch, partials: [[1, 1], [4, 0.22], [10, 0.06]], attack: 0.003, hold: 0, decay: 3.2 * length, damp: 0.7,
    detune: beat(pitch, 5.2), strike: { colour: Math.min(7000, pitch * 4), length: 0.015, level: 0.12 } }),
  // A rosewood bar, tuned 1, 4 and about 9.2, over a pipe: wood loses its
  // highs at once and its fundamental soon; a soft mallet.
  marimba: ({ pitch, length }) => ({ pitch, partials: [[1, 1], [4, 0.2], [9.2, 0.05]], attack: 0.003, hold: 0, decay: 0.55 * length, damp: 1.6,
    strike: { colour: Math.min(3500, pitch * 3), length: 0.02, level: 0.22 } }),
  // Many bowed strings on one note: a string's partials fall as one over
  // their number; a bow starts it slowly; no two players agree to the cent,
  // and each lets the pitch swing once the note has settled.
  strings: ({ pitch, length }) => ({ pitch, partials: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, 1 / n]), attack: 0.22, hold: Math.max(0, length - 0.5), decay: 0.6, damp: 0.5,
    detune: 9, vibrato: { depth: 14, rate: 5.4, delay: 0.25, rise: 0.4 }, tail: { level: 0.05, colour: Math.min(9000, pitch * 8), length: 0.3 } }),
  // A pipe blown across its edge: few partials, the first far the strongest;
  // the breath is heard with it, and a short hiss an octave up starts it.
  flute: ({ pitch, length }) => ({ pitch, partials: [[1, 1], [2, 0.28], [3, 0.1], [4, 0.04]], attack: 0.07, hold: Math.max(0, length - 0.25), decay: 0.22, damp: 0.3,
    vibrato: { depth: 9, rate: 4.8, delay: 0.3, rise: 0.4 }, strike: { colour: pitch * 2, length: 0.05, level: 0.16 },
    tail: { level: 0.2, colour: Math.min(8000, pitch * 3), rise: 0.06, length: Math.max(0.1, length) } }),
  // Wires swept over a drum skin: nearly all noise, a swish that rises and
  // falls, over a faint thud of the head's first two modes.
  brush: ({ length }) => ({ pitch: 190, partials: [[1, 0.25], [1.59, 0.15]], attack: 0.004, hold: 0, decay: 0.12, damp: 1,
    strike: { colour: 4500, length: 0.1 * length, level: 0.35 }, tail: { level: 0.6, colour: 5200, rise: 0.03 * length, length: 0.2 * length } }),
  // A wooden box struck on its face: a low thump from the air inside, the
  // plate's own modes above it, and a slap of loose wires.
  cajon: () => ({ pitch: 92, partials: [[1, 1], [1.59, 0.4], [2.3, 0.2], [3.6, 0.08]], attack: 0.002, hold: 0, decay: 0.28, damp: 1.2,
    strike: { colour: 2600, length: 0.035, level: 0.5 } }),
  // A cymbal rolled with soft sticks: many close inharmonic modes fused into
  // noise that swells and then washes out.
  cymbal: ({ length }) => ({ partials: [[1, 0]], strike: { level: 0 }, tail: { level: 1, colour: 7000, rise: 0.7 * length, length: 0.9 * length + 0.4 } }),
};

const PHYSICAL = {
  pluck: ({ pitch, length, velocity, level }) => ({ pitch, decay: 1.6 * length, level: level * velocity }),
  // A sung vowel: fixed vocal-tract formants over a vibrato-inflected glottal fundamental.
  choir: ({ pitch, length, velocity, level, vary, vowel = 'a', to, mode = 'paf' }) => {
    const attack = Math.min(0.14, 0.3 * length);
    return {
      pitch, formants: vowel, ...(to !== undefined ? { to } : {}), mode,
      attack, hold: Math.max(0, length - attack - 0.15), decay: 0.32,
      vibrato: { depth: 12, rate: 5.2, delay: 0.2, rise: 0.35 }, breath: 0.03, jitter: 0.005,
      level, velocity, vary,
    };
  },
  // One bowed string on its waveguide: stick-slip bow contact near the bridge and a wooden box.
  bowed: ({ pitch, length, velocity, level, vary, position = 0.13 }) => {
    const attack = Math.min(0.1, 0.25 * length);
    return {
      pitch, attack, hold: Math.max(0, length - attack - 0.12), decay: 0.28,
      position, pressure: 0.35 + 0.45 * velocity, vibrato: { depth: 11, rate: 5.3, delay: 0.22, rise: 0.35 },
      body: true, level, velocity, vary,
    };
  },
  // A cylindrical pipe driven by a single reed: odd harmonics, quick tongue start, warm breath.
  reed: ({ pitch, length, velocity, level, vary, stiffness = 0.5 }) => {
    const attack = Math.min(0.05, 0.2 * length);
    return {
      pitch, attack, hold: Math.max(0, length - attack - 0.1), decay: 0.18,
      stiffness, breath: 0.04, vibrato: { depth: 8, rate: 5, delay: 0.28, rise: 0.35 },
      level, velocity, vary,
    };
  },
  // Felt-hammered dispersive strings over a spruce soundboard, with two-stage bridge sustain and damper lift.
  piano: ({
    pitch, length, velocity, level, vary,
    hardness = 0.38, inharmonicity = Math.min(0.006, 0.00012 * (pitch / 110) ** 1.35),
    thump = 0.16, pedal = false, stereo = true, spread = 0.35,
  }) => {
    const scale = (220 / Math.max(55, pitch)) ** 0.36;
    const decay = Math.min(12, Math.max(0.75, 2.2 * scale));
    return {
      pitch, inharmonicity, hardness, strings: pitch < 65 ? 1 : pitch < 130 ? 2 : 3,
      detune: pitch < 90 ? 1.2 : 2.1, decay, afterDecay: Math.min(24, decay * 2.5), bridge: 0.26, damp: 0.85,
      strikePos: 0.122, thump, body: true, stereo, spread,
      ...(pedal ? {} : { length, release: Math.min(0.28, 0.12 + 0.05 * length) }),
      level, velocity, vary,
    };
  },
  // Electro-mechanical struck tine with asymmetric bark at high velocity and warm stereo tremolo.
  epiano: ({
    pitch, length, velocity, level, vary,
    hardness = 0.42, tine = 0.36, bark = 0.28, tremolo = { depth: 0.26, rate: 4.6, stereo: true }, stereo = true,
  }) => ({
    pitch, inharmonicity: 0.0002, hardness, strings: 1, detune: 0,
    decay: 1.8, afterDecay: 3.8, bridge: 0.32, damp: 1.05,
    thump: 0.1, body: false, tine, bark, tremolo, stereo, spread: 0,
    length, release: 0.12, level, velocity, vary,
  }),
  // Lip-blown brass horn: polyBLEP saw through a 4-pole resonant low-pass bloom and warm bell formant.
  brass: ({ pitch, length, velocity, level, vary, cutoff, q = 1.45 }) => {
    const attack = Math.min(0.085, 0.26 * length);
    const bellHz = Math.min(8000, Math.max(900, pitch * 3.1));
    return {
      pitch, wave: 'saw', unison: 2, detune: 5, spread: 0.28, stereo: true,
      poles: 4, cutoff: cutoff ?? Math.min(8500, Math.max(260, pitch * (1.7 + 4.2 * velocity))), q,
      envAmount: 1.35 + 1.15 * velocity,
      filterEnv: { attack: Math.min(0.09, 0.28 * length), decay: 0.24, sustain: 0.58, release: 0.16 },
      formant: [[bellHz, 2.1, 4.2]], drive: 0.16,
      bend: [[0, -18], [Math.min(0.035, 0.4 * attack), 0]],
      vibrato: { depth: 9, rate: 5.1, delay: 0.24, rise: 0.35 },
      attack, decay: 0.18, sustain: 0.82, length, release: 0.16,
      level, velocity, vary,
    };
  },
  // Plucked/fingered upright or electric bass string: mono-anchored fundamental, warm finger thump and woody body.
  bass: ({ pitch, length, velocity, level, vary, hardness = 0.3, thump = 0.22 }) => ({
    pitch, inharmonicity: 0.00018, hardness, strings: 1, detune: 0,
    decay: 1.35, afterDecay: 2.6, bridge: 0.22, damp: 1.15,
    strikePos: 0.19, thump, body: true, stereo: false, spread: 0,
    length, release: 0.1, level, velocity, vary,
  }),
  // Subtractive mono synth bass with -1 octave sub-oscillator, 24 dB/oct resonant envelope and warm saturation.
  synthBass: ({ pitch, length, velocity, level, vary, cutoff, q = 2.6, sub = 0.55 }) => ({
    pitch, wave: 'saw', unison: 1, stereo: false, spread: 0, sub,
    poles: 4, cutoff: cutoff ?? Math.min(3200, Math.max(130, pitch * (2.1 + 3.4 * velocity))), q,
    envAmount: 2.3, filterEnv: { attack: 0.004, decay: 0.2, sustain: 0.18, release: 0.1 },
    drive: 0.24, attack: 0.004, decay: 0.22, sustain: 0.65, length, release: 0.1,
    level, velocity, vary,
  }),
  // Warm 5-voice stereo unison subtractive pad with mono-safe sub-bass centering.
  pad: ({ pitch, length, velocity, level, vary, cutoff, q = 1.15 }) => {
    const attack = Math.min(0.38, 0.36 * length);
    return {
      pitch, wave: 'saw', unison: 5, detune: 14, spread: 0.65, stereo: true, sub: 0.18,
      poles: 4, cutoff: cutoff ?? Math.min(4800, Math.max(300, pitch * (2.5 + 2.4 * velocity))), q,
      envAmount: 0.9, filterEnv: { attack: Math.min(0.45, 0.4 * length), decay: 0.6, sustain: 0.72, release: 0.45 },
      drive: 0.06, attack, decay: 0.4, sustain: 0.8, length, release: 0.45,
      level, velocity, vary,
    };
  },
  // Expressive pulse-width-modulated subtractive lead with resonant filter sweep and delayed vibrato.
  lead: ({ pitch, length, velocity, level, vary, cutoff, q = 2.2 }) => ({
    pitch, wave: 'pulse', duty: 0.42, pwm: 0.18, pwmRate: 1.8,
    unison: 3, detune: 8, spread: 0.35, stereo: true,
    poles: 4, cutoff: cutoff ?? Math.min(7500, Math.max(360, pitch * (3.2 + 4.4 * velocity))), q,
    envAmount: 1.8, filterEnv: { attack: 0.008, decay: 0.26, sustain: 0.45, release: 0.16 },
    vibrato: { depth: 11, rate: 5.4, delay: 0.18, rise: 0.3 }, drive: 0.15,
    attack: 0.008, decay: 0.2, sustain: 0.78, length, release: 0.16,
    level, velocity, vary,
  }),
  // Multi-layer bass drum: dual-exponential membrane sweep, beater click and 4x tanh saturation.
  kick: ({ pitch, length, velocity, level, vary, tone = 0.5, punch = 0.65, click = 0.32, drive = 0.22 }) => ({
    kind: 'kick', ...(pitch !== undefined ? { pitch } : {}),
    decay: Math.min(1.2, Math.max(0.16, 0.38 * Math.min(1.4, length))),
    tone, punch, click, drive, level, velocity, vary,
  }),
  // Multi-layer snare drum: coupled Bessel head modes, shell snap and filtered pink/velvet wire rattle.
  snare: ({ pitch, length, velocity, level, vary, tone = 0.5, snap = 0.55, wires = 0.6, drive = 0.1 }) => ({
    kind: 'snare', ...(pitch !== undefined ? { pitch } : {}),
    decay: Math.min(0.9, Math.max(0.1, 0.22 * Math.min(1.4, length))),
    tone, snap, wires, drive, level, velocity, vary,
  }),
  // Multi-layer bronze hi-hat: 6 cross-modulated inharmonic ratios and silky band-shaped air sheen.
  hat: ({ pitch, length, velocity, level, vary, open = 0, tone = 0.5, click = 0.35 }) => ({
    kind: 'hat', ...(pitch !== undefined ? { pitch } : {}), open,
    decay: Math.min(1.5, Math.max(0.04, (0.065 + 0.38 * open) * Math.min(1.4, length))),
    tone, click, level, velocity, vary,
  }),
};

const SYNTHS = {
  pluck, choir: formant, bowed, reed,
  piano: struck, epiano: struck, bass: struck,
  brass: subtractive, synthBass: subtractive, pad: subtractive, lead: subtractive,
  kick: drum, snare: drum, hat: drum,
};

/** The names `recipe` and `play` take. */
const INSTRUMENTS = Object.freeze([...Object.keys(RECIPES), ...Object.keys(PHYSICAL)]);

const UNPITCHED_OK = new Set(['brush', 'cajon', 'cymbal', 'kick', 'snare', 'hat']);

/**
 * The spec for one note of the instrument `kind`, to hand to `voice` (or to
 * `pluck`, `struck`, `subtractive`, `drum`, `formant`, `bowed` or `reed` for
 * those physical/subtractive models) of core/sound.js, or to change first.
 * `opt.pitch` is in hertz, needed by the pitched ones (optional on `kick`,
 * `snare` and `hat`); `opt.length` (default 1) is how long the note is held or
 * rings, in seconds; `opt.velocity` (default 0.8, from 0 to 1) is how hard it
 * is started, softer being darker; `opt.level`, `opt.pan` and `opt.vary`
 * (default 0.3) pass through.
 */
function recipe(kind, opt = {}) {
  if (!INSTRUMENTS.includes(kind)) throw new RangeError(`recipe: kind must be one of ${INSTRUMENTS.join(', ')}, got ${JSON.stringify(kind)}`);
  const { pitch, length = 1, velocity = 0.8, level = 1, pan = 0, vary = 0.3 } = opt;
  const needsPitch = !UNPITCHED_OK.has(kind);
  if ((needsPitch || pitch !== undefined) && !(pitch > 0 && Number.isFinite(pitch))) {
    throw new RangeError(`recipe: ${kind} needs a pitch in hertz over 0, got ${pitch}`);
  }
  if (!(length > 0 && Number.isFinite(length))) throw new RangeError(`recipe: length must be seconds over 0, got ${length}`);
  if (!(velocity >= 0 && velocity <= 1)) throw new RangeError(`recipe: velocity must be from 0 to 1, got ${velocity}`);
  if (PHYSICAL[kind]) return PHYSICAL[kind]({ ...opt, pitch, length, velocity, level, vary });
  return { ...RECIPES[kind]({ pitch, length }), level, pan, velocity, vary };
}

/** One note of `kind` started at `at` seconds: `recipe(kind, opt)` played through its synthesiser in `core/sound.js` (panned when `opt.pan` is non-zero; a `pluck` stays centred as in 0.1.0 unless `opt.panned === true`). Returns the output node, to sum with `sumInto`. */
function play(ctx, R, name, at, kind, opt = {}) {
  const spec = recipe(kind, opt);
  const synth = SYNTHS[kind];
  if (!synth) return voice(ctx, R, name, at, spec);
  const src = synth(ctx, R, name, at, spec);
  // A pluck stays centred by default, as in 0.1.0, so recipes saved then play the same; `panned: true` opts in.
  if (opt.pan !== undefined && opt.pan !== 0 && (kind !== 'pluck' || opt.panned === true)) {
    if (!(typeof opt.pan === 'number' && opt.pan >= -1 && opt.pan <= 1)) throw new RangeError(`play: pan must be from -1 to 1, got ${opt.pan}`);
    const place = ctx.createStereoPanner();
    place.pan.value = opt.pan;
    src.connect(place);
    return place;
  }
  return src;
}

module.exports = { recipe, play, INSTRUMENTS };
