---
type: knowledge
summary: "Technical rules for Artifex piece fields: playhead and clock, core/time.js motion/cuts, core/armature.js 3D chains/volumes, build caching, parameter sweeps, boxes/reframe, finish colour math, and image sharpening."
related_files: ["skills/artifex/SKILL.md", "core/piece.js", "core/time.js", "core/armature.js", "core/finish.js", "core/colour.js", "core/image.js", "docs/apis/piece-api.md"]
---

# The contract

Read with [the core skill](../SKILL.md) and the [piece API](../../../docs/apis/piece-api.md).

## Playhead and clock

`t` in `draw(g, s, t, clock)` is normalised to `[0, 1]` on the drawn-frame grid (`i / n` when `loop: true`, `i / (n - 1)` when `loop: false`, `0` on 1-frame or still pieces). Read `clock.frame` (`0 .. frames - 1`), `clock.frames`, `clock.seconds` (`frame / hz`), `clock.hz` and `clock.loop` directly instead of duplicating `duration` and `hz`.

## Motion and armature

```js
const { ease, tween, shots, shotAt } = require('artifex/core/time.js');
const { lerp } = require('artifex/core/num.js');
const SCORE = [['open', 2], ['close', 4]];
const lift = tween(0.5, 1.3, ease.out);
```

- **Whole-frame cuts.** Float second sums drift (`0.1 + 0.2 !== 0.3`). `shots(list, clock)` snaps unique shot names onto whole frames once, and `shotAt(film, clock.frame)` compares integers; pass the same list with `timeline` in `sound` for frame-exact AV cuts (`matchedCut` carries velocity across cuts).
- **Windows, springs and loops.** `span(a, a, x)` steps `0 -> 1` at `a`; close looping `span` windows by `(clock.frames - 1) / clock.frames`. Frozen `ease` curves clamp outside `[0, 1]`; `cubicBezier`, `expoScale` and `timeRemap` handle custom curves, log zooms and speed ramps ([authored time](../../../docs/apis/piece-api.md#authored-time)). `spring({ stiffness, damping, delay })` (`settle` at 0.1%), `follow(driver, opts)` and `recoil(events, opts)` evaluate analytically/purely from cue-relative seconds. `looped(f, length, blend)` and `palindrome(length, rate)` take `length = clock.frames / clock.hz` in seconds (`clock.frames` in frames). `cadence` and `drawingAt` quantise held drawings; `speechTrack` emits frame-locked viseme weights.
- **Tracks, gaits and outlines.** `keys` and `flow` interpolate scalar tracks; `gait` and `gaitAt` resolve multi-contact footfalls (`planted`, `anchor`, `nextAnchor`, `u`). `keyOutline` blends equal-vertex poses (`keyFaults` checks crossings/stretch); `matchOutlines` and `morphOutline` align and blend unequal-vertex or rotating rings.
- **3D armatures and volumes (`core/armature.js`).** `pose` chains 3D twist-then-bend segments; `reach` solves 2-bone IK toward `bendDir`; `fabrik` solves 2D/3D N-joint IK (`maxBend` caps middle joints `i > 0` and skips root `i === 0`; constrain root via `constraints[0]` `cone`/`hinge` with optional `ref`; 2D takes `cone`/`angles` with no `axis`; 3D `hinge` `axis` is read in the rest `joints`, elliptic `cone` takes `up`; check `reached`); `stance` solves multi-chain contacts with root compliance. `project(segments, { view, up, focal, centre, perspective })` outputs 2D ends, foreshortening, scale (`'weak'` or `'joint'`) and end ellipses `{ centre, major, minor, angle, near }` (pass canvas `centre` under finite `focal`; [depth armature](../../../docs/apis/piece-api.md#depth-armature)). `chainOutline(chain, radii?, { cap, arcSteps, creaseDepth, creaseAngle })` skins 2D joints or `project()` segments with symmetric or `[left, right]` radii into `{ outline, creases, frames }`. `volumeOutline`, `trace` and `recess` solve stacked-section silhouettes, surface curves and recessed spheres ([closed volumes and recesses](../../../docs/apis/piece-api.md#closed-volumes-and-recesses)); `crossContours` (`core/path.js`) generates foreshortened section arcs ([cross-contours](../../../docs/apis/piece-api.md#cross-contours)).

## Parameters, build caching, boxes and finish

- **`params` and `build` caching.** Validated knobs arrive on `state.params.<name>` (`meaning <= 120` chars; `Math.round` integer sliders in `build`; `seeds --param` lands on exact integers when `count - 1` divides integer `max - min`). Declare `['stage', fn, ['paramA']]` (`[]` for zero reads — omitting the array forces re-runs). Undeclared reads throw in `stages.error`. Place slow `[]` stages first and keep plain cloneable values in `state` so `solve(piece, seed, params, { cache })` reuses snapshots ([declaring what a build stage reads](../../../docs/apis/piece-api.md#declaring-what-a-build-stage-reads)).
- **`boxes` and `reframe`.** `boxes: { w: [min, max], h: [min, max] }` enables `atBox(piece, { w, h })` (`state.box`, live `?player=1`). `reframe: [{ t, w, h }, ...]` animates `clock.box` (`{ w, h, x, y, from, to, u }`) inside max frame `size` at strictly increasing playheads (`--reframe t:WxH,...`; `core/` does not clip outside `clock.box`).
- **`finish` and resampling.** Every `finish` stage is off unless declared ([film finish](../../../docs/apis/piece-api.md#film-finish)); `finish` also validates on `play` pieces (session films and exported stills only, never live play). `grade.kelvin: { tempK, mix }` preserves luminance (`< 6500` warms, `> 6500` cools; below `3000 K`, keep deep-blue red channel at `0` to avoid post-grain violet banding), `grade.vibrance` scales unsaturated chroma first, `dispersion` shifts red/blue radially toward corners, and flashes stay `<= 3/s`. Call `sharpen(img, amount)` (`core/image.js`) once in `build` after resizing; weight straight-alpha resamples by `filterWeight * alpha` in linear light ([reading an image](../../../docs/apis/piece-api.md#reading-an-image)).
