---
name: artifex
description: Deterministic JavaScript engine and CLI toolkit for programmatic visuals, geometry, 3D solids, simulation, procedural sound and interactive pieces — rendered from one seeded source to a self-contained HTML page, high-resolution PNG still, plotter-ready SVG, or frame-exact MP4 film with offline Web Audio soundtrack. Use when building, inspecting, testing, profiling or exporting seeded algorithmic/procedural visuals, animations, vector/plotter drawings, audio-reactive or physical-synthesis films, or interactive canvas pieces. Not for chart dashboards, standard CRUD UI mockups, or prompt-to-image diffusion tools.
argument-hint: "<piece goal — optional seed, size, output format or style pack>"
license: FSL-1.1-ALv2
compatibility: Requires Node 22+ and the full Artifex plugin or repository clone. PNG strips/sheets (--png), npm run film, PNG output from npm run still, npm run browser, flash checks and PNG/MP4 replay require installed Microsoft Edge (or Chrome/Chromium). Zero npm dependencies; no network access required.
metadata:
  version: "0.3.0"
---

# Artifex

Artifex is a subject-neutral authoring-time compiler, engine and verification toolkit (`node "<library root>/tools/build-page.js" --player "./my-piece.cjs"` compiles `reach()`-reached modules into one 0-dependency vanilla HTML file): every mark and audio event is computed deterministically from code, declared data, parameters, seed and playhead. Art direction, subject matter, composition, palette and style come solely from the user brief or an explicitly requested [style pack](#named-styles).

## Core invariants

1. **Deterministic identity.** Fixed piece, data, parameters, output config and JS/render engine yield the same frame and audio for `(seed, playhead)` forwards, backwards or after scrubbing ([verification limits](../../docs/knowledge/verification-culture.md)).
2. **Subject neutrality.** Shared helpers assume nothing about subject matter ([subject neutrality](../../docs/knowledge/subject-neutrality.md)).
3. **Addressed randomness.** `const R = rng(seed)` hashes `R(entity, property, index)` (two strings + integer) with no sequential stream; pass distinct `name` strings to `noise2`/`fbm` so independent fields stay uncorrelated.
4. **Playhead or tick clock only.** Never read `Date.now()`, `performance.now()`, `Math.random()` or `requestAnimationFrame` timestamps. Frame `i` sits at `i / hz` (`clock.seconds`); `play` mutates state only in `play.step(state, inputs, tick, R)`.
5. **Stills and CPU authority.** Stills set `time: null`. `draw` is the authoritative CPU implementation for exports, sheets and replay; [WebGPU preview](reference/webgpu.md) is live-only.

## Start here

**Library root** is the nearest parent above this file holding `core/piece.js` (install from `https://github.com/V-Songbird/artifex` if absent). Run tools from any folder and shell via `node "<library root>/tools/<file>.js"` (not `npm run … --`: PowerShell drops the `--`); relative paths (`./my-piece.cjs`, `--out`, `--compare`, `--reference`, `--session`) resolve from caller cwd, never into a plugin. Use `/` in `require('<library root>/...')` on Windows.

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

Export external pieces via `module.exports` in `.cjs` files (load from custom Node scripts with `loadExternal` from `<library root>/tools/piece-input.js`).

| Goal | Command (`node "<library root>/tools/…"`; `npm run` name) |
|---|---|
| 0-dep HTML live player | `build-page.js --player "./my-piece.cjs"` (page; compiles `reach()` into one vanilla HTML file; omit `--player` for studio, or `?player=1`) |
| PNG still or plotter SVG | `still-cli.js "./my-piece.cjs" --scale 8` or `--out "./my-piece.svg"` (still; `--seed`, `--at`, `--session`; see [stills, checks and layers](reference/library.md#stills-checks-and-layers)) |
| Frame-exact MP4 + audio | `film-cli.js "./my-piece.cjs"` (film; long edge drawn at 1920 px unless `--scale`; `--seed`, `--reframe`, `--session`, `--out`) |
| Sweeps, strips & metrics | `contact-sheet.js "./my-piece.cjs" --inspect` (seeds; 1-shot PNG + JSON) · `contact-sheet.js "./my-piece.cjs" 9 0.5 --png --json` (`--param`, `--frames`, `--at`, `--shots --cuts`, `--contacts`, `--plan`, `--armature`, `--figure`, `--slip`, `--onion`, `--loop`, `--style-reference`, `--loupe`, `--values`, `--readout`, `--gamut`, `--sound`) |
| Flash / stitch / replay | `flash-cli.js "./my-piece.cjs"` (flashes; `--mark`) · `stitch.js "./s1.mp4" "./s2.mp4" --out "./full.mp4" --joins` · `replay.js "./out.png" --piece "./my-piece.cjs"` |
| Image / measure / styles | `image.js "./p.jpg" --source "…" --rights "…"` · `measure-reference.js "./ref.jpg" --regions 24 --out "./ref.json"` (measure) · `styles.js --json` |

## What the library gives you

Pieces and style packs require literal `'artifex/core/<file>.js'` strings (`artifex/styles/kit.js` also exports `stageTimes`, `batchReveal`, `bristles`, `shadow`, `valueKey`, `perceptualPalette`, `notan`; see [style catalog](styles/catalog.md)).

```js
require('artifex/core/rand.js')    // rng(seed) -> R(entity, property, index), noise2, gradient2, fbm, periodic2, turbulence, worley2, blueTile, blue2
require('artifex/core/num.js')     // clamp, clamp01, lerp, unlerp, remap, smoothstep, turn, pick, chance, centred
require('artifex/core/colour.js')  // rgb, hex, mix, mixOklch, mixPigment, mixSpectral, oklch, kelvin, kelvinLinear, gradientStops, oklabOfLinear, luma, contrast, readableOn, toLinear, toSRGB, reinhard, toneMap
require('artifex/core/path.js')    // poly, stroke, fill, outline, litOutline, bandEdges, broadNib, pointedNib, skeletal, crossContours, clipPolyline, clipSegment, clipPolygon, grow, preparePath, pathFrames, boxOf
require('artifex/core/geom.js')    // lengthOf, bbox, centroid, pointInPoly, resample, chaikin, catmullRom, chain, ring, ribbon, bezier, spline, fitBezier, hobby, closestPointOnSegment, segmentIntersection, offsetPolyline, keyOutline, keyFaults, matchOutlines, morphOutline, restOnCurve, within, above, clearOf, distribute
require('artifex/core/mesh.js')    // triangulate, delaunay, voronoi
require('artifex/core/spatial.js') // pointIndex, innerCircle, poissonDisk
require('artifex/core/clip.js')    // union, intersection, difference, xor, offset
require('artifex/core/armature.js') // pose, reach, project, fabrik, stance, volumeOutline, trace, recess, chainOutline
require('artifex/core/field.js')   // sampleGrid, gradient, curl, warp, threshold, isolines, streamline, streamlines, evenStreamlines, hatchField, gabor
require('artifex/core/grow.js')    // stipple, colonise, lsystem, turtle, differential, grayScott
require('artifex/core/diagram.js') // radar, timeline, layered, sankey
require('artifex/core/deform.js')  // shapeMesh, deformer, riders, squashStretch, drawMesh
require('artifex/core/cast-shadow.js') // castShadow
require('artifex/core/solid.js')   // box, prism, cylinder, loft, tube, place, clipSolid, camera, outlines, ellipsoid, hullOutline, bvh, sdfSphere, sdfBox, sdfCapsule, sdfTorus, sdfPlace, sdfSmooth, marchSdf, sdfOutlines
require('artifex/core/raster3d.js') // createTexture, solidToMesh, sphereMesh, createRenderer
require('artifex/core/camera.js')  // rig
require('artifex/core/maps.js')    // fill, noise, cells, warp, levels, steps, blur, guidedFilter, slopeBlur, combine, shade, relief, inflateOutline, shadeNormal, distance, summedArea, coc, variableBlur, toImage, over, inpaintMask
require('artifex/core/image.js')   // sample, tone, toneField, fit, show, drawMesh, sharpen, inpaintMask, palette, values, structureField, regions, inkRegions, check, inflateRaw, solved, describe, digest, clusters, MAX_PIXELS
require('artifex/core/time.js')    // span, ease, tween, keys, flow, gait, gaitAt, drawingAt, bars, shots, shotAt, spring, follow, recoil, looped, palindrome, cadence, speechTrack, expoScale, cubicBezier, timeRemap, matchedCut
require('artifex/core/instruments.js') // recipe, play, INSTRUMENTS
require('artifex/core/score.js')   // euclid, tones, shift, lead, barCuts, extendChord, scale, express, phraseGrid
require('artifex/core/layer.js')   // layer, sibling, sprite, held, BUDGET, MAX_SCALE, MAX_BAKE, partFrames, framePoint, invFramePoint
require('artifex/core/sim.js')     // simulate, chain, ring, grid, fluid, contactCues
require('artifex/core/particles.js') // particles
require('artifex/core/medium.js')  // medium, pigment
require('artifex/core/sound.js')   // sumInto, voice, ambience, room, reverb, pluck, struck, subtractive, formant, formantVisemes, bowed, reed, modes, impact, drum, shaker, friction, bubble, wind, texture, chip, spatial, foley, motionCurve, ducking, duck, hertz, scoreCurves, virtualBass, haasWidth, decorrelate
require('artifex/core/play.js')    // session, rerun, checkSession, digest, film, cueNode, cueEstimate, renderCues, targetsAt, targetBounds, hitTarget, targetCenter, hitPoint, smallTargets, panelAt, pointerParallax, autoSession, CUE_KINDS, MAX_EVENTS, MAX_TICKS, MIN_TARGET_PX, MAX_TARGETS, MAX_LIVE_CUES
require('artifex/core/stroke-font.js') // text, width, display, metrics, glyph, missing, runCount, faces, KERN, GLYPHS, ascent, descent, leading
require('artifex/core/captions.js') // LATIN_CPS, CJK_CPS, MIN_DURATION, readingTime, wrapCaption, fitCaption, timeCaptions, toVtt, toSrt
require('<library root>/core/render.js') // drawFrame, renderVector, playheads, renderSound, exportShutter (with piece.js's validate and solve)
```

### Capability and math index

| Problem | Core modules |
|---|---|
| Variable-width/nib strokes, curve fitting & morphing | `path.js` (`outline`, `litOutline`, `bandEdges`, `broadNib`, `pointedNib`, `skeletal`, `pathFrames`, `grow`), `geom.js` (`spline`, `bezier`, `hobby`, `fitBezier`, `keyOutline`, `morphOutline`) |
| Polygon booleans, offsets, meshes, Voronoi & scatters | `clip.js` (`union`, `intersection`, `difference`, `xor`, `offset`), `mesh.js` (`triangulate`, `delaunay`, `voronoi`), `spatial.js` (`poissonDisk`, `pointIndex`, `innerCircle`) |
| Differential fields, contours, streamlines & hatching | `rand.js` (`gradient2`, `periodic2`, `worley2`, `blue2`), `field.js` (`gradient`, `curl`, `warp`, `isolines`, `evenStreamlines`, `hatchField`, `gabor`) |
| 3D rooms & objects: hidden lines, SDFs & software PBR | `solid.js` (`camera`, `loft`, `tube`, `clipSolid`, `outlines`, `bvh`, `sdf*`, `marchSdf`, `sdfOutlines`), `raster3d.js` |
| A two-bone limb reaching a point, figures & skinning | `armature.js` (`reach`, `pose`, `fabrik`, `stance`, `project`, `chainOutline`, `volumeOutline`, `recess`), `path.js` (`crossContours`), `deform.js` (`shapeMesh`, `deformer`, `drawMesh`, `squashStretch`) |
| Rule growth, rigid/cloth physics, fluids & particles | `grow.js` (`colonise`, `lsystem`, `differential`, `grayScott`), `sim.js` (`simulate`, `fluid`, `contactCues`), `particles.js` |
| Perceptual/spectral colour, DOF/relief maps & paint | `colour.js` (`mix`, `mixOklch`, `mixPigment`, `mixSpectral`, `gradientStops`, `kelvin`, `toneMap`), `maps.js` (`guidedFilter`, `shade`, `inflateOutline`, `shadeNormal`, `inpaintMask`, `coc`, `variableBlur`, `toImage`), `medium.js` |
| A camera moving over layered planes, cuts, springs, gaits & lip-sync | `camera.js` (`rig`), `time.js` (`shots`, `spring`, `follow`, `gaitAt`, `speechTrack`, `timeRemap`, `matchedCut`), `captions.js`, `layer.js` (`layer`, `sprite`, `partFrames`, `invFramePoint`) |
| Web Audio DSP, physical/subtractive synths & scores | Custom `OfflineAudioContext`/`AudioBuffer` DSP, `sound.js` (`sumInto`, `struck`, `subtractive`, `drum`, `texture`, `spatial`, `motionCurve`, `voice`, `formant`, `bowed`, `reed`, `impact`, `friction`, `bubble`, `wind`, `reverb`, `foley`, `virtualBass`, `haasWidth`, `decorrelate`), `instruments.js`, `score.js` |

## The contract

`core/piece.js` validates `FIELDS` and refuses unknown keys by name (`name`, `size`, `draw` required; `outputs: ['raster']` PNG/MP4 supports native Canvas2D `g.font`/`fillText`/`strokeText`, while `VectorSurface` refuses raster calls and uses `stroke-font.js`).

```js
{
  name: 'kebab-case', size: { w, h }, state: () => ({}), // solve adds state.seed, state.params
  build: [['stage', (state) => { state.pts = []; }, ['n']]], // mutates state; names params read ([] none)
  draw(surface, state, t, clock),   // the built state; pure in (state, t); t in [0, 1]
  seed: 1, time: null,              // or { duration, hz, loop? }
  outputs: ['raster'],              // add 'vector' for SVG
  params: { n: { value: 8, min: 1, max: 32, meaning: 'mark count' } }, // state.params.n
  sound: null, preview: null, boxes: null, reframe: null,
  finish: null, images: null, play: null,
}
```

## Technical references

- [contract.md](reference/contract.md) — `clock`, `core/time.js`, `core/armature.js`, `build` caching, `params`, `boxes`/`reframe`, `finish`.
- [library.md](reference/library.md) — noise, colour spaces, `toneMap`, lettering, `particles`, `still`/`replay`/`--gamut`, `layer`/`sprite`, internal modules.
- [geometry-fields.md](reference/geometry-fields.md) — clipping runs, booleans, variable-width/nib strokes, curves, fields, growth, deform, 3D solids/SDFs, `raster3d`.
- [sound.md](reference/sound.md) — `sound(ctx, state, timeline)`, `sumInto`, `-14 LUFS`/`-2 dBTP` loudness, synthesis engines, `core/score.js`.
- [films.md](reference/films.md) — MP4 export, `camera.js`, progressive reveal, `seeds` strips, `stitch`, optional `film-scaffold.cjs` schemas.
- [vector.md](reference/vector.md) — `VectorSurface` constraints, `chain`, `hatchField`.
- [traps.md](reference/traps.md) — silent determinism, linear-light, simulation and sandbox traps.
- [webgpu.md](reference/webgpu.md) — optional `webgpu-pixels` shader ABI and limits.

### Named styles

Inspect installed packs via `styles` and read [named-styles.md](reference/named-styles.md).

### Images in

For user-supplied input images (`images`), read [images-in.md](reference/images-in.md).

### Replica mode

For explicit-request studies of a reference image, read [replica.md](reference/replica.md).

### Play

For interactive pieces (`play` instead of `time`), read [interactive.md](reference/interactive.md).
