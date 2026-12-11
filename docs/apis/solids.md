---
type: api_spec
summary: "Defines core/solid.js: solids modelled once (boxes, prisms, cylinders, lofts, holonomy-closed tubes and planar cutaways), perspective and orthographic/axonometric cameras, hidden-line outlines, exact ellipsoid and convex-hull outlines, BVH ray queries, and signed distance solids with hierarchical interval pruning and smooth 2D contours, suggestive contours and curvature hatching, and core/gltf.js writing rendered meshes as a .glb model file; read when a piece must draw a 3D object from a chosen angle."
related_files: ["core/solid.js", "core/mesh.js", "core/geom.js", "core/field.js", "core/clip.js", "core/delaunator.js", "core/gltf.js", "tests/solid.test.js", "tests/gltf.test.js", "skills/artifex/reference/geometry-fields.md"]
---

# Solids drawn as lines

Import helpers from `core/solid.js`. A piece models an object once, in a space where z is up, picks a perspective or orthographic camera, and gets back paths in the picture for its own marks to draw: a pen, a pencil, ink, any style. Turn the camera and the same model gives another drawing. Nothing is filled or shaded here, but [rays](#rays) cast at the same solids tell a piece how much light or sky reaches a point, for it to tone as it likes; for pixels lit by rays through signed distances, see the `render-3d` style.

## Solids

| Function | Returns |
| --- | --- |
| `box(size, at)` | A box of `size` `[w, d, h]` whose low corner is `at` (default the origin). |
| `prism(ring, z0, z1)` | A ring of `[x, y]` points raised from `z0` to `z1`; with one height, from 0 to it. Any outline, hollows in its edge included. |
| `cylinder(r, h, opt)` | A cylinder standing on `opt.at` (default the origin), or a cone cut short when `opt.top` (default `r`) differs from `r`. `opt.sides` (default 24, from 3 to 720) flat faces count as one curved surface. |
| `loft(rings, opt)` | A solid from sections: rings of `[x, y, z]` points, each with the same number of points, joined in order, the first and last ring as its ends. Wind every ring counter-clockwise seen from the last ring's side. `opt.smooth: true` marks the sides as one curved surface. |
| `tube(points, radius, opt)` | A solid swept along a 3D polyline `points` (`[x, y, z]`) using Bishop parallel transport, with `radius` a positive number or `(u, i) => r` evaluated at arc-length fraction `u` in `[0, 1]` and station index `i`. Options: `sides` (default 16, from 3 to 720), `closed` (default `false`; drops a repeated closing point and cancels accumulated holonomy uniformly by arc length so closed 3D curves weld with zero seam twist and zero boundary edges), `caps` (default `!closed`), and `smooth` (default `true`). |
| `place(solid, opt)` | The solid turned by `opt.turn` radians about `opt.axis` (default the z axis, `[0, 0, 1]`; any direction of length over 0, right-handed) through `opt.about`, then moved by `opt.move`. A new solid that shares the faces, so a part built once can be posed in every frame; nest calls to turn about one axis, then another. |
| `clipSolid(solid, plane, opt)` | The part of `solid` in the half-space behind `plane`, either `{ point, normal }` (`dot(p - point, normal) <= 0`) or `[nx, ny, nz, d]` (`dot(n, p) + d <= 0`). Welds split vertices along edges so side faces and caps share indices. With `opt.cap: true` (default), closes the cut with outward-facing cap faces (normal `+unit(normal)`), including multi-loop and holed cross-sections; `opt.cap: false` leaves an open shell. Returns a copy when wholly inside and `{ points: [], faces: [] }` when wholly outside. |

A solid is `{ points, faces }`: plain data, so a piece may build one of its own, each face `{ ring, soft }` a ring of point indices wound counter-clockwise seen from outside.

## Camera

`camera({ eye, target, lens, frame, preset, fit, scale, margin })` looks from `eye` at `target`, z up, onto `frame` (`[x, y, w, h]` in design units) with `target` at its middle. A camera cannot look straight up or down.

- **Perspective** (default): `lens` (default `50`) is the focal length for a frame 36 wide (24 is wide, 100 is long). `project(p)` gives `[x, y, depth]` with depth the distance in front of `eye`, and `matrix` times `[p, 1]` gives `[x * depth, y * depth, depth]`. `fit` and `scale` are orthographic-only and are refused with a finite `lens`.
- **Orthographic**: pass `lens: Infinity` or `lens: 'ortho'`. Parallel edges project with zero perspective skew, `project(p)` gives `[cx + scale * dot(v, right), cy - scale * dot(v, up), dot(v, fwd)]`, and `matrix` times `[p, 1]` gives `[x, y, 1]`. `scale` sets design units per world unit directly; if omitted, `fit` computes it with `margin` (default `0.1`, from `0` to under `0.5`), or it defaults to `(50 / 36 * frame[2]) / |target - eye|` so the target matches a 50 mm lens.
- **Axonometric presets**: `preset: 'isometric'` (azimuth 45 degrees, elevation `atan(1 / sqrt(2))`; equal x, y and z axis lengths `sqrt(2 / 3) * scale` at 120-degree separation) or `preset: 'dimetric'` (azimuth 45 degrees, elevation 30 degrees; equal x and y axes at a 2:1 horizontal screen slope). When `preset` is set and `lens` is omitted, `lens` defaults to `Infinity`; when `eye` is omitted, `target` comes from `fit` (or `[0, 0, 0]`) and `eye` sits along the preset direction ahead of the subject.
- **Framing with `fit`** (orthographic only): accepts a solid, a non-empty list of solids or `[x, y, z]` points, `{ min, max }` bounds, or a positive bounding radius number. When `fit` is used, `marchSdf` and `sdfOutlines` automatically extend their default `far` beyond `100` when needed to cover the fitted subject.

Returns `{ eye, project, matrix }`. All downstream helpers (`outlines`, `hullOutline`, `marchSdf` and `sdfOutlines`) support both perspective and orthographic cameras; `outlines`, `marchSdf` and `sdfOutlines` clip at the eye plane (`depth > 0`) in both modes.

## Lines

`outlines(solids, cam, opt)` returns the lines a drawing shows, as paths `{ kind, points, depth, hidden }`:

| Kind | Where |
| --- | --- |
| `'silhouette'` | Where a surface turns away from the eye: an object's outline, and the two sides of a cylinder. |
| `'crease'` | Where two faces that both show meet at more than `opt.crease` degrees (default 20). The facets of a curved surface never crease among themselves. |
| `'boundary'` | Where a surface ends, on a solid that is not closed. |

`points` are `[x, y]` in the picture, joined end to end where lines of one kind meet. `depth` is the path's mean distance from the eye, so a piece can draw nearer lines heavier. Each line is cut where a nearer face hides it: it is tested every `opt.step` design units (default 2), which is also the least a hidden stretch can be. With `opt.hidden: true` the hidden stretches come back too, marked `hidden: true`, for a drawing that dashes them.

Limits: where two solids pass through each other, the line they meet along is not found, so let solids touch or stand apart. The work grows with the number of faces times the length of the lines over `step`; a model of a few hundred faces is quick, and a still or a build stage is the place for a larger one.

```js
const { box, cylinder, camera, outlines } = require('artifex/core/solid.js');
const solids = [box([4, 2, 1]), cylinder(0.4, 2, { at: [1, 1, 1] })];
const cam = camera({ eye: [9, -7, 5], target: [2, 1, 1], frame: [0, 0, 1200, 800] });
for (const path of outlines(solids, cam)) {
  g.lineWidth = path.kind === 'silhouette' ? 3 : 1.5;
  g.beginPath();
  path.points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
}
```

## Smooth parts

Faceted solids show their facets' turns; a rounded form needs its exact outline instead. `ellipsoid(at, axes)` is the points `at + A s` with `|s| = 1`, where the columns of `A` are `axes`: three lengths `[a, b, c]` along x, y and z, or three `[x, y, z]` semi-axes, which need not be at right angles but must not lie in one plane. A sphere is `[r, r, r]`. It returns plain data, `{ at, axes }`, with `axes` as three vectors; it is not a solid for `outlines`.

`hullOutline(parts, cam, opt)` returns the outline in the picture of the smallest convex body that holds every ellipsoid in `parts`. One ellipsoid gives its own outline. Two spheres give the outline of both and the surface between them, a cone with rounded ends; more parts give the hull of all. The outline is exact up to sampling: each ellipsoid's outline comes from its dual conic through `cam.matrix`, so under a perspective camera an off-axis sphere comes out as an ellipse, and under an orthographic camera any sphere comes out as a circle of radius `scale * r`. Its points lie on the true outline, no further apart than `opt.step` design units (default 2) round each ellipsoid, and at most 4096 for one. It returns a ring of `[x, y]` points, the closing point not repeated, wound as `union` from `core/clip.js` winds its outer rings. Under a perspective camera it returns `null` when any part reaches the eye's plane or behind it, the eye inside included, because the outline is then no closed curve; an orthographic camera has no eye-plane singularity.

A form made of several parts is several hulls united: `union(rings)` merges them into one outline, since they all wind one way and their overlaps add rather than cancel. `offset(offset(merged, k, { join: 'round' }), -k, { join: 'round' })` rounds the creases where parts meet into fillets of radius about `k`.

Limits: nothing here hides or is hidden. A part behind another, or behind a solid from `outlines`, is still drawn whole, and a part's lines inside the united outline are the piece's to draw or leave out. The hull is convex, so a form that narrows between two wider ends is two hulls united, not one.

```js
const { ellipsoid, hullOutline, camera } = require('artifex/core/solid.js');
const { union, offset } = require('artifex/core/clip.js');
const cam = camera({ eye: [8, -10, 4], target: [0, 0, 1], frame: [0, 0, 1200, 800] });
const a = ellipsoid([0, 0, 1], [1, 1, 1]), b = ellipsoid([2.5, 0, 1.5], [0.5, 0.5, 0.5]);
const c = ellipsoid([-1.5, 0, 0.6], [[0.8, 0, 0.3], [0, 0.6, 0], [-0.2, 0, 0.5]]);
const rings = [hullOutline([a, b], cam), hullOutline([c], cam)].filter(Boolean);
const shape = offset(offset(union(rings), 6, { join: 'round' }), -6, { join: 'round' });
```

## Rays

`bvh(solids)` sorts the faces of `solids` into a tree of boxes, once, so that each ray tests the few faces near its path, not all of them. Build it again when the solids move. It returns `{ bounds, intersect, occluded, ao, softShadow }`; `bounds` is `{ min, max }` round every face, or `null` for no faces.

| Function | Returns |
| --- | --- |
| `intersect(origin, dir, near, far)` | The first face the ray from `origin` along `dir` meets between `near` (default `1e-6`) and `far` (default `Infinity`), as `{ t, point, normal, solid, face }`, or `null`. `t` is the distance along `dir`, made unit length; `normal` is the face's flat outward normal; `solid` and `face` are indices into `solids` and its `faces`. |
| `occluded(origin, dir, near, far)` | Whether any face lies on the ray between `near` and `far`: quicker than `intersect` when the answer is all a piece needs, such as whether a point sees the sun. |
| `ao(point, normal, R, id, opt)` | How open the sky is over `point` on a surface facing `normal`, from 0 (closed in) to 1 (nothing above within `opt.radius`, default 1): the share of `opt.samples` rays (default 16, from 1 to 64), spread over the half sphere as light falls on a matt surface, that reach `opt.radius` without meeting a face. |
| `softShadow(point, normal, toLight, R, id, opt)` | How much of a light in direction `toLight` reaches `point`, from 0 to 1: the share of `opt.samples` rays (default 8, from 1 to 64), aimed within `opt.spread` (default 0.05, about the tangent of the light's angular radius) of it, that meet no face before `opt.far` (default `Infinity`). A `spread` of 0 is a hard shadow. |

`ao` and `softShadow` take their directions from `R`, the piece's random source, under the entity names `'bvh-ao'` and `'bvh-shadow'`, and `id`, a whole number from 0 to 2^25 - 1 that keeps each point's directions its own: give each point you sample its own `id`, and the same seed gives the same tone. Both nudge `point` `1e-4` along `normal` so that the surface does not shadow itself; `near`, `far`, `radius` and the nudge are in the model's own units, so a model far larger or smaller than a few units wide should set them to match.

A face counts from either side: a ray from inside a solid meets the face it leaves by. A face's normal is the flat one of its plane, the same for every point on it, even on a cylinder's curved side. A face of more than four points is cut along its own outline, so the hollow of a prism's ring is open, as in `outlines`; a face of four points is split along one diagonal, so keep four-point faces convex.

The camera gives no ray through a pixel, so cast from the points a piece already has: a face's middle, the points along an outline, the eye.

```js
const { box, cylinder, bvh } = require('artifex/core/solid.js');
const { rng } = require('artifex/core/rand.js');
const solids = [box([10, 10, 0.2], [-5, -5, -0.2]), box([2, 2, 3]), cylinder(0.6, 2, { at: [4, 3, 0] })];
const rays = bvh(solids), sun = [-0.4, -0.6, 0.7], R = rng(7);
// The ground's tone at a point: dark in a shadow, darker where the sky is closed in.
const tone = (p, i) => 0.3 + 0.7 * rays.softShadow(p, [0, 0, 1], sun, R, i) * rays.ao(p, [0, 0, 1], R, i, { radius: 3 });
```

Limits: everything here is a test of whole rays against flat faces; nothing is lit, coloured or drawn. The tones come from samples, so they are noisy at a few samples and smooth only at many: average neighbouring points or take more samples for a still.

## Signed distance solids

Curved forms that blend, hollow out or occlude each other are modelled as signed distance functions (SDFs): `(x, y, z) => d`, where `d < 0` is inside, `d = 0` is the surface and `d > 0` is outside. Every built-in SDF helper returns a callable function carrying `.interval(x0, x1, y0, y1, z0, z1)` and `.prune(...)` for hierarchical bounds pruning; plain custom `(x, y, z) => d` functions also work with Lipschitz bounds (`opt.lipschitz`, default `1`).

| Function | Returns |
| --- | --- |
| `sdfSphere(r, at)` | A sphere SDF of radius `r` centred at `at` (default the origin). |
| `sdfBox(size, at, opt)` | A box SDF of `size` `[w, d, h]` with low corner `at` (default the origin) and optional edge radius `opt.round` (default `0`). |
| `sdfCapsule(a, b, r0, r1)` | A capsule or tapered round-cone SDF from `[x, y, z]` point `a` to `b` with end radii `r0` and `r1` (default `r0`). Accepts posed `core/armature.js` segment endpoints and radii directly. |
| `sdfTorus(major, minor, at)` | A torus SDF in the xy plane centred at `at` (default the origin), with ring radius `major` and tube radius `minor`. |
| `sdfPlace(field, opt)` | `field` turned by `opt.turn` radians about z through `opt.about`, uniformly scaled by `opt.scale` (default `1`), and moved by `opt.move`, preserving signed distance and interval bounds. |
| `sdfSmooth(parts, opt)` | Combines `parts` with hard (`k = 0`) or polynomial C1 smooth (`k > 0`) boolean `op`: `'union'` (default), `'intersect'`, or `'subtract'` (first minus rest). `opt` may be a number `k` or `{ k, op, lipschitz }`. Prunes inactive branches over any 3D box. |
| `marchSdf(field, cam, opt)` | Sphere-traces `field` from `cam` over `opt.w` × `opt.h` (default `cam`'s frame size) between `opt.near` (`1e-3`) and `opt.far` (`100`), with hit tolerance `opt.eps` (`1e-3`), `opt.maxSteps` (`96`), `opt.lipschitz` (`1`), coarse tile size `opt.tile` (`32`), and `opt.prune` (default `true`, hierarchical frustum-tile and depth-interval pruning). Returns `{ w, h, hit, depth, normal, stats }`. |
| `sdfOutlines(field, cam, opt)` | Extracts smooth-SDF 2D paths `{ kind, points, depth, hidden: false }` from `cam` at grid spacing `opt.step` (default `2`): when `opt.regions` is `true` or `{ light, bands, parts, minArea }` (`bands` `1..16`, default `3`; optional `parts` entries as SDF functions or `{ name, field \| sdf }`), prepends back-to-front depth-ordered closed 2D region polygons `{ kind: 'region', points, holes, depth, normal, tone, band, part, hidden: false }` per part and quantized light plane, followed by occluded silhouettes refined by ray-grazing bisection (`'silhouette'`), DeCarlo suggestive contours (`'suggestive'`, enabled by default; `false` disables or pass a non-negative derivative threshold, default `0.08`), and optional principal-curvature hatching (`'hatch'`, when `opt.hatch` is `true` or `{ spacing, light, maxTone, crossTone, direction, minLength }`). |

```js
const { sdfSphere, sdfTorus, sdfSmooth, camera, sdfOutlines } = require('artifex/core/solid.js');
const form = sdfSmooth([sdfTorus(1.8, 0.55, [0, 0, 1]), sdfSphere(0.9, [0, 0, 1.3])], 0.3);
const cam = camera({ eye: [6, -8, 4.5], target: [0, 0, 1], frame: [0, 0, 1200, 800] });
const paths = sdfOutlines(form, cam, { step: 3, hatch: { spacing: 10, light: [-0.4, -0.6, 0.7] } });
```

Limits: `marchSdf` and `sdfOutlines` assume a valid `lipschitz`-bounded SDF (exact SDFs have `lipschitz = 1`). Sharp creases smaller than `step` or features narrower than the sampling grid can be missed until `step` is reduced.

## Model files

`toGlb(meshes)` in [`core/gltf.js`](../../core/gltf.js) returns the bytes of a binary glTF 2.0 file (`.glb`) holding `meshes` from `solidToMesh` and `sphereMesh` of [`core/raster3d.js`](piece-api.md): for each mesh, its triangles with their normals and texture coordinates, and one material with its `color` as the base colour, its `metallic` (0 when unset) and its `doubleSided`. The points are written as the mesh holds them, under a root node that turns z up into the y up glTF expects. A mesh with no triangles is left out; a list with no triangles at all is refused. The same meshes give the same bytes. It writes no file, so a Node script saves the bytes itself.

What the file carries is bare geometry and a flat colour, not the picture: textures, specular light, shadows and every mark, medium or finish painted over the pixels stay behind. Nothing here checks that a mesh is closed or could be printed. A model built for one camera may have no back, open shells or solids that pass through each other, and the file keeps them so. There is no animation, skinning or vertex welding: a pose solved per frame is one file per frame.

A piece may build some meshes in `build` and others in `draw` without storing them, so the full scene at one time is the list it passes to `render`. Capture that list from a Node script, wrapping `createRenderer` before the piece is loaded:

```js
const fs = require('node:fs');
const raster3d = require('<library root>/core/raster3d.js');
const { toGlb } = require('<library root>/core/gltf.js');
const make = raster3d.createRenderer;
let seen = null;
raster3d.createRenderer = (...a) => { const r = make(...a), render = r.render; r.render = (meshes, ...rest) => ((seen = meshes), render(meshes, ...rest)); return r; };
// Load the piece now and draw the frame wanted with drawFrame of core/render.js, then:
fs.writeFileSync('out/model.glb', toGlb(seen));
```

Run `node --test tests/gltf.test.js` for a box and a sphere read back by a reader of its own (header, chunk lengths, vertex counts, every point, normal and coordinate, bounds, materials, the root turn), identical bytes from two runs, empty meshes and the refusals. The tests do not establish how any viewer shows the file.

Run `node --test tests/solid.test.js` for perspective and orthographic/axonometric cameras, `tube` holonomy closure, `clipSolid` cutaways, the edge kinds, hiding, the smooth outlines against analytic circles and ellipses and against sampled surfaces, rays against a test of every face, open sky against an open floor, a wall and a closed box, SDF interval pruning, smooth-SDF silhouettes, suggestive contours, curvature hatching, and the refusals. The tests do not establish that a drawing reads well.
