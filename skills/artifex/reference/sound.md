# Sound

Read with [the core skill](../SKILL.md) and the [soundtrack API](../../../docs/apis/piece-api.md#soundtrack).

## Custom Web Audio graphs, seeded buffers and loudness

- `renderSound` awaits `sound(ctx, state, timeline)` once on an `OfflineAudioContext`. Schedule at `i / hz` using `{ duration, frames, hz, loop }` and `shots(list, timeline)`. Use `BiquadFilter` envelopes (`setValueAtTime` at 0 then ramps), `OscillatorNode`, `WaveShaper`, `ConvolverNode` (`normalize = false`), `ctx.createBuffer` seeded via `rng(state.seed)`. Copy module bytes before `ctx.decodeAudioData` (AAC-LC adds ~9–10 ms lead).
- Loops fold up to 6 s of tail by default. Only [`time.soundPreroll: true`](../../../docs/apis/piece-api.md#sound-preroll) with `loop: true` and `sound` adds `timeline.cycleStarts`. Schedule both passes through shared effects at `[0, N / ctx.sampleRate]`, `N = Math.round(duration * ctx.sampleRate)`. Keep pass two only. Long feedback may persist and seams can still click.
- For [bit-exact sums](../../../docs/knowledge/output-formats.md#films-that-do-not-repeat) of 3+ nodes use binary-tree `sumInto(ctx, nodes, destination)` (`core/sound.js`). `film-scaffold.cjs` maps `custom` rows via `CUSTOM_SOUNDS` to `(ctx, R, name, at, spec) => node`.
- MP4 brings a soundtrack to -14 LUFS, limiting peaks that would pass -2 dBTP. `seeds --frames 9 --sound` previews gain/cut. `<film>.mp4.json` records `sound`/`decoded`. A mix [3 LU](../../../docs/knowledge/output-formats.md#soundtrack-loudness) quieter than -14 LUFS sets `sound.short`. `state.cues.maxBoostDb` (`>= 0`) or `normalizeLoudness(..., { maxBoostDb })` caps boost only. Report unplayed exports as unheard.

## Synthesis engines and `motionCurve` (`core/sound.js`, `core/instruments.js`)

- **Pitched voices** `struck` (felt-hammer velocity lowpass, stiff-string inharmonicity, unison strings, 2-stage bridge decay, soundboard modes, tine/tremolo), `subtractive` (polyBLEP `saw`/`pulse`/`triangle`/`sine` unison + sub + 2/4-pole ZDF resonant filter ADSR + `tanh` drive), `voice` (partials, detune, FM, bend, vibrato, sweep, `drive <= 1`, `strike`, `tail`), `pluck`, `bowed`, `reed`, `formant` + `formantVisemes`, `chip`, and `INSTRUMENTS` / `recipe` / `play` (`piano`, `epiano`, `brass`, `bass`, `synthBass`, `pad`, `lead`, `kick`, `snare`, `hat`, `celesta`, `vibraphone`, `marimba`, `strings`, `flute`, `brush`, `cajon`, `cymbal`, `pluck` centred unless `panned: true`, `choir`, `bowed`, `reed`).
- **Textures, contacts and space** `drum` (`kick`, `snare`, `hat`), `texture` (stereo broadband `rain`, `water`, `air`, `ember` without metallic impulse static or cartoon chirps), `bubble` (bounded surface-approach `rise`, submerged water low-pass `depth` + cavity displacement, and surface meniscus `pop`), `spatial(ctx, source, spec)` (`distance`/`refDistance` gain & air low-pass, `mass`/`refMass` gain & small-emitter low-cut, `pan`, distance-coupled `wet` `room`/`sends`, `sample(t)` trajectory, `spatial.at`), `motionCurve(duration, dt, sampleFn, opts)`, `modes` + `impact`, `shaker`, `friction`, `wind`, `foley` (`impact | friction | drum | texture | bubble` with optional per-cue `distance` & `mass`; `contactCues` accepts `listener`, `distanceScale`, `distance`, `mass`, and `stance.contacts` extracts `impact`/`slip` events from `stance()` frames), `ambience`, `room`, `reverb`, and `duck` / `ducking`.
- **Offline DSP** `virtualBass` (`2f/3f/4f` harmonics) and mono-safe Mid/Side `haasWidth` / `decorrelate` (`0.5 * (L + R)` equals dry mono; leave headroom for per-channel peaks).

## Score and beat grids

`bars({ bpm, beats, start, swing })` (`core/time.js`) and `core/score.js` (`hertz` in `core/sound.js` converts MIDI to Hz):

```js
const { bars } = require('artifex/core/time.js');
const { barCuts, euclid, scale, extendChord, lead, express, phraseGrid } = require('artifex/core/score.js');
const grid = bars({ bpm: 120, beats: 4, swing: 0.2 });
const cuts = barCuts([3.8, 4.2], { bpm: 120, beats: 4 });
const voiced = lead([48, 55, 62, 67], extendChord({ root: 5, minor: true }, '7'));
const notes = express([{ at: grid.seconds(0, 0), note: voiced[0] }], { tonic: scale(0, 'dorian')[0] });
if (!cuts.length || euclid(3, 8).length !== 8 || !notes.length || !phraseGrid([{ name: 'a', bars: 4 }], { bpm: 120, beats: 4 })) throw new Error('score');
```
