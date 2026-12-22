# Films

Read with [the core skill](../SKILL.md) and [saving a film](../../../docs/knowledge/command-line-tools.md#saving-a-film).

`node "<library root>/tools/film-cli.js" "./my-piece.cjs"` exports `<piece>.mp4` and `<piece>.mp4.json` via Edge; `--check` strips and replays it in that launch, exit 1 on a fact. Join multi-scene MP4s with `node "<library root>/tools/stitch.js" "./s1.mp4" "./s2.mp4" -o "./film.mp4" --joins` and verify via `replay`. Films draw the long edge at 1920 px (`filmScale`, at least 1); `--scale 1` keeps the box size.

## Camera and framing

`rig(spec)` (`core/camera.js`) computes multi-plane parallax transforms, chained moves, roll and visible world `bounds` ([camera rig](../../../docs/apis/piece-api.md#camera-rig)). Under `reframe`, paint outside `clock.box` explicitly. Inspect camera bounds with `node "<library root>/tools/contact-sheet.js" "./my-piece.cjs" --plan --json`.

## Pace

`drawingAt(clock, n)` and `cadence(clock, rate)` (`core/time.js`) step `{ seconds, index }` for twos/threes or fixed drawing rates while keeping camera motion on `clock.seconds`.

## Draw the drawing

Index polylines in `build` via `preparePath(pts)` (`core/path.js`) and query `.grow(length)` / `.sampleAt(length)` on the handle it returns. For large stroke counts, `stageTimes` and `Path2D`-batched `batchReveal` live in `artifex/styles/kit.js` ([style catalog](../styles/catalog.md)).

## Look at a film

`node "<library root>/tools/contact-sheet.js" --help` lists the strip modes (`--png` images, `--json` metrics); `--figure` with `2+` figures or parts records `collisions`.

### Fresh-eyes review

Strip metrics check mechanical invariants (`error: null`, holds, flashes, audio sync/clipping), not visual legibility. Pass rendered strips or `<film>.mp4` to a context-free subagent to spot unshown causes or unintended occlusions.

## Optional `film-scaffold.cjs` schemas

`skills/artifex/film-scaffold.cjs` is optional; pieces may export directly using `core/*`. `filmScaffold` (`core/film-scaffold.js`) populates `state.cues` from `SHOTS`, `TEMPO`, `HORIZON`, `ELEMENTS`, `BEATS`, `LEFT_OPEN`, `LINT`, `FOCUS`, `BLOCKING`, `CAMERA`, `SOUNDS`, `CUSTOM_SOUNDS`, `CONTACTS`, `ROOM`/`ROOMS`, `SEND`, `DUCK`, `PAINT` and `GROUND`:

### Colour across the film

No separate palette table exists; `GROUND` and `PAINT` set colours directly. For two-value films, a top-level `// two values: <darkL>, <lightL>` comment sets the default OKLCh lightness thresholds for time-strip diagnostics (`--two-values`).

### Plan the film

`SHOTS`, `TEMPO`, `HORIZON`, `ELEMENTS`, `CONTACTS`, `CAMERA`, `ROOM`/`ROOMS` (`room` or `reverb`, `SEND`, `DUCK`) and `SOUNDS` populate `state.cues`. Each `SOUNDS` row takes `at` (and optional `cause`, `offscreen`, `lead`, `trail`, `wet`, `pan`, `gain`, `role`) plus one of the 19 sound engine keys: `pluck`, `struck`, `subtractive`, `voice`, `ambience`, `formant`, `bowed`, `reed`, `impact`, `drum`, `shaker`, `friction`, `bubble`, `wind`, `texture`, `chip`, `instrument`, `foley` or `custom` (`CUSTOM_SOUNDS`).

### Plan intensity with the story

`BEATS` rows store per-shot timing and numerical `intensity` targets in `state.cues.beats` (`LINT` toggles optional post-cut, question, escalation and focus-jump diagnostics in `state.cues.diagnostics`).

### Continuity

`BLOCKING` (`{ shot, marks, line, cross }`) feeds `seeds --plan`, and `FOCUS` feeds `seeds --shots --cuts`.
