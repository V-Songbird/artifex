---
type: knowledge
summary: "Technical reference for interactive Artifex pieces declaring play: pure tick-stepped state, sound cues, keyboard focus and screen-reader describe, reducedMotion, session flash counting, frame-time caching, and --session CLI exports."
related_files: ["skills/artifex/SKILL.md", "docs/apis/piece-api.md", "core/play.js", "core/flash.js", "core/sound.js", "core/layer.js", "tools/build-page.js"]
---

# Interactive pieces

Read with [the core skill](../SKILL.md) and [interactive pieces in the piece API](../../../docs/apis/piece-api.md#interactive-pieces) when declaring `play` instead of `time`.

## State, ticks and sound cues

- **Pure `play.step(state, inputs, tick, R)`.** Mutate state only in `play.step`, one tick at a time (`tick / hz` s, default `hz: 60`), from `inputs` and `R(entity, prop, index)`. Store prior values or event ticks in `state` so `draw` stays pure at sub-tick instants.
- **Pose-synced hits and reactions.** Derive hit areas (`play.step` or `play.targets`) and focus marks from the same pure pose function of `(state, t)` that `draw` paints; check via `seeds --frames` (`--session`) or `targetsAt`. Helpers: `ease`, `spring`, `recoil` (`core/time.js`); `preparePath`, `pathFrames`, `bandEdges`, `outline` (`core/path.js`); `chainOutline` (`core/armature.js`); `partFrames`, `framePoint`, `invFramePoint` (`core/layer.js`).
- **Sound cues.** Push `{ tick, name, wet?, pan?, <kind>: spec }` onto `state.cues.sounds` in `play.step` (`<kind>` in `CUE_KINDS`, `wet` in `[0, 1]`, `pan` in `[-1, 1]`; unknown keys throw `PieceError`). Live play uses a `-6 dB` bus and `-2 dBFS` soft limiter capped at `MAX_LIVE_CUES` (24); session MP4 export renders every cue offline (`renderCues`) via `core/sound.js` / `core/instruments.js` ([sound](sound.md)).

## Accessibility and reduced motion

- **Keyboard parity and focus.** Every pointer action requires a keyboard path (arrow-key cursor movement plus Enter/Space activation), with a visible focus indicator drawn while keyboard navigation is active.
- **Screen-reader live state.** `play.describe(state)` returns a concise one-sentence summary announced whenever its text changes (available actions, recent state change, key positions and keyboard cursor location).
- **Declared targets (`play.targets(state, t)`) and `play.panel(state, target)`.** `play.targets` is optional (up to 256 design-unit regions with unique `name` 1–64, `label` 1–120, and `{ x, y, w, h }`, `{ cx, cy, r }`, or `{ points }` with `targetBounds`); pointer inputs gain `target: name | null` (painter's order), `clock.focus` receives the focused target or `null`, `smallTargets` reports `< 24` px targets, and omitting `--session` on `seeds`, `still --at > 0`, `film`, and `flashes` runs `autoSession` (`partFrames`/`framePoint`/`invFramePoint` map animated parts). Optional `play.panel(state, target)` (requires `play.targets`, `panelAt`; 0 bytes emitted on external pages without it) renders an accessible target-tethered `popover="manual"` (`role="dialog"`, reconciled in place, Escape closes and restores focus) in studio and `--player` from `{ title, body?, rows?, actions? }` (`null` closes), queueing `{ kind: 'action', target, action }` (`[tick, 'action', target, action]` in `session.log`).
- **Reduced motion and 2.5D parallax.** `play.step` receives no `reducedMotion`; read `clock.reducedMotion` in `draw` to hold autonomous idle motion still while keeping direct input responses (saved sessions record the flag). `pointerParallax(pointer, size, { maxOffset, maxShift, reducedMotion: clock.reducedMotion, deadzone, curve })` (`core/play.js`) computes clamped 2.5D offsets (`{ x, y, normX, normY, at(depth) }`, returning `0` under `reducedMotion`).

## Flashing and frame budget

- **Session flash counting.** Live play does not count WCAG 2.3.1 flashes (`<= 3` large-area luminance or saturated-red flashes/s); only a session film (below) counts them ([the export's flash count](../../../docs/apis/piece-api.md#the-exports-flash-count)).
- **Photosensitivity safety warning.** Live play or flashing exports can induce seizures; evaluate `flashes` numerically in `<film>.mp4.json` across rapid reversals, stops and repeated inputs before viewing. Mitigate high counts by bounding per-tick displacement in `play.step`, filtering high-frequency textures over pixel footprints, or limiting overlapping reaction areas.
- **Frame budget.** Redraws run at display refresh rate; keep `draw` under ~10 ms with `layer` and `sprite` (`core/layer.js`). `layer()` caches per `(canvas, state)` object identity, so on `play` pieces its callback reads only immutable build-time state; draw mutable step state outside `layer()` or key `sprite` by value.
- **Runtime particles.** Compile `particles(R, SPEC)` once per `draw` call and pass your own safe-integer or non-empty-string event key to `at(age, key)` / `ribbons(age, key)` so runtime events stay independent without recompiling.

## Delivery and session verification

Build the standalone player page with `node "<library root>/tools/build-page.js" --player "./my-piece.cjs"` (full-window live player with `cursor: pointer` and a `Studio` button for seed, parameters, **save session**, and live PNG/SVG/MP4/WebM exports without resetting; SVG requires `'vector'`). Exports pause live stepping, resume at the same tick afterward, and download both the `-t<ticks>` file and `<name>-<seed>-t<ticks>.session.json` for `replay`. Parameter slider moves re-solve and replay the log silently up to the current tick (falling back to tick 0 on error or `> 500` ms step), while seed, piece, or **restart** starts fresh. Declared `finish` (`shutter` included) applies only to session films and exported stills, never live play:

```shell
node "<library root>/tools/film-cli.js" "./my-piece.cjs" --session "./run.session.json" --fps 60
```

`still-cli.js` (with `--at`), `contact-sheet.js` and `flash-cli.js` take the same `--session`; `replay.js "./my-piece-run.mp4" --piece "./my-piece.cjs"` checks the film. Without a saved session, `--events <rows>` (a JSON file or inline text of log rows `[tick, kind, ...values]`, as a session's `log` holds them) and `--ticks N` script one headless in Node for any interactive piece, `play.targets` or not; still and film write it beside the output as `<stem>-auto.session.json` for `replay.js`.
