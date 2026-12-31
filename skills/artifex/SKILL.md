---
name: artifex
description: "Makes pictures, animations, films with sound, pen plotter sheets, self-contained pages, interactive pieces and 3D objects from code, and delivers a finished, checked PNG, SVG, MP4 or HTML file. Use when asked to draw, illustrate, animate or design something to look at or listen to, such as a poster, illustration, diagram, pattern, logo in motion, explainer or short film; to score it or fit sound to it; to make new takes of a recorded sound; to change one thing in an existing piece and keep the rest; to bring back an earlier version; or to check, replay or export one. Not for generating images from a prompt with a model, editing filmed footage, app or dashboard interfaces, or packaging a reusable style (style-pack)."
argument-hint: "[what to make or change — optional size, format, seed or style pack]"
license: FSL-1.1-ALv2
compatibility: Requires Node 22+ and the full Artifex plugin or repository clone. PNG stills, films, --png strips, flash checks and PNG/MP4 replay draw in installed Microsoft Edge (or Chrome/Chromium); doctor says what this machine can export. Zero npm dependencies; no network access required.
metadata:
  version: "0.6.1"
---

# Artifex

Subject-neutral engine ([subject neutrality](../../docs/knowledge/subject-neutrality.md), [verification limits](../../docs/knowledge/verification-culture.md)). Art direction comes only from the brief or a requested [style pack](#named-styles).

## From a request to a file

Every command is `node "<library root>/tools/…"` ([library root](#core-invariants)).

| Moment | Commands |
|---|---|
| A new piece | Write `my-piece.cjs`, then `still-cli.js "./my-piece.cjs" --check` or `film-cli.js "./my-piece.cjs" --check` saves the file, measures it and names a strip of its frames to open and look at |
| A change | `edition.js "./my-piece.cjs" --out "./v1"` before it. Edit the piece, then `edition.js "./my-piece.cjs" --from "./v1" --out "./v2"` saves `v2/art.*`, the finished file, and says what changed and what stayed. `--set key=value` moves a control instead, in `still-cli.js` and `film-cli.js` too, where `--against "./old.mp4"` says what changed |
| An earlier version | `edition.js --check "./v2"` lists the versions a folder keeps; `edition.js --restore "./v2" --version 1 --out "./v1-again"` brings one back whole, byte for byte |
| A doubted file | `replay.js "./my-piece.png" --piece "./my-piece.cjs"` redraws it from the recipe inside it |

## Core invariants

- **Library root & CLI invocation.** Locate `<library root>` (nearest parent holding `core/piece.js`). Export external `.cjs` pieces with `module.exports` requiring literal `'artifex/core/<file>.js'` (load in Node scripts with `loadExternal` from `<library root>/tools/piece-input.js`). Avoid `npm run` on Windows (PowerShell drops `--`); use `/` in `require('<library root>/...')`; relative paths resolve from caller cwd.
- **Deterministic identity & clocks.** Fixed `(seed, playhead)` yields the same frame and audio forwards, backwards, or after scrubbing. Use addressed randomness `const R = rng(seed)` -> `R(entity, prop, index)` with distinct `name` strings on `noise2`/`fbm`, and drive motion only from `clock.seconds` (`i / hz`) or `play.step(state, inputs, tick, R)` — never `Math.random()`, `Date.now()`, `performance.now()`, or `requestAnimationFrame` timestamps.
- **Contract & surface boundaries.** Declare explicit build param arrays `['stage', fn, ['p']]` (`[]` for none), set `time: null` on stills, keep `draw` as the authoritative CPU implementation ([WebGPU preview](reference/webgpu.md) is live-only), and use `stroke-font.js` instead of raster text calls on `VectorSurface`.
- **Verification.** `--check` measures; only opening its strip shows whether the drawing is right.

## Start here

```bash
node -e "
const { renderVector } = require('<library root>/core/render.js');
const r = renderVector({
  name: 'first', size: { w: 400, h: 300 }, outputs: ['raster', 'vector'],
  draw(g) {
    g.strokeStyle = '#1b1b1b';
    for (let i = 0; i < 24; i++) { g.beginPath(); g.arc(200, 150, 8 + i * 5, i * 0.3, i * 0.3 + 2.2); g.stroke(); }
  },
}, { seed: 1 });
require('fs').mkdirSync('out', { recursive: true });
require('fs').writeFileSync('out/first.svg', r.svg);
"
```

Run `node "<library root>/tools/cli.js" --help --json` for all commands; each tool prints flags on `--help`.

| Goal | Command (`node "<library root>/tools/…"`) |
|---|---|
| 0-dep HTML player/studio | `build-page.js --player "./my-piece.cjs"` (`--player` omits studio and unreached modules; or `?player=1` on full page) |
| PNG still or SVG | `still-cli.js "./my-piece.cjs" --scale 8` or `--out "./my-piece.svg"` (`--check` for PNG; `--plot 21cm` for a stroke-only SVG; [stills, checks, layers](reference/library.md#stills-checks-and-layers)) |
| Frame-exact MP4 + audio | `film-cli.js "./my-piece.cjs" --check` (long edge 1920 px unless `--scale`; `--bitrate 8000000` for a smaller file) |
| Sweeps, strips & metrics | `contact-sheet.js "./my-piece.cjs" --inspect` · `contact-sheet.js "./my-piece.cjs" 9 0.5 --png --json` |
| View HTML/SVG/PNG/WAV | `view.js "./file.png" --json` (`--against`, `--out`; [Node API](../../docs/apis/work.md#view-an-existing-file)) |
| New takes of a WAV | `sound.js "./door.wav"` (`--shape` for a film; [changed, imitated, effects](../../docs/knowledge/command-line-tools.md#new-takes-of-a-recording)) |
| Flash / stitch / replay | `flash-cli.js "./my-piece.cjs"` · `stitch.js "./s1.mp4" "./s2.mp4" -o "./full.mp4" --joins` · `replay.js "./out.png" --piece "./my-piece.cjs"` |
| Core export signature | `api.js field evenStreamlines` (`api.js field` lists exports) |
| Image / measure / styles / doctor | `image.js "./p.jpg" --source "…" --rights "…"` · `measure-reference.js "./ref.jpg" --regions 24 --out "./ref.json"` · `styles.js --json` · `doctor.js --human` |

Node API with npm ([work](../../docs/apis/work.md#edit-a-piece-in-node)): `const { work, observe, view, compare, open } = require('artifex-engine')`.

## The contract

Declare `name`, `size` and a pure `draw`. Use stable `rng(state.seed)` addresses and `clock.seconds` for motion. Declare params per build stage. See [contract](reference/contract.md) and [traps](reference/traps.md).

```js
{
  name: 'kebab-case', size: { w, h }, state: () => ({}), // solve adds state.seed, state.params
  build: [['stage', (state) => { state.pts = []; }, ['n']]], // mutates state; names params read ([] none)
  draw(surface, state, t, clock),   // the built state; pure in (state, t); t in [0, 1]
  seed: 1, time: null,              // or { duration, hz, loop?, soundPreroll? }
  outputs: ['raster'],              // add 'vector' for SVG
  params: { n: { value: 8, min: 1, max: 32, meaning: 'mark count' } }, // state.params.n
  sound: null, preview: null, boxes: null, reframe: null,
  finish: null, images: null, play: null,
}
```

## What the library gives you

```js
require('artifex/core/rand.js') // rng(seed) -> R(entity, property, index), noise2, gradient2, fbm, periodic2, turbulence, worley2, blueTile, blue2
require('artifex/core/num.js') // clamp, clamp01, lerp, unlerp, remap, smoothstep, turn, pick, chance, centred
require('artifex/core/colour.js') // rgb, hex, mix, mixOklch, mixPigment, mixSpectral, oklch, kelvin, kelvinLinear, gradientStops, oklabOfLinear, luma, contrast, readableOn, toLinear, toSRGB, reinhard, toneMap
require('artifex/core/path.js') // poly, stroke, fill, outline, litOutline, bandEdges, broadNib, pointedNib, skeletal, crossContours, clipPolyline, clipSegment, clipPolygon, grow, preparePath, pathFrames, boxOf
require('artifex/core/geom.js') // lengthOf, bbox, centroid, pointInPoly, resample, chaikin, catmullRom, chain, ring, ribbon, bezier, spline, fitBezier, hobby, closestPointOnSegment, segmentIntersection, offsetPolyline, keyOutline, keyFaults, matchOutlines, morphOutline, restOnCurve, within, above, clearOf, distribute
require('artifex/core/mesh.js') // triangulate, delaunay, voronoi
require('artifex/core/spatial.js') // pointIndex, innerCircle, poissonDisk
require('artifex/core/clip.js') // union, intersection, difference, xor, offset
require('artifex/core/armature.js') // pose, reach, project, fabrik, stance, volumeOutline, trace, recess, chainOutline
require('artifex/core/field.js') // sampleGrid, gradient, curl, warp, threshold, isolines, streamline, streamlines, evenStreamlines, hatchField, gabor
require('artifex/core/grow.js') // stipple, colonise, lsystem, turtle, differential, grayScott
require('artifex/core/diagram.js') // radar, timeline, layered, sankey
require('artifex/core/deform.js') // shapeMesh, deformer, riders, squashStretch, drawMesh
require('artifex/core/cast-shadow.js') // castShadow
require('artifex/core/solid.js') // box, prism, cylinder, loft, tube, place, clipSolid, camera, outlines, ellipsoid, hullOutline, bvh, sdfSphere, sdfBox, sdfCapsule, sdfTorus, sdfPlace, sdfSmooth, marchSdf, sdfOutlines
require('artifex/core/raster3d.js') // createTexture, solidToMesh, sphereMesh, createRenderer
require('artifex/core/strokes3d.js') // layStrokes (marks in 3D, between render and present)
require('artifex/core/gltf.js') // toGlb
require('artifex/core/camera.js') // rig
require('artifex/core/maps.js') // fill, noise, cells, warp, levels, steps, blur, guidedFilter, slopeBlur, combine, shade, relief, inflateOutline, shadeNormal, distance, summedArea, coc, variableBlur, toImage, over, inpaintMask
require('artifex/core/image.js') // sample, tone, toneField, fit, show, drawMesh, sharpen, inpaintMask, palette, values, structureField, regions, inkRegions, check, inflateRaw, solved, describe, digest, clusters, MAX_PIXELS
require('artifex/core/time.js') // span, ease, tween, keys, flow, gait, gaitAt, drawingAt, bars, shots, shotAt, spring, follow, recoil, looped, palindrome, cadence, speechTrack, expoScale, cubicBezier, timeRemap, matchedCut
require('artifex/core/instruments.js') // recipe, play, INSTRUMENTS
require('artifex/core/score.js') // euclid, tones, shift, lead, barCuts, extendChord, scale, express, phraseGrid
require('artifex/core/layer.js') // layer, sibling, sprite, held, BUDGET, MAX_SCALE, MAX_BAKE, partFrames, framePoint, invFramePoint
require('artifex/core/sim.js') // simulate, chain, ring, grid, fluid, contactCues
require('artifex/core/particles.js') // particles
require('artifex/core/medium.js') // medium, pigment
require('artifex/core/sound.js') // sumInto, voice, ambience, room, reverb, pluck, struck, subtractive, formant, formantVisemes, bowed, reed, modes, impact, drum, shaker, friction, bubble, wind, texture, chip, spatial, foley, motionCurve, ducking, duck, hertz, scoreCurves, virtualBass, haasWidth, decorrelate
require('artifex/core/sound-shape.js') // imitation, DSP
require('artifex/core/play.js') // session, rerun, checkSession, digest, film, cueNode, cueEstimate, renderCues, targetsAt, targetBounds, hitTarget, targetCenter, hitPoint, smallTargets, panelAt, pointerParallax, autoSession, CUE_KINDS, MAX_EVENTS, MAX_TICKS, MIN_TARGET_PX, MAX_TARGETS, MAX_LIVE_CUES
require('artifex/core/stroke-font.js') // text, width, display, metrics, glyph, missing, runCount, faces, KERN, GLYPHS, ascent, descent, leading
require('artifex/core/captions.js') // LATIN_CPS, CJK_CPS, MIN_DURATION, readingTime, wrapCaption, fitCaption, timeCaptions, toVtt, toSrt
require('<library root>/core/render.js') // drawFrame, renderVector, playheads, renderSound, exportShutter (with piece.js's validate and solve)
require('artifex/styles/paint.js') // sheet, ramp, fringe, tuft, moved, noiseAt
require('artifex/styles/render.js') // stage, box, hewn, ball, lathe, slab, tube, terrain, cushion, clay, blob, join, scatter, noiseAt
require('artifex/core/film-scaffold.js') // filmScaffold({ SHOTS: [['first', 4]] }) -> fields (a piece is { name: 'my-film', ...fields }; GROUND paints the background from g and state), shotDuration(SHOTS) -> seconds
```

### Capability and math index

| Problem | Core modules |
|---|---|
| Variable-width/nib strokes, curves & morphing | `path.js` (`outline`, `litOutline`, `bandEdges`, `broadNib`, `pointedNib`, `skeletal`, `pathFrames`, `grow`), `geom.js` (`spline`, `bezier`, `hobby`, `fitBezier`, `keyOutline`, `morphOutline`) |
| Booleans, offsets, meshes, Voronoi & scatters | `clip.js`, `mesh.js`, `spatial.js` |
| Fields, contours, streamlines & hatching | `rand.js` (`gradient2`, `periodic2`, `worley2`, `blue2`), `field.js` (`gradient`, `curl`, `warp`, `isolines`, `evenStreamlines`, `hatchField`, `gabor`) |
| 3D solids: hidden lines, SDFs & PBR | `solid.js` (`camera`, `loft`, `tube`, `clipSolid`, `outlines`, `bvh`, `sdf*`, `marchSdf`, `sdfOutlines`), `raster3d.js`, `gltf.js` |
| Painted, printed or drawn material | [`styles/paint.js`](styles/paint.md): fills that break up, bristle strokes, washes, hairs, hatching |
| 3D lit by traced light | [`styles/render.js`](styles/render.md): soft shadows, bounced light, glass, a lens; seconds a picture, where `raster3d.js` takes milliseconds |
| 3D jointed chains: IK, figures, skinning | `armature.js`, `path.js` (`crossContours`), `deform.js` |
| Growth, physics, fluids & particles | `grow.js` (`colonise`, `lsystem`, `differential`, `grayScott`), `sim.js` (`simulate`, `fluid`, `contactCues`), `particles.js` |
| Perceptual/spectral colour, maps & paint | `colour.js` (`mix`, `mixOklch`, `mixPigment`, `mixSpectral`, `gradientStops`, `kelvin`, `toneMap`), `maps.js` (`guidedFilter`, `shade`, `inflateOutline`, `shadeNormal`, `inpaintMask`, `coc`, `variableBlur`, `toImage`), `medium.js` |
| Camera rig, cuts, springs, gaits & captions | `camera.js` (`rig`), `time.js` (`shots`, `spring`, `follow`, `gaitAt`, `speechTrack`, `timeRemap`, `matchedCut`), `captions.js`, `layer.js` (`layer`, `sprite`, `partFrames`, `invFramePoint`) |
| Web Audio DSP, synths & scores | `OfflineAudioContext`/`AudioBuffer`, `sound.js`, `instruments.js`, `score.js` |

## Technical references

[Geometry and fields](reference/geometry-fields.md), [vector](reference/vector.md), [sound](reference/sound.md), [films](reference/films.md), [WebGPU](reference/webgpu.md).

### Named styles

[Style packs](reference/named-styles.md) and [catalog](styles/catalog.md).

### Images in

[Input images](reference/images-in.md).

### Replica mode

[Reference studies](reference/replica.md).

### Play

[Interactive pieces](reference/interactive.md).
