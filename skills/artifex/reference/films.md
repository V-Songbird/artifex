---
type: knowledge
summary: "Technical reference for Artifex films: MP4 export, camera rig, progressive stroke reveal, held-drawing pace, seeds film strips, scene stitching, fresh-eyes review, and optional film-scaffold.cjs schemas."
related_files: ["skills/artifex/SKILL.md", "skills/artifex/film-scaffold.cjs", "core/camera.js", "core/path.js", "core/time.js", "core/film.js", "tools/film-cli.js", "tools/contact-sheet.js", "tools/stitch.js", "docs/apis/piece-api.md", "docs/knowledge/command-line-tools.md"]
---

# Films

Read with [the core skill](../SKILL.md) and [saving a film](../../../docs/knowledge/command-line-tools.md#saving-a-film).

`node "<library root>/tools/film-cli.js" "./my-piece.cjs"` exports `<piece>.mp4` and `<piece>.mp4.json` via Edge; join multi-scene MP4s with `node "<library root>/tools/stitch.js" "./s1.mp4" "./s2.mp4" --out "./film.mp4" --joins` and verify via `replay`. Films draw the design box's long edge at 1920 px (`filmScale`, never below 1): a 1280 x 720 box exports 1920 x 1080; `--scale 1` keeps the design size.

## Camera and framing

`rig(spec)` (`core/camera.js`) computes multi-plane parallax transforms, chained moves/shakes, roll and visible world `bounds` ([camera rig](../../../docs/apis/piece-api.md#camera-rig)). Under `reframe`, paint outside `clock.box` explicitly. Inspect camera bounds with `node "<library root>/tools/contact-sheet.js" "./my-piece.cjs" --plan --json`.

## Pace

`drawingAt(clock, n)` and `cadence(clock, rate)` (`core/time.js`) step `{ seconds, index }` for twos/threes or fixed drawing rates while keeping camera motion on `clock.seconds`.

## Draw the drawing

Index polylines in `build` via `preparePath(pts)` (`core/path.js`) and query `grow(path, length)` / `sampleAt(length)`. For large stroke counts, `stageTimes` and `Path2D`-batched `batchReveal` live in `artifex/styles/kit.js` ([style catalog](../styles/catalog.md)).

## Look at a film

`node "<library root>/tools/contact-sheet.js"` strip modes (`--png` images, `--json` metrics): `--frames <n>`, `--at <s,...>`, `--shots` / `--shots --cuts`, `--contacts <path>`, `--armature`, `--figure <name=#hex>` (`2+` figures/parts record `collisions`), `--slip`, `--onion`, `--loop`, `--style-reference <img>`, `--loupe x,y`, and `--sound`.

### Fresh-eyes review

Strip metrics check mechanical invariants (`error: null`, holds, flashes, audio sync/clipping), not visual legibility. Pass rendered strips or `<film>.mp4` to a context-free subagent to spot unshown causes or unintended occlusions.

## Optional `film-scaffold.cjs` schemas

`skills/artifex/film-scaffold.cjs` is optional; pieces may export directly using `core/*`. Scaffold tables populate `state.cues`:

### The treatment

`TREATMENT` holds optional scaffold setup metadata.

### Colour across the film

`PALETTE` maps named colour keys exposed on state for strip diagnostics.

### Plan the film

`SHOTS`, `ELEMENTS`, `ROOM`/`ROOMS` (`room` or `reverb`) and `SOUNDS` (`voice`, `ambience`, `pluck`, `formant`, `bowed`, `reed`, `impact`, `shaker`, `friction`, `bubble`, `wind`, `chip`, `foley` or `instrument`, with `gain`, `pan`, `wet`, `lead`, `trail`, `offscreen`) populate `state.cues`.

### Plan intensity with the story

`BEATS` rows store per-shot timing and numerical `intensity` targets in `state.cues.beats` (`LINT` toggles optional post-cut, question, escalation and focus-jump diagnostics in `state.cues.diagnostics`).

### Continuity

`BLOCKING` (`{ shot, marks, line, cross }`) feeds `seeds --plan`, and `FOCUS` feeds `seeds --shots --cuts`.
