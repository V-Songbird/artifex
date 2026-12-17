---
name: artifex
description: "Compiles, simulates, scores, verifies, and exports deterministic JavaScript visuals, 3D solids, plotter SVGs, interactive canvases, and frame-exact MP4 films with offline Web Audio from one seeded .cjs piece to standalone HTML, PNG, SVG, or MP4. Use when building, inspecting, profiling, replaying, or exporting seeded procedural drawings, animations, vector/plotter art, physical-synthesis soundtracks, or interactive canvas pieces. Not for packaging reusable mark libraries (style-pack), standard CRUD UI dashboards, or prompt-to-image diffusion."
argument-hint: "[piece goal — optional seed, size, output format or style pack]"
license: FSL-1.1-ALv2
compatibility: Requires Node 22+ and the full Artifex plugin or repository clone. PNG stills, films, --png strips, flash checks and PNG/MP4 replay draw in installed Microsoft Edge (or Chrome/Chromium); doctor says what this machine can export. Zero npm dependencies; no network access required.
metadata:
  version: "0.5.0"
---

# Artifex

Subject-neutral authoring compiler, runtime engine, and verification toolkit ([subject neutrality](../../docs/knowledge/subject-neutrality.md), [verification limits](../../docs/knowledge/verification-culture.md)). Visual direction, subject matter, palette, and style come solely from the user brief or an explicitly requested [style pack](#named-styles).

## Start here

Export a .cjs piece with `module.exports`. Use literal imports below. In Node load it with `loadExternal` from `tools/piece-input.js`. Run `node "<library root>/tools/cli.js" --help --json` for commands. Use `artifex api <module>` for signatures.

- `artifex edition ./piece.cjs --out v1` keeps editable source, studio and verified artwork locally. Use trusted code. For a still at its original size, use **Copy edition command** in the studio and run it inside `v1`. `--frame N` starts at 1 for timed stills. Revise with `artifex edition ./v1/source/piece.cjs --from v1 --set key=value --out v2`. Open `v2/index.html` to compare. For a loose still use its trusted `./revision.cjs` with `--settings art.svg --set key=value` to keep the frame. `artifex edition --check v1 --expect SHA256` checks a saved receipt hash. `artifex edition --restore v2 --expect SHA256 --out copy.svg` copies the current or previous file by saved artwork or receipt hash. Neither check nor recovery runs piece code.
- `artifex page --player ./piece.cjs` plays standalone. Omit `--player` for studio controls and exports.
- `artifex still ./piece.cjs --check` for PNG or `--out image.svg` for SVG. See [stills, checks, layers](reference/library.md#stills-checks-and-layers).
- `artifex film ./piece.cjs --check` for MP4. Use `artifex inspect ./piece.cjs` for a strip and metrics.

## The contract

Declare `name`, `size: { w, h }` and `draw(surface, state, t, clock)`. Keep draw pure. Use `rng(state.seed)` with stable addresses and `clock.seconds` for motion. Declare params read by each build stage. See [contract](reference/contract.md) and [traps](reference/traps.md).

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
require('artifex/core/play.js') // session, rerun, checkSession, digest, film, cueNode, cueEstimate, renderCues, targetsAt, targetBounds, hitTarget, targetCenter, hitPoint, smallTargets, panelAt, pointerParallax, autoSession, CUE_KINDS, MAX_EVENTS, MAX_TICKS, MIN_TARGET_PX, MAX_TARGETS, MAX_LIVE_CUES
require('artifex/core/stroke-font.js') // text, width, display, metrics, glyph, missing, runCount, faces, KERN, GLYPHS, ascent, descent, leading
require('artifex/core/captions.js') // LATIN_CPS, CJK_CPS, MIN_DURATION, readingTime, wrapCaption, fitCaption, timeCaptions, toVtt, toSrt
require('<library root>/core/render.js') // drawFrame, renderVector, playheads, renderSound, exportShutter (with piece.js's validate and solve)
require('artifex/core/film-scaffold.js') // filmScaffold({ SHOTS: [['first', 4]] }) returns piece fields, optional GROUND(g, state) paints the fixed background. shotDuration(SHOTS) returns seconds
```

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
