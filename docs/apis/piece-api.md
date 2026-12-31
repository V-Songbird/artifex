---
type: api_spec
summary: "Shows a runnable custom Artifex piece and the public validation, noise, responsive-box, curve-contact and spatial-relation, interactive-piece and session, solving, build-stage reuse, rendering, closed-loop and drawing-rate, camera-rig, key-outline, depth-armature, closed-volume and recess, cross-contour, path-growing, simulation, particle and ribbon, static-layer, sprite, image, filled-solid raster, colour-dissolve, soundtrack, film-finish and cast-shadow entry points."
related_files:
  - core/piece.js
  - core/sim.js
  - core/planck.js
  - tests/sim.test.js
  - examples/cascade.js
  - examples/drape.js
  - core/rand.js
  - tests/rand.test.js
  - core/render.js
  - core/time.js
  - core/camera.js
  - tests/camera.test.js
  - core/particles.js
  - tests/particles.test.js
  - core/film.js
  - core/webgpu-preview.js
  - core/surface-vector.js
  - examples/pixel-field.js
  - examples/refit.js
  - examples/readout.js
  - examples/drift.js
  - examples/settle.js
  - examples/cues.js
  - examples/stride.js
  - core/layer.js
  - core/sound.js
  - core/film-scaffold.js
  - skills/artifex/film-scaffold.cjs
  - core/colour.js
  - core/finish.js
  - core/flash.js
  - core/export.js
  - tests/finish.test.js
  - tests/layer.test.js
  - tests/fixtures/sprite-film.cjs
  - tests/toolkit.test.js
  - tests/piece.test.js
  - tests/render.test.js
  - tests/time.test.js
  - tests/sound.test.js
  - tests/film.test.js
  - tests/webgpu-preview.test.js
  - core/geom.js
  - tests/geom.test.js
  - core/clip.js
  - core/clipper2.js
  - core/armature.js
  - tests/armature.test.js
  - core/path.js
  - core/image.js
  - tools/image.js
  - tests/image.test.js
  - tools/fixtures/image-piece.cjs
  - core/play.js
  - tests/play.test.js
  - tests/page-play.test.js
  - tools/fixtures/play-piece.cjs
  - tools/build-page.js
  - tests/page-preview.test.js
  - core/captions.js
  - tests/captions.test.js
  - core/raster3d.js
  - tests/raster3d.test.js
  - core/strokes3d.js
  - tests/strokes3d.test.js
  - core/stroke-font.js
  - tests/stroke-font.test.js
  - core/cast-shadow.js
  - tests/cast-shadow.test.js
---

# Piece API

[`FIELDS` in core/piece.js](../../core/piece.js) is the authoritative contract, including defaults and validation messages. A piece declares `name`, `size`, and `draw`; optional fields add state, build stages, parameters, outputs, a seed, a timeline, a soundtrack, an explicitly authored GPU pixel preview, the range of boxes it recomposes to, a box timeline, a film finish, images to draw over, from or after, and [play](#interactive-pieces), which makes the piece answer pointer and key input.

## Render a custom piece

From the repository root with the Node.js 22 runtime pinned in `.nvmrc`:

```shell
node -e "const fs = require('node:fs'); const { renderVector } = require('./core/render.js'); const piece = { name: 'first', size: { w: 200, h: 100 }, outputs: ['raster', 'vector'], draw(g) { g.beginPath(); g.moveTo(20, 50); g.lineTo(180, 50); g.stroke(); } }; const result = renderVector(piece, { seed: 1 }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/first.svg', result.svg); console.log(result.marks, 'mark');"
```

Expected output:

```text
1 mark
```

The command writes `out/first.svg`, containing one horizontal stroke. The piece is a still because it declares no timeline.

## Entry points

| Function | Contract |
| --- | --- |
| `validate(piece)` | Returns a normalized copy or throws `PieceError` naming invalid or unknown fields. Its `.diagnostic` is `{ code, path }` for a caller that acts on the refusal: `not-object` (`expected` `'object'`, `got` the type read, such as `'array'`), `unknown-key` (`path` `''`, `expected` every known key, `got` the unknown ones), `missing-key` and `invalid-field` (`path` the top-level field, `expected` its `FIELDS` doc), or `conflict` (`path` the field the message names, which is fine alone but not with another one). Every other `PieceError`, from `atBox`, `parseReframe`, `solve` or a play session, has `.diagnostic` `null`. |
| `atBox(validatedPiece, { w, h })` | Returns the piece at another design box it declares in `boxes`, or itself at its own size; throws `PieceError` naming the box and the range it falls outside. Given a list of boxes instead, returns the piece playing that [box timeline](#box-timeline). See [responsive boxes](#responsive-boxes). |
| `boxAt(pieceOrState, t = 0)` | Returns `{ w, h, x, y, from, to, u }` for the active design box at playhead `t` in `[0, 1]`, reading a validated `piece` or a solved `state` (`{ box, reframe }`). Without `reframe`, returns `{ w, h, x: 0, y: 0, from: 0, to: 0, u: 0 }`; along `reframe`, eases width and height by `ease.smooth(u)` centred in the frame, matching `clock.box`. |
| `solve(validatedPiece, seed, params, options)` | Creates state, applies parameter overrides, and runs named build stages; stage errors are returned in `stages.error`, and a `state()` that throws or returns no object is returned there too, as a stage called `state()` with no stage run. `options.until` names a build stage: `solve` stops after it and returns the state as that stage left it, and a name no stage has throws `PieceError` listing the declared stages. `options.cache`, an object you keep between solves such as `{}`, lets a build whose stages [declare the params they read](#declaring-what-a-build-stage-reads) run again only from the first stage that reads a param that changed; the result then carries `stages.reused`, the number of leading stages not run again, and equals a full solve bit for bit. |
| `drawFrame(surface, validatedPiece, solved, t, options)` | Draws onto a Canvas2D-shaped surface at a quantized playhead; `options.scale` controls output scale, `options.shutter` (`1` to `16`, or `{ samples, angle, jitter }`; `1` draws one instant) averages `draw` in linear light over sub-frames as [`finish.shutter`](#film-finish) describes, and `options.export: true` enables a declared `finish.shutter` while keeping live preview at `S = 1`. |
| `renderVector(piece, options)` | Validates, solves, and renders SVG, returning `svg`, `marks`, `seed`, `t`, `stages`, and `manifest`. |
| `playheads(piece)` | Returns the playheads of every distinct drawn frame, or `[0]` for a still. |
| `renderSound(validatedPiece, solved, options)` | Resolves to an `AudioBuffer` of `round((frames / hz) * sampleRate)` samples per channel or `null` without `sound`. See [soundtrack](#soundtrack). |
| `manifest(validatedPiece, solved)` | Builds the replay manifest (`artifex`, `piece`, `seed`, `size`, `outputs`, `params`, plus `sourceDigest` when `validatedPiece[SOURCE_DIGEST]` is set, and `reframe`, `images`, `session` when present). |
| `SOURCE_DIGEST` | `Symbol.for('artifex.sourceDigest')`, preserved across `validate()`. `loadExternal` and bundled external pages attach the 64-hex SHA-256 of the piece entry and reached local helpers/JSON data so `manifest.sourceDigest` binds exports to their source bytes. |
| `exportFilm(validatedPiece, solved, env, options)` | Exports an H.264 MP4 film (`{ bytes, report }`) from `core/film.js`. Once `solve()` finishes, `draw` is pure in `(state, t)`, so when `bundle`, `Worker` and `OffscreenCanvas` are supplied and `solved.state` carries only structured-cloneable data (each worker gets its own copy, never shared memory), `options.workers` from `2` to `32` draws frame batches in parallel across an `OffscreenCanvas` worker pool and feeds `VideoEncoder` in strict `0 .. frames - 1` order. The calling thread draws the first two frames itself, so a film needs at least four frames for a pool; `report.workers` is the number of workers used, `1` without a pool, and `report.oneThread` says why one thread drew a film that was asked for more, or drew frames of it again, such as `state.pen (HTMLCanvasElement) cannot be copied to workers`; it is `null` otherwise. `report.offerWorkers` is `true` for a film nobody asked workers for that drew slower than it plays and that workers could draw. `report.setupMs` is the time before the pass that made the film began: choosing and testing the browser's video encoder, and any pass dropped. The default is `1`, one thread. In Edge, `readout`, `bloom` and `halation` (sRGB and `linear: true` on a page canvas, and all four on CPU for an `OffscreenCanvas` film canvas; sRGB `bloom` and `halation` still differ on a forced memory redraw pass of a page canvas while the GPU is active), a GPU-drawn canvas under a shutter, short unclipped zooms (`zoom 2 s`), moving partly off-canvas clipped layers and layers on single-use scratch canvases on CPU conversion (on GPU conversion, pooled arm 0 differed on 1 drawn-frame readback in 2 of 2 final runs while pooled arm 1 matched one thread) give the same bytes either way, and `npm run browser` requires `readout` and `drift` (`readout` and `pool-scratch` without WebGL2). A pooled film drawn on a GPU-backed canvas, as `growth`'s is, can differ even when the one-thread film repeats, because Edge's GPU does not rasterize every mark the same way twice ([films that do not repeat](../knowledge/output-formats.md#films-that-do-not-repeat)); `drift` paints on a memory canvas of its own and repeats. Measured pooled films also still differ for a GPU-drawn canvas drawn into a sprite on the CPU route, a clipped zoom (`g.clip()`) across fractional device edges, a 16-second unclipped zoom (GPU variance over 384 frames), a layer moving by whole pixels inside the canvas, a static layer first appearing after the first two frames (1 drawn-frame readback on GPU and CPU pool 0, 9 on CPU pool 1 with matching pooled bytes, and 48 to 71 encoded video samples from frame 48), a lead-seen layer that later holds a new scale or clipped place (7 drawn-frame readbacks on GPU and CPU, up to 15 on one GPU arm with readback variance, and 51 to 115 encoded video samples), and a still layer painted past its box at two scales or partly off the canvas; near the pixel cap, copies can also differ. [Frame workers](../knowledge/output-formats.md#frame-workers) lists what was measured on both routes. Ask for the pool when speed matters more than a byte-identical file; `npm run replay` still judges the result. `report.workerRedraws` counts the frames the calling thread drew because a worker failed or the pool stopped answering. Pieces whose `solved.state` holds functions, symbols or DOM canvases fall back to drawing sequentially on one thread; a frame whose draw throws in a worker is drawn again on the main thread, and only a throw there fails the export. |

Import validation and solving from `core/piece.js`; import the rendering functions from `core/render.js`. `renderVector` accepts seed, parameter, playhead, and background options. It throws when a build stage fails or vector output is unsupported.

The vector surface that `renderVector` draws on throws on a raster operation such as `drawImage`, `fillText` or `clearRect`, and the error names the operation. It also throws, naming the property, on a composite mode, filter or shadow that SVG paths cannot carry: `globalCompositeOperation` takes only `'source-over'`, `filter` only `'none'`, and `shadowBlur`, `shadowOffsetX` and `shadowOffsetY` only `0`. `shadowColor` takes any value, because Canvas2D draws no shadow without a blur or an offset. Draw an overlap or a shadow as its own shape in the colour it should have, or declare the piece raster-only.

On raster-only pieces (`outputs: ['raster']`, exported to PNG stills and MP4 films), `draw(g, ...)` receives a native Canvas2D context supporting `g.font`, `g.fillText`, `g.strokeText`, `g.textAlign` and `g.textBaseline` directly. When `'vector'` is in `outputs` (`outputs: ['raster', 'vector']` for SVG) or explicit single-line/parallel-stem plotter lettering is desired, draw letters with [`core/stroke-font.js`](../../core/stroke-font.js): `text()` strokes a line in any of its `faces` (`mono`, `sans`, `serif`, `italic`, `bold`, `script`, `gothic`; every face covers Spanish letters `áéíóúüñÁÉÍÓÚÜÑ¿¡` and common symbols `+ % = ° — « » €`, and `missing(str, { face })` lists any unsupported characters), and `display()` strokes a word with `weight`, optional `outline` and `shadow` passes across the whole string. For variable-width calligraphic or shaped strokes over glyph polylines returned by `glyph(ch, { face })`, pass each run to [`broadNib`, `pointedNib` or `skeletal`](#hobby-curves-nib-strokes-and-bent-shapes) in `core/path.js`. Draw an image under `if (g.canvas)`, so the SVG keeps only the marks; see [images](#images). `renderSound` takes `OfflineAudioContext`, `sampleRate` (48000) and `channels` (2) options; Node has no Web Audio, so a caller outside a browser supplies the context. [`core/film.js`](../../core/film.js) exports films; see [output formats](../knowledge/output-formats.md#mp4).

Do not require [`core/export.js`](../../core/export.js) from a piece. It saves files for the page, the site and the tools. Its PNG, film and `save` functions need a browser document, and a piece also draws where there is none, such as in Node for `npm run examples` and `npm run bench`.

## State and time

Parameters declare `{ min, max, value, meaning }`. Validated values reach drawing code through `state.params`. The short `meaning` describes the parameter's visual effect. It must be a non-empty string of at most 120 characters, or validation refuses the piece. Each declared parameter should affect the output. A `--param` sweep of the [contact-sheet tool](../knowledge/command-line-tools.md#contact-sheet-sweeps-and-metrics) reports whether it does, as `window.__sheet.sensitivity`.

A timeline declares `time: { duration, hz, loop?, soundPreroll? }` with `duration` in seconds and `hz` in frames per second. Both flags are booleans and default to false. [Sound preroll](#sound-preroll) requires `loop: true` and a `sound` function. A still declares `time: null` or leaves it out.

`draw(surface, state, t, clock)` receives a normalized, quantized playhead. Use `clock.frame` for frame-indexed simulation snapshots instead of advancing state inside `draw`. `clock` also exposes `frames`, `seconds`, `duration` (the declared `time.duration`, 0 for a still), `hz`, and `loop`.

For more than one frame, a looping timeline uses `i/n` and a non-looping timeline uses `i/(n-1)`. A single-frame timeline uses playhead zero. Drawing and export use one frame grid, computed inside Artifex; a piece only receives `t` and `clock` in `draw` and never computes the grid itself.

For fixed source, input data, parameters, output configuration, and execution environment, repeated seed/playhead pairs must produce the same frame. Use addressed randomness from [`core/rand.js`](../../core/rand.js); do not make drawing depend on prior calls or wall-clock time.

## Declaring what a build stage reads

A build stage is `[name, fn]`. It can take a third item, the names of the params it reads: `[name, fn, ['spread']]`. A solve can then skip the stages before the first one that reads a param that changed, so a slider move is cheap when the early stages are slow. A piece that declares nothing solves as it always has.

- `[]` says the stage reads no param.
- A stage with no third item can read any param, as before, and runs again on every solve.
- Each name must be a param the piece declares, and can appear only once. `validate` refuses a name the piece does not declare, a repeated name and a third item that is not an array of non-empty strings, and names the stage.

A stage that declares its reads is held to them in every solve, with a cache or without. It sees `state.params` as a frozen copy that holds its declared names as plain values and throws on every other declared param: `stage "push" read params.warmth, which it does not declare; declare it in the stage's reads`. The error comes back in `stages.error`, as any stage error does, so a missing name fails in a test or an export and never leaves a picture that ignores a slider. A stage must read params through `state.params` while it runs. A stage that keeps the view, as in `s.keep = s.params`, makes the state uncopyable (see below), and a read that goes round the view cannot be checked.

Declare a stage that reads nothing as `[]`, not by leaving the item out: a stage with no third item makes every stage after it run again, and nothing after it can be reused. Put the slowest stages, and the ones that read the fewest params, first.

### Reuse a solve

```js
const cache = {};
const first = solve(piece, 1, { warmth: 0.2 }, { cache });   // runs every stage
const next = solve(piece, 1, { warmth: 0.8 }, { cache });    // runs `colour` alone
```

Keep one `cache`, an object that starts as `{}`, for the piece you solve in turn, and pass it to each `solve`. The first solve runs every stage and keeps a copy of the state as it stands before each stage that reads a param. A later solve compares each param with the last solve's by `Object.is`. It starts from the copy kept before the first stage that declares nothing or reads a param that changed, and runs that stage and every stage after it. When no stage reads a param that changed, it starts from the copy kept before the last stage that reads a param, so a param only `draw` reads still runs that one stage again. To keep it cheap, end the build with a stage that reads the params only `draw` uses and does nothing else, such as `['hold', () => {}, ['tone']]`.

`stages.ms` still lists every stage, with 0 for a stage not run again. `stages.reused` is the number of stages at the start that were not run again, which is the index of the stage the solve started from: 0 on the first solve. The key is there only when the cache is in use. A build with no declaring stage, or a solve with `options.until`, has none, and `until` neither reads nor writes the cache.

A new piece, seed, box, box timeline or list of images starts the cache again. A solve that reuses returns the state a full solve returns, equal bit for bit, in memory of its own: nothing it hands back is shared with the cache or with an earlier solve, so changing one result cannot change the next.

This piece declares three stages. The table shows which run when params move after a first solve at the same seed and box.

```js
params: {
  spread: { min: 0, max: 1, value: 0.5, meaning: 'moves the dots apart' },
  warmth: { min: 0, max: 1, value: 0.5, meaning: 'shifts the colour from cool to warm' },
},
build: [
  // Reads no param, so it runs once however the params move.
  ['scatter', (s) => { s.dots = Array.from({ length: 20000 }, (_, i) => ({ x: (i * 7919) % 1000, y: (i * 104729) % 1000 })); }, []],
  // Changes what scatter made, so a move of spread starts from the state kept before this stage.
  ['push', (s) => { for (const d of s.dots) d.x += s.params.spread * 50; }, ['spread']],
  ['colour', (s) => { s.hue = 200 - 160 * s.params.warmth; }, ['warmth']],
],
```

| Params that moved | Stages that run | `stages.reused` |
| --- | --- | --- |
| none | `colour` | 2 |
| `warmth` | `colour` | 2 |
| `spread` | `push`, `colour` | 1 |
| `spread` and `warmth` | `push`, `colour` | 1 |

### When a solve runs every stage

A solve runs every stage, and says so with `stages.reused` of 0, when:

- it is the first solve with that cache, or the piece, seed, box, box timeline or images changed;
- the last solve failed: a failed build clears the cache, so the next solve is a full one;
- a param moved that the first stage reads, or the first stage declares nothing, so there is no earlier stage to start after;
- no stage after the first reads a param, so no copy is kept to start from. Such a build is solved in full every time, whatever moves;
- the state holds something a copy cannot reproduce exactly. A function, a symbol, a class instance, a `Map`, a `Set`, a `Date`, a getter or setter, a sparse array, an array or typed array with an enumerable property or a symbol key of its own, a frozen object, a `Buffer`, two typed arrays on one buffer and a view of part of a buffer are all refused. A property that is not enumerable, put on an array or a typed array with `Object.defineProperty`, is not looked for: listing every own name costs over twice as much as the check made, so keep such data in a plain object. Plain objects, arrays, strings, numbers (`-0`, `NaN` and bigint included), `undefined`, `null` and typed arrays that each own their whole buffer copy exactly, and a reference shared by two parts of the state stays shared. A piece whose state cannot be copied solves in full every time, and the cache stays off until the piece, seed, box or images change.

A cache costs memory and a copy. It keeps up to one copy of the state for each stage that reads a param, and a solve that reuses copies the state it starts from. A solve also copies the state before each reading stage it runs after the first, and looks through each typed array in that copy for properties of its own, which takes tens of milliseconds for a million elements: 17 ms for a state's one array of 590 thousand. A move of a param that an early stage reads is slower than without a cache when a later stage reads a param and the state holds large typed arrays. It pays when the stages it skips take longer than those copies, so time your piece's slider move before and after you declare reads. `solve` still makes the state and copies the images on every solve. The built page passes a cache of its own on every slider move of a piece without `play`, and starts it again when you choose another piece. It solves a piece with `play` in full.

## Interactive pieces

A piece that answers a person declares `play` instead of `time`. The registered example [`noughts`](../../examples/noughts.js) is one, a game against a sun in the margin; how to design such a piece is in [interactive pieces](../../skills/artifex/reference/interactive.md) of the runtime skill. The declaration:

```js
play: {
  hz: 60,                        // ticks a second, a whole number from 1 to 240; 60 when left out
  inputs: ['pointer', 'key'],    // what it listens to; both when left out
  step(state, inputs, tick, R) { /* advance one tick; the only code that changes state after the build */ },
  describe(state) { return 'Two marks; the cursor is in column 4.'; },  // optional, one sentence for a screen reader
  targets(state, t) { return [{ name: 'cell-1', label: 'Top-left cell', x: 10, y: 10, w: 40, h: 40 }]; }, // optional, named hit/focus regions in design units
  panel(state, target) { return { title: 'Cell 1', rows: [['Marks', '2']], actions: [{ id: 'reset', label: 'Clear' }] }; }, // optional, accessible popover anchored to a declared target
}
```

A session starts from the solved state at tick 0. Each tick, `step` gets the inputs that landed in it, in order: `{ kind: 'down' | 'move' | 'up', x, y }` in design units (plus `target: name | null` when `play.targets` is declared), `{ kind: 'key', key, down }` with the key's `KeyboardEvent.key`, or `{ kind: 'action', target, action }` when a `play.panel` action button is activated. `tick` counts from 1. `R` is `rng(seed)`, the [addressed source](#noise) of the session's seed, so a choice made with `R('opponent', 'move', tick)` is the same on every run. The picture is `draw(surface, state, t, clock)` with `t` the session time in seconds, `tick / hz` plus the part of a tick already passed, and `clock` holding `tick`, `frame` (the same), `seconds`, `hz`, `reducedMotion`, and `focus` (the focused target's `name` or `null`, present only when `play.targets` is declared). `draw` stays pure in `(state, t)`; game state changes only in `step`.

`play.targets(state, t)` is optional: a piece without it behaves identically to before. When declared, it returns an array of up to `MAX_TARGETS` (256) objects in design units, each with a unique `name` (1 to 64 characters), a human-readable `label` (1 to 120 characters), and exactly one shape: rectangle `{ x, y, w, h }` (`w, h > 0`), circle `{ cx, cy, r }` (`r > 0`), or polygon `{ points: [[x, y], ...] }` (at least 3 finite pairs). Unknown keys or mixed shapes throw `PieceError`. Hit testing uses painter's order (the last matching target wins). On the built page, declared targets set `cursor: pointer` only when hovering a target, mirror each target as a visually hidden `<button>` element for keyboard and assistive-technology focus and activation (reconciled in place so focus survives moving targets), and pass the focused target name as `clock.focus` so the piece draws its own focus indicator without the page drawing a ring. `smallTargets(targets, minSize = 24)` reports targets whose bounding box width or height is under `MIN_TARGET_PX` (24 design-independent pixels) by name and dimensions without throwing.

`play.panel(state, target)` is optional and requires `play.targets` (refused by `validate` otherwise). When declared, activating a target (pointer press/tap or Enter/Space on its hidden button) evaluates `play.panel(state, targetName)` and opens an accessible target-tethered popover (`popover="manual"`, `role="dialog"`, `aria-labelledby`, reconciled in place so keyboard focus and mid-click pointer presses survive live row updates, with `aria-controls` and `aria-expanded` on the target buttons) clamped inside the viewport in both studio and `--player` views. Returning `null` or `undefined` closes the panel; otherwise it returns `{ title, body?, rows?, actions? }` with `title` (1 to 120 characters), optional `body` (up to 600 characters), optional `rows` (up to 16 `[label, value]` pairs, 1 to 80 and 0 to 160 characters), and optional `actions` (up to 8 `{ name, label }` or `{ id, label }` items with unique name/id 1 to 64 characters and `label` 1 to 80 characters, normalized to `{ name, label }`). Pressing `Escape` dismisses the panel and restores focus to the triggering target button or canvas; clicking an action button queues `{ kind: 'action', target, action: name }` for the next tick (recorded in `session.log` as `[tick, 'action', target, action]`). External pages whose piece omits `play.panel` emit zero panel markup, CSS or wiring.

`clock.reducedMotion` is true when the session was played asking for reduced motion: the page reads the `prefers-reduced-motion` setting once as a session starts, the saved session keeps it as `reducedMotion: true`, and its film and stills draw with it, so the export still shows what was played. Hold idle motion still under it, such as something that turns or breathes on its own; what the player's own input moves stays.

`step` makes sound by pushing cues onto `state.cues.sounds`: `{ tick, name, wet, pan }` with exactly one of `voice`, `pluck`, `formant`, `bowed`, `reed`, `impact`, `shaker`, `friction`, `bubble`, `wind`, `chip` or `ambience` (`CUE_KINDS`), holding the spec that [`core/sound.js`](../../core/sound.js) function takes. `tick` is the tick it plays at, the current one or later; `name` (1 to 64 characters) addresses its seeded noise, so give each cue its own; `wet`, from 0 to 1 (0 when left out), sends it to the session's one room; `pan`, from -1 (left) to 1 (right), 0 when left out, places both the dry cue and its room send through a `StereoPannerNode` (omitting `pan` or setting `0` leaves the audio graph unchanged so earlier sessions render bit-identical bytes). Unknown cue keys are refused by name. A build may push cues at tick 0.

The list only grows: the session keeps a copy of each row as it is pushed, and a cue with an unknown key, the wrong shape, an out-of-range `wet` or `pan`, an earlier tick or a list that shrank stops the session with a `PieceError` naming it. The page plays each cue at once, through the same function, on a context it makes on the first press or key, routed with its shared room through one `-6 dB` fixed-headroom bus and a 4x-oversampled `-2 dBFS` soft-ceiling limiter (linear up to `0 dBFS` raw cue sum so a single quiet cue stays uncoloured, with a smooth `tanh` ceiling above). At most `MAX_LIVE_CUES` (24) cues sound at once live: once full, the page drops the oldest quietest sounding cue over an 8 ms fade, reports the cap once in the session panel (`#soundnote`), and exposes `sounding` and `dropped` on `window.__artifex.read().play`. A browser starts sound only after a gesture, so cues pushed before it, a build's tick-0 cues among them, are heard only in the exports; a session's film renders every cue offline at its tick and levels the soundtrack as any film's. A session that pushed no cue makes a silent film.

A session is a pure function of the seed, the parameters and the input log, so `step` must read nothing but its arguments: no wall clock, no `Math.random`, no device data. Nothing can prove that of arbitrary code; the browser check catches a fixture that breaks it, as replay catches a film. A piece with `play` takes no `time`, `sound`, `preview` or `boxes`, each refused by name: its length is the session's, one `draw` serves the live page and every export, and a session replays at the box it was played at. A piece with `play` can declare `finish`: `drawFrame` skips it during live play so interactive frames stay fast, and applies it to session films (including `shutter`) and exported stills (`opt.export`). Because both the live page and session films pass sub-tick seconds into `draw`, keep what `draw` needs between ticks (such as earlier values or event start ticks) in `state` inside `play.step` rather than extrapolating past discrete step transitions.

[`core/play.js`](../../core/play.js) runs sessions:

| Function | Contract |
| --- | --- |
| `session(piece, seed, params, { reducedMotion })` | A session at tick 0: `{ piece, solved, state, tick, log, sounds, reducedMotion, advance(inputs), targets(t), panel(target), describe(), save() }`. `advance` steps one tick and records its inputs in `log`, moves within one tick folded to the last; when `play.targets` is declared, pointer inputs passed to `step` carry `target: name \| null` without changing the saved log format, and `panel(target)` evaluates and validates `play.panel(state, target)`. An input of another kind or shape, or one the piece does not listen to, throws `PieceError` naming it. `targets(t)` returns the validated targets at `t` (default `tick / hz`). `sounds` holds a copy of every cue pushed so far, in order. Drawing `piece` from `solved` at `tick / hz`, with `drawFrame`'s `reducedMotion` (and `focus`) options, draws the session. A build that fails throws, naming the stage. |
| `rerun(piece, file, onTick, { params, maxMs, now })` | Runs a saved session again from its seed and parameters, calling `onTick(session)` at tick 0 and after every tick; returns the session at its last tick. Optional `params` overrides `file.params` (merged over `file.params` and validated against `piece.params`) while keeping the same seed, `reducedMotion` and log; optional `maxMs` (positive finite number, measured with `now` or `performance.now`) is checked between replayed ticks after `solve` finishes (not interrupting a single long `solve` or `step`, and keeping a replay that already reached `file.ticks`), throwing `PieceError` with `code: 'RERUN_TIMEOUT'` if exceeded. |
| `checkSession(validatedPiece, file)` | Throws `PieceError` naming the first way `file` is not a session of the piece. |
| `film(piece, file, name, { fps, subTick })` | The saved session's film: a validated piece lasting `(file.ticks + 1) / hz` seconds at `fps` frames per second (default `piece.play.hz`, positive finite number), at the session's seed and parameters, carrying any declared `finish` and a soundtrack of the session's cues when it pushed any. Each frame draws at `clock.seconds` with the session stepped to `floor(clock.seconds * hz)` and sub-tick time passed through (`subTick`, default `true`), so custom frame rates and `finish.shutter` sample smoothly inside and across ticks; passing `subTick: false` holds each frame at `tick / hz` so prior shuttered session exports replay identically. `manifest.session` records `fps` only when it differs from `hz` and `subTick: true` when exported with shutter. Every film, still and replay tool takes it as any piece with a timeline. |
| `targetsAt(piece, state, t)` | Evaluates and validates `piece.play.targets(state, t)` at `t` (default `0`), returning normalized copies, or `[]` when `play.targets` is omitted. |
| `targetBounds(target)` | Returns `{ x, y, w, h }` bounding a validated rect, circle or polygon target in design units. |
| `panelAt(piece, state, target)` | Evaluates and validates `piece.play.panel(state, target)`, returning a normalized `{ title, body?, rows?, actions? }` copy or `null`. |
| `pointerParallax(pointer, size, { maxOffset, maxShift, reducedMotion, deadzone, curve, clamp })` | Pure 2.5D camera/layer offset for pointer `[x, y]` or `{ x, y }` (`null` centres at `0`) over `size` `{ w, h }` or `[w, h]`. Returns `{ x, y, normX, normY, at(depth) }` clamped to `[-1, 1]` (unless `clamp: false`) and scaled by `maxOffset` (or alias `maxShift`, `number` or `[sx, sy]`, default `16`), optional per-axis `deadzone` in `[0, 1)` (default `0`) and response `curve` (`> 0`, default `1`). When `reducedMotion` is `true`, returns `0` offsets (`at(depth)` returns `[0, 0]`) so `clock.reducedMotion` holds camera sway still. |
| `hitTarget(targets, x, y)` | Returns the last matching target's `name` (painter's order) for design point `(x, y)`, or `null`. |
| `targetCenter(target)` | Returns a representative interior point `{ x, y }` of a validated rect, circle or polygon target (using an interior scanline midpoint fallback for concave polygons). |
| `hitPoint(targets, name)` | Returns an unoccluded interior hit point `{ x, y }` for target `name` among `targets` (painter's order), preferring `targetCenter`, or `null` when absent or completely covered by later targets. |
| `smallTargets(targets, minSize)` | Returns `[{ name, label, w, h }]` for every target whose bounding box width or height is under `minSize` design units (default `MIN_TARGET_PX`, 24). Never throws on small targets. |
| `autoSession(piece, options)` | Synthesizes a deterministic pointer-press session for a piece declaring `play.targets`, pressing each reachable target in turn (scaling default `leadTicks`, `holdTicks`, and `settleTicks` with `hz`, up to `maxPresses` = 32) and returning `{ session, presses, unreachable, smallTargets, ticks }`. |
| `CUE_KINDS`, `cueNode(ctx, R, cue, at)`, `cueEstimate(cue)`, `renderCues(ctx, R, cues, hz, duration)`, `MAX_LIVE_CUES` | Frozen map of the 12 sound-cue functions (`voice`, `pluck`, `formant`, `bowed`, `reed`, `impact`, `shaker`, `friction`, `bubble`, `wind`, `chip`, `ambience`); one cue's sound started at `at` seconds (wrapped in a `StereoPannerNode` when `cue.pan` is non-zero, or passing `pan` to `voice` when its spec omits `pan`, and leaving `pan` omitted or `0` untouched); a pure `{ duration, level, hold }` estimate for live voice stealing; every cue before `duration` rendered dry and through one room into `ctx.destination`, each input taking at most two, so the same cues render the same bytes; and `MAX_LIVE_CUES` (24), the page's cap on simultaneously sounding live cues. |
| `digest(log)` | The log's digest, `fnv1a32:` and 8 hex digits, as a session's files record it. |

A saved session is the manifest fields (`artifex`, `piece`, `seed`, `size`, `outputs`, `params`) with `hz`, `ticks` and `log`, and `reducedMotion: true` when it was played so. The log is `[[tick, kind, ...values], ...]` in tick order: `[tick, 'down', x, y]`, also `'move'` and `'up'`, `[tick, 'key', key, down]`, or `[tick, 'action', target, action]`. It is data, checked by shape and never run; it holds at most `MAX_EVENTS` (50000) rows over at most `MAX_TICKS` (216000, an hour at 60 ticks a second) ticks. A pointer moving on every tick logs one row a tick, so it fills the log in about 14 minutes at 60 ticks a second. A tick past either cap, like a `step` that throws, stops play in the page with the error shown, and **save session** still writes every tick played before it.

The page plays a piece with `play`: each animation frame advances as many ticks as real time asks, at most four, so a stall drops time rather than replaying it as a burst, and a hidden page advances none: the session holds its tick as the page hides and again as it shows. `npm run film` refuses an interactive piece without `--session`. The canvas takes focus, the primary pointer and the keys (arrows, Enter, Space, Escape and single characters, without repeats; Tab and shortcuts stay with the page). Moving a declared parameter slider keeps the live session: the page solves again with the new parameters and replays the session's input log silently up to the current tick without drawing or sounding replayed cues (already-sounding live cues finish naturally), posts a polite status note beside the sliders (`#paramnote`) warning that replayed state can differ where a parameter feeds `step`, and writes the active parameters when you select **save session**. If replay throws or exceeds 500 ms between ticks (measured after `solve`), the page starts a new session from tick 0 with an empty log and reports that fallback beside the sliders. Changing the seed, changing the piece, or selecting **restart** starts a fresh session from tick 0 with an empty log and clears the note; **save session** writes `<name>-<seed>.session.json`. `describe` is announced in a live region when its sentence changes. While a piece is played, the page's **PNG 1x**, **PNG 4x**, **PNG 8x**, **MP4 1920 px**, and **MP4 1x draft** buttons (or **WebM film** where the browser cannot encode H.264 or neither AAC nor Opus for session sound cues) are enabled; **SVG** is enabled when `outputs` includes `'vector'` and stays off for raster-only pieces. **PNG** and **SVG** save the session's current tick (`t = 1`, or `0` at tick 0), and the film buttons save the session played so far from tick 0 at `play.hz` frames a second with any sound cues pushed so far and any declared `finish`. Live stepping pauses and session-mutating controls and export buttons disable while an export runs so ticks do not advance or compete with encoding (key and pointer releases still drain cleanly on resume instead of sticking), then controls restore and play resumes from the same tick once the export finishes or fails unless play was already stopped. Each live export qualifies its filename with `-t<ticks>` (for example `<name>-<seed>-t<ticks>@1x.png`, `<name>-<seed>-t<ticks>.svg`, or `<name>-<seed>-t<ticks>-<W>x<H>.mp4`), records `session: { hz, ticks, digest, file }` in its manifest naming `<name>-<seed>-t<ticks>.session.json`, and downloads that exact companion `.session.json` beside the image or film so `npm run replay` verifies the pair even after live play continues.

`npm run film -- <piece> --session <file> [--fps <n>]` saves the session's film at `<n>` frames per second (defaulting to the session's `hz`, one frame per tick), and `npm run still -- <piece> --session <file> --at <seconds>` saves the frame holding those seconds; without `--out`, each is named after the session file. When the piece declares `play.targets`, omitting `--session` on `npm run film`, `npm run still -- --at <seconds>` (`--at > 0`), `npm run flashes`, or a `npm run seeds` time strip synthesizes an automatic session through `autoSession`, writes `<stem>-auto.session.json` beside exported films and stills for `npm run replay`, and reports any targets under 24 design units. Both refuse `--seed` beside `--session`, and the film refuses `--reframe` and the still `--box`, since a session plays at its own seed and box. Their manifests record `session: { hz, ticks, digest, file }`, adding `fps` only when it differs from `hz` and `reducedMotion: true` when the session holds it, and each command puts a copy of the session beside the file it saves. `npm run replay` reads that session beside the file, uses `session.fps` when present (defaulting to `play.hz` for older manifests without it), refuses one whose log or tick count differs from the manifest, then draws the file again from it. Replay is as long as the session, since every tick is stepped, and exact in the engine that recorded it.

## Noise

The noise functions in [`core/rand.js`](../../core/rand.js) take the addressed source `R = rng(seed)`, a point in lattice units, and a field `name`. The same seed, point and name always give the same value. Two names give independent fields, so give each use of noise in a piece its own name; an omitted `name` is `'field'`, and an omitted `octaves` is 4. Scale the point to set the feature size: `noise2(R, x / 80, y / 80, 'grain')` has about one feature per 80 design units.

| Function | Returns |
| --- | --- |
| `noise2(R, x, y, name)` | Value noise in `[0, 1)`. Its slope is zero on every lattice line, so do not differentiate it. |
| `gradient2(R, x, y, name)` | Gradient (Perlin) noise within `0.5 ± sqrt(2)/4`, about `[0.146, 0.854]`, not the full `[0, 1)`. Smooth in value, slope and curvature; use it for gradients, curls and angles. |
| `periodic2(R, x, y, px, py, name)` | `gradient2` that repeats every `px` units across and `py` units down, so tiles placed side by side show no seam. Each period must be an integer from 1 to 65536; any other value throws. In the tile that starts at the origin, away from its right and bottom edge cells, it equals `gradient2`. |
| `fbm(R, x, y, octaves, name)` | Summed octaves of `noise2`, in `[0, 1)`. Each octave is its own field, and each is 2.17 times finer than the last. |
| `turbulence(R, x, y, octaves, name)` | Summed octaves of `gradient2`, each folded about its middle, in `[0, sqrt(1/2)]`. The folds leave sharp creases between soft billows, as in smoke or marble. Octaves follow `fbm`'s rule. |
| `worley2(R, x, y, name)` | Cell (Worley) noise from one seeded point per lattice cell, as `{ f1, f2, id }`. `f1` is the distance to the nearest point, below `sqrt(2)`; `f2` is the distance to the second nearest, below 1.81, and never less than `f1`. `id` is an integer that names the nearest point's cell. |
| `blueTile(R, name)` | A `Float32Array` of 4096 values, row by row on a toroidal 64 x 64 Void-and-Cluster blue-noise tile (`name` defaults to `'blue'`). Every `(k + 0.5) / 4096` for `k = 0..4095` occurs once, with mean `0.5` and suppressed low-frequency energy, cached per `(R, name)` and returned as a copy. |
| `blue2(R, x, y, name)` | Samples `blueTile(R, name)` toroidally at `(Math.floor(x) & 63, Math.floor(y) & 63)` with no allocation. Add `dither * (blue2(R, x, y, name) - 0.5)` before `Math.round` to quantise continuous 8-bit ramps without shifting black, white or exact levels. |

`worley2` draws a Voronoi diagram. `f1` is zero at each point and grows towards the cell edge. `f2 - f1` is zero exactly on the edge between two cells, so a small threshold on it draws cracks. `id` is the same for every point one cell owns: `R('tile', 'hue', id)` gives each cell its own colour.

Only `noise2` and `fbm` fill `[0, 1)`. To map any value to another range, use `remap(v, inLo, inHi, outLo, outHi)` from [`core/num.js`](../../core/num.js).

For directional and narrowband surface noise whose local orientation, spatial frequency and frequency bandwidth are controlled together, use `gabor(R, options)` from [`core/field.js`](../../core/field.js): it returns a seeded Sparse Gabor field `(x, y) => value` centred on `0` (about `[-1, 1]`), steered by an angle, `[dx, dy]` vector or `(x, y)` orientation field, with `anisotropy` from `0` (isotropic narrowband) to `1` (aligned) and optional `octaves`; see [Sparse Gabor noise](fields.md#sparse-gabor-noise).

For form that grows by rule from a seed, use [`core/grow.js`](../../core/grow.js): `lsystem` and `turtle` rewrite a word and draw it with tropism and collision pruning, `differential` folds a line without letting it cross itself, and `grayScott` returns reaction-diffusion fields as two maps whose spots and stripes can follow a direction; see [growth by rule](grow.md).

## Responsive boxes

`size` is the design box a piece draws at. A piece that declares `boxes: { w: [min, max], h: [min, max] }`, in design units, accepts any box in those ranges and lays itself out for it; `size` must lie in them and is the box used when nobody chooses one. `boxes` defaults to `null`: such a piece draws only at `size`, as before, and its state gets no box.

`atBox(piece, { w, h })` returns a copy of the validated piece whose `size` is that box. Everything that reads `size` then takes the box: `solve`, `drawFrame`, `renderVector`, the page's canvas and its PNG, SVG and film exports, and the manifest, which records it as `size`. `solve` sets `state.box = { w, h }` before the build stages run, so stages and `draw` compose for the box rather than stretching one composition. A box outside the ranges, or any box but its own size for a piece without `boxes`, is refused by name.

```js
const { validate, atBox } = require('./core/piece.js');
const { renderVector } = require('./core/render.js');

const piece = validate(require('./examples/refit.js'));
const tall = renderVector(atBox(piece, { w: 405, h: 720 }), { t: 1 });
tall.manifest.size;   // { w: 405, h: 720 }
```

The box is chosen per export: a film is drawn at one box, or along a [box timeline](#box-timeline) inside one frame, because a film's frame size cannot change while it plays. The built page shows width and height sliders for a piece that declares `boxes`, rebuilds as they move and keeps the box in its address bar as `box=WxH`; `__artifex.setBox(w, h)` does the same from a script. The page's live player, `?player=1`, shows the piece alone, fitted to the window: a piece with `boxes` that plays no [box timeline](#box-timeline) takes the window's box, held inside its ranges, and recomposes on every resize without stopping playback; any other piece is scaled whole. It starts playing at once unless the piece has a soundtrack, which waits for a click or key because a browser starts sound only inside a gesture.

The player was checked by hand on one Android phone: it recomposed on rotation without stretching and kept playing, paused and resumed on a tap, and started a soundtrack on the first tap. It has not been checked on iOS.

`npm run seeds -- <piece> [count] [playhead] --box WxH` draws a contact sheet at a box, and `npm run replay` draws a file again at the box its manifest names.

### How refit scales with the box

[`examples/refit.js`](../../examples/refit.js) fills a container that takes the box less a fixed margin with things that are never scaled down, so a box no roomier and no taller than the default holds fewer of the same things at their size. Every thing is scaled by one factor, the same for all of them: the square root of the ratio of the container's room to the default box's, times the fourth root of the ratio of its height to the default's, where that comes to more than one, and one where it comes to less. No box scales the things down, and the factor changes with the box without a jump.

A roomier box holds bigger things, its largest box about half as many as the default box; a taller box holds bigger things too, because a thing takes more frames to fall and settle through it, even a box narrower than the default with less room; a box no roomier and no taller than the default keeps the things at their size and holds fewer. A film scales them for the roomiest box its [box timeline](#box-timeline) visits, never for its frame, which is never shown, and the factor never passes what the smallest box the timeline visits can take, one of the smallest things high with the clearance a release needs, so a film that visits a small box is not emptied of things too big for it.

The solve's cost is the number of things the sim steps by the frames it steps them through. A thing in free fall above everything it could touch is stepped outside the sim until it comes within reach of the pile; once every thing has landed in a still box, only what still moves is simulated, with what it could reach, until nothing in the pile moves a unit a frame, and the pile is then held.

Measured in Node on one desktop machine under load, at the smallest grain and the strongest grip, the default box solves in about three seconds, give or take the fifth that a pile's last second of settling varies by; the wide short boxes whose factor comes to about one, which hold up to an eighth more things than the default box, take up to a tenth or so longer, and every other declared box less. The film along its own timeline is not bound by that: it simulates the whole pile on every frame on which its box moves, and takes longer at the smallest grain than any still box does.

The walls and the floor are three [moving walls](#moving-walls) of `core/sim.js`. Run `node --test tests/piece.test.js` for the `boxes`, `atBox` and `state.box` contracts, and `node --test tests/examples.test.js tests/replay.test.js tests/contact-sheet.test.js` for refit, replay at a box and `--box`.

### Box timeline

A film can change its box while it plays. A piece that declares `boxes` and a timeline can also declare `reframe`: a list of two or more boxes, each `{ t, w, h }`, at strictly increasing playheads `t` in `[0, 1]`. Every box must lie in the `boxes` ranges. The film's frame stays the largest box, the widest width by the tallest height, and `size` must equal it, so every frame of the film has one size.

```js
reframe: [
  { t: 0, w: 1280, h: 720 },     // wide
  { t: 0.34, w: 1280, h: 720 },  // held
  { t: 0.56, w: 405, h: 720 },   // portrait, centred in the 1280 x 720 frame
],
```

The box holds before the first entry and after the last. Between two entries it moves from rest to rest, by `ease.smooth`, centred in the frame. Two entries at the same playhead are refused, so the box never cuts from one size to another.

The piece does the recomposing, because only it knows which of its elements is which:

- `solve` sets `state.box` to the frame and `state.reframe` to a copy of the list, so a build stage can lay the piece out once at each box, as it would lay out that box alone.
- `drawFrame` passes `clock.box = { w, h, x, y, from, to, u }`: the box's current size, its top-left corner in the frame, the indices of the two entries it is between, and how far it has got, `u` from 0 to 1, linear in the playhead. Draw each element from its place in layout `from` towards its place in layout `to`, so it travels there rather than jumping.
- The piece also paints the whole frame, including the part outside the box. Nothing in `core/` clips the drawing to `clock.box`, so the area around a smaller box shows whatever the piece draws there, and the film shows that area too. How to paint it is the piece's choice; a box that marks another time wants one plain colour (see [films](../../skills/artifex/reference/films.md)).
- A piece without `reframe` gets no `state.reframe` and no `clock.box`, and its recipe and files do not change.

The recipe records the list as `reframe`, and `npm run replay` draws the file again along the list it names. `atBox(piece, [{ t, w, h }, ...])` plays another list; one box, `atBox(piece, { w, h })`, replaces the list, even at the piece's own size. The page plays the piece's own list until its width or height slider moves, and names a box in its address bar only when one replaces the list.

To play another list, write it as `t:WxH` entries separated by commas, such as `0:1280x720,0.5:405x720,1:720x720`. The page reads it from its address bar as `reframe=`, and `__artifex.setReframe([{ t, w, h }, ...])` plays a list from a script. `npm run film -- --reframe` and `npm run seeds -- --reframe` take the same text; see [command-line tools](../knowledge/command-line-tools.md#saving-a-film). `parseReframe(text)` in `core/piece.js` reads the text into a list and refuses by name an entry not written `t:WxH`; `atBox` then refuses by name a list the piece cannot play. The page shows that refusal as its error and keeps the piece's box. The address bar names a list chosen this way, and never the piece's own list.

The live player, `?player=1`, plays a list, the piece's own or the address bar's, with its frame fitted whole into the window. A piece without a list takes the window's box, as before; so does a link that names `box=`.

### How refit fills a changing box

[`examples/refit.js`](../../examples/refit.js) declares a list that goes from wide to portrait to square. Its build fills the container once: things rain in from above the frame while there is room for the smallest of them, each over the run of columns, a small thing wide each, with the most room for it, a thing too big for the room there is now being passed over, so a short box takes the things that fit it; once no run of columns has room, the container is full and stays full while the box stands still, though the pile packs closer as it settles, and [`core/sim.js`](../../core/sim.js) solves the pile frame by frame, the walls and the floor being three of its [moving walls](#moving-walls) that follow the box, so `draw` only looks up the frame; a still box's pile is held once it is at rest, nothing in it moving a unit a frame, and never before.

A container a few of its biggest things wide packs looser than a wide one, and the fill counts on less of its room there, so it is not overfilled by things that then land over the rim. To decide whether the container is full, the build counts the things still falling in as the height they will add to the columns under them. A falling thing covers more columns than its own width, by up to a column on either side. A wide container counts the thing's whole height on each of those columns, which leaves room for the heap that a rain piles where it lands.

Things that grip little cannot heap in a narrower container, so there the thing's area is spread over the columns it covers: none of it at three of its biggest things wide, all of it at one, and in proportion between; and all of that at the default grip, 0.25, and under, none of it at a grip of 0.5 and over, and in proportion between, since things that grip more heap up the walls. So a channel barely wider than its biggest things, declared full while its drops are still in the air, lands nearer the rim than a count of their whole height leaves it: on the timeline of its test in `tests/examples.test.js`, a 405 by 1920 box held still and then widened to the largest box, it lands within the room one more of the smallest fourth of its things would need.

The rain stops in time for its last drop to land before the box next narrows, so the walls never close under a rain, and a box that narrows releases nothing, because the walls would squeeze out what it let in; it squeezes the pile: a thing climbs over its neighbours to the nearest place that holds it, and what no longer fits shrinks away, as described below, kept inside the walls, and inside the box, as they close: a thing that comes to rest with its centre over the rim, or a landed thing the closing walls push up through the pile so that it pokes over the rim.

Nothing is taken in mid-air: a thing falling in is never taken, even as it bounces off the pile, because it lands first; a landed thing that the squeeze flings up flies on until it touches the pile again, or a wall where it is drawn, and goes there, since the sim's wall lines reach on up over the box to keep it inside but no wall is drawn there. A thing over the rim goes only while its contact reaches the floor or a drawn wall: it is within a touch of one, or of a thing that is, and so on from thing to thing, so two things flung up together that touch only each other both fly on. One flung up out of the frame goes out of sight.

A thing that goes shrinks away over five frames from its lowest contact, so it never floats off what held it. Of the things it touches when it goes, the floor, a wall where it is drawn or another thing, the build records the one whose contact point is lowest, and `draw` keeps the shrinking thing touching it at that contact, as far from it as when it went. When that lowest contact is another thing that goes on the same frame, the build first waits for that thing to get its own contact.

If the things that go on one frame wait only on each other, the first of them that touches something settled, the floor, a wall, a thing that stays or one that already has its contact, takes the lowest of those instead, and each thing on the way from it, from lowest contact to lowest contact up to where that way loops back, takes the thing before it; the loop then takes its own lowest contacts in turn. So a thing takes a contact other than its lowest only when its lowest is a thing that shrinks from it, directly or through others, and two things that go together never each shrink from the other, tied to nothing else.

On the floor, it shrinks down to the floor. Against a wall, it shrinks towards the wall, and at the wall's lip once the lip comes down past the contact. On a thing, it stays touching that thing's drawn disc at the angle where they touched, and moves with that thing, whether the thing is whole, shrinking away too or still growing; a thing still growing is followed where it is drawn, as it slides along what holds it. The shrinking thing is then kept inside the walls, and inside the box if it went inside it. Only the drawing changes: the solved frames and the count each frame shows stay the same.

Nothing falls in only to vanish: while a box widens, every thing that arrives stays, and so does every thing in a still box, except that a still box whose things grip more than the default 0.25 might, in rare boxes, lose one or two things (a known limit; the piece's own film loses none). A box that widens lets the pile relax towards the wall that moved, keeping its order, and the room it opens fills without a rain: nothing falls in after the first fill. Instead, the next things appear in index order.

While the box moves, as many appear in a frame as find a place; once it stops, as many as a still box's rain would bring, looking at up to three times as many things as it may take. A thing that no place takes waits, and is tried again first on the following frames, up to three a frame, oldest first, because the places a big thing needs open later than a small one's. When more than nine things wait, the oldest is passed over for good. Without that wait, the big things were passed over and a widened box ended with a heap of small things half as high as a fill at that size.

On the timelines of the growth test in `tests/examples.test.js`, its own film and four widenings, the widened box ends holding whole things over at least four fifths of the area that a box filled at that size holds them over, and at least nine tenths of it after a widening that stops, or that narrows and then holds still, or from a tall narrow box, whose slumped column keeps flowing to the end of the film. A very fast widening, or one another test plays, may end short of that.

Each appears in the deepest place where it rests without overlapping anything: in a corner of the floor, on the floor beside a thing, against a wall that stands still on a nearly still thing, or cradled between two things. A pile that a widening box lets slump keeps flowing, so a thing that appears on it moves with it; one that appears on the floor starts with the floor's motion, so it stands on the floor while the box grows taller and the floor descends. Things that hold it, the one beside a wall as much as the two of a cradle, must have landed, move no faster than a landed thing, and be at least a quarter its size as they are drawn now.

A whole thing always is, the biggest thing being less than four times the smallest, so a big thing can find a place on a heap of smaller ones; the rule only keeps a thing in its first frames of growth from holding things much bigger than it is drawn. Two things that cradle it must move together, within two units a frame of each other, sit lower than its centre, leave a gap between them clearly narrower than it, and not be drawing apart fast enough to spread that gap by two units while it grows; it starts with their motion.

A place in the path of a thing it does not touch, moving towards it so that it would run into it while it grows, is passed over: under a thing still sinking, or beside one that the slumping pile carries along; of the things a place touches, only the neighbour of a place on the floor may be creeping towards it, since a wall's thing stands nearly still and a cradle's two move together, so the pile may nudge a thing born on the floor along it. The exception is a neighbour that stands over the floor place, its centre higher than the place's top, and sinks towards it by more than a unit a frame: the place is then passed over, because a big thing slumping onto a place under its overhang would crush what grows there.

It then grows from nothing to its size in that place over five frames, the reverse of how a thing that no longer fits shrinks away: one on the floor grows up from its lowest point, so it stands on the floor at every size; one held by things grows from its contact with the last-born of them, drawn touching that holder's drawn disc, whole or itself still growing, at the angle it touches it whole and as far from it as whole, so it neither hangs over a holder drawn small nor over the gap of a cradle, nor sinks into what holds it, and slides along that holder into its place as it grows.

`draw` moves it straight there from where it would grow alone, and stops it short where it would end nearer another holder than whole, in anything else drawn, a holder shrinking away included, or in the floor, so it rests on what stops it; the way itself is never drawn, so it may skim a holder it ends clear of, and a thing it already starts in does not hold it back, a solved pile leaving only overlaps of a hair. A thing that shrinks away from the growing thing, directly or through others, does not stop it either, because that thing moves with it. On the growth test's timelines the way never ends in anything, so no test pins that stop.

Holders are placed before what rests on them, so a chain of them rests as drawn. This changes only the drawing: the solved frames, and the replay manifest, are the same. Its weight grows with its area, so it rests on what holds it without pushing it apart. On the same timelines, nine in ten of these things stay within two units of what holds them while they grow, and none sinks twenty units below it; a fast widening may lift a growing thing off what holds it. A thing whose area would take the things it holds past the area its pile can fill is passed over; that cap is set by the container's size and how loosely a pile packs in it. A still box counts as full once its pile is at rest and no place is left, or once the things it holds take all of that area.

A box that moves while the container is still filling follows the same rule, because arrivals and walls are both functions of the frame: a box that narrows before the first things could land releases nothing until it stops, and a box that widens before the container is first full keeps the rain going, since the first fill ends the first time the container is full while its box stands still. Its last drops may still be falling then: nothing is released after it, whatever the box does, and nothing grows until they have landed, so nothing grows in a place where a thing still falling in could land on it. Nothing grows within five frames of a coming narrowing either, as the rain stops before one: a thing the walls squeezed out while it grew would pop, its shrink starting from its full size.

Nothing falls out of the bottom of the frame, and nothing rises on its own. Run `node --test tests/piece.test.js` for the `reframe` rules and `clock.box`, `tests/examples.test.js` for refit's fill, squeeze and arrivals, and `tests/replay.test.js` for replay along a list. To see the film, run `npm run film -- refit` and `npm run replay -- out/refit.mp4`.

## Authored time

[`core/time.js`](../../core/time.js) shapes motion over the playhead without knowing what moves.

| Helper | Contract |
| --- | --- |
| `span(a, b, x)` | Where `x` sits in the window `[a, b]`, as `[0, 1]`, held at both ends. The three values share one unit: playhead, seconds or frames. A zero-length window is a cut: `0` before `a`, `1` from `a` on. A window with `b < a` or a non-finite value throws. A window reaches `1` only if it closes by the last frame's playhead, which is `1` on a timeline that does not loop and `(n - 1) / n` on one that loops, where `n` is `clock.frames`; close it by then, as [`examples/drift.js`](../../examples/drift.js) does with `span(st.birth, Math.min(st.birth + st.span, 1), t)`, or count in frames and close it by `clock.frames - 1`. |
| `ease.<name>(u)` | A rate curve: how far a move has got after `u` of its time. `linear`; cubic `in`, `out` and `inOut`; `smooth`, the smoothstep; `back`, which passes its mark by about 10% and settles; and `bump`, which rises to `1` at the middle and returns to `0`. Outside `(0, 1)` each returns its end value exactly. The table is frozen. |
| `tween(a, b, rate)` | The function `x => rate(span(a, b, x))`, so a timed move is one value that `draw` and `sound` can both read. Any function of `[0, 1]` can be the rate. |
| `keys([[at, value, rate], ...])` | A function of the same unit as `at`: passes through each value at its `at`, and moves to the next key at the rate this key names, or straight when it names none. See [key tracks and gaits](#key-tracks-and-gaits). |
| `flow([[at, value], ...])` | A function of the same unit as `at`: passes through each value at its `at` without stopping there, on a smooth curve that never leaves the range of the two keys around it. See [key tracks and gaits](#key-tracks-and-gaits). |
| `gait(start, lengths)` | A function of the same unit as `start`: counts steps, the whole part being the step under way and the fraction how far through it. `contacts` lists where each step begins. See [key tracks and gaits](#key-tracks-and-gaits). |
| `gaitAt(walk, x, { count, duty, phases })` | Which contacts of a `gait` are down at `x`: `count` channels (default 2) taking turns, each `{ index, planted, anchor, nextAnchor, u, duty, phase }`. See [key tracks and gaits](#key-tracks-and-gaits). |
| `drawingAt(clock, n)` | The drawing a frame shows when each drawing is held for `n` frames, `2` (the default) on twos and `3` on threes: `{ seconds, index }`, the time of the hold's first frame and the drawing's count from `0`. `clock` is the `draw` clock or any `{ frame, hz }`. Read a held subject's pose at `seconds` and seed its marks by `index`; keep the camera on `clock`. A still's clock (`hz` 0 at frame 0) gives the first drawing, `{ seconds: 0, index: 0 }`. A looping film keeps every hold whole only when its frame count is a multiple of `n`. See [films: pace](../../skills/artifex/reference/films.md#pace). A missing frame throws `TypeError`; a rate that is not positive (outside a still's clock), or an `n` that is not a whole number of frames from `1`, throws `RangeError`. |
| `looped(f, length, blend)` | A function of time that repeats every `length`, before 0 as well as after it. It is exactly `f` until the last `blend` of each cycle (default `length / 4`). There it eases into `f` read one cycle earlier, which runs up to `f(0)`, so it crosses the seam with the position and speed `f` has at 0. `f` must answer finite numbers from `-blend` up to `length`, because it is read before 0. A corner or a jump `f` has at 0 stays. An `f` that travels, such as `s => s`, is carried back over the blend and gains nothing a cycle. In seconds, `length` is `clock.frames / clock.hz`, the time the [frames](#state-and-time) fill, not `clock.duration`: 1.02 s at 24 Hz is 24 frames, which fill 1 s. In frames, `length` is `clock.frames`. An `f` that is not a function or a moment that is not finite throws `TypeError`; a `length` that is not positive and finite, or a `blend` that is not above 0 and at most `length`, throws `RangeError`. The returned function is frozen. |
| `palindrome(length, rate)` | A function of time that goes from 0 at the start of each cycle to 1 half way and returns over the same values. With the default `rate`, `ease.smooth`, it rests at the turn and at the seam. A rate that moves at its ends, such as `ease.linear`, makes a corner at both. `length` is as for `looped`. A cycle of an even number of frames draws the turn; on an odd number the turn falls between two frames. A whole [camera route](#camera-rig) played there and back is `route.viewAt(route.duration * envelope(clock.seconds))`. A `rate` that is not a function or a moment that is not finite throws `TypeError`; a `length` that is not positive and finite throws `RangeError`. The returned function is frozen. |
| `cadence(clock, rate)` | The drawing a frame shows at `rate` drawings a second, at any frame rate: `{ seconds, index }`, the drawing's own start and its count from `0`. `drawingAt` takes frames a drawing instead. A pose read at `seconds` and marks seeded by `index` are the same at each instant two frame rates share: on a looping film, only when `clock.frames / clock.hz` is equal; a film that does not loop needs no such condition. Holds are as even as whole frames allow, so they differ by a frame at most, except that the end of a film that does not loop can cut its last hold shorter, even to one frame. `seconds` can fall between frames. On a looping clock, `rate` becomes the nearest rate that fits a whole number of drawings, at least one, in `clock.frames`, so the last drawing is not cut short: 7.3 a second over 2 s becomes 15 drawings. A rate above `hz` skips drawings. Variants cycled with `index % k` show one twice across the seam when the number of drawings leaves 1 over `k`; a `k` above 1 that divides that number does not. `clock` is as for `drawingAt`, and a still's clock gives `{ seconds: 0, index: 0 }`. A missing frame throws `TypeError`. A `hz` that is not positive and finite (outside a still's clock), a `rate` that is not positive and finite, or a looping clock without a whole number of `frames` from `1` throws `RangeError`. |
| `bars({ bpm, beats, start, swing })` | A beat grid: `seconds(bar, beat)` is the second a bar and beat sit at, `beat` fractional for subdivisions and past the bar for the next, swung off-beats when `swing` is above 0 (two thirds through the beat at 1); `frame(bar, beat, hz)` is the nearest whole frame, rounded as `shots` rounds a cut, so a cut on a bar line shares the beat's frame. `beats` defaults to 4, `start` (the second of bar 0 beat 0) to 0 and `swing` to 0; the grid carries all four. Frozen. Invalid values throw `RangeError` or `TypeError` by name. See [score and beat grids](../../skills/artifex/reference/sound.md#score-and-beat-grids). |
| `euclid(k, n, rotation)`, from `core/score.js` | `k` onsets spread as evenly as `n` steps allow, as a list of `n` true and false; `rotation` (default 0) starts it that many steps later. `euclid(3, 8)` is `x..x..x.`. |
| `tones(chord)`, `shift(chord, moves)`, from `core/score.js` | A triad is `{ root, minor }`, `root` a pitch class from 0 to 11. `tones` gives its three pitch classes. `shift` takes a string of moves, each keeping two notes and moving the third by a tone at most: `'P'` to the parallel (C major to C minor), `'R'` to the relative (C major to A minor), `'L'` the root down a semitone (C major to E minor). |
| `lead(from, chord)`, from `core/score.js` | Where each voice goes for the next chord with the least motion: `from` is the voices' MIDI notes, low to high, `chord` the pitch classes to reach. Every voice lands on the chord, every pitch class sounds when there are voices enough, no voice crosses another, and the moves sum to the least there is. Returns the new notes; `hertz` of `core/sound.js` gives each its frequency. |
| `barCuts(lengths, { bpm, beats, start })`, from `core/score.js` | Shots as long as whole bars, so every cut lands on a downbeat: each of `lengths`, in seconds, is rounded to the nearest whole number of bars, a half going up, never under one. Returns `[{ bars, start, end }]` in seconds. See [score and beat grids](../../skills/artifex/reference/sound.md#score-and-beat-grids). |
| `extendChord(chord, kind)`, `scale(root, mode)`, from `core/score.js` | `extendChord` gives a triad's pitch classes with an extension, root first: `kind` is `'triad'`, `'sus2'`, `'sus4'`, `'6'`, `'7'` (the default), `'maj7'`, `'add9'`, `'9'`, `'m7b5'` or `'dim7'`. `scale` gives `mode`'s pitch classes over `root`, a pitch class from 0 to 11: `'major'` (the default), the church modes by name, `'minor'`, `'harmonic-minor'`, `'melodic-minor'`, `'pentatonic'`, `'minor-pentatonic'` or `'whole-tone'`. Either feeds `lead`. An unknown kind or mode throws `RangeError` and lists the names. |
| `express(notes, { R, name, tonic, arch, humanize })`, from `core/score.js` | New note events, `[{ at, note, ... }]` with `note` a MIDI number, each given a `velocity` and a `tension`. Velocity swells toward the phrase's middle by `arch` (from 0 to 1, default 0.25) and rises with the note's distance from `tonic` (a pitch class, default 0), the tritone highest. With `R`, each onset moves by up to `humanize` seconds (default 0.008, at most 0.1) and each velocity by up to 0.06, addressed `R(name, 'timing', i)` and `R(name, 'accent', i)`; `name` defaults to `'phrase'`. Velocity stays from 0.05 to 1 and `at` never goes below 0. |
| `shots(list, timeline)` | Resolves `[[name, seconds], ...]` onto the whole frames of a `clock` or a sound `timeline`. Returns frozen `{ name, index, start, end }` objects; `end` is exclusive. Each shot needs its own name: a list that gives two shots one name, such as `wide`, throws `RangeError` with `shots: "wide" names two shots; give each shot its own name`. |
| `shotAt(film, frame)` | The resolved shot that holds a whole frame, found by integer comparison. |
| `spring({ stiffness, damping, delay })` | A function of seconds since a cue: how far a part released on a damped spring has got towards its mark, from `0` at rest to `1`. See [springs and followers](#springs-and-followers). |
| `follow(driver, { stiffness, damping, delay })` | A function of seconds since a cue: where a part hung on a spring behind `driver` sits. It trails a moving driver, passes it when the driver stops and settles on it. |
| `recoil(events, { stiffness, damping, delay, scale })` | A function `(seconds) => displacement` summing damped velocity kicks across `events` (numbers `t`, or `{ t \| at \| seconds, weight \| normalImpulse }` in non-decreasing time order; `scale` defaults to `1`). A single unit-weight hit is `0` up to `t + delay`, peaks at `1` at `t + peakAt`, rings when under-damped, stays within 0.1% of rest from halfway between `t + delay` and `t + settle`, and eases continuously to exactly `0` at `t + settle`; an empty list answers `0` everywhere. |
| `speechTrack(cues, { hz, hold, anticipation })` | A frame-quantized viseme track `(seconds) => { frame, viseme, open, wide, round, closure, bite, tongue, relax }` returning pure articulation weights in `[0, 1]` from `phonemes`, `formants` or `text` cues, with frozen `hz`, `hold` and `events`. See [speech tracks](#speech-tracks). |
| `expoScale(from, to, u)` | Log-space interpolation between two positive finite scales, holding a constant relative step ratio across uniform steps of `u`. Unclamped `u` supports overshoot rates; exact `from` at `u === 0` or `from === to` and exact `to` at `u === 1`. See [scales, custom curves, speed ramps and cut carry](#scales-custom-curves-speed-ramps-and-cut-carry). |
| `cubicBezier(x1, y1, x2, y2)` | A frozen rate function `(u) => y` from `(0, 0)` to `(1, 1)` with `x1, x2` in `[0, 1]` and finite `y1, y2` (allowing overshoot outside `[0, 1]`). Clamps `u <= 0` to `0` and `u >= 1` to `1`; plugs into `tween` and `keys`. See [scales, custom curves, speed ramps and cut carry](#scales-custom-curves-speed-ramps-and-cut-carry). |
| `timeRemap(keys)` | A frozen analytical speed-ramp integrator `remap(filmTime) => sceneTime` from `[[at, speed, mode?], ...]` (`mode` `'linear'` or `'smooth'`, positive finite speeds), anchored at `sceneTime(0) = 0`, with `remap.speedAt(filmTime)` and monotone inverse `remap.filmTimeOf(sceneTime)` for exact picture and sound cue alignment. See [scales, custom curves, speed ramps and cut carry](#scales-custom-curves-speed-ramps-and-cut-carry). |
| `matchedCut(opts)` | A frozen velocity-continuous cubic Hermite carry `(t) => value` across `[cut, cut + duration]` from explicit `{ cut, duration, from, to, velocity, endVelocity }` or outgoing `{ track, cut, duration, to, from?, velocity?, endVelocity?, eps? }`, exposing `cut`, `duration`, `from`, `to`, `velocity`, `endVelocity` and `velocityAt(t)`. See [scales, custom curves, speed ramps and cut carry](#scales-custom-curves-speed-ramps-and-cut-carry). |

Each cut lands on the frame nearest its time, `round(hz * elapsed)`, and shots are compared as integers. A boundary summed in seconds can land a float either side of a frame: `0.1 + 0.2` is not `0.3`. The frame at `start` is the cut into a shot. The list must fill the timeline exactly, and each shot must hold at least one frame. A still has no shots. Each violation throws `RangeError` by name; a malformed list or entry throws `TypeError`. Each name must be unique: to cut back to an earlier shot, give the return its own name, such as `wide-2`. Resolve the same list with `clock` in `draw` and with `timeline` in `sound`, and picture and sound cut on the same frame.

Within a shot, `span(shot.start, shot.end - 1, clock.frame)` runs from `0` on its first frame to `1` on its last. `(clock.frame - shot.start) / (shot.end - shot.start)` is the fraction of the shot's time instead; it reaches `1` only at the next cut. A cut is always a hard cut: the module has no transitions.

The samples on this page require `artifex/core/...`, which the Artifex tools resolve for a piece they load; a plain Node `require` does not, so load such a piece with `loadExternal` ([external pieces](../knowledge/command-line-tools.md#external-pieces)).

```js
const { ease, tween, shots, shotAt } = require('artifex/core/time.js');

const SCORE = [['wide', 2], ['close', 1.5]];   // fills the 3.5-second timeline
const rise = tween(0.25, 1.25, ease.out);      // timed in seconds

const piece = {
  name: 'two-shots',
  size: { w: 400, h: 300 },
  outputs: ['raster', 'vector'],
  time: { duration: 3.5, hz: 24 },
  draw(g, state, t, clock) {
    const shot = shotAt(shots(SCORE, clock), clock.frame);
    g.fillStyle = '#f4f1e8';
    g.fillRect(0, 0, 400, 300);
    g.translate(200, 150);
    if (shot.name === 'close') g.scale(2, 2);   // the cut changes the framing
    g.fillStyle = '#1b1b1b';
    g.beginPath();
    g.arc(0, 60 - 120 * rise(clock.seconds), 20, 0, Math.PI * 2);
    g.fill();
  },
};
```

[`examples/readout.js`](../../examples/readout.js) cuts a reading and a one-second rest on whole frames, and schedules its notes from the same shots. [`examples/drift.js`](../../examples/drift.js) times each stroke with `span`. [`examples/cues.js`](../../examples/cues.js) writes its moves (`tween` at named rates), its bumps (`ease.bump`, including a blink) and its scene changes into one cue table in its build; `draw` and `sound` read only that table. Each scene change starts on its `shots` boundary and turns the parts one after another over a short blend, or all at once at `blend: 0`. Run `node --test tests/time.test.js` for the span, rate, tween, key track, gait, held drawing, closed loop, palindrome, cadence, shot, beat grid, spring and follower contracts.

Use `{ name: 'first', ...filmScaffold({ SHOTS: [['opening', 2]] }) }` with `filmScaffold` from `artifex/core/film-scaffold.js` for a two-second piece. It defaults to 1280 × 720 at 24 frames per second with empty cue tables. The shot lengths set the duration before tempo adjustments. An explicit `DUR` must equal `shotDuration(SHOTS)`. The room send `SEND` ranges from 0 to 1 and defaults to 0.25. Use `GROUND(g, state)` to replace the gray background. It stays fixed when the camera moves and can be cached, so it must be independent of time. Only functions declared directly on `PAINT` and `CUSTOM_SOUNDS` serve as callbacks.

The [film scaffold](../../skills/artifex/film-scaffold.cjs) keeps a cue table in `s.cues` too. Its optional `blocking` rows, `{ shot, marks, line, cross }`, give each shot's subject marks in design units and the two marks its line of attention runs between; `npm run seeds -- <piece> --plan` draws them and flags a shot that shows the line from the wrong side unless its row has `cross: true`.

A scaffold sound row can also carry `gain`, a list of `[seconds, gain]` keys from the film's start that make the row's whole level (dry and room) follow the picture. The level ramps linearly between keys and holds the first key's gain before it and the last key's after it; a gain of 1 leaves the row as its voice or ambience sets it. Keys round to whole frames after THE TEMPO, as `at` does. The build refuses a `gain` that is not a list of keys, a key that is not a pair of two numbers of 0 or more, keys out of order (list them in time order, a frame or more apart) and keys that land on one frame (move them a frame or more apart). The music warning reads each row's level after its gain keys. See [plan the film](../../skills/artifex/reference/films.md#plan-the-film).

### Springs and followers

A rate curve arrives when its window closes. A spring arrives when its physics lets it: a part with weight gets there late, passes its mark and rings, or creeps in. Both helpers take seconds since a cue, such as `clock.seconds - 1.5` or the seconds since a shot's first frame, and both are pure: the same time gives the same value however the playhead arrived.

- `stiffness` is in 1/s² for a unit mass: `sqrt(stiffness)` is the natural frequency in radians a second, so four times the stiffness is twice as quick.
- `damping` is the damping ratio. Below `1` the spring is under-damped: it passes its mark by `exp(-damping * PI / sqrt(1 - damping²))` of its travel at its first peak and rings. At `1` it is critical: the quickest arrival that never passes the mark. Above `1` it is over-damped and creeps in without passing it.
- `delay` defaults to `0` and holds the part at rest for that many seconds after the cue.

`spring(opts)(s)` is `0` for `s` up to `delay` and leaves from rest after it. Its `settle` property is the time since the cue from which the value stays within 0.1% of `1`, delay included; schedule the next beat after it. Long after the cue the value is exactly `1`, for any finite time. A part kicked off its mark at the cue and coming back to rest, a recoil, is `s < 0 ? 0 : 1 - spring(opts)(s)`; with a delay it holds the kicked pose first. Scale either with `lerp`, as a tween's value is scaled. The returned function is frozen.

`follow(driver, opts)(s)` reads `driver`, any function of seconds since the same cue, `delay` seconds late: a tween, a spring or another follower. The part is at rest on its driver at the cue and sits on the driver before it. Drag holds it `2 * damping / sqrt(stiffness)` seconds of travel behind a driver moving at a steady speed; when the driver stops, the part passes it unless heavily damped, then settles on it. A driver at rest keeps the part on it exactly. Each call steps from the cue at 240 steps a second, reading the driver once a step and taking it as straight between steps, and carries the spring exactly across each step, so a call's work grows with `s`: about 0.07 ms for 10 seconds in Node. Keep cues within the film.

Every invalid stiffness, damping, delay, driver or time throws by name, such as `spring: damping must be a positive, finite ratio, got 0; 1 is critical`. Neither helper allocates per call.

```js
const { lerp } = require('artifex/core/num.js');
const { ease, tween, spring, follow } = require('artifex/core/time.js');

const body = tween(0, 0.8, ease.inOut);                               // seconds since the cue
const tail = follow(body, { stiffness: 150, damping: 0.4, delay: 0.05 }); // arrives late, overshoots
const land = spring({ stiffness: 220, damping: 0.35 });               // a landing that rings

// In draw, with the cue at 1.5 seconds:
const s = clock.seconds - 1.5;
const bodyX = lerp(80, 320, body(s));
const tailX = lerp(80, 320, tail(s)) - 30;
const hit = s - 0.8;                                                    // the move lands
const squash = 1 + 0.2 * (hit < 0 ? 0 : 1 - land(hit));                 // and recoils
```

### Key tracks and gaits

A tween moves between two values. A key track strings many: the poses a part must hit, the breakdowns between them and the holds, on one line per part. A gait counts the steps of a walk or a run, so the picture and the footsteps read one schedule.

`keys(list)` takes `[at, value]` or `[at, value, rate]` entries in time order:

- `at` is a time in the unit the track is read in: frames, such as `clock.frame`, or seconds. Two keys may share an `at`; a key may not come before the one listed ahead of it.
- `value` is a finite number. Each value is exact on its key.
- `rate` is the rate curve from this key to the next, such as `ease.out`. Without one the move is straight. The last key's rate is never used.

Two keys with one value are a hold. Two keys at one `at` are a cut: the earlier value before that moment, the later value from it on. Before the first key the track holds the first value, and after the last key the last value. The list is copied, so changing it afterwards does not change the track. The returned function is frozen.

`flow(list)` takes `[at, value]` entries, with the same rules for `at` and `value`, and strings them on one smooth curve instead of a separate move per key. With `keys`, an eased key brings the part to rest on every pose and a straight key changes its speed there at once; a flowing track carries its speed through each key, slower where the poses are close and faster where they are far apart. At each key its slope is a weighted harmonic mean of the straight slopes either side, so between two keys it never passes outside their two values: it does not overshoot, and two keys with one value are a hold that stays still. Where the track turns back, at the ends and on each side of a cut, it is at rest. With two keys it is `ease.smooth`. A key takes no rate, and an entry with one is refused. Every other rule, and every refusal, is as for `keys`, with `flow:` in place of `keys:`.

`gait(start, lengths)` takes the time the first step begins and the length of each step, in one unit. Lengths may differ, as when steps quicken. The returned function answers `0` before `start`, then the step count: `2.25` is the third step, a quarter of the way through. After the last step it answers `lengths.length`. Within a step the count rises straight with time; shape each part's move with a key track over the fraction. `contacts` is the frozen list of step boundaries, from `start` to the end of the last step, in the same unit.

Count a gait in frames and read it with `clock.frame`. Lengths in seconds are summed as decimals, so a contact can land a hair after the frame that should show it: `0.1 + 0.2` is not `0.3`. The picture then turns the step one frame after its footfall. In frames, whole lengths give whole contacts, and the sound finds each one at `contact / timeline.hz`.

`gaitAt(walk, x, { count = 2, duty = 0.6, phases = null })` reads a `gait` function as `count` contact channels, such as the feet of a walker or the pads of a crane, taking turns. One cycle of all channels spans `count` steps. Channel `j` starts its cycle at `phases[j]` of the way in (default `j / count`, each in `[0, 1)`; `phases` fixes `count` and a `count` that disagrees is refused) and stays down for `duty` of it, a number or one per channel, each in `(0, 1)`. It returns the frozen `{ stride, step, phase, contacts }`, `stride` being `walk(x)`, with each contact frozen `{ index, planted, anchor, nextAnchor, u, duty, phase }`.

A planted contact keeps one `anchor` for its whole stance while `u` runs 0 to 1; a swinging one leaves `anchor` for `nextAnchor`, `u` its progress. At touch-down `nextAnchor` becomes the planted `anchor`, so a planted anchor never changes while down and a held contact does not slide. A `walk` that is not a `gait` function, a moment that is not finite, options that are not an object, and a `count`, `phases` or `duty` outside those rules throw by name, such as `gaitAt: duty must be a number in (0, 1) or a list of 2 of them, got 1`.

Every invalid list, key, rate, length or time throws by name, such as `keys: entry 2 at 3 comes before entry 1 at 5; list keys in time order`.

```js
const { keys, gait, ease } = require('artifex/core/time.js');

// A walk of four 12-frame steps from frame 24, then two quicker ones.
const walk = gait(24, [12, 12, 12, 12, 10, 10]);
// The hips over one step: lowest a quarter through, highest three quarters.
const hips = keys([[0, 0, ease.out], [0.25, -1, ease.inOut], [0.75, 1, ease.in], [1, 0]]);

// In draw:
const w = walk(clock.frame);
const hipY = 300 - 4 * hips(w % 1);   // the fraction is the step's phase
const leftLeads = Math.floor(w) % 2 === 0;

// In sound: a footfall on every contact after the first.
for (const frame of walk.contacts.slice(1)) {
  const at = frame / timeline.hz;
  // start the footfall voice at `at`
}
```

[`examples/stride.js`](../../examples/stride.js) walks a jointed figure this way. The legs, the hips and each arm's swing read key tracks over the phase of one gait: the hips sink and rise, each foot turns about its heel as it lands and about its toe as it leaves, and the arms swing against the legs. The chest, head, forearms and hands each hang on a damped spring behind those keys, so they lag, carry on past and settle after every contact. The camera follows the hips' mean pace, averaged over about two steps, so it does not change speed at each contact. Each contact after the first plays a footfall on its frame. Run `node --test tests/examples.test.js --test-name-pattern stride` to check that a planted foot never slides, the camera eases across contacts, the upper body overlaps the keyed walk, and each footfall sounds on the frame its heel lands.

See [motion and armature](../../skills/artifex/reference/contract.md#motion-and-armature) in the runtime skill for combining key tracks, gaits, armatures and outlines.

#### Speech tracks

`speechTrack(cues, { hz = 24, hold = 2, anticipation = 0.12 })` turns timed speech cues into deterministic, frame-quantized viseme weights in `[0, 1]` without assuming any face geometry or drawing style. `cues` is an array of cue objects in non-decreasing `at` order (seconds, `>= 0`), each with a positive finite `length` (seconds), optional `level` in `[0, 1]` (default `1`), optional `onset` consonant string, and one of:

- `phonemes`: an array of phoneme tokens or a space-separated string (case-insensitive, trailing stress digits `0`, `1` or `2` stripped), mapping to the canonical visemes `REST`, `MBP`, `FV`, `AA`, `EH`, `IY`, `OH`, `OO`, `L`, `SZ` and `TDN`.
- `formants`: a vowel preset (`'a'`, `'e'`, `'i'`, `'o'` or `'u'`) or a list of `[hertz, bandwidth, level]` formant triples classified by nearest `(log F1, log F2)` centroid, with optional `to` target vowel or formant list.
- `text`: an orthographic string translated by a compact ~60-rule deterministic ASCII fallback covering multi-graphs (`tion`, `sion`, `ough`, `igh`, `ch`, `sh`, `th`, `ph`, `wh`, `ng`, `ck`, `qu`, `kn`, `wr`, `mb`, vowel digraphs, r-controlled vowels), magic-`e` lengthening, soft `c`/`g`, double-consonant collapse and clause punctuation pauses; non-letter characters such as digits yield no active events.

An empty `cues` list returns a neutral rest track (`viseme: 'REST'`, all articulation weights `0`, `relax: 1`). Every query `track(seconds)` snaps to `frame = Math.floor(seconds * hz + 1e-9)` so any timestamp inside `[f / hz, (f + 1) / hz)` returns equal frozen `{ frame, viseme, open, wide, round, closure, bite, tongue, relax }` values regardless of scrub direction. Five articulation timing rules run on the whole-frame grid:

- **Minimum holds:** every emitted segment in frozen `track.events` (`{ viseme, phoneme, startFrame, endFrame, start, end }`) lasts at least `hold` frames (default `2`) and stays inside its cue's frame budget; in fast speech weak non-bilabial consonants drop first and vowels outrank consonants (including `MBP`) so voiced syllables still open, and a cue whose available span before the next cue is shorter than `hold` frames is absorbed so later cues never drift.
- **Pre-vowel bilabial closures:** `M`, `B` and `P` (including `onset: 'M' | 'B' | 'P'`) force `viseme: 'MBP'`, `open: 0` and `closure: level` for at least `hold` frames immediately before the vowel opens, while allowing `round` and `wide` to pre-shape. `onset` is placed immediately before `Math.round(at * hz)` when room (or spare frames on the preceding event) permits so the vowel opens on `at`, falling back inside the cue at frame `0` or when the preceding event has no spare frames.
- **60/40 diphthong splits:** diphthongs (`AY`, `AW`, `OY`, `EY`, `OW`) and `formants -> to` glides allocate about 60% of their frames to the nucleus and 40% to the off-glide when at least `2 * hold` frames are available.
- **Vowel anticipation:** `round`, `wide` and unblocked `open` ramp smoothly within `anticipation` seconds before vowel onset (`0` to `0.2` s, default `0.12` s) and remain `0` strictly earlier than 200 ms before onset.
- **Three-tier pause relaxation:** inter-cue gaps under `0.12` s hold and coarticulate (`relax: 0`); gaps from `0.12` s to under `0.35` s relax partway (`0 < relax < 1`, rising with gap length) without dropping to rest; gaps of `0.35` s or more (and before the first or after the last cue) relax to neutral rest (`viseme: 'REST'`, `relax: 1`).

Invalid `cues`, out-of-order `at`, non-positive `length`, invalid `hz`, `hold`, `anticipation` (above `0.2` s) or non-finite query moments throw `TypeError` or `RangeError` naming `speechTrack`. The returned function and its `events` are frozen.

#### Scales, custom curves, speed ramps and cut carry

`expoScale(from, to, u)` interpolates geometrically between two positive finite scales (`from * Math.pow(to / from, u)`, falling back to `Math.exp(Math.log(from) + u * (Math.log(to) - Math.log(from)))` when `to / from` overflows or underflows). Uniform steps in `u` produce identical relative scale ratios, avoiding the early-fast, late-slow skew of linear zoom interpolation. `u` is not clamped, so overshoot rates such as `ease.back` or `cubicBezier` carry past `from` and `to`. At `u === 0` or `from === to` it returns `from` exactly; at `u === 1` it returns `to` exactly. Non-positive or non-finite `from` or `to` throws `RangeError`; non-finite `u` throws `TypeError`.

`cubicBezier(x1, y1, x2, y2)` builds a frozen rate function `(u) => y` from `(0, 0)` to `(1, 1)` that passes directly into `tween()` or `keys()`. `x1` and `x2` must be finite numbers in `[0, 1]` (otherwise `RangeError`), which keeps `Bx(s)` strictly increasing; `y1` and `y2` must be finite numbers (otherwise `TypeError`) and can lie outside `[0, 1]` for anticipation or overshoot. It clamps `u <= 0` to `0` and `u >= 1` to `1`, takes a linear fast path when `x1 === y1 && x2 === y2`, and solves `Bx(s) = u` with safeguarded Newton-Raphson and bisection fallback before evaluating `By(s)`. Non-finite `u` throws `TypeError`.

`timeRemap(keys)` takes a non-empty list of `[at, speed]` or `[at, speed, mode]` keys in non-decreasing time order (`mode` is `'linear'` by default, or `'smooth'` for a smoothstep transition between speeds) and integrates the piecewise speed curve analytically, anchored at `sceneTime(0) = 0`. Every `speed` must be a strictly positive finite number so scene time never moves backward and remains strictly monotone. Before the first key it holds the first speed; after the last key it holds the last speed; two keys at the same `at` create a step cut in speed without jumping scene time. The returned frozen callable `remap(filmTime)` returns `sceneTime` and exposes:

- `remap.speedAt(filmTime)`: the instantaneous speed at `filmTime`.
- `remap.filmTimeOf(sceneTime)`: the monotone inverse, solving linear segments in closed form and smooth segments with safeguarded Newton-Raphson and bisection, so sound cues scheduled at `remap.filmTimeOf(sceneCue)` align with remapped picture frames within `1e-9` s.

The input list is copied so later caller edits do not change the remap. Malformed entries or non-finite times throw `TypeError`; out-of-order times, non-positive speeds or unknown modes throw `RangeError`.

`matchedCut(opts)` builds a frozen cubic Hermite carry `(t) => value` over `[cut, cut + duration]` that matches outgoing position and velocity at `cut` and arrives at `to` with `endVelocity` (default `0`). Pass either explicit `{ cut, duration, from, to, velocity, endVelocity }` or an outgoing `{ track, cut, duration, to, from?, velocity?, endVelocity?, eps = 1e-5 }`; when `track` is supplied, missing `from` defaults to `track(cut)` and missing `velocity` defaults to the left-hand finite difference `(track(cut) - track(cut - eps)) / eps`. Before `cut`, `carry(t)` returns `track(t)` when `track` was supplied or `from` otherwise; from `cut + duration` on, it holds `to` when `endVelocity === 0` or continues linearly as `to + endVelocity * (t - (cut + duration))`. The returned frozen function exposes `cut`, `duration`, `from`, `to`, `velocity`, `endVelocity` and `velocityAt(t)`. Non-object options, a non-function `track`, other non-finite numeric fields and non-finite query moments throw `TypeError`; a `duration` or `eps` that is not positive and finite throws `RangeError`.

### Camera rig

`rig` from [`core/camera.js`](../../core/camera.js) is one continuous view over flat planes at different depths. You draw each plane in its own flat coordinates. The rig gives the transform that places the plane on the frame, and the part of the plane the frame shows. It is pure and draws nothing.

`rig({ focal, frame, moves, start, panDepth })` takes:

| Option | Meaning |
| --- | --- |
| `focal` | The focal length in design units, as in [`project`](#depth-armature): a finite number above 0. A shorter focal length spreads the planes' scales and shifts further apart. |
| `frame` | The box the view fills, `[x, y, w, h]`, with a positive size. |
| `moves` | `[[time, [x, y, z, roll]], ...]`, default none. Each move is a change from where the one before landed. `time` is positive, in seconds or frames; every moment you ask for uses the same unit. A move takes no rate. |
| `start` | The view before the first move, `[x, y, z, roll]`, default `[0, 0, 0, 0]`. It is in design units and radians, whatever `panDepth` is. |
| `panDepth` | `null` (the default) when a move's `x` and `y` are design units, or the depth of the plane that paces them in frame widths. |

**Coordinates.** `x` grows right, `y` down, and depth away from the viewer. At view `[0, 0, 0, 0]` the plane at depth 0 is drawn at its design size, and the eye sits `focal` before it. A positive `z` move takes the eye towards the planes. A positive `roll`, in radians, turns the camera clockwise, so the picture turns counter-clockwise about the frame's centre. `x` and `y` moves stay on the planes' own axes under a roll.

The frozen result has:

| Member | Contract |
| --- | --- |
| `duration` | The sum of the moves' times, 0 for none. |
| `viewAt(time)` | The view `[x, y, z, roll]` at that moment, in design units and radians. It is absolute, not a change. It holds the start before 0 and the last landing after `duration`. |
| `planeAt(time, depth = 0)` | The six numbers of a plane's transform, for `g.transform(...)`, [`sprite`'s `at`](#sprites) and [`framePoint`](#part-frames), or `null` once the eye has reached or passed the plane. |
| `frameBoundsAt(time, depth = 0, box = null)` | What the frame shows of a plane, in that plane's own coordinates: `{ corners, bounds, covered }`, or `null` where `planeAt` is `null`. `corners` are the frame's four corners, from its top left clockwise on the frame. `bounds` is the upright box `[x, y, w, h]` that holds them all. `covered` says whether `box`, the box you painted, holds every corner, and is `null` without a `box`. A box equal to `bounds` covers: each side may fall short by rounding, at most `1e-12` times the larger absolute coordinate of `bounds` on that axis, however large `box` is. |

Every returned array and object is frozen, and the inputs are copied.

**Scale and shift.** At view `[x, y, z, roll]`, a plane is drawn at scale `k = focal / (focal + depth - z)`. A sideways move of `x` shifts the plane's picture by `-k * x`, turned by the roll. A thing drawn `1 / k` times its size, with `k` read at rest, appears at its design size at rest. Draw the planes from the farthest to the nearest. Skip a plane when `planeAt` returns `null`. Just before the eye passes a plane, its scale grows without limit, so fade or clear the plane first.

**Chained moves.** Each channel is one [`flow`](#key-tracks-and-gaits) track through the landings. It keeps its speed through a landing where it keeps moving the same way. It comes to rest at both ends of the chain, where it turns back, and beside a move that does not change it. To hold the view between two moves, put `[time, [0, 0, 0, 0]]` between them.

**Moves in design units.** With `panDepth` `null` and `z` at 0, a sideways move shifts the plane at depth 0 by the same amount at any focal length. Planes at other depths shift by an amount that depends on it.

**Moves in frame widths.** With a `panDepth`, each move's `x` and `y` are shares of the frame's width, as the plane at that depth shows them. Both use the width, so a diagonal keeps its direction. The rig moves the eye by `share * w * (focal + panDepth - zMid) / focal`, with `zMid` half way through the move's change in `z`. `w / focal` is twice the tangent of half the horizontal field of view, so a wider view travels further. A move's share divided by its time is its mean speed in frame widths.

- A move that changes only `x` and `y` shifts that plane by exactly its share in total, at any focal length, even after a move in `z`. Under a roll, that distance is the same and its direction turns.
- If every move changes only `x` and `y`, the speed on screen also matches at every moment. Beside a move in `z`, only each `x` and `y` move's total is promised.
- A move that also changes `z` uses the distance half way through, so its travel on screen is approximate.
- The `panDepth` plane must be in front of the eye at both ends of every move.

**Coverage.** `frameBoundsAt` answers for one moment. Check every drawn frame, because a roll in the middle of a move can show more than either end. With [`finish.shutter`](#film-finish), check the sub-frame times too. The rig knows only its own transform. A shake, a film weave or any other transform outside it needs its own margin.

**Refusals.** Each invalid value throws `TypeError` or `RangeError` by name, such as `rig: move 1 must last a positive, finite time, got 0` or `frameBoundsAt: the depth must be a finite number, got NaN`. A chain whose sums pass the largest number is refused too. A plane the eye has passed is not an error.

```js
const { rig } = require('artifex/core/camera.js');
const { palindrome } = require('artifex/core/time.js');

const FRAME = [0, 0, 640, 360];
// Farthest first. Each box is the part of its plane that is painted.
const PLANES = [
  { depth: 1200, box: [-500, -350, 1900, 1050], step: 150, colour: '#9db4c0' },
  { depth: 400, box: [-200, -150, 1300, 660], step: 100, colour: '#5c6b73' },
  { depth: 0, box: [0, -50, 900, 460], step: 75, colour: '#253237' },
];
// Two seconds across a quarter of the frame at depth 400, then two seconds in.
const route = rig({
  focal: 800, frame: FRAME, panDepth: 400,
  moves: [[2, [0.25, 0, 0, 0.05]], [2, [0, 0, 120, 0.05]]],
});

const piece = {
  name: 'planes',
  size: { w: 640, h: 360 },
  outputs: ['raster', 'vector'],
  time: { duration: 6, hz: 24, loop: true },
  draw(g, state, t, clock) {
    g.fillStyle = '#e0fbfc';
    g.fillRect(...FRAME);
    const envelope = palindrome(clock.frames / clock.hz);   // the route, there and back
    const at = route.duration * envelope(clock.seconds);
    for (const { depth, box, step, colour } of PLANES) {
      const plane = route.planeAt(at, depth);
      if (!plane) continue;   // the eye has passed it
      const seen = route.frameBoundsAt(at, depth, box);
      if (!seen.covered) throw new Error(`frame ${clock.frame}: depth ${depth} needs paint over ${seen.bounds}`);
      const [x, y, w, h] = box;
      g.save();
      g.transform(...plane);
      g.fillStyle = colour;
      for (let i = x; i < x + w; i += step) g.fillRect(i, y, step / 8, h);
      g.restore();
    }
  },
};
```

The [film scaffold](../../skills/artifex/film-scaffold.cjs) has its own camera track, and its `depth` is a different number: 0 is infinitely far and 1 is the subject's plane. At `z` 0, a plane at rig depth `depth` shifts as scaffold depth `focal / (focal + depth)` does. So rig depth 0 is scaffold depth 1, planes far away approach 0, and a negative rig depth is above 1. This compares only `x` and `y` travel. The rig also draws each plane at its own scale, while the scaffold draws every element at its design size at rest. The scaffold's `--plan`, views and contact points do not read a separate rig.

For what focal length, moves, roll and coverage do to a picture, see [camera and framing](../../skills/artifex/reference/films.md#camera-and-framing). Run `node --test tests/camera.test.js` for the camera rig contracts.

### Key outlines

A key track's value can also count through key outlines: point-by-point linear poses traced with the same point count (`keyOutline`), or unequal-vertex and rotating poses aligned by dynamic programming (`matchOutlines`) and blended by intrinsic turning angles and edge lengths (`morphOutline`). All four functions come from `artifex/core/geom.js`.

| Function | Contract |
| --- | --- |
| `keyOutline(keys, v)` | `keys` is an array of at least two outlines with the same point count. `v` is a finite number. The floor of `v` picks the pair of keys and the fraction blends them point by point: `1.25` is a quarter of the way from key 1 to key 2. Each key comes back exactly on its whole value, and a value below 0 or above `keys.length - 1` holds the nearer end key. Returns new points; the keys are not changed. |
| `keyOutline(keys, v, weights)` | `v` is an array of track values, and `weights` holds one row per point, each row one non-negative number per track value with a positive sum. Point `i` reads the weighted mean of the values, `Σ w[i][j] · v[j] / Σ w[i][j]`, then blends as above. |
| `matchOutlines(a, b, { close = true, landmarks = null, cyclic = true, orient = null })` | Aligns two closed or open outlines `a` and `b` of equal or unequal vertex counts via dynamic programming over turning angles and normalized arc length, preserving explicit `[indexA, indexB]` `landmarks` when given (and searching cyclic seam offsets and matching ring winding on closed outlines when `landmarks` is omitted). Subdivides opposing spans at merged arc-length knots so every vertex of both outlines survives. Returns `{ a, b, pairs }` with `a.length === b.length`. |
| `morphOutline(a, b, u, opts)` / `morphOutline(keys, v, opts)` | Blends two outlines at `u` in `[0, 1]` or steps across two or more `keys` at track value `v` by interpolating intrinsic edge lengths, turning angles and Procrustes orientation (with Lagrange-multiplier polygon closure when `close = true`; two closed rings that turn a different total way round, such as one clockwise and one counter-clockwise, throw; and placement anchored at `anchor`: `'centroid'` default for closed rings, `'start'` default for open lines, or a vertex index). Set `align: false` when passing outlines already matched in a build stage by `matchOutlines`. |
| `keyFaults(keys, { ratio, steps = 2, close = true })` | Samples `keyOutline(keys, s / steps)` for every whole `s` from 0 to `(keys.length - 1) * steps`, so the default looks at each key and each blend's middle. Span `i` joins point `i` to the next; `close` adds the span from the last point back to the first. Returns every `{ type: 'cross', at, spans: [i, j], point }` where two spans that share no point meet, in sample order, then every `{ type: 'stretch', at: [k, k + 1], span, ratio }` where a span's longest length over the samples from key `k` to key `k + 1` is more than `ratio` times its shortest. Returns `[]` when there are none. `ratio` is required and must be a finite number above 1; `steps` must be a positive integer. |

`keyFaults` misses a crossing that falls between two samples; a larger `steps` samples finer. It costs O(points²) per sample, so run it in a test or a build stage, never in `draw`. Every invalid key list, value, weights row, landmark pair, ratio or step count throws by name, such as `keyOutline: key 1 has 3 points, key 0 has 4; trace every key with the same points in the same order`.

```js
const { keyOutline, keyFaults, matchOutlines, morphOutline } = require('artifex/core/geom.js');

const rest = [[0, 0], [10, 0], [10, 10], [0, 10]];
const reach = [[0, 0], [14, -2], [12, 12], [0, 10]];
keyOutline([rest, reach], 0.5);   // [[0, 0], [12, -1], [11, 11], [0, 10]]

// Points 0 and 1 follow the first track, 3 the second, and 2 halfway between.
keyOutline([rest, reach], [1, 0], [[1, 0], [1, 0], [1, 1], [0, 1]]);

// Unequal-vertex or rotating outlines aligned once in build and morphed in draw without shrinkage.
const aligned = matchOutlines([[0, -20], [18, 12], [-18, 12]], reach);
morphOutline(aligned.a, aligned.b, 0.5, { align: false });

keyFaults([rest, reach], { ratio: 1.5 });   // [] when no blend crosses or stretches
```

See [motion and armature](../../skills/artifex/reference/contract.md#motion-and-armature) for key-outline usage. Run `node --test tests/geom.test.js` for the key-outline contracts.

### Depth armature

A depth armature poses any jointed thing in 3D, such as a limb, a crane arm, a tail or a branch, and projects it to the picture. Each segment has a length and a radius at each end. It also wraps articulated 2D or projected 3D chains into continuous outlines and draws [closed volumes and recesses](#closed-volumes-and-recesses) turned to any angle. All nine functions come from `artifex/core/armature.js`; they are pure and draw nothing. World points are `[x, y, z]`. With the default view, picture `x` is world `x`, picture `y` is world `y` (growing down, as on a canvas), and `z` is depth, growing away from the viewer, so `-z` points toward the viewer.

| Function | Contract |
| --- | --- |
| `pose(root, base, segments)` | Chains `segments` from `root`, each `{ length, radius: [r0, r1], bend = 0, twist = 0 }`: `length` above 0, both radii not below 0, angles in radians. `base` is `{ forward, side }`, the frame before the first joint; `forward` is normalised, `side` is made perpendicular to it, and the normal is `forward × side`. Each joint first twists the parent frame about its `forward` axis by `twist`, then bends `forward` toward the normal by `bend`. Returns a new array of `{ start, end, forward, side, normal, length, radius }`, each segment starting where the one before ends. With `base` `{ forward: [0, 1, 0], side: [1, 0, 0] }` the normal is `[0, 0, -1]`, so a positive bend turns a segment toward the viewer; a twist of `Math.PI / 2` before the same bend turns it within the picture, toward `-x`. |
| `reach(root, target, [a, b], bendDir)` | Solves two segments of lengths `a` and `b` from `root` toward `target`. The middle joint lies in the plane through `root` spanned by the line to `target` and `bendDir`, on `bendDir`'s side, so `bendDir` `[0, 0, -1]` bends it toward the viewer instead of sideways. A target farther than `a + b` or nearer than `\|a - b\|` is moved along the same line to the nearest distance the segments reach. Returns `{ joint, end, reached }`; `reached` is false when the target was moved. |
| `fabrik(joints, target, { pole, maxBend, constraints, tolerance, iterations })` | Solves a chain of any number of joints toward `target` by FABRIK, keeping every segment's length and the root where it is. See [the `fabrik` function in full](#the-fabrik-function-in-full). |
| `stance({ root, chains, up, compliance, softness, support, tolerance, iterations })` | Solves several chains hung from one `root` (`[x, y]` or `[x, y, z]`) toward world-locked contacts, each by `fabrik`. See [the `stance` function in full](#the-stance-function-in-full). |
| `stance.contacts(frames, { hz, up, surface, ids, mass, impulseScale, slipFloor, impulseFloor })` | Extracts deterministic `'impact'` touchdown and `'slip'` planted-slide events from per-frame `stance()` results (`{ chains }`) or per-frame contact lists `[[{ id?, point \| target \| joints, planted, mass?, distance? }, ...], ...]`, returning `{ hz, events }` ready for `contactCues()` and `foley()`. |
| `project(segments, { view, up, focal, centre, perspective })` | Projects segments `{ start, end, radius: [r0, r1] }`, such as the output of `pose`. `view` (default `[0, 0, 1]`) is the direction the viewer looks; `up` (default `[0, -1, 0]`) is made perpendicular to `view` and points up the picture. With `focal` `Infinity` (the default) the projection is orthographic; a finite `focal` above 0 scales the whole picture by `focal / (focal + mean depth)`, where the mean depth is that of every segment's start and end along `view`. Weak perspective scales the picture about `centre` (default `[0, 0, 0]`), which keeps its own picture point, and `depth` is measured from `centre` along `view`. To pose in canvas coordinates, pass the figure's middle, such as `[400, 300, 0]`; without it, a figure posed at `[400, 300, 100]` slides toward the picture origin as its scale changes. `perspective` `'weak'` (the default) is that one scale for the whole picture; `'joint'` divides each start and end by its own depth, `focal / (focal + depth)`, so a part aimed at the eye widens at its near end and narrows at its far one. With `focal` `Infinity` both are orthographic. Returns `{ scale, segments }`, each segment `{ a, b, depth: [za, zb], foreshortening, scale: [ka, kb], sections: [s0, s1] }`; the top-level `scale` is the mean-depth factor in both modes. |
| `chainOutline(chain, radii, { cap = 'round', arcSteps = 16, creaseDepth = 0.7, creaseAngle = 0.2 })` | Wraps an articulated 2D joint array `[[x, y], ...]` (at least 2 consecutive-distinct joints) or the output of `project()` (`{ segments }` or `segments` array, consecutive segments meeting) into `{ outline, creases, frames }`. `radii` sets symmetric or asymmetric `[left, right]` offsets (`left` on `+normal = [-ty, tx]`, `right` on `-normal`, matching `core/path.js`): a finite number `>= 0`, an array of one number or `[left, right]` pair per joint, a function `(u, i) => r \| [left, right]`, or `{ left, right }` (each a number, per-joint array or function). End joints may taper to `0`, while every interior joint must have positive total width (`left + right > 0`) so the outline stays one connected simple ring without self-touching pinches. For projected 3D chains, `radii` is optional and defaults to each segment's section `major` radii (passing an options object as the second argument uses those section radii; end-on segments collapse to disks). With `cap: 'round'` (default), segments use the external bitangents of their joint circles/half-disks (falling back to the enclosing disk whenever `\|r1 - r0\| >= segment length`, keeping foreshortened 3D section disks fully enclosed); with `cap: 'butt'`, segment edges run as perpendicular offsets with flat end cuts. `arcSteps` (`2..64`) sets arc steps per `π` radians; `creaseDepth` (`[0, 0.95]`, `0` disables creases) and `creaseAngle` (`(0, π)`) control inner bend creases. Returns one non-self-crossing positive-area closed `outline` ring (first point not repeated), open inner `creases` starting at each exposed concave pinch on `outline` and staying inside it, and per-joint `frames` `{ point, tangent, normal, radius: [left, right], bend, u, length }`. |
| `volumeOutline(volume, view)` | Returns the outline of a closed, turned volume as one ring of `[x, y]`. See [closed volumes and recesses](#closed-volumes-and-recesses). |
| `trace(volume, curve, view)` | Follows a curve on a volume, or standing out from it, and says which stretches are in front of the volume, past its outline or hidden. See [`trace`](#trace-what-shows-of-a-curve). |
| `recess(volume, spec, view)` | Returns what shows of a ball set in a recess, through an opening. See [`recess`](#recess-a-ball-behind-an-opening). |

In each projected segment:

- `a` and `b` are the picture ends, and `depth` is each end's distance from `centre` along `view`.
- `foreshortening` is the picture length over `scale` times the true length: 1 in the picture plane, `Math.SQRT1_2` at 45 degrees and 0 pointing at or away from the viewer. With `perspective` `'joint'` it is still the cosine of the segment's angle to the picture plane, while the picture length also carries the change in scale between the ends.
- `scale` `[ka, kb]` is the factor at the start and at the end: `[scale, scale]` under `'weak'`. Multiply it into any width you draw at that end, such as an `outline` width or a stroke weight; `sections` already carry it in `major`.
- `s0` is the section at the start with radius `r0`, and `s1` the section at the end with radius `r1`. Each is an ellipse `{ centre, major, minor, angle, near }`. `major` is `r` times that end's `scale` and lies across the segment in the picture (under `'joint'`, `angle` and `near` follow the picture segment `a` to `b`); `minor` is `major` times how far the segment points at or away from the viewer, 0 in the picture plane and `major` facing the viewer. `angle` is the direction of `major` in radians, in `[0, π)`: 0 for a segment running down the picture.
- `near` is the unit picture vector from the centre toward the half of the rim nearer the viewer. It is `[0, 0]` when the segment lies in the picture plane, so the section is a line, or points at or away from the viewer, so the section is a full circle (then `angle` is 0); both within `1e-12`.

Every invalid point, length, radius, angle, view, `centre` or `focal` throws by name, such as `pose: segment 1 length must be a finite number above 0, got -2`. A `fabrik` constraint that is not a list or an object keyed by joint `0 .. n - 2`, a hinge without an `axis` in 3D or with one in 2D, a `ref`, `axis` or `up` of zero length or along the direction it is measured against, `angles` outside `[-PI, PI]` or with `min > max`, and a `cone` outside `(0, PI]` throw.

`stance` throws for a `root` or point of the wrong form, empty `chains`, a chain with both `target` and `contact`, a `contact` or `anchors` not as `gaitAt` gives them, and a `compliance`, `support`, `weight` or `u` outside `[0, 1]`, a `lift` or `softness` below 0 or an `up` of zero length. A base `side`, a `bendDir` or an `up` parallel to the direction it is measured against throws, as do a target at the root, a zero-length segment and a `focal` that puts the segments' mean depth at or behind the eye. An unknown `perspective` throws, and under `'joint'` so does any start or end at or behind the eye.

```js
const { pose, reach, project, chainOutline } = require('artifex/core/armature.js');

const chain = pose([0, 0, 0], { forward: [0, 1, 0], side: [1, 0, 0] }, [
  { length: 40, radius: [6, 5] },
  { length: 36, radius: [5, 4], bend: 0.6 },   // turns toward the viewer
]);

// Two segments to a target; the middle joint comes toward the viewer.
const { joint, end } = reach([0, 0, 0], [0, 60, 0], [40, 36], [0, 0, -1]);

const { segments } = project(chain, { focal: 400 });
segments[1].foreshortening;      // cos 0.6, about 0.83
segments[1].sections[0].minor;   // 5 · sin 0.6 · scale: the section seen at a slant
const { outline, creases, frames } = chainOutline(project(chain, { focal: 400 }));
const bent2d = chainOutline([[0, 0], [60, 0], [60, 60]], [[14, 8], [12, 8], [6, 4]]);
const both = project([
  { start: [0, 0, 0], end: joint, radius: [6, 5] },
  { start: joint, end, radius: [5, 4] },
]);
```

A walker on two or more contacts reads `gaitAt` and hands each contact to `stance`, with a hinge or cone on any joint that must not fold or swing past a limit:

```js
const { gait, gaitAt } = require('artifex/core/time.js');
const { stance } = require('artifex/core/armature.js');

const walk = gait(0, [12, 12, 12, 12]);
const { contacts } = gaitAt(walk, clock.frame, { count: 2, duty: 0.6 });
const out = stance({ root: [0, -80], up: [0, -1], chains: contacts.map((contact, i) => ({
  joints: [[0, -80], [0, -40], [0, 0]], contact, lift: 10, anchors: (n) => [n * 30 + i * 15, 0],
  constraints: { 1: { hinge: true, angles: [0, 1.5] } },
})) });
```

`reach` and `pose` solve one chain each. A body of several chains on a trunk that bends is a pattern a piece writes over them, not a function of the module: spread a lean, a side bend and a twist over pivots down the spine, then call `reach` for each limb from the bent trunk (see [motion and armature](../../skills/artifex/reference/contract.md#motion-and-armature)).

Run `node --test tests/armature.test.js` for these contracts.

#### Closed volumes and recesses

A volume is a solid built from sections stacked along one axis, with a rounded end above and below. `volumeOutline`, `trace` and `recess` turn it in yaw, pitch and roll and work out what shows, so the marks on it stay consistent at every angle. The results are numbers for your own marks to draw.

```js
const { volumeOutline, trace, recess } = require('artifex/core/armature.js');

// A rounded housing with a raised seam, turned to the right and tipped up a little.
const housing = {
  sections: [
    { y: -30, half: [34, 30], power: 2.4 },
    { y: 30, half: [26, 28], shift: [0, 4] },
  ],
  round: [20, 14],
  swells: [{ y: 10, spread: 12, by: [4, 4] }],
  at: [200, 150, 0],
  turn: { yaw: 0.7, pitch: 0.2 },
};
const outline = volumeOutline(housing);            // one closed ring

// A handle that stands out from the wall: draw each visible run in its own way.
const handle = trace(housing, [[0.6, -25, 0], [0.6, -10, 9], [0.6, 5, 0]]);
for (const { state, points } of handle.runs) {
  if (state !== 'hidden') drawLine(points, state === 'outside' ? 3 : 2);
}

// A ball in a port, set back 1 unit from the port's rim.
const port = recess(housing, {
  centre: [0, -15, -18], radius: 9, lip: 1,
  rim: [[-0.7, 0], [0, 0.5], [0.7, 0], [0, -0.5]],
});
port.rings;                                        // what shows of the ball
port.rim;                                          // the stretches of the port's edge that show
```

##### The volume

Give all lengths in one unit and all angles in radians.

| Field | What it sets |
| --- | --- |
| `sections` | At least two `{ y, half: [across, depth], power, shift: [x, z] }`, with each `y` above the one before. A section is the curve `\|x / across\|^power + \|z / depth\|^power = 1`. Both halves are above 0. `power` is from 1.2 to 8: 2 (the default) is an ellipse, less pinches it toward a diamond, and more squares it. `shift` (default `[0, 0]`) moves the section's centre. Each value passes smoothly through every section and never goes past the two sections it runs between. |
| `round` | `[first, last]`: the heights of the two rounded ends, both above 0 and above 1e-12 of the farthest section's distance from `y` 0. The default is the smaller half of the section at that end. The volume runs from `y - round[0]` at the first section to `y + round[1]` at the last. |
| `swells` | A list of `{ y, spread, by: [across, depth], side: [across, depth] }`. At its `y`, a swell adds `by` to the section's halves. The addition falls smoothly to 0 at a distance of `spread`: it is `by * (1 - t * t) ** 2`, where `t` is the distance divided by `spread`. `side` (default `[0, 0]`) chooses which side of the section's `shift` each axis widens: `0` widens both opposite sides, `-1` only the negative side (`x < shift[0]` or `z < shift[1]`), and `1` only the positive side. Its `y` lies within the sections. Both numbers in `by` are 0 or more, and at least one is above 0. |
| `at` | Where the volume's origin goes in the world. The default is `[0, 0, 0]`. |
| `turn` | `{ yaw, pitch, roll }`, each 0 by default. The volume turns about its origin. |

Before it turns, the stack runs down the picture along `+y`, `x` is to the right, and the front faces the viewer along `-z`. The three turns always apply in this order:

1. `pitch` turns the volume about the `x` axis. A positive pitch turns the front up.
2. `roll` turns it about the `z` axis. A positive roll is clockwise on a canvas.
3. `yaw` turns it about the `y` axis. A positive yaw turns the front toward `+x`.

##### The view

`view` takes the same options as `project`: `{ view, up, focal, centre, perspective }`. Leave it out for the default view. Points, depths and scales match `project` in two cases: with `focal` `Infinity`, and with a finite `focal` and `perspective: 'joint'`.

With a finite `focal` and the default `'weak'` perspective, a volume's one scale comes from the depth of its `at`, so its size does not change as it turns. `project` uses the mean depth of its segments instead, so the two can differ. To draw volumes and segments together, use the orthographic view, or give both the same `focal` and `centre` with `'joint'`.

Sight lines are parallel in the orthographic and weak views. In a `'joint'` view with a finite `focal`, they meet at the eye.

##### `volumeOutline`: the outer edge

`volumeOutline` returns one closed ring that does not repeat its first point. Its shoelace sum, `x0 * y1 - x1 * y0` added up over its edges, is positive. It is the outer edge of the whole solid, so it keeps every hollow that shows, unlike a convex hull. A smooth volume can still have a sharp inward corner, where one part passes in front of another. If you can see through a hole in the solid, the hole is left out of the result.

##### `trace`: what shows of a curve

`curve` is a list of one or more addresses, each `[around, y, out]`:

- `around` is the angle around the section, measured after dividing by its halves. It is 0 at the front and `Math.PI / 2` toward `+x`. It can be any number, and it is not wrapped between two addresses: `3` to `3.5` takes the short way, and `3` to `-2.8` goes back past the front.
- `y` is a height, from one end of the volume to the other.
- `out` (default 0, never below it) is how far the point stands off the surface, along the direction the surface faces.

Between two addresses, the three numbers change evenly. The result is `{ points, runs }`:

- `points` has one `{ at: [x, y], depth, scale, state }` for each address. `depth` and `scale` mean the same as in `project`.
- `runs` is a list of `{ state, points }` along the curve. One run ends at the same point where the next begins. A single address gives one run with one point.

| `state` | Meaning |
| --- | --- |
| `'front'` | The point shows, with the volume behind it. |
| `'outside'` | The point shows past the outline. Its sight line misses the volume. A point with `out` 0 is never `'outside'`. |
| `'hidden'` | The volume is between the point and the eye. This can happen even where the surface faces the eye, such as below a swell seen from above. |

The curve is a thin line, so it hides nothing. If a part that stands out needs to cover something, paint that part as its own shape, in depth order.

##### `recess`: a ball behind an opening

`recess` describes a ball set into a volume, seen through an opening. For example, it can describe a lens in a port or a bearing in its seat. Its `spec` uses the volume's own frame, before the turn:

| Field | What it sets |
| --- | --- |
| `centre`, `radius` | The ball. `centre` is measured from the volume's origin, and `radius` is above 0. |
| `lip` | The empty gap between the ball and the rim: 0 (the default) or more. The rim lies on a sphere of radius `radius + lip` around the ball, and nothing inside that sphere hides the ball. With the same rim angles, a larger `lip` makes the opening larger from the front and at moderate turns while nothing else hides it, and leaves a smaller wedge near edge-on. To keep the size from the front, make the rim's angles smaller as `lip` grows. |
| `facing` | The opening's `forward` direction. The default is `[0, 0, -1]`, the front. It cannot lie along the volume's `y` axis. Two more directions follow from it: `side` is `[0, -1, 0] × forward`, and `normal` is `forward × side`. At the default, `side` is `+x` and `normal` is `-y`, up the picture. |
| `rim` | At least three `[azimuth, elevation]` points around the opening, each angle from -1.5 to 1.5. Positive azimuth is toward `side`, and positive elevation is toward `normal`. The points are joined by straight lines between their angles. List them in either direction, and do not repeat the first one. A straight line from the rim's area centroid must reach every point of the rim without crossing it. |

The opening cuts a cone out of the volume, from the ball's centre out through the rim. That opens the way out from the ball's centre, though the cone's walls and the rest of the volume can still hide part of a sunk ball, even from the front along `forward` when the rim is notched or uneven around `forward` as well as at an angle, wherever they lie past the rim's sphere, farther than `radius + lip` from the ball's centre. As the volume turns away, the opening narrows to a wedge between the rim and the ball's edge, then disappears. If the ball stands out where nothing covers it, it keeps showing until its opening turns away.

The result is `{ rings, rim, frame }`:

- `rings` has one ring for each separate area that shows. These rings have a positive shoelace sum, and a hole in an area is a ring with a negative sum. No ring repeats its first point. Nothing showing gives `[]`. Fill all the rings as one path.
- `rim` has the stretches of the opening's edge that show. It does not include the ball's edge, or an edge made by the rest of the volume. If the whole rim shows, there is one stretch that ends at its first point.
- `frame` is `{ centre, forward, side, normal }` in world coordinates. Use it to place a detail on the ball. For a disc on the ball, give `project` a short segment along the direction the disc faces, with the disc's centre and radius at its start. Draw the start section's ellipse only while that direction points toward the eye: below `0` in `z` in the default view, or toward the eye along the sight line from the disc in other views. Once it points away, omit the ellipse, because `minor` widens again on the far side of the ball.

##### Accuracy limits

The sizes below are fixed. Crossings are solved between the samples, so they are not tied to the sample spacing.

- **Outline:** it uses 96 positions around the volume. Along the stack, it uses 16 steps between neighbouring sections or swell heights and 24 angles in each rounded end. A swell height is the swell's `y` or either edge of its spread. Between those points, its edges are straight. Points closer together than about 1/100,000 of the outline's width plus height are merged.
- **Sight lines:** each line uses 97 even samples where it crosses the volume's bounding box. Where it crosses the stretch between two neighbouring section or swell heights, or a rounded end, in less than 4 of those steps, it takes 5 more samples across that stretch, its two ends included, so it finds a thin collar or seam that it passes through. It then searches for the exact low point next to every low sample. A part that only grazes the line can still be missed.
- **Curves:** `trace` checks 8 even steps between neighbouring addresses. It can miss two changes inside one step, so use more addresses for tight curves and thin parts.
- **Openings:** `recess` uses at least 64 positions around the rim and 16 steps from its centroid to its edge. A visible or hidden area that fits between those positions can be missed.

##### What the functions refuse

The functions never change their inputs, and their results share no arrays with those inputs or with each other. A wrong type or form throws a `TypeError`, and a value out of range throws a `RangeError`. Each message names the function and the field, such as `trace: curve point 2 out must not be below 0, got -1` or `recess: rim point 3 must not repeat rim point 0, got [0, 0]`. The functions also refuse:

- the view options that `project` refuses
- a weak view that puts `at` at or behind the eye
- a joint view where any point of the outlined surface, the curve or the opening is at or behind the eye
- a joint view whose eye is inside the rim's sphere
- in `volumeOutline`, a joint view whose eye is so close to the surface that the part facing it fits between the positions above

#### The `fabrik` function in full

`joints` are all `[x, y]` or all `[x, y, z]`, and `target`, `pole` and the result take the same form. A target beyond the chain's length straightens the chain toward it. A straight chain is bent before it is solved, toward `pole` or a fixed side. `pole` turns each middle joint, about the line through its two neighbours, to the pole's side. A chain whose end already touches the target is still turned to the pole and held to `maxBend`; without `constraints`, a pose that keeps both comes back as given. `maxBend`, radians in `(0, PI]`, caps the turn at each middle joint (`i > 0`) by one angle and skips the root joint (`i === 0`); to cap the root joint's orientation, pass `constraints[0]` (such as a `cone` or `hinge`, with `ref` when measuring from a fixed rest direction other than the first segment's starting direction). `tolerance` (default `1e-5`) is how near the end must come; `iterations` (default 32, from 1 to 256) caps the passes. Returns new arrays, `{ joints, reached, iterations, error }`, with `error` the end's distance from the target; `maxBend` and `constraints` can leave a target unreached, so check `reached`.

`constraints` limits the segment leaving each joint `0 .. n - 2`, as a list or an object keyed by joint index; a missing or null entry is free. An entry is `{ ref, hinge, axis, angles, cone, up }`. A hinge keeps the segment in the plane across its axis: 2D chains take `hinge: true` or `angles` with no 3D `axis`, while 3D chains require `axis` or `hinge: [x, y, z]` read in the rest pose passed as `joints`. `angles: [min, max]`, in `[-PI, PI]`, is measured from the reference by the right-hand rule (in 2D, positive turns +x toward +y).

`cone` is a half-angle in `(0, PI]`, or `[up, down, left, right]` half-angles of an elliptic cone oriented by `up` (default `-y`, or `+x` when along the reference). The reference is `ref` when given, fixed; joint `0` without `ref` uses its first segment's starting direction, fixed. Any later joint (`i > 0`) without `ref` takes the segment before it, so its `axis` and `up` co-rotate from the rest pose with that segment. `maxBend` caps the turn first, then the hinge and the cone apply, so a joint's own limits always hold exactly. The joints keep their segment lengths and limits every time, even when the target is out of reach (`reached: false`).

#### The `stance` function in full

A chain is `{ joints, target, planted, weight }` (`planted` default true; `weight` in `[0, 1]`, default 1 planted, else 0) or `{ joints, contact, anchors, lift }`, where `contact` is one of `gaitAt`'s contacts, `anchors` a list of points (indices clamped) or a function of the anchor index, and `lift` the clearance along `up` at mid-swing. A planted contact aims at its anchor; a swinging one travels from `anchor` to `nextAnchor` on an arc, its weight easing to 0 across the middle half. Each chain also takes `pole`, `maxBend`, `constraints`, `tolerance` and `iterations`. `up` (default `-y`) is away from the ground.

`support` in `[0, 1]` (default 0) moves the root across the ground toward the convex hull of the weighted contacts. `compliance` in `[0, 1]` (default 1) moves it as far as a contact beyond a chain's length needs, then lowers it until every weighted chain reaches, a smooth minimum of `softness` (default 0.02 of the mean chain length) keeping the height free of kinks; limits that shorten a chain's reach lower it further by a short search. Returns `{ root, chains, inSupport, supportPolygon }`: each chain `{ joints, target, planted, reached, iterations, error }`, `supportPolygon` the planted contacts' ground interval in 2D or counter-clockwise hull in 3D, and `inSupport` whether the root lies over it.

### Cross-contours

Cross-contours are strokes laid round a form along its cross-sections, so a tube, a trunk or a limb reads as round instead of flat. `crossContours` comes from `artifex/core/path.js` and builds them from one segment that `project` returns; it draws nothing.

| Function | Contract |
| --- | --- |
| `crossContours(seg, R, name, { light, spacing, at, width, eye, stop })` | `seg` is one projected segment `{ a, b, sections }`. `R` is the piece's `R(entity, property, index)`, and the marks read `R(name, 'at' \| 'from' \| 'to', i)`, plus `R(name, 'stop', i)` with `stop`, so give each segment its own `name`. `light` (default `[-1, -1]`, upper left) is a picture vector toward the light. Without `at`, the count is the segment's picture length over `spacing` (default 12), rounded, at least 1, with one mark at a seeded place in each equal stretch, never at the ends; `at` is an array of fractions in `[0, 1]` along the segment to place them yourself. `width` (default 2) is each mark's full width, before any cut to fit the form or by `stop`. `eye` (optional) is `{ at, focal }`: `at` is the picture point straight ahead of the eye, which is where `project` puts its `centre`, and `focal` is the `focal` passed to `project`. `stop` (optional) is `[low, high]`, fractions of full light: each mark ends where the surface under it first reaches a seeded light level between them, so it starts in the shade and stops in the half-tone. Returns `[{ points, width, at }]` in order of `at`: `points` is the arc, and `width` is a function of the arc-length fraction for `outline`, the mark's width at the first point and 0 at the last. |

Each mark sits on the section at its `at`, whose centre, `major` and `minor` run straight between the two end sections. The arc covers the half of that ellipse on `near`'s side, the half facing the viewer. It starts where the major axis meets the rim on the side away from `light` and runs a seeded 70 to 95 percent of the way round toward it, so the stroke is heavy in the shade and thins toward the light. Where that half faces away from the light, its darkest rim point lies inside it: the start turns toward that point as the section opens, and the arc shortens to stay on the visible half.

When `light` lies along the segment, neither end of the major axis is away from it: every mark starts at the end toward `[light[1], -light[0]]`, so its heavy end stays on the same side as the segment turns through the picture plane, and where the visible half faces away from the light the arc turns the same way round as an end-on one. The arc is drawn in from the rim by half the mark's width, a little more for its joins, so the mark filled with `outline(points, width)` stays inside the outline the two end ellipses span. Where the section's radius is under the width, or the mark lies within half its width of an end of the form in depth, its width is cut to fit, down to 0 for a mark at an end of a segment that is not seen end-on.

A segment lying in the picture plane gives straight marks across it; the marks round as it turns toward or away from the viewer, and are arcs of a circle when it points straight at or away from the viewer. Seen that way the whole circle shows, so each arc starts at the rim point straight away from `light`, turns toward `[-light[1], light[0]]` and still thins toward the light. A section with `major` 0 gives no mark.

Without `eye`, every mark on one segment is the same ellipse for its size: an orthographic or weak-perspective view shows a straight part that way, and only the view's pitch opens it. With `eye`, each mark opens by its own section's direction from the eye, and its near half faces the eye. On an upright part lying in the picture plane, a mark level with the eye is straight, the marks open further the farther they sit from eye level, and they bow up above it and down below it. The opening uses the eye's picture point and `focal`, not each section's own depth, so it is close to true perspective for a part across the view and approximate for one pointing far toward the viewer.

Each mark keeps its centre, `major` and width cut; near an end of the segment its opening can reach past the end ellipses, which keep the view's opening. A segment seen end-on, or with no picture length, gives the same marks with or without `eye`. From `project` with `perspective` `'joint'`, the end sections' `major` differ by their depths, so the marks widen toward the near end; `eye` still sets how far they open.

Within a tilt of 0.2 of end-on (a `minor` over `major` above about 0.98), where the visible half flips to the other side, each mark eases into the end-on arc: its start turns on to the section's darkest point, onto the far half if it lies there, and its span grows to the end-on arc's. A mark that turns the other way round from the end-on arc shrinks into its start, thinning as it goes, vanishes at a tilt of about 0.1 and grows back the end-on arc's way. A segment that passes near end-on without reaching it also swings its picture direction through the light's, where a mark starts from the other end of the major axis and so becomes its mirror image about the light. The mark on one side of that crossing eases into the other side's mirror image as the angle between the segment and the light falls toward 0. That range is widest near end-on, where a passing segment's direction turns fastest, and narrows as the segment tilts away from the view.

Within a tilt of 0.1 the mark's start swings round through the section's darkest point, onto the far half if it lies there; from 0.1 to 0.2 that swing gives way, and from a tilt of 0.2 out the mark keeps to the visible half: it shrinks into its start, thinning as it goes, vanishes, and grows back from its start's mirror image across the minor axis. A segment held still with its picture direction that near the light's draws its marks shorter and thinner than farther from it, or not at all. So a mark's width, length and end points change only a little per frame as the segment swings through end-on or past it, with `stop` or without, on a pass near a tilt of 0.2 too. A segment that turns through the light while lying nearly in the picture plane changes its mark fast, and one lying in it still flips the mark to its mirror image in one frame.

With `eye`, the mark's opening, its near side and its light ease to the view's as it nears end-on, where `eye` changes nothing, so there the straight mark is the one whose near side flips, which need not be level with the eye; and since a light along the segment leaves a nearly straight mark almost unlit, its start turns on to the darkest point only as the section's brightest light rises to 0.2.

With `stop`, the light level at a point of the arc is the section's surface normal against `light`, both taken in the picture plane: 0 at the terminator, where the surface turns from the light, 1 facing it, and below 0 in shade. Each mark ends where that level first reaches its seeded level between `low` and `high`, or at its seeded 70 to 95 percent end if that comes first or the arc never gets that lit. A mark already lit past its level at its first point gives no mark, so a form whose visible half faces the light keeps its lit side clear. With `eye`, the level uses each mark's own opening.

So that a bend never halves, swells or drops a mark in one frame, both rules ease in over 0.2 of full light:

- Where the brightest point of the section is less than 0.2 above the mark's level, the end lies between the seeded end and the point where the arc reaches that level, closer to that point the brighter the section. Such a mark can be lit up to 0.2 past its level, and past `high`: to keep the lit side clear above a light level, set `high` 0.2 under it. For a level above 0.8 the easing ends at full light instead, so a section lit to full light still ends those marks on their levels.
- Where the light at the mark's first point is less than 0.2 below its level, the mark keeps that gap over 0.2 of the span the first rule leaves it: a first point 0.05 below the level keeps a quarter. The mark thins to nothing as its first point reaches the level, where it is dropped.

A mark that `stop` ends early has `width` scaled by the share of its seeded span it keeps, before any cut to fit the form: cut to a quarter of its seeded span, it is a quarter of `width` wide, or narrower where the form's fit is narrower still. As the light turns and the end nears the first point, the mark thins to nothing instead of ending as a full-width dot.

An invalid segment, a non-function `R`, a `name` that is not a string, a zero or non-finite `light`, a `spacing` not above 0, a negative `width`, an empty or out-of-range `at`, an `eye` that is not `{ at, focal }` with a finite `focal` above 0 or a `stop` that is not `[low, high]` with 0 ≤ `low` ≤ `high` ≤ 1 throws by name, such as `crossContours: spacing must be a finite number above 0, got 0`.

```js
const { pose, project } = require('artifex/core/armature.js');
const { outline, crossContours } = require('artifex/core/path.js');
const { rng } = require('artifex/core/rand.js');

const R = rng(7);
const chain = pose([400, 200, 0], { forward: [0, 1, 0], side: [1, 0, 0] }, [
  { length: 120, radius: [24, 18] },
  { length: 110, radius: [18, 12], bend: 0.8 },   // turns toward the viewer
]);
const { segments } = project(chain, { focal: 600, centre: [400, 300, 0] });
for (const [i, seg] of segments.entries()) {
  // `centre` [400, 300, 0] keeps its picture point [400, 300]: the eye looks straight at it.
  const eye = { at: [400, 300], focal: 600 };
  for (const mark of crossContours(seg, R, `form ${i}`, { light: [-1, -1], spacing: 14, width: 3, eye })) {
    const shape = outline(mark.points, mark.width);   // fill it with `fill(g, shape)` in draw
  }
}
```

Run `node --test tests/geom.test.js` for these contracts.

### Grow a path

`grow` draws a path part of the way along it, so a mark can appear in the order a hand makes it and a tool can follow its tip. It comes from `artifex/core/path.js` and draws nothing.

| Function | Contract |
| --- | --- |
| `grow(pts, length, close = false)` | `pts` is an array of at least one `[x, y]` point. `length` is any number but NaN, clamped to 0 up to the path's length, so `Infinity` gives the whole path. `close` adds the edge from the last point back to the first when there are more than two points, as `lengthOf` does. Returns `{ points, tip, heading, length, total }`. `points` holds every point passed, then the tip, cut part-way along its segment; when the tip lands on a point, or a length too small to move it off a point in floating point, the point is not repeated, so at length 0, or one too small to move off the first point, `points` is the first point alone. `tip` is the last of `points`. `heading` is the direction of travel at the tip in radians, `Math.atan2(dy, dx)` with `y` growing down as on a canvas: of the segment the tip lies on, of the segment that arrives when the tip sits on a point, and of the first segment at length 0. Zero-length segments are skipped, and a path with none gives a heading of 0. `length` is the length drawn, after clamping. `total` is the whole path's length, including the closing edge. Every array returned is new, and `pts` is not changed. |
| `preparePath(pts, { close = false })` | Indexes a non-empty array of finite `[x, y]` points once in O(V) so repeated arc-length lookups avoid rescanning the polyline. Consecutive zero-length points are collapsed and exact per-segment lengths are kept beside the cumulative lengths; `close: true` adds the closing edge when there are more than two points. Returns a frozen handle `{ total, bounds, closed, count, lengths, sampleAt(length), grow(length) }`, where `bounds` is the frozen `[minX, minY, maxX, maxY]` box over all input points, `count` is the collapsed vertex count and `lengths` is a `Float64Array` of cumulative arc lengths. `sampleAt(length)` finds the tip in O(log V) with O(1) allocation and returns `{ point, heading, index, t, length, total }`. `grow(length)` uses the same O(log V) lookup and emits a detached prefix in O(log V + k), bit-identical to `grow(pts, length, close)`. Refuses empty or non-finite `pts`, non-object options, unknown option keys, non-boolean `close`, length overflow and non-number/NaN `length`, each naming `preparePath`. |
| `pathFrames(pts, spec)` | Samples evenly spaced frames along a polyline of at least two distinct finite `[x, y]` points in one call, built on `preparePath`. `spec` is a positive finite `spacing` in design units or `{ spacing, count, close = false }` specifying exactly one of `spacing` or integer `count` from 1 to 1,000,000 (the frame cap for `spacing` as well). Returns an array of `{ point, tangent, normal, u, length }` objects with detached `[x, y]` coordinates, unit forward `tangent`, unit `normal` (`[-tangent[1], tangent[0]]`, matching `outline` and `offsetPolyline`, which points right of travel on a y-down canvas), arc-length fraction `u` in `[0, 1]`, and cumulative arc `length` matching `preparePath(pts, { close })`. On an open path, `spacing` divides the total length into `Math.max(1, Math.round(total / spacing))` equal steps so `u` runs from `0` to `1` inclusive (`count: 1` returns `u = 0`). On a closed loop (`close: true` with more than two points), `u` runs `i / n` for `0 <= i < n` without repeating the seam. Refuses invalid points, fewer than two distinct points, unknown options, non-boolean `close`, invalid `spacing` or `count`, passing both or neither, and frame counts over 1,000,000, each naming `pathFrames`. |
| `bandEdges(pts, width, { miterLimit = 4, closed = false })` | Returns `{ left, right }`, two forward boundary polylines of a variable-width band sharing `outline`'s band geometry without fusing the sides or adding fill-winding folds back to the centreline. `width` is the full width in design units: a non-negative finite number, a function of arc-length fraction `u` in `[0, 1]`, or an array with one width per point. Both `left` (`+normal` side, `[-ty, tx]`) and `right` (`-normal` side, `[ty, -tx]`) run in the forward order of `pts` (each edge's own arc-length `u` is independent, so equal `u` on `left` and `right` does not pair points across corners or tapers; along `left`, `frame.normal` points outward, and along `right`, `[-frame.normal[0], -frame.normal[1]]` points outward). Outside turns match `outline`'s mitres and bevels identically; inside turns match `outline`'s cuts, take bounded one-sided taper joins whose trimmed endpoint lies inside the neighbouring segment's band, and bevel `[a1, b0]` otherwise. `miterLimit` (finite, at least 1) bounds outer mitres and one-sided inner taper joins before bevelling; `closed: true` joins a loop of at least three distinct points without a seam and drops a repeated start point. On curls tighter than the half-width, the inner edge can self-cross or fall inside the band. Refuses invalid points, widths, options or unknown keys, each naming `bandEdges`. |
| `litOutline(pts, width, { minWidth = 0.25, taper = 0.15, cap = 'round', miterLimit = 4, closed = false })` | Splits a variable-width contour into an array of closed polygon rings for `fill(g, ring)`, breaking the stroke wherever `width <= minWidth` (lost spans) and tapering each cut end smoothly to `0` over `taper` (`[0, 0.5]`) of that visible sub-stroke's arc length. `width` is a non-negative finite number, an array of one width per point, or `(u, frame) => w` receiving arc-length fraction `u` in `[0, 1]` and `{ index, point, tangent, normal, length, total }` (`normal` = `[-ty, tx]`) so callers can modulate width by any local vector dot product or field. On `closed: true` loops (`>= 3` distinct points), if every vertex exceeds `minWidth` it returns `[outline(pts, widths, { miterLimit, closed: true })]` without an artificial break; when lost vertices exist it rotates the loop to start in a lost span so no visible sub-stroke splits at index `0`. |

`points` is a prefix of the whole path: for a shorter length, every point but the tip is the same as for a longer one. Build a mark's whole path once, wobble and resampling included, and grow it by length, so the part already drawn never moves. When a film queries the same polyline on many frames or samples positions along it in a loop, call `preparePath` once and query `sampleAt` (O(log V)) or `grow` (O(log V + k)) on the handle instead of rescanning the full array each time. Because a prepared handle carries methods, a piece that uses `solve` cache or multi-worker `exportFilm` should keep the plain point arrays in state and build prepared handles lazily in `draw`. Give a varying width as a function of the length along the whole path, as below, not of the drawn part's own fraction, or the line re-shapes as it grows. Measure it with the returned `length`, not the one you passed: a stroke timed by the clock runs past the path's end once it finishes, and a width read there can turn negative or NaN, which `outline` refuses. At length 0 `points` holds one point, which is no line yet: `outline` throws on it, so skip it. Missing or empty `pts` throws `grow: needs at least one point`, and a NaN or non-number `length` throws `grow: length must be a number, got NaN`.

```js
const { grow, preparePath, pathFrames, bandEdges, outline } = require('artifex/core/path.js');

const line = [[0, 0], [40, 0], [40, 30]];   // 70 long
const width = (d) => 1 + 2 * Math.sin(Math.PI * d / 70);   // by the length along the line
const drawn = 55;
const { points, tip, heading, length } = grow(line, drawn);
// points [[0, 0], [40, 0], [40, 15]], tip [40, 15], heading π / 2: moving down, length 55
const shape = outline(points, (u) => width(u * length));   // fill it with `fill(g, shape)` in draw
// Draw the tool at `tip`, turned a little with `heading`.
const indexed = preparePath(line);
const at55 = indexed.sampleAt(drawn);   // O(log V): point [40, 15], heading π / 2, index 1, t 0.5
const { left, right } = bandEdges(line, (u) => 8 * (1 - 0.5 * u));
const outerTicks = pathFrames(left, 10);    // evenly spaced { point, tangent, normal, u, length }
const innerTicks = pathFrames(right, { count: 8 });
```

The runtime skill's [draw the drawing](../../skills/artifex/reference/films.md#draw-the-drawing) covers drawing order, how a hand moves and when to show the tool. Run `node --test tests/geom.test.js` and `node --test tests/strokes.test.js` for these contracts.

## Hobby curves, nib strokes and bent shapes

`hobby` in `artifex/core/geom.js` draws the smooth curve through points by Hobby's method, and three helpers in `artifex/core/path.js` turn a line into a shape to `fill` the way a pen or a drawn ornament would. None of them knows what the line depicts.

| Function | Returns |
| --- | --- |
| `hobby(pts, { close })` | A path for `bezier`: a start point, then one `[control1, control2, end]` per span through every point. Each point's direction is solved for the whole line, so the bend changes little from span to span and points on a circle give a circle: through four of them it misses by 0.027 percent of the radius, where `spline` misses by 11.6 percent. Curvature is matched only in the method's linear estimate. An open line's end spans are arcs; `close: true` adds the span back to the first point. Repeated points collapse; two points give one straight span, with or without `close`. |
| `broadNib(pts, width, angle)` | Rings, all wound one way, that a broad nib `width` long held at `angle` radians leaves when pulled along `pts`: thick across the nib, a hairline along it, `width * \|sin(heading - angle)\|` wide. Several rings because one envelope cancels itself under the nonzero rule where the heading passes the nib angle. Fill each ring for opaque ink, or all as one path for translucent ink. A span along the nib gives no ring. |
| `pointedNib(pts, width, { pull, thin, cap, miterLimit })` | One `outline` whose width at each point is `thin + (width - thin)` times the cosine of the heading against `pull`, where positive. `pull` defaults to `[0, 1]`, a downstroke on canvas, and `thin` to 0, from 0 to `width`. |
| `skeletal(shape, pts, width, { spacing })` | `shape`, a ring of `[u, v]` points, bent along `pts`: u is the fraction of the line's length, v runs -1 (right) to 1 (left) across `width`. Shape edges are cut into steps of at most `spacing`, a quarter of `width` by default, so they follow the curve. A bend tighter than the shape's reach folds that side over itself, which the nonzero fill still covers. |

The three path helpers throw on a line with fewer than two distinct points or a width that is not a finite number above 0. Every refusal names its function, such as `hobby: expected a finite [x, y] point` or `skeletal: needs two distinct points in the line`.

```js
const { bezier, hobby } = require('artifex/core/geom.js');
const { fill, broadNib, skeletal } = require('artifex/core/path.js');

const line = bezier(hobby([[20, 80], [60, 30], [110, 70], [150, 40]]), 1);
for (const ring of broadNib(line, 10, Math.PI / 4)) fill(g, ring);   // broad-pen stroke
const leaf = [[0, 0], [0.5, 1], [1, 0], [0.5, -1]];
fill(g, skeletal(leaf, line, 16));                                  // a leaf shape laid along the same line
```

Any polyline works as `pts`, including glyph runs from [`core/stroke-font.js`](../../core/stroke-font.js) (`glyph(ch, { face })`) when variable-width nib or skeletal lettering is needed alongside constant-width `text()` and layered `display()` ([entry points](#entry-points)). Run `node --test tests/strokes.test.js` for these contracts.

## Cast shadows

`castShadow(g, surface, outline, opt)` in `artifex/core/cast-shadow.js` fills the shadow a shape throws onto a surface seen side-on. `surface(x)` gives the surface's `y` at `x`, with `y` growing downward; `outline` is the shape's `[x, y]` points. Each point travels along the light until it meets the surface, so a rise between the shape and the ground catches the shadow first, and the band follows the surface's relief between the outermost landings. The function knows nothing of what the shape or the surface depicts.

| Option | Default | Meaning |
| --- | --- | --- |
| `light` | `[0, 1]` | The direction light travels, `[dx, dy]`. Only its direction counts. `light[1]` must be above 0. |
| `depth` | `8` | Half the band's thickness at contact, in the surface's units. It widens to twice that at `reach`. |
| `reach` | `200` | How far a point may travel: the shadow fades with the mean travel and is gone at `reach`. A point that has not met the surface by then is left out. |
| `alpha` | `0.35` | The fill's opacity at contact, multiplied into the caller's `globalAlpha`, which comes back after the fill. |
| `colour` | `'rgb(0,0,0)'` | The fill colour. |
| `step` | `2` | The spacing of samples along the march and across the band. `reach / step` may be at most 1,000,000. |

It returns `{ from, to, distance }`: the x span where the shadow lands and the mean distance travelled, so a caller can ground a contact; all three are `null` when fewer than two distinct points land. It throws on a light that does not travel downward, a non-finite option, point or surface value, or `step` or `reach` not above 0, each naming `castShadow`, such as `castShadow: light must travel downward (light[1] > 0)`.

```js
const { castShadow } = require('artifex/core/cast-shadow.js');

const ground = (x) => 120 + 10 * Math.sin(x / 30);
castShadow(g, ground, shape, { light: [0.6, 1], reach: 150 });   // drawn before the shape itself
```

Run `node --test tests/cast-shadow.test.js` for these contracts.

## Polygon booleans and offsets

`artifex/core/clip.js` combines closed shapes and draws the outline at a distance round a shape or a line. It wraps `core/clipper2.js`, which carries its own licence in `core/clipper2.LICENSE`. That module is about 28 kB of brotli, so it sits apart from `core/geom.js`: a site shot that never requires `core/clip.js` does not load it.

A shape is one ring of `[x, y]` points, its closing point not repeated, or an array of rings. Every function returns a new array of rings: outer rings, and holes wound the other way from the ring round them. Ring order and starting points are not promised.

| Function | Returns |
| --- | --- |
| `union(a, b = [], options)` | The area inside `a` or `b`. `union(a)` alone merges the overlaps of `a`'s own rings. Each argument's rings are filled together by `fill`: under `'nonzero'`, where a clockwise ring of one argument overlaps a counter-clockwise ring of the same argument their windings cancel and the overlap is left out, so two overlapping 10-unit squares, one reversed, give 150 square units through `union([a, b])` and 175 through `union(a, b)`. Wind them one way first, or pass them as separate arguments. |
| `intersection(a, b, options)` | The area inside both. |
| `difference(a, b, options)` | The area inside `a` and outside `b`. |
| `xor(a, b, options)` | The area inside exactly one of them. |
| `offset(shapes, distance, options)` | The outline `distance` away, merged where its parts meet, so it never crosses itself. Closed shapes, the default: a positive distance grows each shape and a negative one shrinks it; a part narrower than twice the distance disappears. The rings are first merged as `union` merges them, by `fill`, so distance 0 returns the merged outline; a ring's direction does not matter on its own, but overlapping rings wound opposite ways cancel there as in `union`. Open lines, with `closed: false`: each line becomes the band round it, `distance` from the line on both sides. |

| Option | For | Default | Meaning |
| --- | --- | --- | --- |
| `scale` | all five | `1000` | The clipper works on integers: each coordinate is multiplied by `scale` and rounded, so results sit on a grid of `1 / scale` design units. A scaled coordinate past 2^25 (33,554,432) throws, because its arithmetic stops being exact there; pass a smaller `scale` for larger coordinates. For `offset`, the bound is on the farthest the outline can reach: the largest scaled coordinate plus the scaled distance times the larger of `miterLimit` and 2. |
| `fill` | booleans, closed `offset` | `'nonzero'` | Which areas each argument's rings enclose: `'nonzero'` or `'evenodd'`. |
| `closed` | `offset` | `true` | `false` offsets open lines. Their `distance` must be at least 0, and 0 returns `[]`. |
| `join` | `offset` | `'miter'` | `'miter'`, `'round'`, `'square'` or `'bevel'`. |
| `miterLimit` | `offset` | `4` | A miter reaching more than `miterLimit` times the distance from its corner is squared off. Finite, at least 1. |
| `end` | open `offset` | `'butt'` | `'butt'`, `'square'` or `'round'`. |

A point that is not a finite `[x, y]` pair throws `geometry: expected a finite [x, y] point`; every other refusal names the function, such as `offset: join must be miter, round, square, bevel`.

```js
const { difference, offset } = require('artifex/core/clip.js');

const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
const frame = difference(square, offset(square, -2));   // the square and a 6 by 6 hole
const band = offset([[0, 0], [20, 0], [20, 20]], 3, { closed: false, join: 'round', end: 'round' });
// Fill all of a result's rings as one path, so its holes stay open:
// g.beginPath(); for each ring, moveTo its first point, lineTo the rest, closePath; then g.fill().
```

`offsetPolyline` in `core/geom.js` stays for one side of an open line, point for point, with its folds kept. Run `node --test tests/geom.test.js` for these contracts.

## Curve-contact placement and spatial relations

`artifex/core/geom.js` provides exact curve/surface contact placement and lightweight 1D/2D relational interval constraints so elements stay grounded, non-overlapping and aspect-ratio invariant across [`boxes`](#responsive-boxes) and [`reframe`](#box-timeline) (`piece.size`, `state.box`, `clock.box` and `boxAt(state, t)`). Inputs are never mutated, and 2D helpers accept `[x0, y0, x1, y1]`, `{ w, h }` (at origin `(0, 0)`) or `{ x, y, w, h }`, returning the modified item in its input shape.

| Function | Contract |
| --- | --- |
| `restOnCurve(curve, at, options)` | Places an object on polyline `curve` at `x` (a number or `{ x }`), arc-length share `{ u }` in `[0, 1]` or arc length `{ length }`. Returns `{ position, pitch, tangent, normal, contact, support, waterline }`. `span` bridges a rigid flat base across the upper convex support hull over `[x - span / 2, x + span / 2]` without clipping peaks; `radius` rests a disc against segments and corners with zero penetration, at `x` or lifted along the normal at `{ u }` or `{ length }`; `draft` sinks the origin into the curve and returns the `[left, right]` `waterline` chord on `curve` (an explicit numeric `waterline` level intersects that plane with `curve`); `offset` shifts `position` along `normal` (`up` defaults to `[0, -1]`, canvas up, in every mode, so `normal` faces up and `pitch = 0` on level ground whichever way the curve runs, and `close: true` wraps closed loops). |
| `within(item, bounds, { pad, shrink })` | Keeps a 1D scalar or `[lo, hi]` interval inside `bounds` `[lo, hi]`, or a 2D `[x, y]` point or box inside a 2D `bounds` box, inset by `pad` (number, `[px, py]` or `[left, top, right, bottom]`). When `shrink` is `true` (default), a 2D box larger than the inner bounds scales uniformly about its centre so `w / h` stays invariant. |
| `above(item, reference, { gap, align, exact, up, dir })` | Keeps `item` at least `gap` (default `0`, or exact `gap` when `exact: true`) above `reference`. In 2D (`reference` a 2D box, point or polyline curve), moves along `up` (`[0, -1]` default, smaller `y` on canvas), clearing the highest point of the curve across `item`'s whole span (every vertex inside it and the curve where it crosses either edge) and, for a box or point `reference`, optionally aligning across it (`align` in `[0, 1]` or `'start' \| 'center' \| 'end'`). In 1D, `dir: 1` (default) enforces `item >= reference + gap` and `dir: -1` enforces `item <= reference - gap`. |
| `clearOf(item, obstacles, { gap, bounds, pad, lock })` | Translates `item` by the smallest displacement so it clears one or more 1D intervals or 2D boxes by at least `gap` (Euclidean separation in 2D, default `0`), optionally held inside `bounds` (inset by `pad`; a 2D box too large for them is first scaled to fit, as `within` does) and locked on `'x'` or `'y'`. `obstacles` is one interval `[lo, hi]`, one box, or a list of them of any length. When no place it tries (its start, each obstacle's sides, the bounds' edges) clears every obstacle, it throws `RangeError` naming the item, gap and obstacle count rather than return an overlap. |
| `distribute(items, bounds, { axis, mode, gap, minGap, pad, align, cols, size, shrink })` | Distributes a non-negative count, 1D widths/intervals across `[lo, hi]`, or 2D boxes across a 2D `bounds` box (`axis: 'x' \| 'y' \| 'grid'`, `mode: 'between' \| 'around' \| 'even'`, or fixed `gap` aligned by `align`). When `shrink` is `true` (default), oversized 2D rows, columns and grids scale every item by one shared factor so `w / h` aspect ratios remain invariant; `axis: 'grid'` without `cols` picks the column count that maximises uniform item scale for `bounds`. |

```js
const { restOnCurve, within, above, clearOf, distribute } = require('artifex/core/geom.js');
const { boxAt } = require('artifex/core/piece.js');

// Inside build or draw, active is { x, y, w, h } from state.box, clock.box or boxAt(state, t):
const active = boxAt(state, t);
const cards = distribute(4, active, { axis: 'grid', size: [120, 80], gap: 12, pad: 20 });
const { position, pitch } = restOnCurve(ridge, active.x + active.w * 0.4, { span: 36 });
const badge = clearOf(within(above({ x: position[0] - 30, y: position[1], w: 60, h: 24 }, ridge, { gap: 10 }), active, { pad: 12 }), cards, { gap: 8, bounds: active, pad: 12 });
```

Run `node --test tests/geom.test.js tests/piece.test.js` for these contracts.

## Simulation

[`core/sim.js`](../../core/sim.js) moves bodies that touch: particles with mass under gravity and drag, joined by links, colliding with one another and with walls, fixed or [moving](#moving-walls), and [boxes and convex shapes that turn](#bodies-that-turn). Use it when parts must push, bounce, hang or pile, and the result must still replay. Solve the whole run once in a build stage, then make `draw` look the frame up: a build stage is not handed the clock, so give `simulate` the piece's frame count and rate yourself, as [`examples/cascade.js`](../../examples/cascade.js) does.

```js
const { simulate, chain } = require('artifex/core/sim.js');

// In a build stage:
s.run = simulate({
  frames: 216, hz: 24,                          // the piece's own frame count and rate
  gravity: [0, 900],                            // design units per second squared
  particles: [
    { x: 100, y: -40, radius: 12, mass: 1, hold: 0.5 },  // let go after half a second
    { x: 300, y: 20, hold: Infinity },          // a pin: held for the whole run
    { x: 300, y: 40, radius: 3 }, { x: 300, y: 60, radius: 3 },
  ],
  links: chain(1, 3),                           // pin, bead, bead
  walls: [{ from: [0, 400], to: [600, 460], restitution: 0.4, friction: 0.1 }],
  quiet: 60,                                    // log impacts from 60 units a second
});

// In draw:
const [x, y] = s.run.at(clock.frame, 0);
```

`simulate(spec)` returns a frozen result: `at(frame, i)` and `velocity(frame, i)` give `[x, y]` for particle `i` on a frame, `contacts` is the impact log, and `xy` and `vxy` hold every frame as flat `Float64Array`s, `(frame * count + i) * 2`. Frame `k` is the state at `k / hz` seconds, so frame `0` is the start as given. `wallGrid` is `true` when `simulate` filed the walls in cells and looked them up there, and `false` when it tested every particle against every wall, as with 8 walls or fewer or with `everyPair`.

`velocity` leaves out the push out of an overlap that a step starts in, and it takes back two other pushes the same way: a contact brings its normal velocity back to what the body arrived with, or to its bounce, even for a body already leaving, so a push that sped it away along the normal does not stay; and when contacts hand the bodies they touch more motion than those bodies brought, all the changes of that step are scaled back by one factor. A step that starts with two bodies overlapping, or a body inside a wall, first moves them apart and then starts from there, so that push never becomes speed. In a crowded pile, or with few `substeps` or `iterations`, overlaps carry from one step to the next, and the crowd moves a body further than its velocity says.

A body's travel over the last frame, `at(f, i)` minus `at(f - 1, i)` (multiply it by `hz` for units a second), includes that push, but it looks one frame back, so it lags gravity and bounces. To forecast where a body goes next, such as a path guard or a collision warning, use the travel only for a body pushed through a crowd at a steady speed; for a falling pile or a bouncing ball, velocity forecasts better.

| Key | Default | Meaning |
| --- | --- | --- |
| `frames`, `hz` | required | One snapshot per frame, `frames` of them at `hz` a second. |
| `substeps` | `16` | Steps per frame, a whole number from 1 to 1000. More steps keep fast discs from passing through each other and keep links closer to their length. |
| `iterations` | `4` | Passes over the links and contacts per step, in one fixed order; a whole number from 1 to 1000. |
| `gravity` | `[0, 0]` | Acceleration in design units per second squared. |
| `drag` | `0` | A rate per second, 0 or more: a free particle keeps `exp(-drag)` of its velocity each second, applied as `exp(-drag * seconds)`. |
| `particles` | required | See below. With `bodies`, it may be left out or empty. |
| `bodies` | `[]` | Boxes and convex shapes that turn; see [bodies that turn](#bodies-that-turn). |
| `links` | `[]` | `[a, b]`, `[a, b, length]` or `[a, b, length, stiffness]`. `length` defaults to the start distance; `stiffness` is above `0` and at most `1`. Add `'rope'` as the last element, such as `[a, b, 'rope']`, for a link that never pushes; see below. |
| `breaks` | `[]` | Links that give way: `{ link, at }` breaks link `link` (its index in `links`) at `at` seconds, `{ link, stretch }` when it is stretched past `stretch` times its length (above 1), and one entry may hold both. A broken link stops holding from then on. The result's `broken` lists `{ link, frame, seconds }` for each, in the order they went, so `draw` can stop drawing the link and `sound` can place its snap. |
| `force` | None | A function `(seconds, x, y)` returning `[fx, fy]`: a push on every free particle that varies in time and place, such as a gust that crosses the frame. It is a force, so a heavier particle moves less. The tests that tell a resting body from a moving one know `gravity` only. Without `force` and `breaks` a solve is unchanged. |
| `walls` | `[]` | Segments `{ from, to, restitution, friction }`. A wall works from both sides; its own `restitution` and `friction` default to the spec's. `from` and `to` are `[x, y]`, or functions of seconds for a [wall that moves](#moving-walls). |
| `restitution` | `0.3` | The share of normal speed a contact returns, from `0` to `1`. |
| `friction` | `0.3` | Coulomb friction between two discs, and on walls without their own. |
| `quiet` | `0` | The slowest impact, in design units a second, that the contact log records; a body's must also close faster than two substeps of gravity give. |
| `events` | Off | `true` or `{ impulse, slip, hysteresis, cooldown }` turns on the [contact and slip event log](#causal-contact-and-slip-events), `run.events`; left out or `false`, nothing is tracked, the solve costs what it did without it and the run has no `events`. `impulse` (default `0`, in mass times design units a second): the least `normalImpulse` an impact logs. `slip` (design units a second; default the larger of `quiet`, two substeps of gravity and 1/400 of the scene's diagonal a second): the slide speed a slip starts at. `hysteresis` (default `0.5`, above `0` and below `1`): the share of the start an impact or slip must fall to before it can fire again or ends. `cooldown` (seconds, default `0`): the least time between two impacts of one pair. |
| `fluid` | None | Optional `{ cols, rows, bounds, drag, displace, ... }` spec coupling rigid `bodies` two-way with a [`fluid`](#flowing-media) grid stepped lockstep per frame; returns `run.fluid`. |

A particle is `{ x, y, vx, vy, mass, radius, group, hold, path }`. `mass` defaults to `1` and `radius` to `0`: a particle without a radius meets walls but no other particle. Discs that share a `group` above `0` pass through each other, such as the beads of one cord. `hold` is the number of seconds the particle is held before it is let go; it defaults to `0`, or to `Infinity` when a `path` is given. A held particle has infinite mass: nothing moves it, and it starts at rest. `path(seconds)` returns `[x, y]` and moves a held particle along it; when the hold ends, the particle keeps the velocity its path gave it. `chain(first, count)`, `ring(first, count)` and `grid(first, cols, rows)` write the links of a run, a closed loop and a sheet laid out row by row.

A plain link holds its two particles at its length both ways: it pulls them together when they drift apart and pushes them apart when they come closer. A chain of plain links is stiff, so one dropped on its end stands up. A rope link only pulls. It lets its particles come closer than its length, so a chain of rope links dropped on its end folds and piles up where it lands. Make a whole chain of rope links by adding `'rope'` to each link:

```js
links: chain(1, 12).map((link) => [...link, 'rope']),
```

`'rope'` goes after whichever of `length` and `stiffness` you give: `[a, b, 'rope']`, `[a, b, 40, 'rope']` or `[a, b, 40, 0.5, 'rope']`. A link without it behaves exactly as before.

### Moving walls

A wall moves when `from`, `to` or both are functions of seconds returning `[x, y]`, in the same seconds as a particle's `path`. Use one for a container that resizes, a floor that gives way, a belt or a paddle, instead of building the wall from held discs on paths. For keyframes, make each coordinate a key track from [`keys`](#key-tracks-and-gaits) in `core/time.js`:

```js
const { keys, ease } = require('artifex/core/time.js');

// A box 400 wide that narrows to 240 between seconds 1 and 3, then holds.
const half = keys([[1, 200, ease.inOut], [3, 120]]);
walls: [
  { from: (s) => [-half(s), 200], to: (s) => [half(s), 200] },      // the floor
  { from: (s) => [-half(s), -400], to: (s) => [-half(s), 200] },    // the left side
  { from: (s) => [half(s), -400], to: (s) => [half(s), 200] },      // the right side
],
```

Each step, the wall's line is taken again where the step ends, and the step is swept against it: a wall that crosses a body within one step catches the body, as a body that crosses a wall is caught, at any speed. Over a step the wall moves as a rigid line through its middle: it translates and turns with its middle, and a change of length grows or shrinks it about that middle. So a floor whose ends draw in, as in the box above, does not drag what stands on it, a belt whose ends move together carries what rests on it by friction, and a paddle turning about one end pushes harder at its far end. A wall that strikes a body hands it the wall's speed plus the bounce its `restitution` gives: at `1`, a body at rest leaves at twice the wall's speed; at `0`, it rides the wall.

The [contact log](#the-contact-log) records the impact at the speed the two closed at, the wall's motion included. A body that rides a wall at the wall's own speed can touch it again at almost no speed; set `quiet` to keep such touches out of the log. A wall that moves is never filed in the wall grid: every particle is tested against it on every pass, so a few moving walls cost little and many cost a test per particle each. A wall whose endpoints meet, so that its length is `0`, is refused by name at the second it happens, as is an endpoint function that returns anything but finite `[x, y]`. So is a wall that reverses its direction between one step's end and the next, because its ends passed through each other or it turned more than a quarter in that step: swept as a rigid line, it would carry a body resting on it to its other side. Keep each end on its own side, or raise `substeps` for a wall that turns fast.

### Bodies that turn

A particle has no angle, so a box built from discs lands on its corners and slides without turning. For anything that must turn, topple or stack, give `simulate` a list of `bodies`. They are solved by [the solver](../../core/planck.js), one world step for each substep, against the same walls, and their impacts go into the same [contact log](#the-contact-log).

```js
const { simulate } = require('artifex/core/sim.js');

// In a build stage: three boxes stacked on a floor, and a wedge thrown at them.
s.run = simulate({
  frames: 144, hz: 24, gravity: [0, 900],
  bodies: [
    { x: 300, y: 370, width: 60, height: 60 },
    { x: 300, y: 310, width: 60, height: 60 },
    { x: 300, y: 250, width: 60, height: 60 },
    { x: 60, y: 250, points: [[-30, 20], [30, 20], [0, -25]], vx: 500, spin: 2, mass: 2 },
  ],
  walls: [{ from: [0, 400], to: [800, 400] }],
});

// In draw: each body from its pose, so its shape turns with it.
for (let k = 0; k < s.run.bodies; k++) {
  const [x, y, angle] = s.run.pose(clock.frame, k);
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.strokeRect(-30, -30, 60, 60);   // or trace the body's own points
  g.restore();
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `x`, `y` | required | The body's origin. A box is centred on it; `points` are relative to it. |
| `width`, `height` | required without `points` | The box's size. |
| `points` | none | Instead of `width` and `height`: 3 to 8 corners `[x, y]` that go once round a convex shape, in either direction. A star, whose corners go round twice, is refused. |
| `angle` | `0` | Radians. A positive angle turns +x towards +y, the same way as the canvas `rotate`. |
| `vx`, `vy`, `spin` | `0` | The start velocity in design units a second, and the start spin in radians a second. The solver turns a body at most a quarter turn a substep, so a `spin` above `(PI / 2) * hz * substeps` either way is refused; raise `substeps` for a faster one. |
| `mass` | `1` | Spread evenly over the shape, so a long box is harder to turn than a short one of the same mass. |
| `hold` | `0` | Seconds the body stands still before it is let go. A held body starts at rest, nothing moves it, and others can land on it. `Infinity` keeps it still for the whole run. |

`simulate` then also returns `bodies`, the number of bodies, and `pose(frame, k)` and `motion(frame, k)`, which give `[x, y, angle]` and `[vx, vy, spin]` for body `k` on a frame. `vx, vy` is the velocity of the body's origin. `poses` and `motions` hold every frame as flat `Float64Array`s, `(frame * bodies + k) * 3`. Frame `0` is the start as given. Both readers refuse a frame or body index out of range.

A body meets other bodies with the spec's `restitution` and `friction`, and meets a wall with that wall's own. `gravity`, `drag` and `substeps` apply to bodies as they do to particles. `iterations` does not: the solver takes 8 velocity passes and 3 position passes each step.

A body's impact is logged like a particle's, with three differences. `a` and `b` are `null`. `body` is the lower index of the two bodies, or the one body that met a wall, and the normal points towards it. `other` is the other body's index; when the body met a wall, `other` is `null` and `wall` is the wall's index. The point is the middle of the contact, or, when a body already touching lands again, the middle of the corners that landed. Particle entries keep their own fields and have no `body` or `other`. In a step where both meet something, the particles' entries come first.

### The contact log

Every impact at `quiet` speed or faster is logged once, on the step it begins: a disc resting on a wall or on another disc is not logged again until the two part. A body's touch counts as an impact when it closes at `quiet` or faster, and faster than two substeps of gravity give: twice the length of `gravity`, divided by `hz * substeps`. A body that stays in touch is logged again when another corner or face lands that fast, such as the far end of a box that pivots on one corner and slams down. A body resting on a face is not logged again, nor a held body let go where it rests, or anything resting on it, but a pile that rocks logs each corner that lands, and two bodies that part and touch again log that touch; raise `quiet` to keep the small ones out. Each entry is frozen:

| Field | Meaning |
| --- | --- |
| `frame`, `seconds` | The frame that first shows the impact, and the exact time of the step it happened in. |
| `x`, `y` | The contact point on particle `a`'s surface. |
| `nx`, `ny` | The unit normal, pointing towards `a`. |
| `speed` | How fast the two closed along the normal, in design units a second. |
| `a` | The particle that struck. |
| `b`, `wall` | The other particle's index, or the wall's index; the other one is `null`. |

Start a sound on `frame / hz`, the first frame that shows the impact, so picture and sound agree. [`examples/cascade.js`](../../examples/cascade.js) plays one [`voice`](#soundtrack) per impact: the wall's note, louder and brighter for a higher `speed`, panned by `x`.

### Causal contact and slip events

`contacts` records pre-solve approach speed only and stops once two surfaces stay touching, so a light pebble and a heavy anvil at the same speed look identical and a multi-frame skid is silent. With `events` asked for, `run.events` records deterministic, Schmitt-hysteresis-filtered post-solve events for both particles and rigid bodies in time order; without it, the run has no `events`. Its speed floors are shares of the scene's size, so one scene drawn at any size logs the same events:

| Field | Meaning |
| --- | --- |
| `t`, `frame` | Substep time in seconds, never after `frame / hz` (`frame / hz` for an aggregated frame slide), and the frame index `1 .. frames - 1` that first shows it. |
| `a`, `b` | Canonical participant ids (`'particle:i'`, `'body:k'`, `'wall:w'`), with the simulated body/particle first and lower index first. |
| `point` | Frozen `[x, y]` impulse-weighted contact centroid in design units. |
| `normalImpulse` | Post-solve normal impulse in design momentum units (`mass * design_units / s`), scaling with reduced mass and rotational moment-arm leverage; for `'slip'` rows, summed across the frame's substeps. |
| `slipSpeed` | Post-solve tangential relative speed at `point`, in design units a second. |
| `kind` | `'impact'` when normal approach speed and impulse fire the Schmitt trigger (suppressing resting stack support and multi-substep bounce chatter until both fall below `hysteresis`), or `'slip'` once per frame while tangential slip stays latched between `slip` onset and `hysteresis * slip` release, except on a frame where the same pair logged an impact. |

`contactCues(run, opts)` in [`core/sim.js`](../../core/sim.js) takes the run and its `hz`, or a list of its events with `opts.hz` set to the run's rate (refused without it), and maps the events, in time order, to [`core/sound.js`](../../core/sound.js) cues (`impact` hits scaled by `normalImpulse / impulseScale`, plus contiguous multi-frame slides grouped per `(a, b)` pair into single `friction` cues, each from its first event to a frame after its last and at least 0.08 s long (`frameSync: true` times them by frame), with `speed`, `pressure` and moving stereo `pan` curves), `duck` sidechain descriptors, and [`recoil`](#authored-time) spring functions (`mapped.spring('body:0')`, safely answering `0` when an entity never struck anything on a seed). Passing `listener` (`[x, y]`, `[x, y, z]`, or `(t, event) => [x, y, z?]`) with `distanceScale`, or `distance` / `mass` (numbers, functions of `event`, or `event.distance` / `event.mass`), attaches per-cue `distance` (`[[rel, d], ...]` curves on moving `friction` spans) and `mass` so `foley(ctx, R, mapped.cues, { room, into: ctx.destination })` routes them through `spatial()` automatically.

### What the solver guarantees

- **The same input gives the same bytes.** Links, pairs, walls and contacts are processed in one fixed order. This holds for bodies too, and an earlier solve in the same run does not change a later one. A spec without bodies gives the same bytes as before bodies existed.
- **A fast body does not pass through a fixed wall or another body, and keeps its speed.** The solver sweeps each body's step against the walls at any speed and any `substeps`, and logs the impact. A body that a step carries further than 1/200 of the bodies' median size is swept against the other bodies too; a body at rest is not, so a stack left alone stands. Its own cap of twice the bodies' median size a step is lifted, and no body is put to sleep however slowly it drifts or turns, so nothing slows a body but what it meets and `drag`.
- **A body bounces at any size.** It stops bouncing and rests only below twice the speed gravity gives in one substep, as a particle does; with no gravity, it always bounces.
- **A contact reflects only a velocity that points into its surface.** A body already leaving is not turned back.
- **A contact pushes along its normal.** A body keeps its place along a surface, so it slides down a smooth slope; static friction holds it on a rough one, and sliding friction slows it by `friction` times the normal push.
- **A body started inside a wall or another body is pushed out without gaining speed.**
- **A fast body does not pass through a wall, and a fast wall does not pass through a body with room behind it.** Each step's path is tested against the wall's line, whatever the speed; against a [moving wall](#moving-walls), the path is taken in the wall's own frame. A body squeezed between a moving wall and another wall or body is the exception, under [limits](#limits).
- **Testing only near discs and walls gives the same bytes as testing every pair.** `simulate` files discs in square cells and tests each disc only against discs in its own and neighbouring cells, in the same order. With more than 8 walls, it also files the fixed walls in square cells and tests each particle only against the walls in the cells its step reaches, and against every moving wall, then records the wall contacts in the same order as testing every wall. To check this on your own input, compare with `simulate(spec, { everyPair: true })`, which tests every pair of discs and every particle against every wall.
- **Two discs share an overlap by their masses**, so a collision keeps momentum.
- **Contacts do not add energy.** With restitution `1`, no friction and no drag, the total energy of the free particles does not grow. Where several contacts meet one body at once, the step's contact changes are scaled back together until the bodies have no more motion than they brought into the step. A moving wall is the exception: it may hand a body it touches as much motion as the body could leave it with, the speed they closed at in the wall's frame plus the wall's own.

Invalid input is refused by name, for example `simulate: restitution must be from 0 to 1, got 1.5`, `simulate: particle 2 is held, so it starts at rest; move it with a path, or give it no hold` and `simulate: wall 0 length must be above 0 at 0.5 s: from and to must differ, got 0`. `at` and `velocity` refuse a frame or index out of range.

### Limits

- **Discs do not pass through a wall unless squeezed, but they can pass through each other.** Two discs are tested where each step ends, not along its path. Keep the distance a disc moves in one step, speed divided by `hz * substeps`, below its radius.
- **A body squeezed between a moving wall and another wall or body cannot satisfy both, so one of them passes through it.** Two sides of a box closing on a disc of radius 10, at 5 or at 50 units a second, overlap the disc once they are less than its width apart, and push it out through one side once they are its radius apart or less. Keep a resizing container wider than what it holds.
- **Only particles collide; a link does not.** A link between two beads can cut into a disc by as much as the beads are apart. Keep beads closer together than the disc they drape over is wide, as [`examples/drape.js`](../../examples/drape.js) does. Start no body inside a collider either: a disc or peg pushes beads that begin inside it out on both sides, and the link between them stays across it.
- **A link resists compression as well as stretch.** A chain that lands standing on its end can stay standing. Hold both ends of a cord, or give the surface little friction so the chain slides over.
- **Discs have no spin.** To show a disc rolling, turn a mark by the distance travelled divided by the radius, as `cascade` does. Anything that must turn, topple or stack is one of the [bodies](#bodies-that-turn).
- **Bodies and particles do not meet each other.** A disc falls through a box. Make both of them bodies, or keep them apart.
- **Bodies meet only walls that stand still.** A spec with bodies and a [moving wall](#moving-walls) is refused by name. A body that is held stands still and can serve as a fixed obstacle.
- **Bodies rest a hair apart.** The solver keeps shapes about 2 % of a body's size apart, so a box of side 60 rests about 1.2 units above the floor. Draw it where its pose says; the gap is too small to see at most sizes.
- **Bodies of very different sizes lose precision.** The solver's tolerances suit shapes about one unit across, so `simulate` divides every length, speed and gravity by the median of the bodies' widest extents before solving, and multiplies the results back. A body more than about 50 times smaller or larger than that median gets tolerances that suit the others, not its own size. The solver merges corners closer than 1/400 of the median, so a shape with two such corners is refused by name; make it larger, or give it fewer corners.
- **A body turns at most a quarter turn a substep.** A start `spin` beyond that is refused, but a spin a collision hands a body is held to it without a word: at 24 frames a second and 16 substeps, about 600 radians a second. Raise `substeps` for a body struck into a faster spin.
- **Cost grows with the pairs of discs that can touch**, times `frames * substeps * iterations`. `cascade`, with 32 particles, 216 frames and 10 substeps, solves in about 0.1 seconds in Node. Cells are a little wider than the widest disc filed in them, so one large disc among small ones would make every cell large and put many discs in each. So discs more than four times the median radius are filed in larger cells of their own. A large disc whose reach covers more small cells than there are discs is tested against every disc. At the start of each frame, `simulate` files every disc together in the larger cells instead when its count of the discs in them says that costs less, as in a sparse pile. The result is the same either way; only the time changes.

Run `node --test tests/sim.test.js` for the solver's contracts.

## Flowing media

`fluid(spec)` in [`core/sim.js`](../../core/sim.js) solves a medium that flows on a coarse grid once for the whole film, such as smoke, mist, dye or a current, and returns one snapshot per frame. Each step traces back along the flow and reads what was there, so no speed or step makes it blow up, and one spec gives one run.

| Key | Default | Meaning |
| --- | --- | --- |
| `cols`, `rows` | required | The grid's cells, whole numbers from 4 to 512. It is sampled at its `(cols + 1) * (rows + 1)` corners in row order, the layout `sampleGrid` and `isolines` use; the outer ring of corners is the wall. |
| `frames`, `hz` | required | The film's frame count and rate. `frames` times the samples may not pass 2^26. |
| `sources` | `[]` | A list of sources, or a function of the second and the frame that returns one. |
| `viscosity`, `diffusion` | `0` | How fast the velocity and the density spread, in cells squared per second. |
| `fade` | `0` | The density is multiplied by `e^-fade` each second. |
| `buoyancy` | `0` | Lifts dense cells towards `-y`, in cells per second squared per unit of density. |
| `iterations` | `20` | Relaxation passes of each solve, from 1 to 200, in a fixed order. |

A source is `{ at, radius, density, push, from, to }`: `at` is `[x, y]` from 0 to 1 across the grid, `radius` its reach in cells (default 1.5), `density` what it adds a second at its centre, `push` the `[x, y]` it adds to the velocity a second, in cells per second, and `from` and `to` the seconds it is on. The result holds `cols`, `rows`, `frames`, `density(frame)` (a `Float32Array` of corner samples), `velocity(frame)` (its `[u, v]` arrays, in cells per second) and `sample(frame, x, y)`, the density at `[x, y]` from 0 to 1. Draw the density as cells, or pass it to `isolines(run.density(frame), cols, rows, level)` for contours an SVG keeps. Invalid input is refused by name, for example `fluid: cols must be a whole number from 4 to 512, got 2`.

To couple rigid `bodies` two-way with a fluid grid, pass `fluid: { cols, rows, bounds, drag, displace, ... }` to `simulate(spec)`: `bounds` (`[x0, y0, x1, y1]`, default `[0, 0, 1, 1]`, matching `sampleGrid`) maps design units onto the grid, `drag` (rate per second, default `1.5`, `0` or more) pulls each dynamic body's velocity at its centre and corners towards the fluid's, read between grid corners, every substep: a rate, the same for a light body and a heavy one, that turns a body sampled off-centre and takes no momentum from the fluid. `displace` (from `0` to `1`, default `1`) blends each body's immersed linear-plus-rotational velocity into the fluid before divergence-free projection so bodies part dye and shed incompressible wakes. `simulate` returns the coupled grid as `run.fluid` with `bounds` attached.

## Particles and ribbons

`particles(R, spec)` in [`core/particles.js`](../../core/particles.js) computes particles from the seed and the time alone. A spec says where they leave, when, how long each one lives and what moves it. You can draw any frame by itself, in any order and on any worker. The module draws nothing. Its particles never collide; the particles of [`simulate`](#simulation) are solved bodies that do.

`R` is the function `rng(seed)` returns. The frozen result has two functions of seconds and an optional instance `key`. Each call returns new lists, oldest first, so drawing them in order puts the newest on top. Particles born at the same moment keep one order in every frame. Births less than a microsecond apart can count as the same moment.

| Member | Contract |
| --- | --- |
| `at(seconds, key)` | Every particle alive then: `{ emitter, id, x, y, vx, vy, age, life, u, size, alpha, colour }`. A particle is alive from age 0 up to, but not at, `life`. `emitter` is the `name` of its emitter, which tells a parent from a child. `x` and `y` are its place and `vx` and `vy` its velocity a second. `age` and `life` are in seconds and `u` is `age / life`. `size`, `alpha` and `colour` are read at `u`. |
| `ribbons(seconds, key)` | The trail behind each particle whose emitter has a `ribbon`: `{ emitter, id, age, life, u, alpha, colour, points, outline }`. `points` run from the particle back along its path. `outline` is a closed ring. Fill it with the default nonzero rule, because `'evenodd'` can leave holes. |

**Instance keys for runtime events.** Pass an optional `key` — a safe integer or a non-empty string — as the second argument to `at` or `ribbons` to seed an independent instance of one compiled emitter, such as an interactive event read at `secondsSinceEvent` with its event identifier. Distinct keys produce independent particle draws, identifiers, noise and curl offsets without recompiling the spec; the same key returns identical results in any call order or replay. Omitting `key`, or passing `undefined`, reads the emitter's default instance.

**At a frame boundary.** Times that add up to a frame can miss it by rounding: `1/24 + 10/24` is not exactly `11/24`. A moment up to 1e-10 s before a birth, a death, the end of a ribbon or a loop's seam therefore counts as that event. When you pass `clock.seconds` at any whole frame rate from 12 to 60, an event due on a frame happens on that frame:

- A particle born on a frame with a `life` of whole frames shows on exactly that many frames. It is gone on the frame of its death.
- A death child due at once is first shown on the frame of that death. From that frame, the head of the parent's ribbon stays and the ribbon's `u` is 1.
- A birth child due at its parent's death is not born.
- In a loop, the first frame of each later cycle shows what frame 0 shows.

A `distance` birth is due when the travel measured along its [straight steps](#emission) reaches it. On a straight route that never turns back, a change of speed between two readings can move that moment by less than 1/240 s. Wherever a route turns, the steps are slightly shorter than the route. The difference adds up, so later births come later than its exact length gives, or at other moments in a loop. Either can move a birth to another frame. A birth due where `position` comes to rest is due when the rest starts, not when it ends. If `position` moves less than 1/100,000 of its largest coordinate in a second, such as 0.001 units near `[1000, 0]`, its coordinates can be rounded too coarsely to time its births. A birth due on a frame can then appear early or late.

An event between two frames takes effect on the later one. Returned ages are never below 0, and `u` in `at` is always below 1. A `life` of 1e-10 s or less never shows.

`id` is a whole number, possibly negative, that addresses a particle's draws. It repeats in every cycle of a loop, and two particles can, rarely, share one. Do not use it alone as a unique key.

### Emission

All lengths are in design units, all times in seconds and all angles in radians, with `y` down. A spec needs `life` and at least one of `rate`, `bursts` and `distance`.

| Key | Default | Meaning |
| --- | --- | --- |
| `name` | `'particles'` | Any string. It keys the emitter's draws, so emitters that share a name and a source share their draws. |
| `length` | none | How long it emits, above 0 and at most 3600. It is required with `rate`, `distance` or `loop`. Bursts without a loop do not need it, and ignore it. |
| `loop` | `false` | `true` makes `length` a cycle. See [Loops](#particle-loops). |
| `position` | `[0, 0]` | Where the emitter is: `[x, y]`, or a function of seconds that returns it. A moving emitter gives its particles no speed of its own. |
| `shape` | `{ type: 'point' }` | Where particles leave and which way. See the shapes below. |
| `sweep` | `'random'` | Which place on the shape each birth takes. See the sweeps below. |
| `rate` | none | Births a second, above 0: one at 0 and then every `1 / rate`, at each time below `length`. |
| `bursts` | none | A list of one or more `{ at, count }`: `count` births at the second `at`. Without a loop, `at` can be past `length`. |
| `distance` | none | Design units between births as `position` travels, above 0. The first birth comes after one `distance`. Travel is measured along straight steps between 240 readings a second. An emitter that stays still gives no births. |
| `life` | required | Seconds each particle lives, above 0 and at most 600. |
| `speed` | `0` | Launch speed along the heading. A negative speed launches the opposite way. |
| `size` | `1` | A number of 0 or more for you to draw with, such as a radius. |

`life`, `speed` and `size` each take a number, or `[low, high]` for one seeded draw per particle. You can combine `rate`, `bursts` and `distance`. A higher `rate` outside a loop, another burst at the end of the list or another sub-emitter at the end of its list leaves the ids and draws of the other particles unchanged.

Every shape maps a place `s` from 0 to 1 to a point and an outward heading. Nothing starts inside a shape.

| Shape | Where particles leave and their heading |
| --- | --- |
| `{ type: 'point' }` | One point. The heading is `2 * Math.PI * s`. |
| `{ type: 'cone', direction, angle, radius }` | A straight mouth across `direction`, reaching `radius` to each side of `position`. The headings fan across `angle`, the full opening, from 0 to `2 * Math.PI`. All three default to 0: one point, heading right. |
| `{ type: 'ring', radius }` | A circle, clockwise from its right side. |
| `{ type: 'rect', w, h }` | The edge of a box centred on `position`, clockwise from its top left corner. |
| `{ type: 'polygon', points }` | The edge of a ring of 3 or more `[x, y]` points, relative to `position`, in the order given and including the edge that closes it. `s` follows its length, so a long side takes more. The heading points away from the inside in either order. The ring must enclose an area and must not cross itself. |

`sweep` is `'random'`, a seeded place for each particle, or one of two moving places that follow the birth time:

- `{ mode: 'loop', period }` goes once along the shape in `period` seconds, then starts again.
- `{ mode: 'pingpong', period }` goes along the whole shape in half of `period` and comes back in the other half.

All the particles of one burst have one birth time, so under either moving sweep they leave from one place.

### Lifetime and motion

A curve below is a number, or a function of `u` from 0 at birth to 1 at the end of life, such as `ease.out`, `keys(...)`, `flow(...)` or a `tween`. Each result is checked when it is read.

| Key | Default | Meaning |
| --- | --- | --- |
| `sizeOverLife` | `1` | A curve of 0 or more that multiplies the drawn `size`. |
| `alphaOverLife` | `1` | A curve from 0 to 1. |
| `colourOverLife` | `'#000000'` | A non-empty string, or a function of `u` that returns one. The function chooses the mix: `(u) => mixOklch(a, b, u)`. |
| `gravity` | `[0, 0]` | An `[x, y]` acceleration. |
| `limitSpeedOverLife` | none | `{ speed, drag }`: a speed limit on a particle's own velocity. `speed` is a curve of 0 or more. `drag` is the rate a second, above 0, at which the speed above the limit dies away: after `1 / drag` seconds, about 37% of it is left. The larger it is, the closer the motion comes to a hard cap. The default, `Infinity`, makes the limit a hard cap. |
| `noise` | none | `{ amplitude, frequency }`: a seeded offset from the path, different for each particle. `amplitude` is the most it can reach on each axis, 0 or more. `frequency` is how many noise cells pass in a second, above 0. |
| `curl` | none | `{ scale, strength }`: a seeded flow that swirls without gathering or spreading particles. `scale` is the size of one noise cell, above 0. `strength` is a curve, and can be negative. It multiplies the flow's speed and is not a maximum. |
| `orbit` | none | A curve of radians a second about the emitter's position at the particle's birth. A positive value turns clockwise. |

- **Speed limit.** A particle's own velocity is its launch velocity, any velocity inherited from a parent, and gravity. A hard cap also acts at birth. With a finite `drag`, the speed can stay above the limit while gravity keeps adding to it. `curl`, `orbit` and `noise` are added outside the limit, so `vx` and `vy` can exceed even a hard cap.
- **Noise.** The offset depends on the particle's age. Its value and its slope are 0 at birth and at the end of life, so it never accumulates: the particle ends where it would without noise, at the same velocity. Reading times backwards gives the same offsets.
- **Curl.** The particle is carried by the flow as well as moved by its own velocity. Its path therefore changes for good. The field does not change with the film's time. It is free of gathering and spreading where every particle has one strength.
- **Orbit.** It turns the whole path: the launch, gravity and the path through the curl. The curl is read before the turn, so its flow turns too. Noise is added after the turn, so it still returns.
- **Steps.** Gravity and a constant orbit use exact formulas, and noise is read directly from the age. A path with `curl`, `limitSpeedOverLife` or an `orbit` function moves in steps of 1/120 s from the particle's birth, plus a shorter step to the moment asked for. Frame order and frame rate change nothing, but the result approximates continuous motion. On these paths, the slope can change slightly at each step, and `vx` and `vy` differ from it by an amount of the order of the step.
- **Curves that jump.** A step reads the limit, the curl's strength and the orbit only at a few fixed moments, so it can miss a change much shorter than itself. If one of these curves jumps, the path bends but does not jump. It can respond up to one step early or late. `vx` and `vy` follow the curve at the moment asked for, so within a step of the jump they can differ from the slope by as much as the jump changes it.

### Sub-emitters

`subs` is a list of `{ on, inherit, emitter }`, empty by default. Each particle of the emitter gets its own copy of every entry. `emitter` is a spec that takes every key except `loop`, `position` and `distance`. It can have its own `subs`, up to four deep, and its own `ribbon`. Its default `name` is the parent's name, `/` and its index in the list, such as `particles/0`.

| `on` | The child emitter |
| --- | --- |
| `'birth'` | Its second 0 is the parent's birth. It follows the parent's final path, with noise, curl and orbit, and stops when that parent dies. With a `rate`, its `length` defaults to the parent's longest life. |
| `'death'` | Its second 0 is the parent's death, and it stays at that place. A `rate` needs its own `length`. |

`inherit` (a finite number, default 0) times the parent's velocity when each child is born is added to the child's launch velocity. A child then moves by its own spec, and goes on after its parent has died.

### Ribbons

`ribbon` is `{ seconds, width, widthOverLength, miterLimit, samples }`:

| Key | Default | Meaning |
| --- | --- | --- |
| `seconds` | required | How much of the path trails behind, in time, above 0 and at most 600. |
| `width` | `1` | The full width, 0 or more. |
| `widthOverLength` | `1` | Multiplies the width: a number of 0 or more, or a function of the fraction of the ribbon's current length, 0 at the particle and 1 at the tail. |
| `miterLimit` | `4` | As for [`outline`](#hobby-curves-nib-strokes-and-bent-shapes): a sharp joint comes to a point no farther than this many half-widths from the path, or is cut flat. It is 1 or more. |
| `samples` | `24` | The parts `seconds` is cut into, a whole number from 2 to 1024. More parts follow a tight turn more closely. |

The inner points sit at fixed ages, so each joint stays in place while the two ends move. Both ends are cut square. After its particle dies, a ribbon's head stays and its tail catches up over `seconds`. Through that time `u` is 1, and `alpha` and `colour` keep their final values. A ribbon with fewer than two distinct points is left out: at age 0, and for a particle that has not moved. Points that coincide within rounding are merged.

### Particle loops

With `loop: true`, set `length` to the time the frames fill, `clock.frames / clock.hz`. `clock.duration` can differ from it. Before and after one cycle, the answer repeats.

- **Full at frame 0.** A moment includes the particles born in every earlier cycle that can still show, with their children and ribbons. Lives can be longer than the loop. A particle in flight keeps its position and velocity across the seam.
- **Emission fitted to the loop.** `rate` becomes a whole number of births a cycle, at least one. A moving `sweep` makes a whole number of passes, at least one. `distance` becomes the nearest whole number of equal parts of the distance travelled, which can be none.
- **Births at the seam.** `position` is read from 0 up to and including `length`. A `distance` birth at exactly `length` appears at the seam, at age 0. A burst's `at` must be below `length`.
- **A moving emitter must close its own route.** If `position(length)` differs from `position(0)`, the place where particles leave jumps at the seam, and the `distance` gap across the seam is uneven. [`looped`](#authored-time) can close a motion. Particles already in flight stay continuous.

### Limits, cost and refusals

A spec can make at most 1,000,000 births. This counts every child and, in a loop, every cycle one moment can read. The count is checked before the birth times are stored. The time for each frame grows with the particles alive, their children and their ribbon points. On a stepped path, the time also grows with a particle's age, and `curl` reads its field twice in each step. With 1,000 particles up to 2 seconds old, one call to `at` took 1.3 ms, and 110 ms with `curl`. With a half-second ribbon on each, one call to `ribbons` took 15 ms, and 211 ms with `curl`. Building the spec, with 2,000 births a cycle, took 0.1 ms. These were single runs in Node on one machine at 28% processor load.

Invalid input throws `TypeError` for a wrong type and `RangeError` for a value out of range. The message names the option, what it must be and what was given, such as `particles: subs[0].emitter.rate must be a number above 0, got -1`. The message for an unknown key lists the valid keys. A bad result from a function is refused when it is read: `particles: alphaOverLife must be a number from 0 to 1, got 1.2 at 0.5`. A path, size or width too large to calculate is refused too. The arrays in a spec are copied. A time that is not finite throws `TypeError`. A `key` that is neither `undefined`, a safe integer nor a non-empty string throws `TypeError` for a wrong type and `RangeError` for an empty string or an unsafe or non-integer number.

Call `particles` inside `draw`, and keep only the spec at module scope. Do not keep the returned object in the solved state. Its functions cannot be copied to another thread, so a pooled film falls back to one thread, and [a build that reuses stages](#when-a-solve-runs-every-stage) solves in full.

```js
const { mixOklch } = require('artifex/core/colour.js');
const { particles } = require('artifex/core/particles.js');
const { fill } = require('artifex/core/path.js');
const { rng } = require('artifex/core/rand.js');
const { ease } = require('artifex/core/time.js');

const FRAMES = 72;
const HZ = 24;
const TURN = (2 * Math.PI * HZ) / FRAMES;
const SPEC = {
  loop: true,
  length: FRAMES / HZ,
  // The route closes: one whole turn a loop.
  position: (b) => [300 + 150 * Math.cos(TURN * b), 200 + 70 * Math.sin(TURN * b)],
  distance: 14,
  life: [1, 4],
  speed: [10, 40],
  gravity: [0, 12],
  size: [2, 5],
  noise: { amplitude: 10, frequency: 1.5 },
  sizeOverLife: (u) => 1 - ease.in(u),
  alphaOverLife: (u) => 1 - ease.in(u),
  colourOverLife: (u) => mixOklch('#f4d35e', '#5c6bc0', u),
  ribbon: { seconds: 0.6, width: 4, widthOverLength: (q) => 1 - q },
  subs: [{ on: 'death', inherit: 0.5, emitter: {
    bursts: [{ at: 0, count: 3 }], life: 0.6, speed: [10, 30], size: 1.5,
    alphaOverLife: (u) => 1 - u, colourOverLife: '#5c6bc0',
  } }],
};

module.exports = {
  name: 'particle-loop',
  size: { w: 600, h: 400 },
  outputs: ['raster', 'vector'],
  time: { duration: FRAMES / HZ, hz: HZ, loop: true },
  draw(g, s, t, clock) {
    g.fillStyle = '#101522';
    g.fillRect(0, 0, 600, 400);
    const source = particles(rng(s.seed), SPEC);
    for (const { alpha, colour, outline } of source.ribbons(clock.seconds)) {
      g.globalAlpha = alpha;
      g.fillStyle = colour;
      fill(g, outline);
    }
    for (const { x, y, size, alpha, colour } of source.at(clock.seconds)) {
      g.globalAlpha = alpha;
      g.fillStyle = colour;
      g.beginPath();
      g.arc(x, y, size, 0, 2 * Math.PI);
      g.fill();
    }
    g.globalAlpha = 1;
  },
};
```

Run `node --test tests/particles.test.js` for these contracts.

## Colour dissolves

[`core/colour.js`](../../core/colour.js) offers four mixes of two hex colours at `u` in [0, 1], clamped, returning hex. The two ends come back exactly, and alpha mixes linearly in all four.

| Function | Contract |
| --- | --- |
| `mix(a, b, u)` | The default. Mixes in linear light; between complementary colours the midpoint is close to grey. |
| `mixOklch(a, b, u)` | Moves OKLCh lightness and chroma linearly and turns the hue the short way round, so the midpoint keeps the ends' chroma but may show a hue neither end has. A colour with chroma under 1e-4 counts as grey and takes the other colour's hue. Where the arc leaves sRGB, chroma is reduced at the same lightness and hue. |
| `mixPigment(a, b, u)` | Mixes as paint: the weighted geometric mean of each linear channel, each held at 0.001 or more first. The midpoint is darker than either light mix, and yellow and blue paints make green. Pure sRGB primaries share no channel, so they mix to dark grey. |
| `mixSpectral(a, b, u)` | Mixes as paint across the spectrum, by single-constant Kubelka-Munk theory. Each colour becomes a reflectance curve at 36 wavelengths, lifted to 0.003 or more; the curves' absorption-to-scattering ratios are averaged, each paint weighted by its squared share times its luminance (held at 0.013 or more); the result is read back under D65. Yellow and blue make a clearer, lighter green than `mixPigment`, a colour mixed with white keeps its chroma, and black with white at one half is `#707070`. Where the mix leaves sRGB, chroma is reduced at the same lightness and hue. A call took about twice the time of `mixPigment` in sRGB and three to four times where the mix left it, measured in Node on one machine. |
| `oklch(colour)` | `[L, C, h]`: OKLab lightness in [0, 1], chroma, and hue in radians in (-π, π]. |
| `kelvin(tempK, mix)` | Returns a function `(colour) => hex` that changes the white balance and keeps alpha. Call `kelvin` once and reuse that function. See [White balance](#white-balance). |
| `kelvinLinear(tempK, mix)` | Returns the same change as a function `(r, g, b, out) => out` for a pass over many pixels. The channels are linear light in [0, 1], and the result is written into `out` (a new array when you leave it out). |

A canvas or SVG gradient runs straight through sRGB between two stops. `gradientStops(gradient, stops, space)` makes it follow one of these mixes instead, and returns the gradient.

| Argument | Contract |
| --- | --- |
| `gradient` | Any object with `addColorStop`: a canvas gradient or one from the vector surface. Both receive the same stops. |
| `stops` | One or more `[offset, colour]` pairs, each offset in [0, 1] and each colour in hex. They are sorted by offset; equal offsets keep their order and make a hard edge. |
| `space` | `'oklch'` blends each pair of neighbours as `mixOklch`, `'pigment'` as `mixPigment`. There is no default. |

Every stop given is added, and between two of them a run is halved, at most ten times, while the straight sRGB run misses the mix by more than 1.5 8-bit levels at a quarter, half or three quarters of the way. That is a check at three points, not a bound. For two stops, over 600 random pairs of opaque colours read at 4097 positions each, the largest miss in one channel was 3.5 levels, and a ramp took 7 stops on average in `'pigment'` and 12 in `'oklch'`, at most 37. Over the 56 pairs of the eight pure sRGB corners, farther than 1/400 of the ramp from either end the miss was at most 4.2 levels, and at most 2.3 from 1/32 to 31/32; nearer an end, `'oklch'` reached 48 levels, where `mixOklch` itself turns that fast.

The stops of the last 64 ramps worked out are kept, so asking for one again each frame costs a lookup; a ramp whose colours change each frame is worked out each time, which took 0.5 ms or less on average in Node on one machine. Offsets, colours and `space` are checked before any stop is added.

The OKLab matrices are those published with the space. Switching a piece from `mix` to `mixOklch` changes its frames, so it is an art decision made with before and after frames. [`examples/cues.js`](../../examples/cues.js) turns its palette changes with `mixOklch` and keeps `mix` for its shadows. Run `node --test tests/toolkit.test.js` for the colour contracts. `mixSpectral`'s two tables are derived by [`tests/fixtures/spectral-tables.js`](../../tests/fixtures/spectral-tables.js) from the Wyman, Sloan and Shirley fit of the CIE 1931 observer, the D65 table and Scott Burns' least-slope-squared reflectance method; `node --test tests/colour-spectral.test.js` holds the tables to that derivation, and checks `kelvin` and `kelvinLinear`.

### White balance

`kelvin` and `kelvinLinear` show a colour as it would look under the light of a black body (the Planckian locus) instead of 6500 K light.

| Argument | Contract |
| --- | --- |
| `tempK` | The light's temperature in kelvins, from 2000 to 25000. Below 6500 the colour gets warmer, and above 6500 it gets cooler; some light colours do not change (see below). A camera's white balance setting works the other way, because it corrects for the light. At 6500, nothing changes. |
| `mix` | How far to go, in linear light: from 0 (no change) to 1 (the default). |

Any other value is refused with a `RangeError`, for example `kelvin: tempK must be a number of kelvins from 2000 to 25000, got 900`.

Every colour keeps its relative luminance at every `mix`, and so its CIE lightness L\*. Its OKLab lightness can change. Red never moves against blue: below 6500 K the ratio of red to blue only rises, and above it only falls. Where the full balance would leave sRGB, the colour stops on the straight line toward it, in linear light, where its first channel reaches full, and `mix` then scales that change:

- Black, white and the pure sRGB primaries do not change.
- A grey near white takes little tint, so the tint of a grey ramp is strongest below white and fades toward it.
- A colour whose channel the balance raises is already full does not change at all. Below 6500 K that keeps warm light colours whole: `#ffff00` and `#ffe0b0` stay as they are at 2700 K and `mix` 1. Above 6500 K it keeps cool ones: `#b0e0ff` and `#00ffff` stay at 9000 K. It also holds an opposite colour still: `#00ffff` does not warm below 6500 K, because its green rises and is already full, and `#ffff00` does not cool above it.
- A light colour just under full moves until that channel is full: at `mix` 1, `#f5d8a0` becomes `#ffd598` at 2700 K, and `#a0d8f5` becomes `#9cd8ff` at 9000 K.

Below about 3000 K, near-pure blues band. Red that is 0 stays 0, but the balance multiplies a small red many times, so one level of red becomes many. At `mix` 1, `[1, 0, 246]` becomes `[53, 0, 234]` at 2000 K, `[12, 0, 245]` at 2600 K and `[5, 0, 246]` at 3200 K, while `[0, 0, 246]` stays. At 2000 K and `mix` 0.4 it becomes `[32, 0, 241]`. A blue gradient whose red runs 0, 1, 2 shows a violet step, and `grade.kelvin` runs after `grain` and `bloom`, so grain or a bloom's edge that moves red between 0 and a few levels shows as violet speckle or a hard violet ring there. Keep such a blue's red at 0 or well above a few levels, or keep `tempK` at 3000 or above where it fills the frame.

The light is calculated with Planck's law and the same observer table as `mixSpectral`. Under 2856 K light, the ratios of a grey's red and blue to its green are within 5% of those from the published chromaticities of CIE illuminant A and the 6500 K black body.

## Tone mapping

A piece that accumulates a high-range field, such as hit counts, summed energy or added light, can map it to [0, 1] without clipping its densest values. [`core/colour.js`](../../core/colour.js) offers two functions for this. Both run on the CPU.

| Function | Contract |
| --- | --- |
| `reinhard(x, white)` | Extended Reinhard: `x (1 + x / white²) / (1 + x)`. The low end stays close to linear, `white` maps exactly to 1, and values above `white` pass 1. A `white` of `Infinity` gives `x / (1 + x)`. |
| `toneMap(values, { key, exposure, white })` | Returns a curve `(v) => [0, 1]` for the numbers in `values`, which can be any array or typed array. It scales `v` by `exposure * key / average`, where `average` is the mean of the values above 0, then applies `reinhard` and clamps; a value at or below 0, or `NaN`, returns 0. `key` defaults to 0.5 and `exposure` to 1. `white` is in the field's own units and defaults to its peak, so no value clips; a lower `white` maps everything above it to 1. A `key`, `exposure` or `white` that is not a positive finite number throws. |

The average leaves out zeros because, in an accumulated field, a zero is a place nothing reached rather than a dark one. The curve returns linear light. To use it as a position on a colour ramp chosen by eye, encode it with `toSRGB` first; otherwise the faint values sink into the ground.

[`examples/attractor.js`](../../examples/attractor.js) uses it through its `highlights` parameter. At 0, the default, the piece keeps its clipped logarithm and draws exactly as before; at 1, its densest folds keep separate tones instead of merging into one.

## Static layers

`layer(surface, state, key, box, paint, opt)` in [`core/layer.js`](../../core/layer.js) draws the part of a frame that never changes, such as a ground or a grid, once per canvas and device scale. `paint(surface, state)` draws it inside `box`, `[x, y, w, h]` in the surface's current units. It reads only the solved state, never the playhead; a paint that declares a third parameter is refused by name.

On a raster canvas the layer is drawn directly on its first frame at a scale. On its second it is drawn again and copied from the canvas right after; later frames put the copy back instead of drawing it. This also holds for an `OffscreenCanvas`, such as one a piece draws on in a one-thread film. In the [frame workers](../knowledge/output-formats.md#frame-workers) of a pooled film, after the page finishes its first two frames (frames 0 and 1) it sends the workers the layer keys seen and layer ids copied on each canvas role (film canvas versus scratch canvas). A key seen during those first two frames copies and puts on a worker's first draw only for ids the page actually copied on that same canvas role, keeping unseen scales, moving clipped places and layers on single-use scratch canvases on the direct path as on the page. If a lead-seen key later settles on a new held scale or clipped offset not copied during frames 0 and 1 (for example a zoom easing to a held scale, a cut to a new scale, or a clipped pan that stops), each worker falls back to the two-draw rule for that new id (direct twice before putting its copy), because a stateless worker cannot tell on its first draw whether the id will repeat or keep changing every frame; across 8 workers over 120 frames in Edge, those cases differed on 7 of 120 drawn-frame readbacks on GPU and CPU (up to 15 on one GPU arm with readback variance) and 51 to 115 of 120 encoded video samples. A key first drawn after the first two frames (such as a later shot's static ground) still copies on a worker's first draw, matching the page's copied frames from its third draw on (in Edge, 1 of 120 drawn-frame readbacks at frame 48 on GPU and CPU pool 0, 9 of 120 on CPU pool 1 with matching pooled bytes, and 48 to 71 of 120 encoded video samples from frame 48, versus 7 drawn-frame readback differences from frame 50 when unseen keys stay direct). A static layer drawn from frame 0 then looks the same whichever frame that canvas drew first, if its paint keeps to its box, it stays in one place at one scale and it fits the pixel limit below. On any canvas, a copy taken with the box partly off the canvas is put back only in the same place, so moving the layer leaves no blank strips while a layer that stays in place keeps its copy. Holding a partly off-canvas offset for two or more frames outside a frame worker still pays a direct draw, an opacity check and a copy for that offset, and each later copy of that layer replaces its previous clipped copy so a stepped pan doesn't fill the pixel limit; that one copy still counts. In a frame worker, each new copy replaces that layer's last one across scales too, so a layer drawn at two copied scales in each frame copies again on each scale change without filling the pixel limit with old copies; its one copy still counts. Unclipped short zooms (`zoom 2 s`) and moving partly off-canvas clipped layers match one thread in Edge because workers draw them directly; a zoom that clips with `g.clip()` across fractional device edges still differs (21 of 24 drawn-frame readbacks and 22 of 24 encoded video samples on GPU and CPU; a direct probe showed Edge can rasterize fractional `g.clip()` edges differently on `HTMLCanvasElement` and `OffscreenCanvas`), and a layer moving by whole pixels inside the canvas differs because the page copies at frame 1's offset and each worker at its own first frame's. The copy is kept only when the layer alone is opaque across its box and the box lands on whole device pixels under a plain scale, so it holds the pixels that drawing the layer alone would, except marks painted past the box and any part of the box off the canvas. On a GPU-backed canvas, a layer drawn directly among the frame's other marks can differ from its copy: up to 44 levels on an edge of `growth` in Edge. Otherwise, past 2^25 kept pixels per canvas and solve (`opt.cap` replaces that limit), and on vector and null surfaces, `paint` runs on every frame, and an SVG keeps every path. The copies live per canvas and solve and are released with either. Call `layer` first in `draw`, from the default drawing state.

A browser may move a GPU-backed canvas that is read back often to CPU rasterization, which changes its antialiasing; a copy keeps the layer as that canvas drew it before the move. Read pixels back from a canvas created with `willReadFrequently: true`, as the checks and the CPU film route do. The copy saves drawing time where a canvas is rasterized on the CPU; where the GPU rasterizes it, the layer may already be cheap.

[`examples/drift.js`](../../examples/drift.js) keeps its paper and ground as a layer, and [`examples/readout.js`](../../examples/readout.js) its paper and slot grid. Run `node --test tests/layer.test.js` for the copy rules.

## Sprites

`sprite(surface, state, name, box, paint, opt)` in [`core/layer.js`](../../core/layer.js) draws a picture that changes rarely, such as a textured cutout or a sheet of marks that have settled, as a raster copy placed with any transform. `paint(surface, state, from, to)` draws the picture inside `box`, `[x, y, w, h]` in the sprite's own units, onto a transparent ground. It reads the solved state and the two keys, never the playhead, and sets every drawing state it uses. `name` tells sprites apart within a solve: two calls with the same name and box share their copies, so give each different picture its own name.

| Option | Default | Meaning |
| --- | --- | --- |
| `key` | `0` | The piece's own number for what the picture holds, such as the count of settled marks. |
| `at` | no transform | `[a, b, c, d, e, f]`, applied on top of the surface's current transform, so a sprite can be moved, turned and scaled. |
| `scale` | `1` | Multiplies the pixels per unit the sprite is baked at, above 0 and at most 8 (`MAX_SCALE`), so a sprite that `at` enlarges keeps its detail. Each scale is its own copy, holding `scale` squared times the pixels. |
| `budget` | `BUDGET`, 2^24 pixels (64 MB of RGBA) | The pixels of copies kept per canvas. `0` keeps nothing. |
| `smoothing` | `'high'` | How the copy is drawn: `'high'`, `'medium'` or `'low'` smoothing quality, or `false` for nearest neighbour. Any other value throws a `TypeError` that names it. |

On a raster canvas the sprite is baked on a canvas of its own at the surface's device scale, the square root of its transform's determinant rounded to 2^-20, times `scale`. That canvas is drawn with `at` and the caller's alpha and blend, at the sprite's own `smoothing`, whatever the caller set.

At `'high'`, a copy shrunk by `at` is filtered from reduced copies, so a fine texture that turns slowly does not shimmer from frame to frame. Pick `'low'` when drawing copies limits a preview on a CPU-backed canvas and the texture can shimmer a little. Pick `false` for pixel art, so each baked pixel stays a sharp square; place such a sprite at whole-number scales without a turn, or its squares come out uneven. Smoothing changes how a copy is drawn, not what it holds, so sprites that differ only in `smoothing` share one copy. A sprite enlarged by `at` past its `scale` is resampled up and softens.

A bake is refused with a `RangeError` that names the sprite and the bake's size when it would hold more than 2^28 pixels (`MAX_BAKE`). That was the largest canvas installed Edge 153 drew on when measured: one pixel more and its canvas stays blank without an error. What falls outside `box` is cut off. Under a scale that differs between the two axes, the copy has the geometric mean of the two, so it is softer along the axis scaled more. The baked canvas is the sprite: without a kept copy it is baked afresh and drawn the same way, so a frame drawn from copies holds exactly the pixels of one drawn without them.

A copy at a new key is grown from the nearest kept copy at a smaller key: `paint` draws only what lies between onto that copy's canvas, with `from` set to the older key, and the canvas is then kept at the new key instead of the older one. A sheet that gains marks on every frame therefore keeps one canvas, not one per frame. If the older key is drawn again, it is grown again from the nearest copy below it, or baked whole. With no older copy, the sprite is baked on a new canvas, `from` is `null` and `paint` draws everything up to `to`.

Each call to `paint` starts with the default drawing state and an empty path, as on a new canvas. If `paint` throws while a copy grows, that copy is dropped, so no copy is left holding part of a span. Growing equals baking whole only when painting from a to b and then from b to c leaves what painting from nothing to c does, so draw each mark on its own from the default state. A static cutout keeps the default key and is baked once per canvas, solve and device scale, on its first raster draw, because `build` runs in Node, where there is no canvas.

Copies live per canvas and belong to one solve: drawing another solve on a canvas drops the copies of the one before. Past the budget, the copies drawn least recently are dropped, and a copy larger than the budget is baked on every draw. Each call applies its own `budget`, so give every sprite on a canvas the same one. `held(canvas)` returns `{ copies, pixels }` for what a canvas keeps now; each pixel is 4 bytes. On a surface without a canvas, such as an SVG or the benchmark's null surface, `paint` draws there directly under `at`, from `null` to `key`, so an SVG keeps every path.

`sibling(canvas, w, h)` returns a new blank canvas `w` by `h` pixels of the same kind as `canvas`: an element made by `canvas.ownerDocument` when `canvas` has one, otherwise an `OffscreenCanvas`. It returns `null` when there is no canvas, as on a vector or null surface, and where neither a document nor `OffscreenCanvas` exists, as in Node. Layers, sprites and the [film finish](#film-finish) make their copies with it; use it for a scratch canvas of your own in `draw`, and handle `null`.

[`tests/fixtures/sprite-film.cjs`](../../tests/fixtures/sprite-film.cjs) draws 60 textured cutouts of 12 kinds, each turning and scaling, over a sheet that gains 8 settled marks a frame; the cutouts that grow past their own size are baked at `scale: 2`. The fixture's `keep` parameter set to 0 bakes every sprite afresh, and `direct` set to 1 paints without sprites. In installed Edge 154, at its 1920 by 1080 film size, frames drawn from kept copies were faster than painting directly or baking every draw, on CPU-backed and GPU-backed canvases alike. They held the same bytes as frames baked afresh on both canvases, over 96 frames in order and then 13 revisited out of order, so older keys were baked again after newer ones.

Because the sheet grows in place, it holds one canvas over the whole film. A second pass over the same frames, as a looping preview draws them, makes one new canvas, for the sheet's first key.

Run `node --test tests/layer.test.js` for the sprite rules: one bake per solve and scale, growth in place from the nearest older copy, a new canvas only where no older copy is kept, an older key baked again, each span painted from the default state with an empty path, no copy left after a paint that throws, the budget and its eviction order, the transform and smoothing a copy is drawn with, the refused values, the refused bake past `MAX_BAKE`, and direct drawing on vector and null surfaces.

## Part frames

`partFrames(root, at)` in [`core/layer.js`](../../core/layer.js) works out where every part of a tree of attached parts sits, and returns a `Map` from each part's name to its transform, `[a, b, c, d, e, f]`: the six numbers `surface.transform(...)` and a sprite's `at` take. A part placed in its parent's frame takes on everything its parent does and passes it to its own children, so no joint drifts apart. Unlike nested `save` and `restore`, the parts can then be drawn in any depth order.

| Key of a part | Default | Meaning |
| --- | --- | --- |
| `name` | required | The part's own name, a non-empty string, used once in the tree. |
| `at` | `[0, 0]` | Where the part's origin sits in its parent's frame. |
| `turn` | `0` | Radians the part is turned about its origin. |
| `scale` | `1` | A number, or `[sx, sy]`, the part is scaled by at its origin. A squash here deforms every part below it. |
| `kids` | `[]` | The parts attached to this one. |

A part's transform is its parent's followed by its own move, turn and scale. `at`, the second argument, is the frame the root sits in, six finite numbers, and defaults to no transform. `framePoint(m, [x, y])` returns where a point in a part's own frame lands under its transform `m`: the place of a contact, a held thing or a sound's source. `invFramePoint(m, p)` is the inverse of `framePoint`: it maps a world point `p`, `[x, y]`, back into the part's own frame under transform `m`, for pose-synced hit testing or local-space queries. It throws a `TypeError` when `m` or `p` is not an array, and a `RangeError` when `m` does not hold six finite numbers, `p` does not hold two finite numbers, `m` is not invertible (zero or non-finite determinant), or the inverse coordinates are not finite. A part without a name, a name used twice, `kids` that is not a list and a value that is not a finite number each throw, naming the part.

## Images

A piece can declare `images`, the images a user gives it, so it can draw over an image, from an image or after one. Each image is decoded pixels, not a PNG or JPEG file. Base64 text decodes the same way in Node and in every browser, so build, draw and replay read the same numbers everywhere.

`images` is `null` by default, or an object of named images. Make each image with [`npm run image`](../knowledge/command-line-tools.md#turning-an-image-into-a-module-a-piece-declares) and declare the module it writes:

```js
images: { photo: require('./photo.image.js') },
```

| Key | Meaning |
| --- | --- |
| `w`, `h` | The size in pixels: whole numbers above 0, at most 16,777,216 pixels in all (`MAX_PIXELS`). |
| `channels` | `1` (grey), `3` (RGB) or `4` (RGBA). |
| `pixels` | Base64 text of `w` x `h` x `channels` bytes (or `tw` x `th` x `channels` when `trim` is present, or raw RFC 1951 deflate bytes when `encoding: 'deflate'`), row by row from the top left, 8 bits per channel in sRGB. |
| `encoding` | Optional `'raw'` (default when omitted) or `'deflate'` (lossless raw RFC 1951 stream, decoded synchronously in Node and browsers via `inflateRaw(bytes, expectedLen)` with zero external dependencies). |
| `trim` | Optional `[x, y, tw, th]` opaque bounding box inside `0 .. w` and `0 .. h` (4-channel RGBA only, `tw, th >= 1` or `[0, 0, 0, 0]` for a fully transparent image). `solve` expands trimmed payloads back into the full `w` x `h` x `4` `Uint8Array` (transparent `0` outside the trim box), so `state.images.<name>` and `digest` are bit-identical to the untrimmed raw module. |
| `source` | Where the image came from, such as the user's own photo or a URL. Required, at most 200 characters. |
| `rights` | Whose the image is and on what terms, as the user gave them. Required, at most 200 characters. The library grants no rights. |

A name starts with a lowercase letter and holds only letters and digits, such as `photo` or `ground2`, so `state.images.photo` reads it. The name `prototype` and properties of `Object.prototype` such as `constructor` and `toString` are reserved. Validation refuses a declaration by name and key: a wrong size, a channel count other than 1, 3 or 4, text that is not base64 or holds the wrong number of bytes, a missing `source` or `rights`, and any other key.

`solve` gives each declared image to the build stages and to `draw` as `state.images.<name>`: `{ w, h, channels, data, source, rights }`, where `data` is a `Uint8Array` of the decoded bytes. Each solve gets its own copy of `data`, so a build stage that changes the bytes changes only that solve.

### Reading an image

Import these functions from [`core/image.js`](../../core/image.js). Except for `inflateRaw`, which takes compressed bytes, each takes a solved image, such as `state.images.photo`, or the other inputs its row names, and throws a `TypeError` when given anything else. `u` and `v` run from 0 to 1 across the image's width and height.

| Function | Returns |
| --- | --- |
| `sample(img, u, v)` | The colour at `(u, v)` as `[r, g, b, a]`, each from 0 to 255, read between pixel centres and held at the edges. A grey image gives `r = g = b`; an image without an alpha channel gives `a = 255`. |
| `tone(img, u, v)` | The tone at `(u, v)` from 0 (black) to 1 (white): the Rec. 709 luma of the sRGB values. |
| `toneField(img, rect)` | The tone as a field `(x, y) => tone` in design units, with the image laid on `rect`, `[x, y, w, h]` (default `[0, 0, 1, 1]`). Outside `rect` it holds the edge's tone. The [field functions](../../core/field.js) take it, so contours, edges and streamlines can follow the image. |
| `fit(img, box, mode)` | Where the image lies in `box`, `[x, y, w, h]`, as `[x, y, w, h]`, centred. `'cover'` (default) fills the box and cuts the image on one axis; `'contain'` keeps the whole image inside the box. It also takes a declared image. |
| `show(g, img, x, y, w, h)` | Draws the image's pixels on a raster surface at `[x, y, w, h]` in the surface's current units, smoothed at high quality, with the caller's alpha, blend and clip. |
| `drawMesh(g, source, restMesh, points, opt)` | Warps `source` (a solved image, `{ w, h, channels, data }`, or an `OffscreenCanvas`/`HTMLCanvasElement` such as a [`sprite`](#sprites) painted with [`core/medium.js`](medium.md)) from `restMesh` (`{ points, triangles }`, with `opt.box` `[x, y, w, h]` mapping rest coordinates to `[0, 1]` UV, default `[0, 0, source.w, source.h]`, or explicit per-vertex `opt.uvs`) onto deformed `points` without interior triangle seams (exact top-left shared-edge ownership, analytical half-pixel outer-edge AA, straight-alpha-weighted bilinear sampling; `opt.alpha` in `[0, 1]`, `opt.filter` `'bilinear'` default or `'nearest'`, or `opt.smoothing` boolean). Also re-exported from [`core/deform.js`](deform.md). Refuses `VectorSurface` by name and records one `drawImage` bounding box on `recordMarks`. |
| `inpaintMask(img, mask, opt)` | Deterministically fills occluded pixels where `mask` (`{ w, h, data }`, `Uint8Array`/`Float32Array`, `(x, y) => boolean | number`, or `null` for `alpha === 0` RGBA) is active (`>= opt.threshold`, default `0.5`) using a multi-scale pull-push pyramid and isotropic harmonic diffusion (`opt.passes`, `1..200`, default `24`), keeping unmasked pixels bit-identical. Also exported from [`core/maps.js`](maps.md). |
| `inflateRaw(bytes, expectedLen)` | Synchronous pure-JS RFC 1951 raw-deflate decoder returning a `Uint8Array` (verifying exact `expectedLen` when given, capping standalone calls at `MAX_PIXELS * 4`, and refusing corrupt or truncated streams by name). |
| `sharpen(img, amount)` | A sharper copy of the image, as `{ w, h, channels, data }`, which `show` can draw. `img` does not change. `img` can also be an image from `toImage` or `over` ([map helpers](maps.md)). `amount` goes from 0 (the same bytes) to 1 and defaults to 0.5; any other value is refused with a `RangeError`. See [Sharpening and resizing](#sharpening-and-resizing). |
| `palette(img, k)` | The image's dominant colours, at most `k` (default 8, from 1 to 64), largest first, as `[{ colour: '#rrggbb', share }]`. The shares of the opaque pixels (alpha 128 or more) add up to 1. It keeps no position. An image with no opaque pixel gives `[]`. |
| `values(img, at)` | The image's OKLab lightness, from 0 to 1, at each share in `at` (default `[0.05, 0.25, 0.5, 0.75, 0.95]`) of its opaque pixels sorted from dark to light. It keeps no position. An image over 2^18 pixels is read on an even grid of at most that many. |
| `structureField(img, rect, opt)` | The way the image's structure runs, as a field `(x, y) => [vx, vy]` in design units with the image laid on `rect`. The vector lies along the line of least change: along an edge, a grain or a fold. Its length is the coherence, from 0 to 1, and `[0, 0]` where the image is flat. `opt.smooth` (default 0.015, from 0 to 0.1) is the neighbourhood's size as a share of the image's longer side: a feature much smaller than it is averaged into what surrounds it. `rect` must have a positive size. |
| `regions(img, n, opt)` | The image cut into about `n` (default 64, from 1 to 4096) blocks of like colour, as `{ cols, rows, label, regions, at }`. `label` gives each cell of a `cols` x `rows` grid its block's index, `at(u, v)` the block at a point, and `regions` each block's `{ colour, share, centre: [u, v], box: [u0, v0, u1, v1] }` in seed order, row by row. `opt.compactness` weighs place against colour, in OKLab units: higher gives squarer blocks, lower ones that follow the colour. By default it is half the image's colour spread (the root-mean-square distance of its cells from their mean colour, at least 0.01). There is at most one block a cell of the grid, so a small image gives fewer than a large `n` asks for. |

`structureField` and `regions` read the image averaged in linear light onto a grid whose longer side is `opt.size` cells (from 16 to 512; by default 384 for `structureField` and 192 for `regions`), so their cost does not grow with the image. They do not read alpha, and they read the bytes once per solve: change `img.data` before the first call, not after. One image keeps its last four grids, and one grid its last four values of `smooth`, so pass the same `size` and `smooth` on every frame. Each function is deterministic and takes no seed.

`structureField` gives an orientation: a vector and its opposite mean the same line. Walk it with `axial: true`, from [`core/field.js`](../../core/field.js): `evenStreamlines(field, bounds, { separation, axial: true })` fills a rectangle with long lines along it, and `streamlines(field, seeds, { axial: true })` walks from seeds of your own. With `axial: true` a walk keeps the way it is heading and never turns back, and `heading` picks which of the two ways a `streamline` starts. See the [field API](fields.md#lines-that-fill-a-region).

`show` puts the pixels on a canvas of their own once per solve and target canvas, then draws that canvas. A vector surface has no pixels, so `show` throws on it by name. A piece that also declares `'vector'` output calls `show` under `if (g.canvas)`, and its SVG then holds only the marks drawn over or from the image. On the surface that `layerSwaps` and `recordMarks` in [`tools/contact-sheet.js`](../../tools/contact-sheet.js) record paint order on, `show` is recorded as one `drawImage` of the image's rectangle, so a raster-only piece's layers can be checked with the image among them. On another surface without a canvas, such as the benchmark's null surface, `show` draws nothing.

```js
draw(g, state) {
  const img = state.images.photo;
  if (g.canvas) show(g, img, ...fit(img, [0, 0, 640, 360]));
  // Marks drawn from the image, such as discs sized by tone(img, u, v).
}
```

#### Sharpening and resizing

`sharpen` makes soft edges steeper without a halo beside them. For each colour channel of each pixel, it works on the sRGB values in these steps:

1. Move the value away from the values above, below, left and right of it. The move is smaller where the 3 x 3 pixels around it include values near black or white. This weighting follows AMD's FidelityFX CAS (contrast adaptive sharpening).
2. Keep the result between the lowest and highest values of those 3 x 3 pixels.

Outside the image, `sharpen` uses the nearest edge pixel. It copies alpha unchanged, and it copies a pixel with alpha 0 whole.

In both steps, every neighbour counts in proportion to its alpha: `sharpen` uses `own + (neighbour - own) * alpha`, where `own` is the pixel's own value and `alpha` goes from 0 to 1. An opaque neighbour counts in full, and a nearly invisible one changes almost nothing. The colour stored at alpha 0 never affects another pixel.

RGBA bytes are straight, not premultiplied: a transparent pixel still stores a colour, often black. `sample` reads the four channels separately, so next to a transparent pixel it mixes in that stored colour. To resize an image with alpha:

1. Convert each neighbour's colour to linear light (`toLinear`).
2. Multiply each colour by its filter weight times its alpha, add the results, and divide by the sum of those weights. Convert the result back with `toSRGB`.
3. Filter alpha separately, with the filter weights alone.
4. Where no neighbour is visible, keep alpha 0.

Sharpen after you resize, not before.

### Regions of a line drawing

`inkRegions(inkMap, opt)` from [`core/image.js`](../../core/image.js) cuts a line drawing into the areas its lines enclose. It closes small openings in the lines, and its areas reach under the lines, so a fill leaves no unfilled cells beside the ink. `regions` cuts an image by colour and closes no openings.

`inkMap` is a map, `{ w, h, data }` with `data` a `Float32Array` ([map helpers](maps.md)). A cell of 0.5 or more is ink, and any other cell is paper. All sizes are in cells of that map. The result is the same on every run. `inkRegions` refuses, by name, an invalid map or option and any cell that is not finite.

| Option | Meaning |
| --- | --- |
| `gap` | The widest opening to close, in empty cells between ink (default 4, a finite number, 0 or more). |
| `expandToSpine` | `true` (default) grows the areas under the ink until they meet, on the middle of a line that separates two areas. `false` leaves every ink cell out of the areas. |
| `pyramid` | The number of ball sizes to try, from 1 to 8 (default 4). Each is half the size of the one before. None has a radius under 0.5, so a small `gap` uses fewer. |

`inkRegions` returns `{ cols, rows, label, regions, at }`. `cols` and `rows` are the map's size. `label` is an `Int32Array` that gives each cell its region's index, and `at(u, v)` gives the index at a point of the map, held at its edges. `regions` lists each region's `{ share, centre: [u, v], box: [u0, v0, u1, v1] }`, numbered by its first cell, row by row. `share` is the region's part of all the cells. Each region is one piece whose cells join by their sides. A cell in no region is `-1`: each ink cell when `expandToSpine` is `false`, and every cell of a map that is all ink, whose `regions` is then `[]`. A map without ink is one region.

The areas start from a ball of radius `r = gap / 2`. A ball fits where the signed distance from the ink (`distance` with `signed: true`) is over `r`. These rules decide which openings close:

- **Width.** Openings up to `gap` cells close in every direction, and openings of `gap + 2` or more stay open. An opening between those widths can do either, depending on how it lies on the grid. Measure an opening as the distance between the centres of the nearest ink cells, minus 1. Where a line fades out, the cells under 0.5 belong to the opening.
- **Room on both sides.** An opening closes only between two areas that each reach a signed distance over `r + max(1.25, r / 2)`. With the default `gap`, the first ball needs about 7 cells across on each side. The limit keeps a band of about one width in one piece, including where it slants or curves on the grid. A band with clearly wider and narrower parts follows the rule for narrow parts below.
- **Smaller balls.** Each smaller ball applies both rules with its own size. With a `gap` of 4, the second ball closes openings up to 2 cells into areas about 5 cells across. Paper that no ball marks becomes one region for each enclosed area.
- **Narrow parts of a shape.** The rules treat a narrow neck as an opening, for each ball. At a `gap` of 4, a neck 4 cells wide between two parts 7 cells across is cut, while a neck 10 cells wide is not. Use a smaller `gap` to keep a neck whole, or a smaller `pyramid` when a smaller ball cuts it.
- **The map's border.** The border is not a line. Between the border and a line that points straight at it, only up to `floor((gap + 1) / 2)` empty cells close. Draw a frame where the border must close an area.

The areas then grow from their widest places to their narrowest, over paper first and under the ink last. Two areas therefore meet at the narrowest place of an opening. The time grows with the number of cells, once for each ball and once for this growth.

This example fills a drawing declared as an image, with dark lines on light or transparent paper. `tone` does not read alpha, so the example multiplies the ink by it: transparent pixels are then paper, whatever colour they hold. It writes each region's colour in one pass, then lays the line on top:

```js
const { sample, tone, inkRegions } = require('artifex/core/image.js');
const { fill, over } = require('artifex/core/maps.js');

// In a build stage. `colours` is a list of [r, g, b], each from 0 to 255.
function coloured(img, colours) {
  const ink = fill(img.w, img.h, (x, y) => {
    const u = (x + 0.5) / img.w, v = (y + 0.5) / img.h;
    return (1 - tone(img, u, v)) * sample(img, u, v)[3] / 255;
  });
  const { label } = inkRegions(ink, { gap: 6 });
  const flats = { w: img.w, h: img.h, channels: 3, data: new Uint8Array(label.length * 3) };
  label.forEach((k, p) => { if (k !== -1) flats.data.set(colours[k % colours.length], p * 3); });
  return over(flats, '#1d2430', ink);
}
// In draw, with the result kept in the state: show(g, state.filled, 0, 0, 640, 360);
```

### Records of an image

The replay manifest of every saved file names each image under `images`: its `w`, `h`, `channels`, `source`, `rights` and `digest`, never its pixels. The digest is `fnv1a32:` and 8 hexadecimal digits, the 32-bit FNV-1a hash of the decoded bytes. It tells one image from another. It does not prove that an image was not forged. `npm run replay` refuses a file drawn with another image, or without an image the piece now declares, and names the image and the key that changed.

The page built by `npm run page` shows an **Images** group for a piece that declares images, with each image's name, size, source and rights. The page's `read()` returns them as `images`, a list of `{ name, w, h, channels, source, rights }`, empty for a piece without images.

Run `node --test tests/image.test.js` for the pixel readers, `show`, `sharpen` and `inkRegions`, and `node --test tests/piece.test.js` for the refusals, the copy per solve and the digest. [`tools/fixtures/image-piece.cjs`](../../tools/fixtures/image-piece.cjs) draws discs sized by the tones of an image made in code; `npm run browser` draws it in installed Edge and replays its PNG and its film.

## Filled solids

[`core/raster3d.js`](../../core/raster3d.js) draws the solids of [`core/solid.js`](solids.md) filled, as pixels: each surface lit by a sun and a sky, coloured by a texture, hidden by whatever lies nearer, and shaded where another solid blocks the sun. It computes every pixel on the CPU in a fixed order, so a frame is the same in Node and in every browser. It has no default scene: a frame starts transparent, and every light is white until the piece sets it. A piece that uses it declares `outputs: ['raster']`, because an SVG has no pixels to hold the frame.

| Function | Returns |
| --- | --- |
| `createTexture(img, opt)` | A texture from an image `{ w, h, channels, data }` with 1, 3 or 4 channels of sRGB bytes in a `Uint8Array` or `Uint8ClampedArray`, such as `toImage` and `over` of [the map helpers](maps.md) give, or a solved image. It keeps the image in linear light and each smaller level as the average of the one above. `opt.wrap` is `'repeat'` (default) or `'clamp'`; `opt.filter` is `'trilinear'` (default), `'bilinear'` or `'nearest'`; `opt.mipBias` (default 0) adds to the chosen level. Alpha is not read. |
| `solidToMesh(solid, material, opt)` | The solid as triangles. A face marked `soft`, such as a cylinder's side, is lit smooth. `opt.uvMode` lays the texture on: `'box'` (default, each face from the axis it faces most), `'planar'` (x and y) or `'cylindrical'` (u once round z through `opt.uvOrigin`, v along z; faces turned up or down take x and y); `opt.uvScale` (default 1) repeats it per world unit, and per turn for a `'cylindrical'` u. `opt.castShadow` and `opt.receiveShadow` default to `true`; `opt.doubleSided` (default `false`) also draws faces turned away from the eye. |
| `sphereMesh(center, radius, material, opt)` | A smooth sphere of `opt.stacks` (default 16) by `opt.slices` (default 28) facets, its texture laid round it `opt.uvScale` times (`[across, down]`, default `[2, 1]`). `opt.castShadow` and `opt.receiveShadow` default to `true`. |
| `createRenderer(w, h, opt)` | A renderer of `w` x `h` pixels, each side from 1 to 16384, with a shadow map `opt.shadowSize` texels square (default 512, 0 for none), `opt.samples` coverage samples a pixel, 1 (default), 4 or 8, and `opt.lamps` far lamps over the sun and as many over the sky, from 0 (default) to 1024: `{ w, h, rgba, depth, render, present }`. Over 1 sample, edges come out smooth; with lamps, shadows come out soft, both as described below. |

A material is `{ color, texture, specular, shininess, metallic, ambient }`: `color` (default `'#ffffff'`) multiplies the texture; `specular` (default 0) is the highlight's strength and `shininess` (default 32) its tightness; `metallic` (0 to 1, default 0) tints the highlight by the surface colour; `ambient` (default 1) scales the sky's and the ground's light.

`render(meshes, cam, opt)` clears the renderer's buffers, draws `meshes` seen by a [`camera`](solids.md), perspective or orthographic, and returns the frame as an image `{ w, h, channels: 4, data }`. The same buffer comes back on every call, so copy it to keep a frame. Its options:

| Option | Meaning |
| --- | --- |
| `frame` | The camera's `[x, y, w, h]` in design units, laid over the whole buffer. Default `[0, 0, w, h]`. Pass the camera's own frame when the renderer's size is not the design size. |
| `near` | The depth, in world units, at which triangles reaching towards or behind the eye are cut. Default 0.05. |
| `background` | A colour that fills the pixels no mesh covers. By default they stay transparent. |
| `light` | `{ dir, color, intensity, sky, skyIntensity, ground, groundIntensity, size }`. The sun shines along `-dir` (default `[0.55, -0.45, 0.72]`); the sky lights surfaces facing up (+z) and the ground those facing down. Colours default to `'#ffffff'`, intensities to 1, 0.3 and 0.15. `size` (0 to 1, default 0.09) is the sun's radius over its distance, read only with `lamps`: the wider the sun, the softer the shadows. |
| `shadows` | `false` leaves the shadow map out. Default `true`. The shadow map fits round every mesh with `castShadow: true` (the default), so pass `castShadow: false` on wide grounds and backdrops. |
| `fog` | `{ color, start, end }`: the colour mixes in between those depths. Default none; `false` is none too. |

`present(g, x, y, dw, dh)` puts the last frame on a raster surface at `[x, y, dw, dh]` (default `[0, 0, w, h]`) in the surface's current units, smoothed when it lands on more or fewer device pixels than the frame has. It copies the frame on every call, so an animation shows each new frame. A vector surface refuses by name, unless it records `drawImage`, as the paint-order surface of `recordMarks` does: that gets one `drawImage` of the frame's size. Another surface without a canvas, such as the benchmark's null surface, gets nothing.

**Smooth edges.** With one sample a pixel, a pixel belongs whole to one surface, so outlines, edges between faces and the lines where solids cross are staircases. With `samples: 4` or `8`, each sample of a pixel keeps its own depth and colour, and they are added up as light before the display curve. The light on a surface is still worked out once for each triangle that reaches a pixel, so four samples cost far less than drawing at twice the size. Without a `background`, alpha is the covered share of the pixel, and its colour is the solid's own; the surface that `present` draws on then mixes the two as display values, so give `background` when the frame fills the picture. `depth` holds the nearest depth in the pixel. Four samples keep 48 more bytes a pixel, about 100 MB at 1920 x 1080, and eight keep 80. Each pixel that surfaces share takes another 48 or 96, in a store that doubles when it fills. Shadow edges depend on `shadowSize` and `lamps`, and the detail of a texture on its mip level: samples change neither.

**Soft shadows and dark contacts.** Without lamps, the sun is a point and nothing hides the sky, so a shadow is cut out at any distance and no surface is darker where two solids touch. With `lamps: 64`, the renderer spreads 64 lamps over a sun of `light.size` and 64 over the sky, draws a shadow map for each, and gives every surface the share of them it can see. A shadow is then sharp at the foot of a solid and wider away from it, and corners, contacts and the ground under a solid go dark. The ground's light is only dimmed along with the sky's. A quarter of the lamps look from each of four places in the pixel, so the foot of a shadow has no staircase, with one sample a pixel too; use `samples` as well for the solids' own edges.

- **How many.** With 16 lamps, separate shadows show as a fan. With 64, faint streaks can stay on a dark face; 128 leave fewer. On a scene of three solids, 64 lamps were 0.2 levels of 255 from 512 on average, and a frame without lamps 2.9.
- **Cost.** At 1920 x 1080 with four samples, that scene of about 3,700 triangles took 2.4 to 3.5 s in Node on one thread with 64 lamps, against 0.2 to 0.5 s without. Time grows with the pixels covered, the lamps, and the triangles that cast, since each lamp draws them all. It is meant for stills and films, not live play: give the renderer `lamps: 0` there.
- **Memory.** Each pixel keeps 68 bytes for its surface, about 140 MB at 1920 x 1080, and about 30 more while its light is worked out. The number of lamps does not change it, since the maps are drawn one at a time.
- **Shadow maps.** The sun's maps have `shadowSize` texels a side and the sky's half as many. All are fitted round the solids that cast, so `castShadow: false` on wide grounds matters as much as with one map. `shadows: false` or `shadowSize: 0` lights the frame as without lamps.

Make meshes and textures in a build stage. Meshes and textures are plain data, so a structured clone of a solved state, as a build worker returns, draws as the original does. Size the renderer in device pixels, not design units: an export at 2x scales the surface, and a design-size frame drawn there is blurred. Keep the latest renderer at module scope, outside `state`, replacing it when the pixel size changes so a continuous `detail` param does not pile up old buffers. A renderer holds functions (`render` and `present`), so storing one in `state` makes `state` non-cloneable and causes a pooled film export to fall back to one thread; at module scope, each frame worker keeps its own renderer:

```js
// at module scope:
let cached = null;

module.exports = {
  // ...
  draw(g, state, t) {
    const k = g.getTransform ? g.getTransform().a : 1, pw = Math.round(W * k), ph = Math.round(H * k);
    const key = pw + 'x' + ph;
    if (!cached || cached.key !== key) cached = { key, r: createRenderer(pw, ph, { samples: 4 }) };
    const { r } = cached;
    const cam = camera({ eye: orbit(t), target: [0, 0, 1], lens: 40, frame: [0, 0, W, H] });
    r.render(state.meshes, cam, { frame: [0, 0, W, H], light: { dir: [-0.6, -0.3, 0.55] } });
    r.present(g, 0, 0, W, H);
  },
};
```

Limits to plan for:

- **Cost.** A 960 x 540 frame of about 1,000 to 1,400 triangles with textures and shadows took about 100 ms in Edge with the prototype this module was built from, and about 80 ms in Node with the module (1,056 triangles, a 1,024-texel shadow map, on a shared machine). Stills and films have time for that; live play does not. For live play, render at half the pixel size. `draw` gets no sign of live play or export, so the piece chooses: declare a param, such as `detail` from 0.5 to 1, multiply `pw` and `ph` by it, keep `frame: [0, 0, W, H]` and `present(g, 0, 0, W, H)`, and set it back to 1 before saving a still or a film. `present` smooths the smaller frame up.
- **Shadow map fit.** The shadow map fits round every mesh whose `castShadow` is `true`, which is the default for both `solidToMesh` and `sphereMesh`. Pass `castShadow: false` on wide grounds and backdrops so they stay out of the shadow fit; leaving them as casters stretches the shadow map across them and leaves small solids without visible shadows.
- **Faces.** A face with more than three points is ear cut on its own plane, so a concave face fills only itself. A face that is not flat is cut as if it were.
- **Grazing surfaces blur.** The mip level follows the faster of the two screen directions (isotropic filtering), so a surface seen almost edge-on fades to its mean colour. A `mipBias` under 0 keeps it sharper and lets it shimmer.
- **Mipmaps calm detail, not patterns.** Texture detail smaller than a pixel holds still as the camera moves. Large high-contrast patterns that sweep fast across the frame can still flash: check the film's [flash count](#the-exports-flash-count).

Run `node --test tests/raster3d.test.js` for the camera fit of boxes, placed cylinders and lofts, cloned meshes, shared edges, culling, sky and ground light, smooth sides, depth, near-plane cut, perspective texture, mip level, odd-size mipmaps, `'cylindrical'` texture, shadow fit and its soft edge, cracks, smooth edges and crossings, seams, samples added up as light, alpha as covered share, lamps against exact rays, their shifts in the pixel, `present` and refusals. `tests/render.test.js` holds the shutter's shift.

### Brush marks in space

[`core/strokes3d.js`](../../core/strokes3d.js) lays thousands of oriented soft marks over a frame of filled solids. A solid hides them pixel by pixel, they hide what lies behind them, and they turn, narrow and shrink with the camera. Small ones by the thousand make foliage, fur, or a painted surface when they lie on it.

`layStrokes(renderer, cam, marks, opt)` takes the renderer right after `render`, with the same camera and `frame`, and before `present`. It changes the frame in place and returns it as `render` does:

```js
r.render(state.meshes, cam, { frame: [0, 0, W, H] });
layStrokes(r, cam, state.marks, { frame: [0, 0, W, H] });
r.present(g, 0, 0, W, H);
```

| Field of a mark | Meaning |
| --- | --- |
| `at` | Its middle, `[x, y, z]` in the world. |
| `along`, `across` | Vectors from the middle to its tip and to its side. It is a quarter as thick as it is wide, so it still shows edge on. |
| `colour` | A colour as the piece writes colours, or `[r, g, b]` as light, cut at 0 and 1. No light falls on a mark: this is the colour it shows, so shade it in the piece. |
| `alpha` | Its strength, 0 to 1. Default 0.95. |
| `firm` | 0 (default), a soft airbrush, to 3, a dab with a clean edge; whole numbers only. |

`opt.frame` is the camera's `[x, y, w, h]` in design units, as in `render` (default the whole buffer).

- **Order.** Marks are laid far to near by the depth of their middle, whatever their order in the list; at the same depth, the later in the list goes on top.
- **On a surface.** A mark whose middle lies on a flat surface and whose `along` and `across` run in it shows whole. One that goes into a solid, or lies just behind its face, fades out over its own thickness, a quarter of `across`; deeper than that, it is hidden.
- **Transparent frames.** Paint mixes as light, and alpha stays the covered share.
- **Edges of solids.** `depth` holds one depth a pixel, the nearest, so with several samples a pixel that a solid covers only in part hides the marks behind it as if it were covered whole.
- **Left out.** The camera must have perspective: an orthographic one is refused. Marks are not written into `renderer.depth`, cast no shadow and take no fog. A mark whose middle is less than 0.05 world units in front of the eye is not drawn.
- **Cost.** At 1920 x 1080 in Node on one thread, 20,000 marks that made a tree, grass and a coat took 0.7 to 1 s a frame, and 100,000 smaller ones over the same places 1.1 to 1.3 s. Time grows with the pixels they cover more than with their number.

Run `node --test tests/strokes3d.test.js` for hiding at a solid's surface, marks lying on a wall and on a slanted floor, order, alpha, place, thin marks, jumps as the camera turns, and the refusals.

## Soundtrack

A piece with a timeline may declare `sound(ctx, state, timeline)` to build a Web Audio graph on one `OfflineAudioContext`. The renderer calls `sound` once and waits for it before rendering, so an `async` callback can `await ctx.decodeAudioData(bytes)`. The film includes the rendered audio. The timeline gives `duration` (`frames / hz` seconds), `frames`, `hz` and `loop` for one pass. By default, a loop renders up to six extra seconds, capped at one pass, and adds that tail to the start. This extends `ctx.length` while `timeline.duration` stays the same.

```js
sound(ctx, state, timeline) {
  const tone = ctx.createOscillator();
  const level = ctx.createGain();
  level.gain.setValueAtTime(0.2, 0);
  level.gain.linearRampToValueAtTime(0, timeline.duration);
  tone.connect(level);
  level.connect(ctx.destination);
  tone.start(0);
  tone.stop(timeline.duration);
},
```

A second of sound is the second `clock.seconds` names in `draw`, so schedule each sound at the second its picture appears and derive both from the same solved state. Take noise from the seeded source rather than an unseeded generator, and schedule only on the context clock. A still cannot declare `sound`; validation refuses it by name. `sound` must build the same graph every time it renders one solved state.

Installed Edge adds up three or more connections into one input in an order that changes between renders, so such a graph repeats its samples only to their last bits, and two films of it differ in their audio bytes. Two connections add up the same either way round.

`sumInto(ctx, nodes, into)` in [`core/sound.js`](../../core/sound.js) connects any number of nodes to `into` through a balanced tree of gain nodes at unity, one for each node past the second, so no input takes more than two; `into` must take no other connection. `readout`, `settle` and `cues` sum their voices with it: in Edge 153, two renders of each soundtrack and two MP4 exports of each film, in one page and across page loads, were identical byte for byte — a result for that version; in Edge 158, the GPU drawing changed the bytes of some films whose soundtrack repeated ([films that do not repeat](../knowledge/output-formats.md#films-that-do-not-repeat)). Compare a soundtrack with a wider sum by measurement. `npm run browser` requires two renders of each example's soundtrack to hold the same bits in every sample. Other browsers can differ further, like pixels.

[`examples/readout.js`](../../examples/readout.js) sounds each digit on the frame that first shows it, and [`examples/cues.js`](../../examples/cues.js) each part of a scene change on the frame that first shows it turning. Cues also sounds its motion from the same cue table: the disc's slide as it starts in, the bar's landing, each hop, the blink, the bar's rock and the disc's settle, each a short voice, and a bump's voice as hard as the bump is large.

[`examples/settle.js`](../../examples/settle.js) reads its events off the snapshots `draw` shows, through the same lookup: an edge that comes taut snaps on the frame that first stretches it that fast, two discs knock on the frame they meet, and a plucked node rings on its frame. Each event is one short voice, pitched on a whole harmonic of one root, panned to the side of the field it is on and placed as far off as it stands from the middle. Each is as hard as the motion that made it: a snap or a knock on the logarithm of its speed over the range its own kind spans, measured over many seeds, and a pluck by how far its node flies on its frame. So the opening rattle runs from soft to full, and most knocks after the first pluck sound at their own level, though about one in nine still sits at the softest.

No bundled example sets a control on every frame; a piece that does gives the AudioParam each frame's value from the snapshot `draw` shows, `setValueAtTime` on the first frame and `linearRampToValueAtTime` after.

### Sound preroll

For a delay feeding a nonlinear effect, mixing the tail into the output can sound different from sending it through the effect with the next attack. Set `time.soundPreroll: true` on a loop with `sound` to let the graph process both together. Only this mode adds `timeline.cycleStarts`, the two start times in seconds. Schedule every source and its automation at both offsets through the same effects. Scheduling just the first pass loses the dry events in the exported cycle.

Save this as `echo.cjs` and run `artifex film ./echo.cjs`. The tone at `clock.frame === 45` echoes a quarter second later, at `clock.frame === 3` of the next pass.

```js
module.exports = {
  name: 'echo', size: { w: 320, h: 180 },
  time: { duration: 2, hz: 24, loop: true, soundPreroll: true },
  draw(g, state, t) {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 320, 180);
    g.fillStyle = '#123';
    g.fillRect(312 * t, 0, 8, 180);
  },
  sound(ctx, state, { cycleStarts, hz }) {
    const mix = ctx.createGain(), delay = ctx.createDelay();
    delay.delayTime.value = 0.25;
    mix.connect(ctx.destination);
    mix.connect(delay);
    delay.connect(ctx.destination);
    for (const start of cycleStarts) {
      const at = start + 45 / hz;
      const tone = ctx.createOscillator(), level = ctx.createGain();
      level.gain.setValueAtTime(0, at);
      level.gain.linearRampToValueAtTime(0.2, at + 0.01);
      level.gain.linearRampToValueAtTime(0, at + 0.1);
      tone.connect(level);
      level.connect(mix);
      tone.start(at);
      tone.stop(at + 0.1);
    }
  },
};
```

With `N = Math.round(timeline.duration * ctx.sampleRate)`, the context renders `2 * N` samples per channel. Use `cycleStarts` (`[0, N / ctx.sampleRate]`) even when the cycle spans a fractional number of samples. The renderer keeps only samples `[N, 2 * N)` without folding. One warm-up pass cannot guarantee a click-free seam or settle long feedback.

### Custom Web Audio graphs and seeded AudioBuffers

`sound(ctx, state, timeline)` receives the browser's full `OfflineAudioContext` API: pieces are free to wire custom subtractive, FM or unison `OscillatorNode` graphs, resonant `BiquadFilterNode` sweeps (`setValueAtTime` at `0`, `exponentialRampToValueAtTime` or `linearRampToValueAtTime` after), `WaveShaperNode` saturation curves (`oversample = '4x'`), unnormalized `ConvolverNode` impulses (`conv.normalize = false`), and procedural or granular `AudioBuffer` sources populated deterministically from `const R = rng(state.seed)` — combining them freely with `core/sound.js` and `core/instruments.js` through `sumInto(ctx, nodes, destination)` so every node input sums at most two connections for bit-identical renders.

```js
sound(ctx, state, timeline) {
  const R = rng(state.seed);
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(110, 0);
  const filt = ctx.createBiquadFilter();
  filt.type = 'lowpass';
  filt.Q.setValueAtTime(6, 0);
  filt.frequency.setValueAtTime(280, 0);
  filt.frequency.exponentialRampToValueAtTime(2400, 0.4 * timeline.duration);
  filt.frequency.exponentialRampToValueAtTime(220, timeline.duration);
  const n = Math.ceil(timeline.duration * ctx.sampleRate);
  const grainBuf = ctx.createBuffer(1, n, ctx.sampleRate);
  const data = grainBuf.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = 0.04 * (2 * R('grain', 'sample', i) - 1) * Math.exp((-6 * i) / n);
  const grain = ctx.createBufferSource();
  grain.buffer = grainBuf;
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.35, 0);
  master.gain.setValueAtTime(0.35, Math.max(0, timeline.duration - 0.08));
  master.gain.linearRampToValueAtTime(0, timeline.duration);
  osc.connect(filt);
  sumInto(ctx, [filt, grain], master);
  master.connect(ctx.destination);
  osc.start(0);
  osc.stop(timeline.duration);
  grain.start(0);
}
```

### Recorded and compressed tracks

A recorded track must travel with the piece. A piece bundles only `.js`, `.cjs` and `.json` files, so hold the track's bytes in one of them, for example as base64 text, and give `decodeAudioData` a fresh copy on every render, because decoding takes the buffer it is given. `decodeAudioData` also resamples the track to the render's 48 kHz, and the browser chooses how, so the samples a recorded track yields belong to the browser as well as to the piece.

[`tests/fixtures/decoded-track.cjs`](../../tests/fixtures/decoded-track.cjs) writes a 0.3-second mono 16-bit WAV at 44.1 kHz when it loads and plays it eight times at rates from 0.5 to 2. In installed Edge 154, two renders of its soundtrack held the same bits, and its MP4 film replayed as matching: every block of the AAC soundtrack was within 25 dB of the render, the worst at 41.4 dB. The same samples handed over undecoded at 44.1 kHz, so that Web Audio's playback resampler converts them instead, changed 214,989 of 384,000 samples by a difference 69.2 dB below the soundtrack, and the film still replayed as matching, again at 41.4 dB. So replay holds for a WAV decoded by the browser that exported the film.

To measure again, run `npm run film -- ./tests/fixtures/decoded-track.cjs --out out/decoded-track.mp4`, then `npm run replay -- out/decoded-track.mp4 --piece ./tests/fixtures/decoded-track.cjs`.

A compressed track does not decode to the samples it was made from. [`tests/fixtures/compressed-track.js`](../../tests/fixtures/compressed-track.js) holds the same tone as 3,703 bytes of AAC-LC (Advanced Audio Coding, low complexity) in ADTS frames, encoded at 96 kbit/s by installed Edge 154's `AudioEncoder`, and plays it as `decoded-track.cjs` does. [`tests/fixtures/measure-compressed-track.js`](../../tests/fixtures/measure-compressed-track.js) makes the track again in installed Edge, where Edge 154 made the same bytes, and measures how it decodes.

Decoded at the track's own 44.1 kHz, the track's 13,230 samples became 13,312, thirteen whole AAC frames of 1,024 samples; decoded at the render's 48 kHz, they became 14,489. From one decode, the tone started about 9 to 10 ms late: the lag that best aligned it with the source was 399 samples, and its first sample above 0.02 came 446 samples later than the source's. The end of its fade was cut off, and even when aligned, the decode differed from the source by an error only 11.5 dB below it, which this measurement does not explain.

Two decodes at 48 kHz, and two renders of the soundtrack, held the same bits, and the MP4 film replayed as matching, with every block of the AAC soundtrack within 25 dB of the render, the worst at 38.8 dB. So replay held for an AAC track when the browser that exported the film also replayed it, presumably because both decode the track the same way. Place a compressed track's sounds by ear, or measure its delay, rather than by its source's timing. Other browsers and versions, and other formats such as MP3 or Opus, are unmeasured.

To measure the decode again, run `node tests/fixtures/measure-compressed-track.js`, which prints its figures as one line of JSON and writes the track it made to `out/compressed-track.aac`. To measure replay again, run `npm run film -- ./tests/fixtures/compressed-track.js --out out/compressed-track.mp4`, then `npm run replay -- out/compressed-track.mp4 --piece ./tests/fixtures/compressed-track.js`.

### Sounds learned from a recording

`artifex sound <recording.wav> --shape` writes `<recording>.sound.js`, a module that holds how loud each narrow band of the recording was from moment to moment and which tones lasted, and no sample of it. [`core/sound-shape.js`](../../core/sound-shape.js) plays it: every call of `imitation` fills that shape with new seeded noise and changes each of its parts, as [an imitated take](../knowledge/command-line-tools.md#new-takes-of-a-recording) is, so no two steps, knocks or slams of a film are the same.

```js
const { rng } = require('artifex/core/rand.js');
const { sumInto } = require('artifex/core/sound.js');
const { imitation } = require('artifex/core/sound-shape.js');
const gravel = require('./gravel.sound.js'), door = require('./door.sound.js');
// In the piece:
sound(ctx, state) {
  const R = rng(state.seed);
  sumInto(ctx, [
    ...state.footfalls.map((frame, i) => imitation(ctx, R, 'step ' + i, frame / 30, { shape: gravel, single: true, level: 0.4 })),
    imitation(ctx, R, 'door', 3.2, { shape: door, event: 1 }),
  ], ctx.destination);
}
```

`imitation(ctx, R, name, at, spec)` returns a mono `AudioBufferSourceNode`; pan it, or place it with `spatial`. Another `name` or seed is another take, so give each event its own name. The same name, seed and `spec` give the same samples, whatever `at` is.

| `spec` | Contract |
| --- | --- |
| `shape` | Required: the module `--shape` wrote. One whose lists do not fit it is refused. |
| `event` | Which sound of the recording is heard at `at`, counted from 0 in the starts the command lists. Default: the first. What comes before it, such as the creak before a slam, plays before `at`; what would fall before the film starts is left out. |
| `single` | `true` plays one sound alone: the one `event` names, or a seeded one of the recording's strikes, leaving out those far quieter than the loudest and those close beside a louder one, such as the scuff after a step. It ends where the recording's next sound starts, so a blast that goes on through the next one is cut short: play that whole. Default `false`. |
| `pitch`, `length` | Semitones from -24 to 24 (default 0) and a ratio from 0.25 to 4 (default 1), for the whole take. |
| `level` | Where the recording's own loudest sample would sit, linear (default 1). Takes land a few dB either side, so leave headroom. |

A module takes about 37 kB for each second of the recording, against 96 kB for the same second as a 16-bit mono WAV, and a take about 0.4 s to make for each second it lasts. Cut the recording to the sound you want first. Levels are kept in steps of 1 dB: on recordings of a gravel step, a door, footsteps and a blast, a packed shape's imitation stayed within 0.2 dB on average of the unpacked one made from the same noise, where another take is about 3 dB away. In a 30 fps film of eight such hits, each was heard within 8 ms of its frame, and the film replayed as matching. No tool here can say whether a take sounds real: listen to the film.

### Sound functions

[`core/sound.js`](../../core/sound.js) also builds sounds for any subject; no function names an instrument.

| Function | Contract |
| --- | --- |
| `voice(ctx, R, name, at, spec)` | One sound in three layers started at `at` seconds, returned as a stereo panner at `spec.pan` (default `0`, from -1 to 1), or moving through it when `pan` is a list of `[seconds, pan]` points in time order after `at`, linearly between them, holding the first point before it and the last after it. See [the voice function in full](#the-voice-function-in-full). |
| `ambience(ctx, R, name, at, spec)` | The sound of a place, started at `at` seconds and lasting `spec.length` s, returned as a stereo `AudioBufferSourceNode`. See [the ambience function in full](#the-ambience-function-in-full). |

#### The voice function in full

The **transient**: seeded noise through a bandpass at `strike.colour` Hz (default 3000), falling to -60 dB over `strike.length` s (default 0.03); off unless `strike.level` > 0.

The **body**: a sine partial at `pitch * ratio` for each `[ratio, level]` in `partials` (default `[[1, 1]]`), rising linearly over `attack` s (default 0.005), held for `hold` s (default 0), then falling exponentially to -60 dB over `decay / ratio ** damp` s (defaults 1 and 0.5); `detune` cents (default 0) makes each partial two oscillators that far apart at half level each. A partial at level 0 builds no oscillator, and a silent voice, at `level` or `velocity` 0, builds nothing at all. `pitch` is required unless the body is silent, every partial level 0 or the voice silent, a `pitch` you do give is still checked, and a tail over a silent body of a sounding voice needs its own `tail.colour`.

The **tail**: seeded noise through a wide bandpass at `tail.colour` Hz (default `pitch`), rising linearly over `attack` while it falls to -60 dB over `tail.length` s (default 1.5) from its start; off unless `tail.level` > 0. `tail.rise` s (above 0), when given, rises it over that long instead and starts its fall at the peak, so the tail lasts `rise + length` and can swell before it falls. `level` (default 1) scales all three.

`velocity` (default 1, from 0 to 1) scales the level again, each partial by a further `velocity ** ((ratio - 1) / 2)` above the first, and the transient by `velocity` once more, its band at `(0.5 + velocity / 2)` of its colour, so a softer start is darker. `vary` (default 0, from 0 to 1) moves this voice, from `R(name, 'vary', k)`, by up to `vary` times 12 cents of pitch, 3 dB of level, 20% of decay and 2 dB of each partial. Every layer then fades linearly to zero over 80 ms and stops.

A note can also move while it sounds; each of these is off unless given, and its times are seconds after `at`. `bend`, a list of `[seconds, cents]` points in time order, glides the body's pitch through those offsets, linearly in cents, holding the first point before it and the last after it.

`vibrato`, `{ depth, rate, delay, rise }`, swings the body's pitch `depth` cents (up to 1200) either way `rate` times a second (default 5, up to 20), from `delay` s (default 0), growing to full depth over `rise` s (default 0.3); `vary` moves its rate by up to `vary` times 10%, from `R(name, 'vibrato', 0)`. `tremolo`, `{ depth, rate, delay, rise }`, modulates amplitude by `depth` (from 0 to 1) at `rate` Hz (default 60, up to 200; 30 to 150 Hz imparts auditory roughness) from `delay` s (default 0) over `rise` s (default 0.02).

`sweep`, a list of `[seconds, hertz]` points in time order, is a low-pass over the whole voice whose corner moves through those frequencies, exponentially between them. `distance` (default 0, from 0 near to 1 far) scales the level by `10 ** (-0.75 * distance)`, 15 dB down at 1, and above 0 adds a low-pass at `16000 / 8 ** distance` Hz, 2 kHz at 1, for the air the sound crosses; send a far voice more to the room. `drive` (default 0, from 0 to 1) adds 4x-oversampled `tanh` soft saturation before the panner so low voices gain harmonics audible on small speakers.

`fm`, `{ ratio, index }`, modulates each partial's frequency at audio rate: a sine modulator at `ratio` (default 1, above 0, up to 16) times that partial's frequency swings it by `index` (from 0 to 20; 0 builds nothing) times the modulator's frequency. The partial then gains sidebands `ratio` times its frequency apart, more and louder as `index` grows: a whole `ratio` keeps the partial's harmonics, a simple fraction such as 0.5 makes a harmonic series under it, and any other clangs. The modulator follows the partial's `bend` and `vibrato`, and its swing rises, holds and falls with that partial's envelope, so the sound darkens as it dies. Keep the top partial's frequency times `1 + ratio * (index + 1)` under half the sample rate, or its highest strong sidebands fold back as other pitches.

`highpass`, `{ peak, rest }`, is a Butterworth high-pass over the whole voice, before `sweep`, whose corner follows the envelope: at `rest` Hz (default 20, above 0 and at most `peak`) before the voice starts, rising exponentially to `peak` Hz (under half the sample rate) over `attack`, held through `hold`, then falling exponentially back to `rest` over `decay`, so the attack is thin and the lows return as the sound dies.

A voice given none of these options, a single `pan` and no `tail.rise` builds the same graph and noise it did before they existed. The noise is `R(name, 'strike' | 'tail', sample)`. Invalid values throw `RangeError` naming the voice and the value; `strike`, `tail`, `vibrato`, `tremolo`, `fm` or `highpass` given as anything but an object, such as `null`, throws `RangeError` naming the voice and that key.

#### The ambience function in full

Its **bed**: seeded noise, its own on each side, through two band-passes in a row centred on `colour` Hz (default 800, under 0.45 of the sample rate) and together `band` octaves wide (default 2, up to 8); `level` (default 0.05, 0 leaves it out) is its RMS at its colour. The colour wanders up to `drift` octaves either way (default 0.5, up to 2), and each side's bed level up to `drift` times 6 dB, smoothly, about `pace` times a second (default 0.3, up to 10).

`tint` sets the bed's noise before its band-passes: `'white'` (default), `'pink'`, about 3 dB quieter each octave up, or `'brown'`, about 6 dB quieter each octave up above about a 1250th of the sample rate (38 Hz at 48 kHz) and flatter below it. Pink and brown keep less hiss in a wide bed and so sound softer; `level` is still the bed's RMS, the noise keys stay the same, and grains are never tinted. Any other `tint` throws `RangeError`.

Its **grains**, when `grains` is given: `grains.rate` events a second (up to 2000) at seeded times, each a sine at a seeded pitch in the band around the colour of that moment, rising `grains.chirp` octaves (default 0, from -4 to 4) as it falls to -60 dB over `grains.length` s (default 0.02, up to 2, and at least 5 ms shorter than the ambience), then fading linearly to zero over 5 ms, which leaves no click and costs a sixteenth of a voice's 80 ms fade; each is set at `grains.level`, less a seeded 0 to `grains.spread` dB (default 12, from 0 to 60), at a seeded place between the two sides.

A grain's 1 ms linear rise meets its fall, so it peaks under that level: by a factor of e^(−6.9 ms / `grains.length`) for grains 6.9 ms or longer (−3 dB at the default 20 ms, −1.2 dB at 50 ms), and of `grains.length` / 18.8 ms below that (−11.5 dB at 5 ms, −16 dB at 3 ms, −25.5 dB at 1 ms). Each grain's sine starts at 0, so a pitch whose quarter cycle outlasts the envelope's peak, at 1 ms for grains 6.9 ms or longer and at `grains.length` / 6.9 below that, peaks lower still: under about 250 Hz at any length (−6 dB rather than −3 dB for a 100 Hz grain of 20 ms), and higher for a shorter grain (under about 575 Hz at 3 ms). To have a short grain peak at a given level, raise `grains.level` by that factor.

`grains.noise` (default `false`) set to `true` makes each grain seeded noise through a one-octave band-pass at its pitch, gliding with its chirp, instead of a sine: a dry tick where a sine grain reads as wet. Each noise grain keeps the sine grain's time, place, level, envelope and fade, and its band is full from its first sample, so it carries the power of a sine held at its level under that envelope: within 0.5 dB of the sine grain from 1 kHz up for grains 2 ms or longer (about 0.9 dB under it at 1 ms).

Lower down it differs only as the sine grain's own start does: it sits above the sine grain where the sine barely rises (about +13 dB for a 1 ms grain at 100 Hz, +5 dB at 3 ms, +17 dB for a 1 ms grain at 60 Hz) and up to about 1.3 dB under it around 300 Hz, where the sine's first peak meets the envelope's. Its peaks, being noise, can pass `grains.level`. Any other value of `grains.noise` throws `RangeError`.

`grains.rate` may instead be a list of `[seconds, rate]` points from the ambience's start, times in order and each rate from 0 to 2000: the rate runs linearly between points and holds before the first and after the last, the ambience makes as many events as that curve adds up to over its length, and each event's seeded time falls where the curve is dense, so rain can build and thin. A plain number keeps the uniform times it gave before curves existed.

The whole ambience rises from silence over `fade` s (default 1, at least 0.08) and falls back to silence over the same; `length` must be at least twice `fade`. The noise is `R(name, 'bed left' | 'bed right', sample)`, apart from a room's of the same name, each grain `R(name, 'grain', 4 * index + 0..3)`, the noise of noise grains one shared second of `R(name, 'grain noise', sample)` (for grains over 0.895 s, as long as a grain with its fade plus 0.1 s) that each grain reads from `R(name, 'grain offset', index)`, and the wandering `noise2(R, seconds * pace, row, name + ' drift')`. A place is mostly its events: keep the bed low and dark.

Invalid values throw `RangeError` naming the ambience and the value; `grains` given as anything but an object throws `RangeError` naming the ambience and `grains`.

### Room and reverb

| Function | Contract |
| --- | --- |
| `room(ctx, R, name, opts)` | A `ConvolverNode` whose stereo impulse is seeded noise, `R(name, 'left' \| 'right', sample)`, with its early reflections at `R(name, 'early', ...)`: silent for `predelay` s (default 0.012, up to 0.2), then falling to -60 dB over `size` s (default 1.6, up to 10) through a one-pole low-pass whose corner slides from `bright` Hz (default 7000) to `dark` (default 900, above 0 and at most `bright`), plus `early` reflections (default 6, up to 64) in its first 60 ms. It outputs only the reverberation; the browser normalizes the impulse's mean power per sample and scales it inversely with the sample rate, so a longer `size` plays louder (size 0.45 sits about 9 dB under size 4) while heard wet gain holds flat across sample rates. `opts` given as anything but an object, such as `null`, throws `RangeError` naming the room. |
| `reverb(ctx, R, name, opts)` | Depth-coupled stereo `ConvolverNode` (`conv.normalize = false`) combining a seeded Filtered Velvet Noise early reflection cluster (`density` pulses/s, default 2000, from 200 to 10000) with an 8-channel unitary Walsh-Hadamard Feedback Delay Network over coprime prime delays and Jot one-pole absorbent filters (`size` s to -60 dB, default 1.8, up to 10; `bright` Hz default 7500 to `dark` Hz default 900; `level` default 1). `z` (default 0, from 0 near to 1 far) couples scene depth to room acoustics: as `z` grows, `predelay` (default 0.024 s, up to 0.2) contracts by `1 - 0.75 * z`, early reflections darken and step back against the diffuse FDN tail, and with `dry: true` (default `false`) the impulse includes the distance-attenuated (`-15 * z` dB) and air-absorbed (`16000 / 8 ** z` Hz) direct arrival at sample 0 so Direct-to-Reverberant Ratio falls monotonically with `z`. At `level` 1 and 48 kHz the 100% wet output sits level with `room()` at `size` 1.8, its wet energy about 10 dB under the direct arrival, and `level` scales it linearly; because the impulse normalises sum-of-squares over samples, heard wet gain rises with the sample rate (~3 dB from 48 to 96 kHz), whereas `room()` holds flat across rates. Its energy below 600 Hz is held whatever `bright`, `dark` and `size` are, so a dark, dull or small space loses highs instead of gaining low-mids. Invalid values throw `RangeError` naming the reverb. |

### Sounds rendered offline

| Function | Contract |
| --- | --- |
| `pluck(ctx, R, name, at, spec)` | A plucked string, or anything taut that rings when let go, rendered offline and returned as a mono `AudioBufferSourceNode` started at `at` seconds. One period of seeded noise, `R(name, 'pluck', sample)` with its mean removed and its peak at `level` (default 1, 0 or more), circulates through a delay line that averages neighbouring samples on every pass, so the high partials die first. `pitch` (from 20 Hz to an eighth of the sample rate, 6 kHz at 48 kHz) is the loop's length, tuned to a fraction of a sample by an all-pass filter: in Node, eight pitches from 55 Hz to 4 kHz each measured within 1 cent. The fundamental falls to -60 dB over `decay` s (default 1, above 0 and at most 30), the higher partials sooner, and the whole then fades linearly to zero over 80 ms. Where the averaging alone would end a high note sooner than `decay`, about 1.5 kHz and up at a 1 s decay, the average leans towards the newer sample, so the note still rings for `decay`. The render is offline because a Web Audio feedback loop must hold a delay of at least one 128-sample render quantum, so a loop built from nodes cannot ring above 375 Hz at 48 kHz. Invalid values throw `RangeError` naming the pluck and the value. |
| `struck(ctx, R, name, at, spec)` | Dispersive struck string, felt-hammered course or electro-mechanical tine rendered offline into a stereo (`stereo: true` default) or mono `AudioBufferSourceNode` started at `at` seconds: stiff-string partials `n * pitch * sqrt(1 + inharmonicity * n^2)` (`inharmonicity` default 0.00035, 0 to 0.05), velocity-coupled hammer-felt roll-off (`hardness` default 0.45, 0 soft felt to 1 bright hammer; `strikePos` default 0.122), `strings` (1 to 3, default 3) detuned unison (`detune` cents default 2.2) with mono-safe stereo `spread` (default 0.35), coupled two-stage bridge decay (`decay` default 2.2 s into `afterDecay` default `2.6 * decay` weighted by `bridge` default 0.24, high partials damped by `damp` default 0.85) with optional damper release (`release` default 0.14 s) after `length`, damped woody keybed `thump` (default 0.18, zero white hiss), spruce soundboard `body` (`true` default), optional `tine` / `bark` / `tremolo` (`{ depth, rate, stereo }`), `bend`, `vary` and `level`. |
| `subtractive(ctx, R, name, at, spec)` | Band-limited polyBLEP subtractive voice rendered offline into a stereo or mono `AudioBufferSourceNode` started at `at` seconds: `wave` `'saw'` (default), `'pulse'` (`duty` default 0.5, `pwm`, `pwmRate`), `'triangle'` or `'sine'`, `unison` (1 to 7, default 1) with `detune` cents (default 12) and mono-safe stereo `spread`, `-1` octave `sub` (default 0), pink `noise` breath (default 0), 2- or 4-pole (`poles` default 4) TPT zero-delay-feedback resonant filter (`filterType`: `'lowpass'` default, `'bandpass'`, `'highpass'`; `cutoff` default 1200 Hz, `q` default 1.2 from 0.5 to 18, `envAmount` octaves default 2.2, `keyTrack` default 0.5, `velTrack` default 0.55, `filterEnv: { attack, decay, sustain, release }`), optional body/bell `formant` (`[hz, q, gainDb]` or list), 4x-oversampled `tanh` `drive` (default 0.08), amplitude ADSR (`attack`, `decay`, `sustain`, `hold`, `release`, optional `length`), `bend`, `vibrato`, `velocity`, `vary` and `level`. |
| `formant(ctx, R, name, at, spec)` | A resonant vocal or choir voice rendered offline into a mono `AudioBufferSourceNode` started at `at` seconds, holding fixed formant peaks while `pitch` (20 Hz to an eighth of the sample rate, with optional `bend`, `vibrato` and `vary`) moves underneath: Phase-Aligned Formant (`mode: 'paf'`, default) or Fonction d'Onde Formantique (`mode: 'fof'`, local rise `skirt` default 0.001 s). `formants` (default `'a'`) is `'a'`, `'e'`, `'i'`, `'o'`, `'u'` or a list of `[hertz, bandwidth, level]` triples; optional `to` glides them across `attack + hold` (defaults 0.05 and 0.45 s, `decay` 0.25 s) to a second vowel or matching list. `jitter` (default 0.004, up to 0.05) perturbs glottal periods from `R(name, 'jitter', k)` and `breath` (default 0.03, up to 1) adds formant-shaped aspiration from `R(name, 'breath', sample)`, DC-blocked at 20 Hz with peak `level * velocity` and an 80 ms closing fade. |
| `bowed(ctx, R, name, at, spec)` | A sustained bowed-string digital waveguide rendered offline into a mono `AudioBufferSourceNode` started at `at` seconds: two Lagrange-interpolated string delay segments meet at bridge fraction `position` (default 0.13, from 0.05 to 0.48) under a stick-slip bow reflection curve driven by `pressure` (default 0.5, from 0.05 to 1) and seeded `rosin` (default 0.008). The string starts slipping once per written period and `attack` raises its level; `decay` sets only how it dies once the bow lifts; under 0.13, a smaller `position` is brighter. It takes optional wooden `body` resonances (`true` by default), `attack` (0.08), `hold` (0.5), `decay` (0.28), `bend`, `vibrato`, `velocity`, `vary` and `level`. |
| `reed(ctx, R, name, at, spec)` | A sustained single-reed cylindrical-bore digital waveguide rendered offline into a mono `AudioBufferSourceNode` started at `at` seconds: a half-period bore delay line reflects with sign inversion and low-pass bell loss at its open end and meets a pressure-controlled reed valve (`stiffness` default 0.5, `breath` default 0.04) whose reflection table has a negative-resistance region, so the blown bore self-oscillates at `pitch` with odd harmonics dominating, even with `breath: 0`. The bore starts already sounding its fundamental and `attack` raises its level, so the note is heard within its attack. It takes `attack` (0.04), `hold` (0.5), `decay` (0.18), `bend`, `vibrato`, `velocity`, `vary` and `level`. |
| `modes(pitch, opts)` | Physical `[hertz, seconds, level]` resonator triples for `impact`, `shaker` or `friction`, from `pitch` Hz: material loss `td` sets each mode's -60 dB decay to `ln(1000) * td / f` seconds (`material`: `'rubber'`, `'wood'` default, `'glass'`, `'steel'`, or numeric `td` up to 10000 such as `12` for held or damped metal), and `shape` picks flexural `'bar'` (`(2n + 1)^2 / 9`, default), circular `'membrane'` (Bessel zeros `j_mn / j_01`), `'plate'` or custom `ratios`, up to `count` modes (default 6, up to 24) below `maxHz` (default 20000), roll-off set by `hardness` (default 0.6, from 0 to 1) and optional seeded `detune` cents from `R(name, 'mode', k)`. |
| `impact(ctx, R, name, at, spec)` | One hit on a thing that rings, rendered offline and returned as a mono `AudioBufferSourceNode` started at `at` seconds. Give `modes` as `[hertz, seconds, level]` triples, or give `pitch` with optional `material`, `td`, `shape`, `ratios`, `count` and `detune` to build them via `modes()`. Without `hardness`, the push is one raised-cosine pulse `contact` seconds long (default 0.002, from 0.0002 to 0.05; `velocity` from 0 to 1 scales the peak and lengthens the contact to `contact * (2 - velocity)`). With `hardness` (0 soft to 1 hard), the push is a null-free Gaussian contact pulse whose -3 dB corner rises from 300 Hz to 20 kHz, plus micro-collision chatter over the first 15 ms above `hardness` 0.7. Optional `sub` (default 0, from 0 to 1) adds an unpitched pitch-dropping low thump for weight without bell ring, and `drive` (default 0, from 0 to 1) applies 4x-oversampled `tanh` saturation so low hits survive small speakers. `rough` (default 0.1, from 0 to 1) mixes seeded noise, `R(name, 'impact', sample)`, into the pulse. The buffer's peak is `level * velocity` (default level 1) and its last 80 ms fade to zero. Invalid values throw `RangeError` naming the impact and the value. |
| `drum(ctx, R, name, at, spec)` | Multi-layer drum kit piece (`kind`: `'kick'`, `'snare'`, `'hat'`) rendered offline into a mono `AudioBufferSourceNode` started at `at` seconds: `'kick'` pairs a dual-exponential pitch-swept membrane (`pitch` default 52 Hz, `punch` default 0.65) and 2nd Bessel mode with a warm beater contact (`click` default 0.32) and 4x `tanh` `drive` (default 0.22); `'snare'` combines three circular-membrane Bessel modes (`pitch` default 185 Hz), wooden shell `snap` (default 0.55) and envelope-coupled dual-band pink snare-wire rattle (`wires` default 0.6, rolled off above 10 kHz with zero raw white static); `'hat'` blends 6 cross-modulated inharmonic bronze ratios (`pitch` default 4200 Hz, continuous `open` 0..1 default 0), stick-tip transient (`click`) and band-shaped air sheen. |
| `shaker(ctx, R, name, at, spec)` | Many small things striking, rendered offline and returned as a mono `AudioBufferSourceNode` started at `at` seconds and lasting `length` (required, from 0.08 to 600 s). On each sample a collision happens when `R(name, 'hit', sample)` is under `rate / sampleRate`; it adds `energy` to a level that falls to -60 dB over `ring` s (default 0.01, above 0, at most 2) and scales seeded noise, `R(name, 'grit', sample)`, which passes through `modes` as `impact` takes them (default `[[3000, 0.004, 1]]`). `rate` (required, 0 to 20000 a second) and `energy` (default 1, from 0 to 1) are each a number or `[[seconds, value], ...]` points, linear between them and held outside. The buffer's peak is `level` (default 1) and its last 80 ms fade to zero. Invalid values throw `RangeError` naming the shaker and the value. |
| `friction(ctx, R, name, at, spec)` | Continuous stick-slip dry friction rendered offline into a mono `AudioBufferSourceNode` started at `at` seconds and lasting `length` (required, from 0.08 to 600 s): elastic strain builds at `speed * stiffness` (`speed` required, 0 to 1 or `[[seconds, value], ...]` points; `stiffness` default 220, from 5 to 5000) until it passes a seeded static-friction threshold set by `pressure` (default 0.5, number or curve from 0 to 1) and `rough` (default 0.25, from 0 to 1), then snaps through `modes` (as `impact` takes them) and falls silent wherever `speed` or `pressure` is 0. The one-way slips leave no DC: the modes ring the pulses' change and a 20 Hz high-pass follows. |
| `bubble(ctx, R, name, at, spec)` | Liquid Minnaert bubble foley rendered offline into a mono (`stereo: false` default) or stereo (`stereo: true`) `AudioBufferSourceNode` started at `at` seconds: a cavity of `radius` mm (0.2 to 25, default 2.5) rings at `3260 / radius` Hz, damps at radiation-plus-thermal rate `dBase * (1 + 1.85 * pop * (1 - depth))`, chirps upward along a bounded surface-approach curve `f0 * (1 + rise * (1 - exp(-0.95 * (dBase * t) ** 1.15)))` (`rise` default 0.15, from 0 to 1, asymptoting to `f0 * (1 + rise)` without runaway sweeps), rolls off through water submersion `depth` (0 surface to 1 submerged, default 0.25 single / 0.45 stream) with a coupled hydrodynamic cavity water-displacement pulse, and adds a wet capillary meniscus film-rupture transient `pop` (0 to 1, default `0.28 * (1 - 0.75 * depth)` when `rise > 0`, else 0). Given `length` (0.08 to 600 s) and `rate` (0 to 2000 a second, number or `[[seconds, rate], ...]`), scatters a seeded stream of bubbles and entrained wake doublets across `radius` (`[minMm, maxMm]` or fixed mm, default `[2.2, 11]`) where the rate curve puts them; a late bubble's ring is cut short under the closing fade. |
| `wind(ctx, R, name, at, spec)` | Aeroacoustic obstacle wake and Strouhal whistle rendered offline into a stereo (`stereo: true` default) or mono `AudioBufferSourceNode` started at `at` seconds over `length` (0.02 to 600 s): brown-noise wake high-passed at `colour * u(t)` (`colour` default 260 Hz) scaling in intensity with `u(t) ** 8`, plus optional narrow Aeolian `whistle` (0 default, or 40 Hz to 0.22 of the sample rate, `whistleLevel` default 0.25, `q` default 35) and `2f` drag harmonic (-20 dB) scaling with `u(t) ** 6`. `speed` (default 0.6, from 0 to 4) is a number modulated by seeded gusts (`gust`, `pace`) or a `[[seconds, speed], ...]` curve for an object swing or whoosh. Output above 0.5 passes a `tanh` soft limit, so every sample stays within -1..1 over the whole range while faster air still comes out louder. |
| `texture(ctx, R, name, at, spec)` | Broadband natural environmental texture (`kind`: `'rain'`, `'water'`, `'air'`, `'ember'`) rendered offline into a stereo (`stereo: true` default) or mono `AudioBufferSourceNode` started at `at` seconds over `length` (0.08 to 600 s): decorrelated pink/brown multi-band zero-delay SVF beds slowly modulated by `noise2`, plus short wide-band (`Q ~ 1`) damped pink-noise droplets, ripples or hearth snaps without narrow metallic `shaker` impulse static or upward pure-sine `bubble` chirps. `intensity` (default 0.5, 0 to 1) and optional `rate` (0 to 2000 events/s) accept scalars or `[[seconds, value], ...]` curves (such as `motionCurve()`), scaling down to silence wherever `intensity` is 0; `colour`, `tone` (0 to 1), `fade` and `level` shape the spectrum and envelope. |
| `chip(ctx, R, name, at, spec)` | Band-limited 8-bit console chip voice rendered offline into a mono `AudioBufferSourceNode` started at `at` seconds over `length` (0.005 to 600 s): `wave` `'pulse'` (default, `duty` snapped to 0.125, 0.25, 0.5 or 0.75 via polyBLEP), `'triangle'` (32-step staircase harmonics) or `'noise'` (area-sampled 15-bit LFSR in `'long'` 32767-step white or `'short'` 93-step metallic `mode`), `pitch` in Hz or `[[seconds, hertz], ...]`, 11-bit timer quantization (`quantize: true` default), stepped updates (`stepHz` default 60, `steps` default 16, held only after the `attack`, which ramps every sample so a sound starts on its first samples and every length sounds) and `'famicom'`, `'nes'` or `'raw'` console filtering. |

### Cues, instruments, ducking and scores

| Function | Contract |
| --- | --- |
| `spatial(ctx, source, spec)`, `spatial.at(spec, t, sr)` | Couples any Web Audio `source` node to camera `distance` (`>= 0` scalar, `[[dt, dist], ...]` points, or `(t) => dist` over `duration` / `dt`, relative to `refDistance` default 1 with inverse-distance exponent `rolloff` default 1 from 0 to 4), physical emitter `mass` (`> 0` relative to `refMass` default 1, gain `min(4, (mass / refMass) ** massScale)` with `massScale` default 0.38 plus automatic Butterworth `highpass` at `85 * (refMass / mass) ** 0.33` Hz when `mass < refMass` so small emitters do not boom sub-bass), distance air-absorption `lowpass` (`airHz / (1 + 0.65 * (distance / refDistance))`, `airHz` default 18000 Hz), `level`, stereo `pan` (`-1..1`, curve or function), and optional `sample(t)` trajectory callback returning `distance` or `{ distance, pan?, level?, wet? }`. When `room` (connected directly) or `sends` (array for `sumInto`) is given, adds a `wet` send (explicit `0..1` scalar/curve or distance-coupled `min(0.75, 0.08 + 0.45 * (1 - 1 / (1 + distance / refDistance)))`); returns the dry output `AudioNode`, while `spatial.at(spec, t, sr)` evaluates `{ distance, gain, lowpassHz, highpassHz, pan, wet }` directly. |
| `foley(ctx, R, cues, { room, sends, into, duration, roomConnected, refDistance, refMass, rolloff, airHz })` | Renders a list of causal `impact`, `friction`, `drum`, `texture` and `bubble` cues (such as `contactCues().cues`) on `ctx`, wrapping each source in a `StereoPannerNode` (static `pan` or `[[seconds, pan], ...]` curve) — or routing through `spatial()` when a cue gives `distance` or `mass` — sending `wet` (0 to 1, or distance-coupled when `distance`/`mass` is set) into `room` (`room` or `reverb`) or pushing wet sends onto `sends` for a shared `sumInto`, scaling `duck` levels by physical spatial/mass gain, and summing dry and wet paths two inputs at a time into `into` (or a new `GainNode`); returns `{ node, duck }`. |
| `motionCurve(duration, dt, sampleFn, opts)` | Samples instantaneous kinematic speed `\|dx/dt\|` of a scalar or vector trajectory `sampleFn(t)` across `0 .. duration` (`<= 600` s) in `dt`-second steps (always ending on `duration`) via central differences into `[[seconds, value], ...]` control points for `friction`, `wind`, `texture`, `shaker`, `bubble`, `foley` and `AudioParam` ramps. `opts.max` defaults to `'peak'` (normalising the fastest moment to `scale`, default `1`, or `0` everywhere when stationary), a positive number (dividing speed by `max`), or `null` (unnormalised units/s times `scale`); `opts.smooth` (`0..10` s, default `0`) applies zero-phase forward-backward one-pole smoothing, and `opts.clamp` (`true` default) clamps normalised values to `[0, scale]`. |
| `recipe(kind, opt)`, `play(ctx, R, name, at, kind, opt)`, `INSTRUMENTS`, from `core/instruments.js` | Acoustic and synthesised voices by name: `celesta`, `vibraphone`, `marimba`, `strings`, `flute`, `brush`, `cajon`, `cymbal`, `pluck`, `choir`, `bowed`, `reed`, `piano`, `epiano`, `brass`, `bass`, `synthBass`, `pad`, `lead`, `kick`, `snare` and `hat`, listed in `INSTRUMENTS`. `recipe` returns the spec for one note, to hand to `voice`, `pluck`, `struck`, `subtractive`, `drum`, `formant`, `bowed` or `reed` or to change first; `play` plays it (wrapping in a `StereoPannerNode` when `opt.pan` is non-zero; a `pluck` stays centred and ignores `pan` as in 0.1.0 unless `opt.panned === true`) and returns its output node. `opt.pitch` is in hertz, needed by the pitched ones (optional on `kick`, `snare` and `hat`); `opt.length` (default 1) is the seconds the note is held or rings; `opt.velocity` (default 0.8, from 0 to 1) is how hard it starts, softer being darker; `opt.level`, `opt.pan` and `opt.vary` (default 0.3) pass through. A name not in the list throws `RangeError`. |
| `ducking(events, opts)` | How far music dips under the sounds something on screen causes, worked out from the score with no signal detector: `[[seconds, gain], ...]` points in time order, linear gains from 1 down, over the first `opts.length` seconds (required, above 0). Each event is `{ at, length, level }`: its start in seconds, how long it stays on top (default 0.1 s) and its linear peak. An event asks for a dip of `(1 - 1 / ratio)` of the dB its `level` passes `threshold` by (defaults 2 and 0.05), at most `depth` dB (default 6, from 0 to 60); an event with no `level` asks for the whole `depth`, and one at or under the threshold for none. The dip follows what is asked, in dB, through a one-pole smoother with two time constants, as a compressor's level detector does: it closes over `attack` s (default 0.03) and lets go over `release` s (default 0.35), 63% of the way in each, and starts `lead` s before each event (default three attacks), so it is 95% down as the sound lands. Points are `1 / rate` s apart (default 100 a second, from 10 to 1000) and left out where the gain rests; under 0.001 dB the dip is over and the gain is exactly 1. Invalid values throw `RangeError` naming `ducking` and the value. |
| `duck(ctx, events, opts)` | A `GainNode` whose gain follows `ducking(events, opts)` on the context's clock, set at its first point and ramped linearly to each later one. Sum the music into it with `sumInto` and sum it with the caused sounds; it must take no other input. |
| `hertz(note, a4)` | The frequency of MIDI note `note` with A4 (69) at `a4` Hz (default 440): `a4 * 2 ** ((note - 69) / 12)`; 60 is middle C, a fractional note is cents. A non-finite note or an `a4` at or below 0 throws `RangeError` naming it. |
| `scoreCurves(R, notes, { hz, frames, grid })` | What a score will do, read from its notes with no audio rendered, so `draw` can move on it. Each note is `{ part, name, at, spec }`: the `name`, `at` and `spec` it hands to `voice`, with the same `R`, and the part it belongs to. `grid`, from `bars`, is optional. Returns `beats`, `[{ bar, beat, seconds, frame }]`, empty without a grid; `onsets`, `[{ part, name, at, frame, velocity }]` in time order, `frame` the nearest whole frame; and `energy`, `{ [part]: Float64Array(frames) }`, each frame's loudest moment of the part's body partials as `voice` schedules them, its notes added as power. It follows attack, hold, each partial's decay, level, velocity, distance and `vary`. Noise layers, filters, `fm`, `detune` beating and the room are not in the curve, and a looping film's tail does not wrap. The example [`pulse`](../../examples/pulse.js) moves one kind of mark on each voice. Invalid values throw naming the note and the value. |
| `formantVisemes(cues, { hz, hold, anticipation })` | Couples a `formant()` vocal cue list to [`speechTrack`](#speech-tracks) with no audio rendered so `draw` and `sound` read one schedule. Accepts flat cue objects (`{ at, formants, to, attack, hold, decay, length, onset, text, phonemes, level, velocity }`) or `{ at, spec, onset, length }` entries in non-decreasing `at` order; computes active duration as `cue.length ?? (spec.attack ?? 0.05) + (spec.hold ?? 0.45)`, maps vowel presets (`'a'`, `'e'`, `'i'`, `'o'`, `'u'`) directly to `AA`, `EH`, `IY`, `OH`, `OO`, validates custom `[hertz, bandwidth, level]` formant triples against the 48 kHz render ceiling (`50` to under `21600` Hz) and classifies them by nearest `(log F1, log F2)` centroid against `VOWELS`, preserves `to` as a 60/40 glide and places `onset` immediately before `at` when room permits so the vowel opens on its rendered start frame, and returns the frozen `speechTrack` callable. Invalid cue lists, timings or formant specs throw `TypeError` or `RangeError` naming `formantVisemes`. |

### Psychoacoustic bass and stereo width

Offline sample processors in [`core/sound.js`](../../core/sound.js) take a mono `Float32Array`, `Float64Array` or `Array` of finite samples and a sample rate `sr` in hertz (`8000` to `384000`), never mutate the input, and throw `RangeError` naming the function and invalid argument.

| Function | Contract |
| --- | --- |
| `virtualBass(signal, sr, opts)` | Psychoacoustic missing-fundamental bass enhancer returning a fresh `Float32Array`. Removes the buffer DC mean and infrasonic content below `20` Hz (2nd-order Butterworth high-pass) before extracting sub-bass below `cutoff` Hz (default `110`, from `30` to `min(400, 0.2 * sr)`) with a 4th-order Butterworth state-variable low-pass filter, tracks its envelope (5 ms attack, 60 ms release), synthesizes even and odd harmonics (`2f`, `3f`, `4f`) band-shaped between `max(1.15 * cutoff, 80)` Hz (4th-order high-pass) and `min(0.45 * sr, 4.5 * cutoff)` Hz (2nd-order low-pass), calibrates the harmonic bus root-mean-square level toward `strength * 0.75` of the sub-bass level with gain capped at `strength * 6` (`strength` default `0.5`, from `0` to `1`; `0` returns a copy), sums it into `signal`, and applies a zero-phase look-ahead gain-reduction limiter (10 ms half-window) wherever the summed envelope exceeds the input peak. Output peak stays within the input peak headroom (including inputs with peak above `1`), while dry mid and high frequencies avoid static waveshaping and intermodulation distortion. |
| `haasWidth(signal, sr, opts)` | Mono-safe Mid/Side Haas delay stereo widener returning `{ left, right }` `Float32Array` buffers. Keeps `signal` as the Mid channel, high-passes the Side branch above `bassMono` Hz (default `150`, `0` to disable, or `20` to `min(1000, 0.45 * sr)`) with a 2nd-order Butterworth high-pass filter, delays the Side branch by `delay` seconds (default `0.012`, from `0` to `0.04`) with linear fractional interpolation, scales by `side * width` (`width` default `0.5`, from `0` to `1`; `side` `1` or `-1`, default `1`), and decodes `left = mid + sideSignal`, `right = mid - sideSignal`. Summing to mono (`0.5 * (left + right)`) cancels the Side branch to `Float32` precision with zero mono comb-filtering, and frequencies below `bassMono` stay centred. On stereo playback, each individual channel sums `mid` with a delayed copy (a feedforward comb with notches every `1 / delay` Hz that deepen as `width` approaches `1`), and per-channel peaks can exceed the input peak (up to roughly `1 + width` times input peak, or slightly more near high-pass transients), exceeding `1` on full-scale inputs; leave headroom or attenuate the stereo bus before mastering. |
| `decorrelate(signal, sr, R, name, opts)` | Mono-safe seeded Schroeder all-pass stereo decorrelator returning `{ left, right }` `Float32Array` buffers. `R` is the addressed random source from [`core/rand.js`](../../core/rand.js) and `name` is a non-empty string. Keeps `signal` as the Mid channel, high-passes the Side branch above `bassMono` Hz (default `150`, `0` to disable, or `20` to `min(1000, 0.45 * sr)`), cascades `stages` (default `4`, whole number from `1` to `8`) unitary Schroeder all-pass filters whose base delays span `0.25 * spread` to `1.5 * spread` (`spread` default `0.012`, from `0.002` to `0.04` s), perturbed by up to 15% from `R(name, 'decorrelate delay', k)` and rounded up to mutually distinct primes (effective delays roughly `0.21 * spread` to `1.73 * spread` plus prime rounding), with alternating-sign gains in `[0.45, 0.72]` from `R(name, 'decorrelate gain', k)`, scales by `width` (default `0.7`, from `0` to `1`), and decodes `left = mid + sideSignal`, `right = mid - sideSignal`. Stereo channels are phase-decorrelated and deterministic for a given `(seed, name)`, while mono downmix (`0.5 * (left + right)`) preserves `signal` to `Float32` precision with zero mono comb-notch collapse. On stereo playback, summing `mid` with the all-pass Side branch adds milder per-channel phase coloration without periodic comb notches, and per-channel peaks can grow well above the input peak (up to about `2.5` to `3` times on broadband peaks at high `width` and `stages`); leave headroom or attenuate the stereo bus before mastering. |

### Checks and connections

A `voice` or `ambience` spec given as anything but an object, such as `null`, throws `RangeError` naming the sound. `voice`, `ambience` and `room` take at most two connections into any input they build, and a `pluck` takes none. In installed Edge 153, two renders each of two 8-second soundtracks of voices in a room, one of 15 voices and one of 138, held the same bits. [The film scaffold](../../skills/artifex/film-scaffold.cjs) in the runtime skill wires them into a cue table.

### The film scaffold's sound rows

Each `SOUNDS` row gives `at`, `cause` (or `offscreen: { side, distance }` for one never shown), optional `lead`, `trail`, `wet`, `pan` (`-1..1` or `[[dt, pan], ...]`), `gain` (`[[seconds, gain], ...]`), `role` (`'music'` or `'sting'`), and **exactly one** synthesis key across `core/sound.js`, `core/instruments.js` and `CUSTOM_SOUNDS`: `voice`, `ambience`, `pluck`, `struck`, `subtractive`, `formant`, `bowed`, `reed`, `impact`, `drum`, `shaker`, `friction`, `bubble`, `wind`, `texture`, `chip`, `foley` (non-empty list of `{ dt?, name?, pan?, wet?, distance?, mass?, impact | friction | drum | texture | bubble }` cues), `instrument` (`{ kind, pitch?, length?, velocity?, level?, pan?, ... }` validated through `recipe()`), or `custom` (`{ name, peak?, length?, hold?, ... }` calling `CUSTOM_SOUNDS[name](ctx, R, rowName, at, spec)`). `ROOM` and `ROOMS` build `room()` convolvers by default, or `reverb()` when `kind: 'reverb'` or `reverb: { ... }` is given.

It sends each `voice` to the room more as its `distance` grows (`SEND` default for all other non-ambience engines), folds panned sends to one channel and divides their gain by the panner's equal-power sum so the room receives both sides equally, and keeps an `ambience` out of the room unless the row gives `wet`.

An ambience whose grains are noise (`grains.noise: true`) is many hits as one texture, so the scaffold folds its send to one channel too and divides its gain by the panner's sum averaged by power over the grains' seeded places, `Math.sqrt((1 + 2 / Math.PI) / 2)`. Every other ambience keeps a stereo send at its `wet`.

It refuses a row with no sound spec (`has no sound spec: give one of ...`) and a row with more than one (`has both ... and ...: keep one, or split them into two rows`), each naming the row by its time and cause; an `offscreen` that is given and is not an object, `null` aside, naming the sound by its index ("sound 0 has an offscreen that is not an object"); and an ambience row that ends after the film's end. A row's cause belongs on screen on the row's frame, where an element that lists its `shots` is on screen only in those shots, and a row whose cause is not there is a [`LINT`](#cuts-jolts-and-camera-jumps-opt-in-lint) note rather than a refusal. A row may give `lead` or `trail` in seconds: then the cause may enter up to `lead` seconds after the sound starts, or have exited up to `trail` seconds before it, so a place's sound can bridge a cut.

A row whose cause is never shown declares `offscreen: { side, distance }`, with `side` `'left'` or `'right'` and `distance` from 0 to 1. The scaffold pans it to 0.8 of the side, so a phone folding to mono loses little of it, replacing any `pan` the row or voice gives. A voice takes the `distance` as its own; any other sound is scaled by `10 ** (-0.75 * distance)` and sent to the room more as `distance` grows. The scaffold refuses the row while its cause is on screen, or when it also gives `lead` or `trail`. Every row is still named by its cause and frame, so its noise, and replay, stay the same.

#### Contacts

The scaffold's `CONTACTS` slot lists every planned touch as `{ at, cause, x, y }`, and its cue table carries each as `cues.contacts`, with `x, y` as frame coordinates after the camera at the cause's depth (camera keys are checked first) and the design point as `design: [x, y]`. It refuses a contact with `the contact at <at> s needs a second within the film and a design point x, y`, which covers a second outside the film and a missing or non-finite `x` or `y`, and one with `the contact at <at> s has no cause on screen: <cause>`, or, when the row has no `cause` (or `null`), `the contact at <at> s has no cause key: add cause: 'name' of the element on screen that touches`.

A sound row not given `offscreen` meets the same two checks as [`LINT`](#cuts-jolts-and-camera-jumps-opt-in-lint) notes, `the sound at <at> s has no cause on screen: <cause>` and `the sound at <at> s has no cause key: add cause: 'name' of the element on screen that makes it, or offscreen: { side, distance } for one never shown`. A row with `offscreen` may leave `cause` out; naming it keeps the sound's noise stable when other rows move.

#### Cuts, jolts and camera jumps (opt-in `LINT`)

Structural, bounds and `NaN` checks (`HORIZON`, `SHOTS`, `TEMPO`, `ELEMENTS`, `CAMERA` order/zoom/dolly, non-finite `b.rise`, malformed `FOCUS` points or invalid `carry`/`jump` combinations) always throw at build time. Editorial continuity and story-beat checks (`< 6` frames settle after a cut at 24 fps, `asks`/`answers`/`LEFT_OPEN` question pairing, monotonic finite `rise`, and `> W / 3` `FOCUS` eye jumps) are controlled by `LINT` (`false` by default, which records messages quietly in `state.cues.diagnostics` without failing `solve`; `'warn'` also logs `console.warn`; `'error'` or `true` throws).

Under `LINT = true` (or `'error'`), it refuses a beat in the first 6 frames at 24 fps after a cut between shots, `Math.ceil(hz / 4)` frames at any rate, with `beat <i> at <at> s falls <n> frames after the cut to <shot>`, and one that soon after two camera keys at one second, which cut the framing, with `... after the camera cut at <at> s`; it names the latest cut before the beat.

It refuses a `FOCUS` row marked `jolt` whose shot comes that soon after the cut before it with `the jolt to <shot> comes <n> frames after the cut to <shot>`, and one whose shot starts that soon after a camera cut with `... after the camera cut at <at> s`; it names the latest cut before the jolt. It also refuses a camera cut that falls within that time after a jolt shot starts, with `the camera cut at <at> s comes <n> frames after the jolt to <shot>`, and a cut to the next shot that soon, from a jolt shot shorter than that time, with `the cut to <shot> comes <n> frames after the jolt to <shot>`.

A cut where the eye jumps more than a third of the frame's width, unless the later shot's `FOCUS` row is marked `jolt` or a row carries the motion across the cut (`carry`), is a [`LINT`](#cuts-jolts-and-camera-jumps-opt-in-lint) note: `the eye jumps more than a third of the frame from <shot> to <shot>: move the focus, mark <shot> as a jolt for a heavy beat, or give its row carry: 'in' where motion carries the eye across`. A shot has one `FOCUS` row, `{ shot, in: [x, y], out: [x, y], jolt?, carry? }`. `carry: 'in'` leaves the cut into the shot unchecked and `carry: 'out'` the cut out of it; a carry row leaves out the point its carry drops and is refused when it gives one, with `the focus for <shot> carries in, which drops its in, and gives one: take the in out of the row, or drop the carry`, and when there is no cut to carry, `'in'` on the first shot or `'out'` on the last. A jolt is about the cut into its shot, so a jolt row may carry `'out'` and one that carries `'in'` is refused with `the focus for <shot> is a jolt and carries in: ...`.

It also refuses a camera cut inside a shot where the eye jumps that far, unless a `CAMERA` key of that cut after its first gives `jump: true`, with `the eye jumps more than a third of the frame at the camera cut at <at> s in <shot>: move the camera keys or the focus, or give camera key <i> jump: true`, naming the cut's last key. Two or more `CAMERA` keys at one second make one cut, measured from the view on the frame before it to the last key's view.

A `CAMERA` key gives `jump` only as `true`, and only on a key on the same frame as the key before it, which is a key that cuts the framing (the second of two keys at one second, or the third of three); a `jump` on any other key is refused with `camera key <i> at <at> s allows a jump but cuts no framing: give jump: true only to a key on the same frame as the key before it`, and a `jump` that is not `true` on such a key, such as `false`, with `camera key <i> at <at> s cuts the framing, so jump must be true or left out, got <value>: give jump: true to let the eye jump there`. The film's first frame is not a cut.

#### Element key tracks

An element row may list its parts' tracks as `keys: { <track>: [[frame, value], ...] }`, each a list for `keys` from `core/time.js`; the scaffold refuses a track `keys` refuses, naming the element and the track, and adds a [`LINT`](#cuts-jolts-and-camera-jumps-opt-in-lint) note when every track of two keys or more keys on the same frames, or when two such tracks carry the same frames and values and the same rate on every key that starts a move (the rate of the last key, of a key followed by another on its frame, and of a key that starts a hold, followed by a key with its value, shape nothing and are not compared). It rounds each key to a whole frame after `TEMPO`, as it rounds beats and sounds, and compares the rounded keys.

It refuses two keys on different frames that round to one frame, and two keys on one frame before frame 0, where the first never plays, with `element <name>'s keys track <track> has keys <i> and <j> on frames <a> and <b>, which land on one frame, <f>: ` and then, on frame 0 or after, `that cuts the track; move them a frame or more apart, or give both one frame to cut on purpose`, or, before frame 0, `that frame comes before the film starts, so the first of them never plays; move them a frame or more apart`; `TEMPO` adds `on the retimed film` as it does for camera keys. Two keys on one frame are a cut when the value that arrives there differs from the value that leaves; keys on one frame with one value cut nothing.

A cut on a frame where the row is seen, and was seen on the frame before, with neither a beat on the row nor a sound the row causes on that frame, is a [`LINT`](#cuts-jolts-and-camera-jumps-opt-in-lint) note, once for each frame. On the first frame the row is seen on, frame 0 included, the note says instead that the switch is never seen, with `the keys track <track> of <name> cuts on frame <f>, the first frame it is seen on, so the switch is never seen: move the cut to a frame after one it is seen on, or drop the key the cut leaves`. A cut on the first frame of a later shot that shows the row again has no note: the changed value is a shot change.

The scaffold judges each name's track as one track, each row only on the frames it shows: within a shot, a row taking over from another of its name on the frame it enters (a layer change) is a cut when its value there, after any cut of its own on that frame, differs from the value the earlier row brings to that frame, read before any cut the earlier row has on it, by more than float rounding and by more than the earlier row's own change over its last frame, so a ramp split at the takeover, and retimed, stays one motion. An earlier row that keys no such track showed no value, so a takeover from it is never a cut.

#### Element states

An element row may list its `states` in order, each with the `shots` that show it, counted from 0; the scaffold refuses a `states` that is not a list, such as `'wide'` or `null`, with `element <name>'s states is not a list of states, got <states>: put its states in a list, such as [{ shots: ['first'] }], or leave the list out`, a state that is not an object, such as `null` or `['wide']`, with `element <name>'s state <i> is not an object, got <state>: write each state as an object, such as { shots: ['first'], signs: ['whole'] }`, a state whose `shots` is not a list, such as `'wide'`, `0` or `null`, with `element <name>'s state <i> shots is not a list of shot names, got <shots>: put the state's shot names in a list, such as ['first']`,
a state with no `shots`, which is never shown, with `element <name>'s state <i> has no shots, so it is never shown: name the shots that show it`, a gap in the `states` list, refused as a state that is not an object, a state whose `shots` list is empty, which is never shown, with `element <name>'s state <i> lists no shots, so it is never shown: name the shots that show it`,
a state that names a shot the film does not have with `element <name>'s state <i> names a shot the film does not have: <shot>`, one whose shot plays only outside the row's entry and exit with `element <name>'s state <i> names a shot that does not play between its entry and exit: <shot>`, and, when the row lists its own `shots`, one whose shot that list leaves out, where the row is never drawn, with `element <name>'s state <i> names a shot that the row's shots list leaves out: <shot>`.

#### Shot and element tables

It refuses a `SHOTS` that is not a list with `the SHOTS table is not a list of rows, got <table>: ...`, one with no rows with `the SHOTS table has no rows: ...`, a row that is not a `[name, seconds]` pair, a hole in the list included, with `shot <i> is not a [name, seconds] pair, got <row>: ...`, a name that is not a non-blank string with `shot <i> has a name that is not a non-blank string, got <name>: ...`, seconds that are not a positive finite number with `shot <i> has seconds that are not a positive finite number, got <seconds>: ...`, and a name an earlier shot has with `shot <i> repeats the name <name> of shot <j>: ...`, all as the film loads.

It refuses an `ELEMENTS` row that is not an object, a hole in the list included, with `element <i> is not an object, got <row>: ...`, a row whose `name` is not a non-blank string or a Symbol with `element <i> has no name, got <name>: ...`, and a row whose name an earlier row has with `element <i> repeats the name <name> of element <j>: ...` when a frame shows both; two rows of one name pass when one exits on or before the frame the other enters, so a thing changes layer by ending its row and entering a second at its new place in the table, or when no shot shows both.

It refuses a row whose `shots` is not a list, such as `'wide'`, `''` or `null`, with `element <name>'s shots is not a list of shot names, got <shots>: put its shot names in a list, such as ['first'], or leave the list out to show it in every shot`, and a row whose `shots` list is empty, which is never drawn, with `element <name> lists no shots, so it is never drawn: name its shots, or leave the list out to show it in every shot`. A hole in a row's `shots` list is refused by its place, with `element <name>'s shots list has a hole at <i>, which names no shot: name a shot there, or take the hole out`, and so is a hole in a state's, with `element <name>'s state <i> shots list has a hole at <j>, which names no shot: name a shot there, or take the hole out`.

#### Camera keys on one frame

Camera keys that round to one frame are refused unless both give one second on a frame after 0, which cuts the framing on purpose: two keys at different seconds, or two keys at one second on frame 0, where no cut is counted, are refused with `camera keys <i> and <j> land on one frame, got <at> s and <at> s on frame <n>: ` and then, after frame 0, `that cuts the framing; move them a frame or more apart, or give both one second to cut on purpose`, or, on frame 0, `no cut is counted on frame 0, so only one of them shows; move them a frame or more apart`; a film with a `TEMPO` adds `on the retimed film` after `apart`.

#### Horizon, foot and tall

The scaffold's `HORIZON` slot is the design y of the eye's level, `null` when left out. A `HORIZON` set to anything but `null` or a finite number, such as the string `'300'`, is refused at build whatever the rows give, with `HORIZON is not a finite design y, got <HORIZON>: give the horizon's design y as a number, such as 300, or null to leave it out`.

An element row that stands on the ground gives `foot`, the design y its feet touch, and may give `tall`, its height over the eye's (default 1); the scaffold keeps `height`, `(foot - HORIZON) * tall`, on the row. A row that gives `foot` or `tall` is refused with `element <name> stands at a foot, but HORIZON is not set: give the horizon's design y, such as 300` when `HORIZON` is `null`.

It then refuses, in this order, `element <name> has a foot that is not a finite design y, got <foot>: give the y its feet touch, such as 600`, which covers a row that gives a `tall` and no `foot`; `element <name> has a tall that is not a positive finite number, got <tall>: give its height over the eye's, such as 1`; and `element <name> stands with its feet at <foot>, on or above the horizon at <HORIZON>, so it floats: in a level view a standing thing's feet sit below the horizon`. Each of the five has its own mutation in `tests/negative.js`. A refusal prints a cause, a role, a shot name, an element name or a beat question as written when it is a string and as `Symbol(x)`, as JSON, or as a description such as `a function` otherwise, so a value that is not a string never throws instead. A repeated shot or element name is quoted.

#### Roles, levels and the closing fade

A sound row may give `role: 'music'` or `role: 'sting'`, or no role (`null` counts as none), and the scaffold refuses any other role with `the sound at <at> s takes a role of 'music' or 'sting', or none, got <role>`; it adds a [`LINT`](#cuts-jolts-and-camera-jumps-opt-in-lint) note when a music or sting row's loudest layer, read from its spec before `vary`, is not quieter than a sound row without a role, other than an ambience, on any frame of that sound's attack and hold, each at the level it has on that frame, so a music or sting row fallen below the sound no longer counts and an ambience with a role rising over a held sound does.

Every level is read as the peak of a sine of the same stereo power: a voice's layers at their linear levels, which equal-power panning keeps, its partials falling after its attack and hold and its strike and tail from its start, each at its full level through the attack; an ambience bed's RMS `level` times 2, since each side carries its own noise at that RMS, and times `10 ** (0.3 * drift)`, the most its wander raises a side; and its loudest grain, over every pitch the band reaches, at the peak, positive or negative, its 1 ms rise, its fall and its sine starting at 0 reach under `grains.level`, or, for noise grains, the peak their rise and fall alone reach, since a noise grain holds a sine's power at its level from its first sample at any pitch. An ambience's bed and grains are read through the raised-cosine fade over its `fade` seconds at each end, as it plays.

A sound row whose peak is 0, such as a voice at `velocity: 0`, never draws the note, and neither does one that starts within `Math.ceil(hz / 4)` frames of a music or sting row starting on the frame of a beat marked `forward: true`. The scaffold also adds a note when more than one sting starts within `Math.ceil(hz / 4)` frames of one beat. Unless the film loops, it fades the whole soundtrack to silence over the film's last 80 ms, so a voice or the room still ringing at the end fades instead of stopping on a cut; a looping film keeps its level at the seam.

#### What was measured and tested

In installed Edge 153, two renders each of two 8-second soundtracks that bend, swing, sweep and place their voices at a distance over two or three ambiences held the same bits, and their MP4 films replayed as matching with an AAC soundtrack and with an Opus one.

Run `node --test tests/sound.test.js` for the layers, their envelopes, the seeded noise and impulse, the bend, vibrato, sweep and distance graphs, the ambience's bed, grains, noise grains and rate curves, the refusals and the scaffold's cue table, its lead, trail and off-screen rows, room sends, closing fade and refusal of an ambience past the film's end, the frames after a cut in which it refuses a beat or a jolt, its `states` refusals, its element-name refusals and the rows of one name it lets pass, its `HORIZON`, `foot` and `tall` refusals, its `keys`, music and sting warnings, the note-to-frequency helper, and the pluck's pitch, decay, seeded noise and refusals.

### Loudness and delivery

`sound` sets the balance of its voices, not the film's level. The MP4 export measures the rendered soundtrack and brings it to -14 LUFS; where its true peak would pass -2 dBTP first, a look-ahead limiter turns the peaks down, by a depth limit that is smaller for a sparse soundtrack (the thresholds and the ramp are in [soundtrack loudness](../knowledge/output-formats.md#soundtrack-loudness)), so the export can change the dynamics of a soundtrack whose peaks stand far above its body. Setting `state.cues.maxBoostDb` (`>= 0`, or passing `maxBoostDb` in `normalizeLoudness(buffer, codec, { maxBoostDb })` / `exportFilm(piece, solved, env, { maxBoostDb })`) caps upward makeup gain on quiet foley-only soundtracks while preserving downward levelling and true-peak limiting on loud mixes. The export report's `sound.limited` gives the deepest cut, `sound.maxBoostDb` records a finite boost cap, and `sound.short` reports a shortfall of more than 3 LU under -14 LUFS.

See the [runtime skill](../../skills/artifex/SKILL.md) for authoring guidance and [output formats](../knowledge/output-formats.md) for delivery limits.

## Film finish

A piece with a timeline or `play` can declare `finish`: one treatment `drawFrame` gives every raster frame after `draw`, the same on every frame of the film. On a `play` piece, live play skips `finish` so interactive frames stay fast, while session films (including `shutter`) and exported stills (`opt.export: true`) apply it. Its default is `null`. Every part is optional and off unless declared; unknown keys, out-of-range values and malformed colours are refused by name, and a still (`time: null` and `play: null`) that declares a finish is refused.

```js
finish: {
  grain: 0.35,     // [0, 1]: seeded grain laid in soft light, at a new offset on every frame
  grainSize: 2,    // [0.5, 6], default 1: how coarse the grain is; 1 is 720 grains across the frame's shorter side
  weave: 1.2,      // design units, >= 0: how far the picture moves in the gate, across; half that down
  flicker: 0.025,  // [0, 0.025]: how far a frame's exposure may dip
  vignette: 0.35,  // [0, 1]: how dark the corners fall
  grade: {
    black: '#1d1812', white: '#f4ecdc', tone: '#9c7a52', toning: 0.15,
    red: { toe: 0.3, mid: 0.52, shoulder: 0.35 },    // each channel's tone curve; omitted, a straight line
    blue: { toe: 0.2, mid: 0.47, shoulder: 0.25 },
    shadows: { tint: '#2e5a6e', amount: 0.35 },       // a hue for the dark tones
    highlights: { tint: '#f0b070', amount: 0.25 },    // a hue for the light tones
    kelvin: { tempK: 4200, mix: 0.4 },                // white balance: below 6500 K warms, above cools
    vibrance: 0.3,                                    // [-1, 1]: more or less colour, most in dull colours
  },
  bloom: 0.5,      // [0, 1]: how strongly the brightest light glows into its surroundings
  halation: 0.6,   // [0, 1]: how strongly the brightest light casts a red fringe past its edges
  linear: true,    // default false: add bloom and halation in linear light, so the glow also washes over lit shapes
  dispersion: 0.004, // [0, 0.05]: red drawn larger and blue smaller, by this share of the distance from the middle
  dither: 1,       // [0, 1]: 64x64 blue-noise dither across linear glow, grade curves/tints and gradients
  shutter: { samples: 8, angle: 180, jitter: 1 }, // or 2..16, the 0.1.0 shutter: export-only linear-light sub-frames
},
```

| Part | What `drawFrame` does |
| --- | --- |
| `weave` | Before `draw`: translates the picture by an offset of at most `weave` across and `weave / 2` down, a slow wander plus a little jitter, and enlarges it about its middle by `1 + 2 * weave / min(w, h)` so no offset uncovers an edge. |
| `dispersion` | First after `draw`: draws red larger and blue smaller about the middle of the frame. Red moves out, and blue moves in, by `dispersion` times the distance from the middle. At the middle, the offset between red and blue is zero. It grows in proportion to that distance, to `2 * dispersion` times it, at any scale and box: at 0.004, red and blue each move about 4.4 pixels at the corners of a 1920 x 1080 frame. Green and alpha do not change. Red and blue are read between pixels, so pixels near the middle can change too. They are read in linear light and weighted by alpha, so the stored colour of a transparent pixel never shows. Past the frame's edge, which only blue reaches, it reads the edge pixel. At large values, blue therefore repeats the edge pixel in a band along the edges. 0 is off; a value outside 0 to 0.05 is refused by name. |
| `bloom` | After any dispersion: reads the frame at half size, keeps each pixel's light above mid-grey (luminance 128 of 255), more the brighter it is and none at 128, averages it into a copy 90 pixels on the frame's shorter side at any scale, blurs the copy across and down with a 9-tap binomial kernel, and adds it back over the frame with `lighter` at alpha `bloom`. |
| `halation` | After the bloom, from the same read and the same copy of the light above the knee: blurs the copy with a 5-tap binomial kernel, keeps only where the blur raises a sample's luminance, which is just past the light's edges, and adds that rise in a fixed red-orange (1, 0.3 and 0.1 of it in red, green and blue) with `lighter` at alpha `halation`. The fringe reaches about 2% of the frame's shorter side past an edge, whatever the light's own colour. |
| `linear` | `true` adds the bloom and halation in linear light instead of with `lighter`, through a shoulder that never passes white, on the frame's own pixels. Both amounts are multiplied by 3.25, so an amount adds about the mean light it adds without `linear`; the gain that matched ran from 2.3 to 3.7 across three films. It needs `bloom` or `halation` above 0. It costs about 30 to 65 ms a frame at 1080p, against about 6 to 12 ms for the two without it. Left out or `false`, the frame's bytes are the ones it had before this option existed. |
| `grain` | A 512-texel square tile of grey noise about mid-grey, made once per solve from the seed; the frame's shorter side holds 720 texels at any scale. Filled with `soft-light` at alpha `grain`, from an offset chosen per frame. |
| `grade` | `tone` with `color` at alpha `toning` (`tone` and `toning` come together). Then, when it declares any of `red`, `green`, `blue`, `shadows` or `highlights`, a `kelvin` with a `mix` above 0 and a `tempK` other than 6500, or a `vibrance` other than 0, one pass over the frame's own pixels, in this order: `kelvin`, `vibrance`, each channel through its curve, then the tints. Last, a `multiply` and a `screen` that land each channel's 0 on `black` and its 1 on `white`, which must be lighter than `black` in every channel. Either end defaults to pure black or white. |
| `grade.red`, `.green`, `.blue` | A tone curve for that channel: `{ toe, mid, shoulder }`, each optional. It passes through black, `mid` at the channel's middle input (0.5), and white, so `mid` above 0.5 lifts the channel's middle tones. `toe` in [0, 1] flattens the curve at black, pressing the shadows down; `shoulder` in [0, 1] flattens it at white, rolling the highlights up into white. The defaults, toe 0, mid 0.5 and shoulder 0, give a straight line. `mid` must lie strictly between 0 and 1. The curve is two cubic spans whose slopes keep it rising, so it never turns back. |
| `grade.shadows`, `.highlights` | A tint, `{ tint, amount }`, both required: a `#rrggbb` colour and a number in [0, 1]. The shadow tint weighs `amount` x (1 - L)² and the highlight tint `amount` x L², at the pixel's luminance L after its curves. Each moves the pixel by its tint's difference from the tint's own luminance, so it changes the hue of the tones and keeps their lightness, except where a channel reaches black or white. |
| `grade.kelvin` | A white balance, `{ tempK, mix }`: `tempK`, required, from 2000 to 25000, and `mix` from 0 to 1 (default 1). It applies [`kelvinLinear`](#white-balance) to each pixel. Below 6500 K it warms, and above it cools. It keeps each pixel's relative luminance and CIE lightness L\*, apart from 8-bit rounding. Where a pixel's full balance would leave sRGB, it stops where its first channel reaches full, so black, white, the pure sRGB primaries and any pixel whose rising channel is already at 255 do not change. Below about 3000 K it turns a near-pure blue's red of 1 into many levels, after `grain` and `bloom`, so deep blues can band and speckle violet: see [White balance](#white-balance). The vibrance, curves and tints come after it. `mix: 0` and `tempK: 6500` are off. |
| `grade.vibrance` | Strengthens (above 0) or weakens (below 0) colours, most in dull colours; from -1 to 1. It multiplies a pixel's distance from the grey of its own luma by `1 + vibrance * (1 - saturation)`, where saturation is `(max - min) / max` of its three sRGB channels. Luma is `(54 R + 183 G + 19 B) / 256` of the sRGB values, as the tints keep, so vibrance keeps it, apart from 8-bit rounding; relative luminance can change. A positive amount stops where the first channel reaches black or white, so nothing is clipped. Greys and colours with a saturation of 1 do not change. 0 is off. |
| `flicker` | Black over the frame at alpha `flicker` times a per-frame uniform. At most 0.025; a larger value is refused by name. |
| `vignette` | An elliptical gradient the frame's shape, clear inside half its size, black at alpha `vignette` in the corners. |
| `dither` | Blue-noise dither from the solve's 64 x 64 Void-and-Cluster tile, shifted by a deterministic offset per frame. Dithers continuous tones inside `linear` bloom/halation and the `grade` pass over the frame's pixels (`kelvin`, `vibrance`, curves and tints) before 8-bit rounding, and de-bands 8-bit gradients (such as `vignette`) while keeping pure black and white fixed. [`core/finish.js`](../../core/finish.js) also exports `dither(src, w, h, R, opt)` for float or RGBA buffers, `dof(src, w, h, depth, opt)` for linear-light variable-radius depth-of-field blur over `Float64Array` summed-area tables with thin-lens `CoC(z)`, and `developLinear(src, w, h, finish, solved, frame, opt)` for developing unclipped linear-light `Float32Array` or `Float64Array` RGBA buffers (including HDR highlights above `1.0` from `rgba16float` renders) through dispersion, bloom, halation, filmic shoulder roll-off, grade, grain and dither in one fused linear-to-sRGB pass without intermediate 8-bit clipping. |
| `shutter` | A sub-frame count `n`, `2` to `16`: the 0.1.0 shutter, `n` instants at `k / n` of the first half of the frame interval, with no sub-pixel jitter. Or `{ samples, angle, jitter }` (`samples` `2` to `16`, `angle` `0` to `360` degrees default `180`, `jitter` `0` to `1` or boolean default `1`): `samples` centred strata `(k + 0.5) / samples` over `angle / 360` of the frame interval, each shifted by a Halton base-2/base-3 sub-pixel offset less the offsets' mean, so the picture does not move against `S = 1`. [Filled solids](#filled-solids) take the shift inside their own frame, since `present` puts that on whole pixels. Either way `draw` is averaged as premultiplied pixels in linear light ([`core/colour.js`](../../core/colour.js)) before the rest of `finish`, when a frame of the piece is exported: a PNG of one of its frames (`export.png`, `npm run still`, `drawFrame` with `export: true`) or its MP4 film (`exportFilm`, `npm run film`). A still piece (`time: null` and `play: null`) cannot declare `finish`; `drawFrame`'s own `options.shutter` takes the object form on a still too. On a `play` piece, `shutter` runs on its session film (sweeping sub-tick and cross-tick instants) and `--session` stills, never on live play or bare tick-0 stills. The manifest records the form that drew the file (`shutter`, or `film.shutter`), and replay redraws with it. At film export `options.shutter` (`--shutter n`) replaces the declared shutter, and `1` turns it off. Live preview (`drawFrame` with neither `export` nor `shutter`) stays at `S = 1`. |

Every part is a function of the solved seed and `clock.frame`, so a scrub, an export and `npm run replay` draw the same frame. The dispersion, the bloom, the halation and the grade's `kelvin`, `vibrance`, curves and tints are functions of the frame's own pixels: they add no change over time that the picture does not make, and the glow and the fringe grow from nothing at the knee, so a light brightening past it does not pop. The knee, average and blur, and the curves and tints of a grade whose `kelvin` and `vibrance` are off and whose pass adds no dither, are whole-number or exactly rounded arithmetic that every engine computes alike from the same pixels; reading the frame at half size and drawing the glow and the fringe back go through `drawImage`, whose smoothing is the browser's. `kelvin`, `vibrance` and the dispersion use floating point until one rounding at the end, and so do the curves and tints in the same pass. `kelvin` and the dispersion also use tables made with power functions, and the gains of `kelvin` use an exponential. Engines can calculate these differently, so a channel that falls near the middle between two levels can round either way. The grade's pass and the dispersion copy the frame's whole device pixels 1:1 into a separate canvas, so the frame's canvas stays where the browser keeps it, and draw them back onto the same pixels, also at a scale that does not divide the design size.

The finish is drawn only on a surface with a `canvas`: `renderVector`'s SVG, the benchmark's null surface and recording test surfaces receive the marks alone. The page, MP4 and WebM films, PNG exports, contact sheets and replay all draw through `drawFrame` and carry it. Paint an opaque ground: grain over transparent pixels shows as grey.

Implemented in [`core/finish.js`](../../core/finish.js); run `node --test tests/finish.test.js` for validation, pass order, the grade's ends, grain per seed and frame, weave coverage, flicker bounds, the bloom's knee, blur, size at every scale and absence when undeclared, the curves' shape, the grade's whole-pixel read and draw-back at a fractional scale, the tints' kept lightness, the lightness `kelvin` keeps, the luma `vibrance` keeps and its larger change to dull colours, the `mix` of `kelvin`, the order of the grade's four steps, the dispersion's zero offset on the axis and how far red and blue each move toward the corners, the unchanged bytes of a grade without these parts, the halation's place past edges, and state restoration. [`examples/cues.js`](../../examples/cues.js) declares one.

In installed Edge, on cues at 1920 x 1080, the finish cost almost nothing on the MP4 encoder route's GPU-backed canvas. On a CPU-backed canvas, the export's CPU colour route, it added tens of milliseconds a frame, most of it the grain. Grain spends bitrate: it makes a film several times larger, and the finest grain softens into mottling.

`bloom` alone added a few milliseconds a frame on either canvas. Reading the frame at half size and finding its light above the knee grow with the export's pixel count; the blur does not, because the copy it blurs is 90 pixels on the frame's shorter side at any scale. Use it on light on a dark ground, such as a night scene, light painting or neon. On a light ground the ground itself blooms and softens fine dark lines and text laid over it.

The grade's curves and tints, with `halation`, made cues at 1920 x 1080 about 26 ms a frame slower to draw on the MP4 encoder route in installed Edge, and about 29 ms with WebGL2 hidden, where the export converts colour on the CPU. Most of it is the curves and tints, which read, change and redraw every pixel. The halation reads the frame only at half size, as the bloom does, and when both are declared they share that read. A grade of `black`, `white` and `tone` alone reads no pixels, and neither does one that adds only `vibrance: 0` or a `kelvin` with `mix: 0` or `tempK: 6500`. `kelvin` and `vibrance` run in the same pass as the curves and tints, so they read the frame no more often, but they do more work on each pixel. Any dispersion above 0 reads, changes and redraws the whole frame in a pass of its own. A `kelvin` or `vibrance` whose grade has straight curves, no tints and no dither takes a shorter pass that gives the same bytes as the full one. Like the bloom, the halation suits light on a dark ground: on a light ground the ground casts its fringe into dark shapes and lines beside it.

In installed Edge 158, each pass below added this time to draw a 1920 x 1080 frame of gradients, discs and lines, as the median over 10 frames a canvas and 3 ten-frame films. The ranges span two browser launches, with the processor 34 to 56% loaded by other work:

| Finish | Preview canvas | CPU-backed canvas | MP4 encoder route |
| --- | --- | --- | --- |
| A red curve and a shadow tint | 38 to 40 ms | 20 ms | 17 to 21 ms |
| `vibrance: 0.5` | 62 ms | 67 to 75 ms | 65 to 75 ms |
| `kelvin: { tempK: 2700, mix: 0.7 }` | 70 to 72 ms | 71 to 74 ms | 70 to 89 ms |
| That `kelvin` and `vibrance`, with the curve and the tint | 161 to 163 ms | 162 to 164 ms | 160 to 186 ms |
| `dispersion: 0.004` | 77 ms | 79 to 82 ms | 79 to 90 ms |

Two changes cut this time without changing a byte: the shorter pass above, and a dispersion that copies a byte when its four neighbours agree and reads no alpha in an opaque frame. Before them, four launches on the same machine measured `vibrance` at 89 to 117 ms, `kelvin` at 132 to 169 ms and `dispersion` at 113 to 148 ms on the same three routes; the other rows were the same within the spread.

### Flashing

A film must not flash more than three times a second ([WCAG 2.3.1](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html)). WCAG counts two kinds of flash:

- A **general flash** is a rise and fall in relative luminance of 0.1 or more, where the darker state is below 0.8.
- A **red flash** is a rise and fall into or out of saturated red.

The 0.025 cap keeps the flicker pass under both thresholds, so flicker never makes a flash on any picture:

- Black at alpha 0.025 lowers white by 0.056 in relative luminance, and any darker pixel by less.
- It lowers pure red's (R - G - B) x 320, the red measure of WCAG 2.0, by less than 20.
- It moves a colour's chromaticity, the red measure of WCAG 2.2, by less than 0.001 in u'v'. The threshold is 0.2.

Measured in installed Edge, flicker 0.1 on a white ground flashed 4 times a second at 24 fps and 7 at 60 fps. Flicker 0.04 on pure red made 4 and 7 red flashes a second by the WCAG 2.0 measure.

The cap covers flicker only. The other parts of the finish are not capped this way: a large `weave` moves the whole picture on every frame. Keep whole-frame or large-area brightness swings, such as a lamp switching on and off or a strobe, to three or fewer a second. Keep any flashing of saturated red to three or fewer a second too.

### The export's flash count

Every film export counts the flashes in the frames it encodes, after `draw` and the whole finish, so it sees what the piece draws as well as what the finish adds, such as a bloom's glow. A film that flashes more than three times in one second is still saved, with a warning: the page's note and the `npm run film` summary line say how many flashes, in which second and where, and the report carries the count as `flashes` (see [the flash count](../knowledge/output-formats.md#the-flash-count)). Its `general` and `red` are the most flashes one area makes over the whole film, not in one second, so judge the limit by `worst` or by `over`, the seconds past three flashes, which is empty for a film within the limit. The count follows the frames at the scale they are drawn, so the same film exported at another scale can count a flash more or fewer: compare counts at one scale. Slow the flashing, shrink the area that flashes or soften the swing until the warning goes.

The count follows WCAG 2.2's definitions:

- **Transitions.** Each frame is shrunk to at most 300 pixels on its long edge; a smaller frame is read at its own size. Every pixel's relative luminance, and its chromaticity in CIE 1976 u'v', is followed from frame to frame. A transition is the change from one peak or valley to the next, confirmed once the value turns back by the threshold. A general transition changes relative luminance by 0.1 or more with its darker state below 0.8. A red transition goes to or from a colour whose R / (R + G + B) is 0.8 or more, the two colours more than 0.2 apart in u'v'. Black counts as the white point, so red switching to black is a red transition.
- **Area.** A transition counts only where the pixels making it in the same direction, in the same frames, cover more than 25% of a 10 degree visual field. WCAG takes a 341 x 256 pixel rectangle on a 1024 x 768 screen for that field. The count treats the film's long edge as those 1024 pixels, as if the film filled the screen, so the field is a third of the long edge wide and a quarter of it high, placed anywhere in the frame in steps of a 24th of the long edge. A film shown smaller than a screen makes each flash smaller, so this errs towards warning.
- **Flashes.** A flash is a rise and a fall. The count takes, for each field and each second, the fewer of its rises and its falls. One area turning lighter while another turns darker is therefore not a flash, and neither is a picture that brightens in steps.

What the count does not see:

- A pattern finer than a pixel of the shrunk frame, about 0.1 degree, averages out. WCAG exempts such fine, balanced patterns.
- A change of less than a quarter of the threshold after a transition, such as boiling grain, neither extends it nor turns it.
- A change that takes longer than a second is counted from its last second.
- A looping film is not counted across its seam.

The count is a check, not a proof of safety. Viewers sit nearer or further, and screens vary, so a film under the limit can still be uncomfortable for some viewers. In installed Edge the count found the red and the general flashes of [`tools/fixtures/flash-film.cjs`](../../tools/fixtures/flash-film.cjs), a fixture that flashes on purpose, and gave no warning for the readout and cues examples, whose films were counted the same way.

## Optional WebGPU pixel preview

Raster-only pieces may declare `preview`; its default is `null`. The page starts
with the CPU renderer. The user may select **GPU preview** for an opted-in piece.
`draw` remains required and is the reference for every default CLI export (`still`,
`film`), page export, contact sheet (`seeds`) and `replay`.
The optional preview does not translate JavaScript or support vector geometry.

```js
preview: {
  kind: 'webgpu-pixels',
  wgsl: `fn artifexPixel(position: vec2f) -> vec3f {
    let uv = position / vec2f(artifex.size);
    return vec3f(uv, artifex.values[0].x);
  }`,
  uniforms(state, t, clock) { return [state.params.amount]; },
}
```

The shader is trusted author code, limited to 65,536 characters. It defines
`artifexPixel(position: vec2f) -> vec3f`; `position` holds raster pixel centers.
Return encoded sRGB channels in `[0,1]`. The wrapper clamps those channels and
sets alpha to one. Keep its color math consistent with the CPU implementation.
Only the fixed uniform binding is supplied; author-owned buffers, textures,
bindings, features and render passes are not supported.

The exact 96-byte ABI is exported as `HEADER` in
[`core/webgpu-preview.js`](../../core/webgpu-preview.js):

```wgsl
struct ArtifexInputs {
  size: vec2u,
  seed: u32,
  frame: u32,
  time: vec4f,
  values: array<vec4f, 4>,
}
@group(0) @binding(0) var<uniform> artifex: ArtifexInputs;
```

`size` is the raster resolution. `seed` is the exact resolved `solve().seed`;
explicit seed overrides retain the existing JavaScript `>>> 0` normalization,
including negative or fractional overrides. `frame` is the same value as `clock.frame`.
`time` contains quantized playhead, clock seconds, design width and design height.
`uniforms(state, t, clock)` receives the same quantized clock as CPU drawing and
returns an Array or Float32Array containing at most sixteen finite numbers whose
float32 conversions are finite. They fill `values` in order; unused slots are
zero. Float32 rounding is expected. Frames must fit u32; playheads, dimensions
and authored floats must fit finite float32 values.

The page owns a separate GPU canvas and copies only a current completed frame to
its visible Canvas2D surface. It coalesces edits, applies playback backpressure,
and disposes sessions on selection, CPU mode, failure and page exit. A missing
or software adapter, insufficient device limits, shader/allocation failure,
operation timeout or device loss restores the current CPU frame. Select GPU
preview again to retry. Preview dimensions are limited to 4096 per axis and
8,294,400 pixels, and must also fit the requested device's limits. Each asynchronous
GPU operation has a ten-second deadline; late devices are disposed. Export
resolution retains the existing destination-dependent limits.

`window.__artifex.setPreview('cpu' | 'gpu')` selects the page renderer;
`read().preview` reports mode, status, reason when falling back, and the last
presented seed/playhead/parameters. While an edit is pending, the requested
inputs are reported separately and an obsolete completion cannot replace them.
GPU timing reports CPU-side submission, queue completion, validation, presentation
copy and total latency; it is not a hardware timestamp. The allocation proxy
counts one four-byte color surface plus the uniform buffer, not measured VRAM
or the browser's additional surfaces. `manifest()` and recipe URLs keep the
CPU/reference contract; they do not reproduce GPU-specific rounding.

See [`pixel-field.js`](../../examples/pixel-field.js) for matching JavaScript and
WGSL noise/warp implementations. Its named build stage prepares immutable octave
weights, frequencies and normalization shared by the CPU draw and GPU uniforms.
Approximate equality is measured for that
workload, not guaranteed for arbitrary shaders or other hardware.

### Headless `rgba16float` WebGPU rendering

[`core/webgpu-preview.js`](../../core/webgpu-preview.js) also exports `createHeadlessGpu({ gpu, now, timeoutMs = 10000, allowFallback = false })` and `linearShaderSource(wgsl)` for opt-in offscreen linear-light `rgba16float` rendering and readback without a DOM canvas. Default CLI exports (`still`, `film`), page exports, sheets (`seeds`) and `replay` stay on CPU (`draw`); [`core/render.js`](../../core/render.js) and [`core/film.js`](../../core/film.js) lazy-load `core/webgpu-preview.js` only when a caller passes a WebGPU `navigator.gpu` adapter to a GPU path, so CPU paths and default `reach()` bundles omit it automatically:

- `await session.renderPiece(piece, solved, t, width, height, { finish = true, shutter, readLinear = false })` evaluates `piece.preview` into an offscreen linear `rgba16float` texture (averaging sub-frames in linear float32 when `shutter` resolves above one sample), applies `developLinear` when `piece.finish` is active, and returns `{ width, height, t, format: 'rgba16float', data: Uint8ClampedArray, ...(readLinear && { linear: Float32Array }), totalMs }`.
- `await drawFrame.gpu(surface, piece, solved, t, { gpu, fallback, shutter, export: isExport, readLinear, requireGpu })` in [`core/render.js`](../../core/render.js) renders opted-in `piece.preview` frames through `createHeadlessGpu` (painting `data` onto `surface` when `putImageData` is present), falling back to `drawFrame` when `!piece.preview` (unless `requireGpu: true`) or when `fallback: 'cpu'` is requested and WebGPU is unavailable.
- `await exportFilm(piece, solved, env, { gpu, gpuFallback, ... })` in [`core/film.js`](../../core/film.js) defaults to CPU (`draw`) and accepts an explicit opt-in `opt.gpu` (`createHeadlessGpu` session or `navigator.gpu`) to render opted-in `piece.preview` frames directly on the `rgba16float` GPU path (`report.rasterizer === 'webgpu-rgba16float'`) before BT.709 H.264 encoding.
- Missing WebGPU contexts, missing or software-fallback adapters (unless `allowFallback: true`), shader errors, deadlines and device losses fail closed and dispose owned GPU buffers and devices.

## Captions

`artifex/core/captions.js` provides pure, deterministic caption layout, mixed-script reading timing, and Web Video Text Tracks (WebVTT) and SubRip Text (SRT) sidecar formatting in both Node and the browser.

| Export | Contract |
| --- | --- |
| `LATIN_CPS`, `CJK_CPS`, `MIN_DURATION` | Default reading-rate constants: `15` characters per second (cps) for Latin and narrow characters, `4.5` cps for CJK and fullwidth characters, and `0.7` s minimum cue duration. |
| `readingTime(text, opts)` | Returns the reading duration in seconds for `text` (`0` when empty or whitespace-only, otherwise `Math.max(minDuration, latin / latinCps + cjk / cjkCps)` after trimming and collapsing whitespace). `opts` accepts positive `latinCps`, positive `cjkCps`, and non-negative `minDuration`. |
| `wrapCaption(text, maxWidth, opts)` | Wraps `text` into balanced lines within `maxWidth` using O(N²) dynamic programming that minimizes line count first and then squared raggedness across all lines. Respects explicit newlines and non-breaking spaces (`\u00a0`, `\u202f`), keeps numbers with units (such as `10 km`, `24 fps`, `3.5 ms`, `100 %`), prefix titles/labels (such as `Dr.`, `Prof.`, `Fig.`, `No.`), and short leading articles or prepositions glued to their following token unless `opts.glue === false` (falling back to constituent unglued words whenever a glued unit alone exceeds `maxWidth`), and breaks CJK runs by character under kinsoku punctuation rules (no line-start closing marks or line-end opening marks). `opts` accepts `size` (default `16`), `measure(str, size)`, `face` and `kern` (delegating to `core/stroke-font.js` `width`), `maxLines`, and `glue`. Without `measure` or `face`, width uses `0.6 * size` per narrow code point and `1.0 * size` per CJK/fullwidth code point. Returns `{ lines, lineWidths, width, overflows }`. |
| `fitCaption(text, box, opts)` | Binary-searches font size in `[minSize, maxSize]` over 40 fixed iterations for the largest size where every atomic token fits `box.w` without mid-word splits, wrapped lines fit `box.w`, total block height `lines.length * size * leadingRatio <= box.h`, and optional `maxLines` holds. `opts.leading` sets the line step in multiples of `size` (default `1.3`, or `metrics(face).leading` when `opts.face` is set). Returns `{ size, lines, lineWidths, width, height, leading, fits }`, where `leading` and `height` are in design units. |
| `timeCaptions(cues, opts)` | Computes `readingTime` for each cue (`{ start, end?, text }` or `{ start, end?, lines }`, monotonic non-decreasing `start >= 0`), expands forward into trailing slack (trimming authored overlap excess above `readingTime`), borrows backward from leading slack when the final cue exceeds `opts.duration`, and packs proportionally within `[0, duration]` if total required time plus `opts.gap` (default `0`) exceeds `duration`. Returns new cue objects carrying `{ ...cue, start, end, readingTime, deficit }`. |
| `toVtt(cues)` / `toSrt(cues)` | Validate cues (`start >= 0`, `end > start` at millisecond precision, monotonic non-decreasing `start`, non-empty `text` or `lines`) and format deterministic LF-terminated WebVTT (`WEBVTT` header, `.` milliseconds, escaping `&`, `<`, and `>` as `&amp;`, `&lt;`, and `&gt;` in cue text, which also escapes `-->` as `--&gt;`) or SRT (1-based cue numbers, `,` milliseconds). Timestamps round with `Math.round(seconds * 1000)` so `59.9996` s rolls over cleanly to `00:01:00.000` / `00:01:00,000`. |

A timed piece that exports subtitle sidecars stores its timed cues in `state.cues.captions`, each an object with `{ start, end, text }` or `{ start, end, lines }`. `captionSidecar(cues, format = 'vtt')` in [`core/export.js`](../../core/export.js) formats `'vtt'` or `'srt'` and returns `{ format, ext, mime, text }`, refusing unknown formats by name; `mp4(p, s, name, opts)` accepts `opts.captions` (`'vtt'`, `'srt'`, or `'both'`) to attach formatted sidecars on `report.captions`, and `npm run film -- <piece> --captions vtt|srt|both` writes them beside the MP4.

Run `node --test tests/captions.test.js` for the caption layout, timing, and WebVTT/SRT contracts.
