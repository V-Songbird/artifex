---
type: knowledge
summary: "Reference for Artifex soundtracks and scores: custom OfflineAudioContext and seeded AudioBuffer DSP, sumInto, -14 LUFS / -2 dBTP loudness, synthesis engines, motionCurve, instruments, and core/score.js."
related_files: ["skills/artifex/SKILL.md", "core/sound.js", "core/instruments.js", "core/score.js", "core/time.js", "core/render.js", "docs/apis/piece-api.md", "docs/knowledge/output-formats.md"]
---

# Sound

Read with [the core skill](../SKILL.md) and the [soundtrack API](../../../docs/apis/piece-api.md#soundtrack).

## Custom Web Audio graphs, seeded buffers and loudness

- **Custom `OfflineAudioContext` & `AudioBuffer` DSP.** `sound(ctx, state, timeline)` (sync or `async`) exposes full Web Audio over `{ duration, frames, hz, loop }` (`renderSound` standalone): wire custom resonant `BiquadFilter` envelopes (`setValueAtTime` at `0`, `exponentialRampToValueAtTime`/`linearRampToValueAtTime` after), subtractive/FM/unison `OscillatorNode` graphs, `WaveShaper` saturation, `ConvolverNode` impulses (`normalize = false`), and granular/broadband `ctx.createBuffer` foley seeded via `rng(state.seed)`. Schedule on `i / hz` (`shots(list, timeline)`); copy module bytes fresh before `ctx.decodeAudioData` (AAC-LC adds ~9–10 ms lead).
- **Bit-identical summing (`sumInto`).** Sum 3+ nodes via binary-tree `sumInto(ctx, nodes, destination)` (`core/sound.js`) for bit-exact renders ([films that do not repeat](../../../docs/knowledge/output-formats.md#films-that-do-not-repeat)); `film-scaffold.cjs` `CUSTOM_SOUNDS` maps `custom` rows to `(ctx, R, name, at, spec) => node`.
- **Loudness normalisation.** MP4 export brings a soundtrack to -14 LUFS, limiting peaks that would pass -2 dBTP (`seeds --frames 9 --sound` previews gain/cut; `<film>.mp4.json` records `sound`/`decoded`; a mix [3 LU](../../../docs/knowledge/output-formats.md#soundtrack-loudness) quieter than -14 LUFS sets `sound.short`). Report unplayed exports as unheard.

## Synthesis engines and `motionCurve` (`core/sound.js`, `core/instruments.js`)

- **Pitched, dispersive, subtractive & waveguide:** `struck` (felt-hammer velocity lowpass, stiff-string inharmonicity, unison strings, 2-stage bridge decay, soundboard modes, tine/tremolo), `subtractive` (polyBLEP `saw`/`pulse`/`triangle`/`sine` unison + sub + 2/4-pole ZDF resonant filter ADSR + `tanh` drive), `voice` (partials, detune, FM, bend, vibrato, sweep, `drive <= 1`, `strike`, `tail`), `pluck`, `bowed`, `reed`, `formant` + `formantVisemes`, `chip`, and `INSTRUMENTS` / `recipe` / `play` (`piano`, `epiano`, `brass`, `bass`, `synthBass`, `pad`, `lead`, `kick`, `snare`, `hat`, `celesta`, `vibraphone`, `marimba`, `strings`, `flute`, `brush`, `cajon`, `cymbal`, `pluck` centred unless `panned: true`, `choir`, `bowed`, `reed`).
- **Drums, broadband textures, contacts & kinematics:** `drum` (`kick`, `snare`, `hat`), `texture` (stereo broadband `rain`, `water`, `air`, `ember` without metallic impulse static or cartoon chirps), `motionCurve(duration, dt, sampleFn, opts)` (samples kinematic `|dx/dt|` into `[[t, value]]` curves for `friction`, `wind`, `texture`, `bubble` and `foley`), `modes` + `impact`, `shaker`, `friction`, `bubble`, `wind`, `foley`, `ambience`, `room`, `reverb`, and `duck` / `ducking`.
- **Offline buffer DSP:** `virtualBass` (`2f/3f/4f` harmonics) and mono-safe Mid/Side `haasWidth` / `decorrelate` (`0.5 * (L + R)` equals dry mono; leave headroom for per-channel peaks).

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
