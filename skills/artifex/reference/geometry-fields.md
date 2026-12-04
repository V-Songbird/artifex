---
type: knowledge
summary: "Technical reference for Artifex geometry, strokes, fields, growth, mesh deformation, 3D solids/SDFs and raster3d."
related_files: ["skills/artifex/SKILL.md", "core/geom.js", "core/mesh.js", "core/spatial.js", "core/clip.js", "core/path.js", "core/field.js", "core/grow.js", "core/deform.js", "core/solid.js", "core/raster3d.js", "docs/apis/geometry.md", "docs/apis/fields.md", "docs/apis/solids.md"]
---

# Geometry and fields

Read with [the core skill](../SKILL.md), [geometry](../../../docs/apis/geometry.md), [fields](../../../docs/apis/fields.md) and [solids](../../../docs/apis/solids.md).

## Clipping, booleans, meshes and spatial queries

- **Clipping and booleans.** `clipPolyline` returns an array of subpath runs, never one joined line. `union`, `intersection`, `difference`, `xor` and non-crossing `offset` (`closed: false` for open bands) in `core/clip.js` return outer + opposite-wound hole rings rounded to `1/1000` unit ([polygon booleans and offsets](../../../docs/apis/piece-api.md#polygon-booleans-and-offsets)). Wind rings within one array operand consistently before `union([a, b])`, or pass separate arguments `union(a, b)`.
- **Meshes and spatial queries.** `core/mesh.js` exports `triangulate(outer, holes)`, `delaunay(points)` and `voronoi(points, bounds)`. `core/spatial.js` exports `poissonDisk(R, name, bounds, radius)` (~`0.9 * area / radius²`), `pointIndex(points).within(p, r)` and `innerCircle(outer, holes)`. Bound rejection loops to a fixed `TRIES` count addressed by candidate index.

## Variable-width strokes

Variable-width marks compile to closed polygons via `outline(pts, width, options)` (`core/path.js`), painted with `fill` (`nonzero` rule, never `evenodd` or `stroke`):

```js
const { fill, outline } = require('artifex/core/path.js');
const { resample } = require('artifex/core/geom.js');
fill(g, outline(resample(pts, 2), (u) => 6 * 4 * u * (1 - u)));
```

`width` is full width in design units as `(u) => w` (`u` in `[0, 1]` by arc length; resample sparse lines first) or a per-point array. `cap` is `'round'` or `'butt'` (`width === 0` tapers with no cap); `closed: true` joins seamlessly (`>= 3` distinct points). Invalid counts or widths throw. Use `ribbon(pts, widthAt)` (`core/geom.js`) only for raw left/right offset sides (half-widths thin at turns, no caps). `broadNib`, `pointedNib` and `skeletal` (`core/path.js`) generate calligraphic and motif-warped stroke polygons. `bandEdges(pts, width, { miterLimit, closed })` returns forward `{ left, right }` band edges; `pathFrames(pts, spacing | { spacing, count, close })` samples `{ point, tangent, normal, u, length }`.

## Curves, fields, growth, deformation and 3D

- **Smoothing and fitting (`core/geom.js`).** `chaikin` cuts corners inside the hull; `catmullRom(pts, samples, close, { alpha: 0.5 })` interpolates vertices without cusps on uneven spans. `spline(pts, spacing, { corners, close, alpha })` preserves sharp `corners`; `hobby(pts, { close })` solves curvature-continuous cubics for `bezier`; `fitBezier(pts, tolerance, { corners })` fits cubics to noisy samples:

```js
const { fitBezier, bezier } = require('artifex/core/geom.js');
const samples = Array.from({ length: 40 }, (_, i) => [i * 4, Math.sin(i * 0.2) * 20]);
const clean = bezier(fitBezier(samples, 1.5), 2);
if (clean.length < 2) throw new Error('expected sampled curve');
```

- **Fields, growth and deformation.** `isolines`, `streamlines` (`step < separation / 2`) and seedless bidirectional `evenStreamlines` live in `core/field.js`; pass `axial: true` on undirected orientation fields. Feed smooth flows from `gradient2` (`worley2`/`turbulence` have creases), `gabor` for directional narrowband streaks, and `periodic2` at `x * n / T` (integer `n`) for seamless tiles; compute height-field AO via horizon sweeps rather than Laplacians. Run `core/grow.js` ([growth by rule](../../../docs/apis/grow.md)) and `shapeMesh`/`deformer` (`core/deform.js`, geodesic falloff, paired orientation pins; [shapes bent by pins](../../../docs/apis/deform.md)) in `build`.
- **3D solids, SDFs and `raster3d`.** `core/solid.js` builds meshes (`box`, `prism`, `cylinder`, `loft`, `tube` with Bishop-framed `closed: true`, `clipSolid`), exact `ellipsoid` `hullOutline`, `bvh` rays, hidden-line `camera` + `outlines`, and implicit CSG (`sdf*`, `marchSdf`, `sdfOutlines`; [solids drawn as lines](../../../docs/apis/solids.md)). Raster-only `core/raster3d.js` shades textured/shadowed meshes (`solidToMesh`, `sphereMesh`, `createTexture`, `createRenderer` scaled by `g.getTransform().a`; cache one renderer at module scope, not `state`, or pooled films use one thread; pass `castShadow: false` on wide grounds to keep shadow maps tight; check fast sweeps with `flashes`).
