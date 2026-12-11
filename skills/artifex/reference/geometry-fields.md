---
type: knowledge
summary: "Technical reference for Artifex geometry, strokes, fields, growth, mesh deformation, 3D solids/SDFs and raster3d."
related_files: ["skills/artifex/SKILL.md", "core/geom.js", "core/mesh.js", "core/spatial.js", "core/clip.js", "core/path.js", "core/field.js", "core/grow.js", "core/deform.js", "core/cast-shadow.js", "core/solid.js", "core/raster3d.js", "docs/apis/geometry.md", "docs/apis/fields.md", "docs/apis/solids.md"]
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

`width` is full width in design units as `(u) => w` (`u` in `[0, 1]` by arc length; resample sparse lines first) or per-point array; `cap` is `'round'` or `'butt'` (`0` tapers); `closed: true` joins loops (`>= 3` pts). `litOutline(pts, width, { minWidth, taper, cap, miterLimit, closed })` passes `(u, { index, point, tangent, normal, length, total })` to `width`, breaking `width <= minWidth` spans into tapered sub-stroke rings without splitting closed loops at `0`. `ribbon` (`core/geom.js`) offsets raw sides; `broadNib`, `pointedNib` and `skeletal` build nib/motif strokes; `bandEdges` returns `{ left, right }`; `pathFrames` samples `{ point, tangent, normal, u, length }`.

## Curves, fields, growth, deformation and 3D

- **Smoothing and fitting (`core/geom.js`).** `chaikin` cuts corners inside the hull; `catmullRom(pts, samples, close, { alpha: 0.5 })` interpolates vertices without cusps on uneven spans. `spline(pts, spacing, { corners, close, alpha })` preserves sharp `corners`; `hobby(pts, { close })` solves curvature-continuous cubics for `bezier`; `fitBezier(pts, tolerance, { corners })` fits cubics to noisy samples:

```js
const { fitBezier, bezier } = require('artifex/core/geom.js');
const samples = Array.from({ length: 40 }, (_, i) => [i * 4, Math.sin(i * 0.2) * 20]);
const clean = bezier(fitBezier(samples, 1.5), 2);
if (clean.length < 2) throw new Error('expected sampled curve');
```

- **Fields, growth and deformation.** `isolines`, `streamlines` (`step < separation / 2`) and bidirectional `evenStreamlines` live in `core/field.js` (`axial: true` for undirected fields). Drive flows with `gradient2` (`worley2`/`turbulence` crease), `gabor` streaks, and `periodic2` at `x * n / T` (integer `n`). Run `core/grow.js` ([growth by rule](../../../docs/apis/grow.md)) and `shapeMesh`/`deformer` (`core/deform.js`, geodesic falloff, paired pins; [shapes bent by pins](../../../docs/apis/deform.md)) in `build`, warping images or `medium.js` sprites via `drawMesh(g, source, restMesh, bent, opt)`.
- **3D solids, SDFs and `raster3d`.** `core/solid.js` builds meshes (`box`, `prism`, `cylinder`, `loft`, `tube` `closed: true`, `clipSolid`, `place` (any `axis`)), `ellipsoid` `hullOutline`, `bvh` rays, `camera` + `outlines`, and CSG (`sdf*`, `marchSdf`, `sdfOutlines` with `{ regions: true }` prepending depth-ordered closed 2D polygons per part/light band; [solids drawn as lines](../../../docs/apis/solids.md)), plus `inflateOutline`/`shadeNormal` (`core/maps.js`). `core/raster3d.js` shades meshes (`solidToMesh`, `sphereMesh`, `createTexture`, `createRenderer` at `g.getTransform().a`; cache renderer at module scope, not `state`; `castShadow: false` on wide grounds; check sweeps with `flashes`). `toGlb(meshes)` (`core/gltf.js`) gives a .glb's bytes: geometry and flat colour, no texture or paint.
- **Cast shadows.** `castShadow(g, surface, outline, { light, depth, reach, alpha, colour, step })` (`core/cast-shadow.js`) marches each outline point along `light` (`light[1] > 0`) to `surface(x)` and fills a band there that bends over relief, gone at `reach`; returns `{ from, to, distance }` ([cast shadows](../../../docs/apis/piece-api.md#cast-shadows)).
