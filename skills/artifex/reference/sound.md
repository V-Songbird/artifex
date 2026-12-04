---
type: knowledge
summary: "Technical reference for Artifex soundtracks and scores: sound(ctx, state, timeline) contract, sumInto bit-identical summing, -14 LUFS / -2 dBTP loudness normalisation, synthesis engines, stereo DSP, and core/score.js."
related_files: ["skills/artifex/SKILL.md", "core/sound.js", "core/instruments.js", "core/score.js", "core/time.js", "core/render.js", "docs/apis/piece-api.md", "docs/knowledge/output-formats.md"]
---

# Sound

Read with [the core skill](../SKILL.md) and the [soundtrack API](../../../docs/apis/piece-api.md#soundtrack).

## Contract, determinism and loudness

- **Frame-locked graph.** `sound(ctx, state, timeline)` (sync or `async`) builds on an `OfflineAudioContext` over `{ duration, frames, hz, loop }` (`renderSound` renders standalone). Schedule events at `i / hz` (`shots(list, timeline)`), ramp `AudioParam` controls from `state` (`setValueAtTime` at `0`, `linearRampToValueAtTime` after), and seed noise via `rng(state.seed)`. Copy recorded module bytes fresh before `ctx.decodeAudioData` (AAC-LC in Edge adds ~9–10 ms lead).
- **Bit-identical summing (`sumInto`).** Sum 3+ Web Audio nodes through binary-tree `sumInto(ctx, nodes, destination)` (`core/sound.js`) so repeated browser renders produce identical PCM bits ([films that do not repeat](../../../docs/knowledge/output-formats.md#films-that-do-not-repeat)).
- **Loudness normalisation.** MP4 export brings every soundtrack to -14 LUFS; where its true peak would pass -2 dBTP first, a look-ahead limiter turns peaks down (`seeds --frames 9 --sound` previews gain/cut; `<film>.mp4.json` records `sound` and post-codec `decoded`). When limiter ceiling stops gain early, the film plays quieter than -14 LUFS, and if it lands more than [3 LU](../../../docs/knowledge/output-formats.md#soundtrack-loudness) under target, `sound.short` reports the shortfall. Report unplayed exports as unheard rather than verified by meters alone.

## Synthesis engines (`core/sound.js`, `core/instruments.js`)

- **Pitched & waveguide:** `voice` (partials, detune, FM, bend, vibrato, sweep, `drive <= 1`, `strike`, `tail`), `pluck`, `bowed`, `reed`, `formant` + frame-locked `formantVisemes`, `chip` (band-limited pulse/triangle/LFSR), and `INSTRUMENTS` / `recipe` / `play` (`core/instruments.js`).
- **Physical contacts & textures:** `modes` + Gaussian-pulse `impact` (`material`, `shape`, `hardness`, `sub`, `drive`), `shaker`, stick-slip `friction`, Minnaert `bubble`, aeroacoustic `wind`, `foley`, `ambience` (`tint`, `grains`), rate-flat `room`, `reverb` (48 kHz wet-calibrated; ~+3 dB at 96 kHz), and envelope `duck` / `ducking`.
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
