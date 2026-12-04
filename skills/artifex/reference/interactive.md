---
type: knowledge
summary: "Technical reference for interactive Artifex pieces declaring play: pure tick-stepped state, sound cues, keyboard focus and screen-reader describe, reducedMotion, session flash counting, frame-time caching, and --session CLI exports."
related_files: ["skills/artifex/SKILL.md", "docs/apis/piece-api.md", "core/play.js", "core/flash.js", "core/sound.js", "core/layer.js", "tools/build-page.js"]
---

# Interactive pieces

Read with [the core skill](../SKILL.md) and [interactive pieces in the piece API](../../../docs/apis/piece-api.md#interactive-pieces) when declaring `play` instead of `time`.

## State, ticks and sound cues

- **Pure `play.step(state, inputs, tick, R)`.** All state mutation occurs inside `play.step`, one tick at a time (`tick / hz` seconds, default `hz: 60`), driven solely by that tick's `inputs` and unique `R(entity, prop, index)` addresses. Keep what `draw` needs between ticks (earlier values or event start ticks) in `state` so `draw` stays pure at any sub-tick instant rather than extrapolating past discrete step transitions.
- **Pose-synced hits and reaction helpers.** Derive hit areas (`play.step` or `play.targets`) and the focus mark from the same pure pose function of `(state, t)` that `draw` paints so animated parts never drift off static regions or focus rings; inspect with a `seeds --frames` strip of a saved `--session` (drawing hit areas) or `play.targets` / `targetsAt`. For reactions and posed parts: `ease` (`ease.out`, `ease.back`), `spring`, `recoil` (`core/time.js`); `preparePath` (`sampleAt`), `pathFrames`, `bandEdges`, `outline` (`core/path.js`); `chainOutline` (`core/armature.js`); `partFrames`, `framePoint`, `invFramePoint` (`core/layer.js`).
- **Sound cues.** Append `{ tick, name, wet?, pan?, <kind>: spec }` onto `state.cues.sounds` inside `play.step` (`<kind>` in `CUE_KINDS`, `wet` in `[0, 1]`, `pan` in `[-1, 1]`; unknown keys throw `PieceError`). Live play routes cues and room through a `-6 dB` bus and `-2 dBFS` soft-ceiling limiter (linear to `0 dBFS` raw sum, smooth tanh above) capped at `MAX_LIVE_CUES` (24); session MP4 export renders every cue offline (`renderCues`) via `core/sound.js` / `core/instruments.js` ([sound](sound.md)).

## Accessibility and reduced motion

- **Keyboard parity and focus.** Every pointer action requires a keyboard path (arrow-key cursor movement plus Enter/Space activation), with a visible focus indicator drawn while keyboard navigation is active.
- **Screen-reader live state.** `play.describe(state)` returns a concise one-sentence summary announced whenever its text changes (available actions, recent state change, key positions and keyboard cursor location).
- **Declared targets (`play.targets(state, t)`).** Optional; returns up to 256 design-unit regions with unique `name` (1–64), `label` (1–120), and one shape: `{ x, y, w, h }`, `{ cx, cy, r }`, or `{ points: [[x, y], ...] }`. Pointer inputs gain `target: name | null` (painter's order); `clock.focus` receives the focused target name or `null` (page sets pointer cursor over targets and mirrors visually-hidden `<button>` elements without drawing a ring). `smallTargets` reports `< 24` px targets; omitting `--session` on `seeds` strips, `still --at > 0`, `film`, and `flashes` runs `autoSession` headlessly. For animated part trees, map local target points with `partFrames` and `framePoint`, or map world pointer points back into a part frame with `invFramePoint`.
- **Reduced motion.** `play.step` receives no `reducedMotion`; read `clock.reducedMotion` in `draw` to hold autonomous idle motion still rather than stepping idle counters in `play.step`, keeping direct input responses (saved sessions record the flag).

## Flashing and frame budget

- **Session flash counting.** Live play does not count WCAG 2.3.1 flashes (`<= 3` large-area luminance or saturated-red flashes/s); only `npm --prefix "<library root>" run film -- "./my-piece.cjs" --session <file>` counts flashes on a saved session ([the export's flash count](../../../docs/apis/piece-api.md#the-exports-flash-count)).
- **Photosensitivity safety warning.** Triggering flashes during live play or watching a flashing export can induce seizures; never expose photosensitive viewers to untested interactive flash sweeps — evaluate `flashes` numerically in `<film>.mp4.json` across rapid reversals, stops and repeated inputs. Mitigate excessive counts by bounding per-tick displacement in `play.step`, averaging sub-pixel procedural textures over pixel footprints, fading high-frequency contrast toward local mean luminance during rapid motion, or limiting overlapping reaction areas.
- **Frame budget.** Redraws run at display refresh rate; keep `draw` under ~10 ms with `layer` and `sprite` (`core/layer.js`). `layer()` caches per `(canvas, state)` object identity, so on `play` pieces its callback reads only immutable build-time state; draw mutable step state outside `layer()` or key `sprite` by value.
- **Runtime particles.** Compile `particles(R, SPEC)` once per `draw` call and pass your own safe-integer or non-empty-string event key to `at(age, key)` / `ribbons(age, key)` so runtime events stay independent without recompiling.

## Delivery and session verification

Build the standalone player page to hand over with `npm --prefix "<library root>" run page -- --player "./my-piece.cjs"` (opens full-window in the live player with `cursor: pointer` on the canvas and a discreet `Studio` button that opens seed, parameter, **save session**, and live-session PNG/SVG/MP4/WebM exports without resetting the session; SVG requires `'vector'` in `outputs`). Page exports lock controls, pause live stepping during export, resume at the same tick afterward, and download both the `-t<ticks>` image/film and its matching `<name>-<seed>-t<ticks>.session.json` companion for `replay`. Moving a parameter slider in Studio keeps the live session by solving again with the new parameters and replaying its input log silently up to the current tick (replayed state may differ where a parameter feeds step; falls back to a fresh tick-0 session if replay throws or exceeds 500 ms between ticks), while seed, piece, or **restart** starts a new session. Declared `finish` (including `shutter`) applies only to session films and exported stills, never live play. Save an input log from the page, then export (optionally at `--fps <n>`) and verify deterministically:

```shell
npm --prefix "<library root>" run film -- "./my-piece.cjs" --session "./run.session.json" --fps 60
npm --prefix "<library root>" run replay -- "./my-piece-run.mp4" --piece "./my-piece.cjs"
npm --prefix "<library root>" run still -- "./my-piece.cjs" --session "./run.session.json" --at 1.5
npm --prefix "<library root>" run seeds -- "./my-piece.cjs" --frames 12 --session "./run.session.json" --sound --png
```
