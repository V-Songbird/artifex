---
type: api_spec
summary: "Defines core/deform.js: a filled outline meshed once and bent each frame by a few pins, every small piece keeping its form; read when a drawn shape must bend, sway or squash without bones."
related_files: ["core/deform.js", "core/mesh.js", "core/geom.js", "core/armature.js", "tests/deform.test.js", "skills/artifex/reference/geometry-fields.md"]
---

# Shapes bent by pins

Import helpers from `core/deform.js`. A hinged figure bends only at its joints. A painted shape, such as a leaf, a sleeve, a tail or a whole body drawn as one outline, should bend along its length. Mesh the outline once, pin a few of its points, move the pins by the playhead, and the rest of the shape follows: each small piece turns as it must but keeps its size and form as nearly as it can, after Sorkine and Alexa (2007).

| Function | Returns |
| --- | --- |
| `shapeMesh(outline, spacing, opts)` | A mesh for a filled outline, a ring of `[x, y]` points with the closing point not repeated: `{ points, triangles, outline, holes }`. Without `holes` it is the 0.1.0 mesh: the edge resampled every `spacing` units, points `spacing` apart inside, and `holes` is `[]`. With `holes` (interior rings, passed as `opts.holes` or directly as an array of rings; `[]` for none) every ring edge is subdivided to at most `spacing` units keeping exact corners, interior points fill the domain outside every hole, and constrained boundary recovery prevents triangles from bridging narrow concave air gaps or holes; pass `{ holes: [] }` for that gap-safe mesh on an outline with none. `outline` and each entry of `holes` list edge point indices in order. |
| `deformer(mesh)` | A function `bend(pins, opt)` for that mesh. |
| `riders(mesh, places)` | A function `ride(bent)` that ties `places`, `[x, y]` points on the rest shape, to the mesh: for each place it gives `{ x, y, turn, scale }` on the bent mesh, where it now lies, how far its piece of the shape has turned, in radians, and how much that piece has grown or shrunk. A place outside every triangle rides the nearest one. |
| `drawMesh(g, source, restMesh, points, opt)` | Warps a raster `source` (a solved `state.images.<name>`, `{ w, h, channels, data }`, or an `OffscreenCanvas`/`HTMLCanvasElement` such as a `sprite` painted with `core/medium.js`) across `restMesh` (`{ points, triangles }`) to deformed `points` with zero interior triangle seams (exact top-left edge ownership, half-pixel analytical outer-boundary AA, straight-alpha-weighted bilinear filtering). `opt.box` (`[x, y, w, h]`, default `[0, 0, source.w, source.h]`) or per-vertex `opt.uvs` maps rest coordinates onto `source`, `opt.alpha` scales opacity in `[0, 1]`, and `opt.filter` selects `'bilinear'` (default) or `'nearest'` (`opt.smoothing` boolean alias). Refuses `VectorSurface` by name; guard behind `if (g.canvas)` when `outputs` includes `'vector'`. |
| `squashStretch(points, { pivot, axis, stretch })` | New points, all `[x, y]` or all `[x, y, z]`, scaled by `stretch` along `axis` through `pivot` and shrunk across it so the shape keeps its size: by `1 / stretch` in 2D, which keeps area, and by `1 / sqrt(stretch)` on both cross axes in 3D, which keeps volume. `stretch` above 1 stretches and below 1 squashes. `pivot` defaults to the origin and `axis` to `[0, 1]` or `[0, 1, 0]`, down the picture. |

`bend(pins, opt)` takes `pins`, a list of `[index, [x, y], falloff?]` that puts mesh point `index` at `[x, y]`, and returns every point's new place in the mesh's order. `opt.rounds` (default 8, from 1 to 200) is how many times the pieces are turned and the points moved; a large bend needs more. `opt.falloff` (positive distance, or per-pin `falloff`) bounds how far a pin's pull reaches before easing smoothly back into the rest shape, measured along triangle-graph shortest paths when `opt.distance` is `'geodesic'` (the default) or straight-line rest distance when `'euclidean'`. Because geodesic distance walks through the mesh's triangles rather than across empty space, pulling one lip, jaw or finger does not drag an opposite edge across a concave air gap or interior hole. Without any falloff, distance is never measured and the bend is exactly the 0.1.0 one; entries after a pin's third are ignored. Pins are held exactly. With no pin the rest shape comes back; with one pin and no `falloff`, the shape moves whole.

It is frame-pure: each call starts from the rest shape, so a frame depends on its own pins alone and a film replays exactly. The bent outline is `mesh.outline.map((i) => bent[i])`, to fill and stroke as any path, on a canvas or in an SVG. The triangles carry anything else that must ride the shape: a texture, a pattern, marks placed inside it.

```js
const { shapeMesh, deformer } = require('artifex/core/deform.js');
// in a build stage: the mesh and its deformer, made once
s.mesh = shapeMesh(outline, 12);
s.bend = deformer(s.mesh);
// in draw: pins from the playhead
const bent = s.bend([[s.foot, s.mesh.points[s.foot]], [s.tip, [tipX(t), tipY(t)]]]);
g.beginPath();
s.mesh.outline.forEach((i, k) => (k ? g.lineTo(...bent[i]) : g.moveTo(...bent[i])));
g.closePath();
g.fill();
```

Marks painted on the shape ride it through `riders`: place each mark once on the rest shape, give it its length, lean and colour from `R` by its index, and in every frame draw it at `ride(bent)[i]`, turned by `turn` and sized by `scale`. The mark keeps its spot on the thing, so a painted film neither swims nor is painted afresh each frame.

Pick a pin's index as the mesh point nearest a place on the rest shape. Two pins close together hold a direction as well as a place, as a foot planted on the ground does. A single pin dragged far crumples the mesh beside it; pin a second point near it, or spread the pull over two pins.

The cost of one bend grows with the points times `rounds`. A smaller `spacing` bends more smoothly and costs more.

## Pins carried by bones

A painted outline can follow a [depth armature](piece-api.md#depth-armature) without bone weights. Each bone carries a few pins inside its own length, and the bend fills the rest. That makes the bones rigid and lets the outline bend at the joints. The same split works in skinning tools, where a handle's points take the handle's motion and an energy shapes the rest (Jacobson, *Skinning*, SIGGRAPH course 2014), and in puppet tools that leave a gap between rigid sticks so the shape bends there.

- **Pins sit inside the bone, never on the joint.** Leave a gap at each end of a bone, so the mesh around the joint is free to fold. A gap of about the limb's width over the bone's length is a starting value, judged on a proof. Pins on the joint itself pinch the inner side of the bend.
- **Carry each pin in its bone's frame.** Store each pin's place on the rest pose as a share along the bone and an offset across it. Each frame, put it at the same share along the posed bone, and scale the offset by the bone's projected width. A bone turned toward the viewer then shortens, and the outline shortens with it.
- **Pins on the joints alone do not hold the bones.** Three pins at the root, the joint and the end bend each bone like a hose, since nothing holds it straight between them.
- **A tight bend folds the inner side.** Past about 100°, the inside of the joint must overlap itself in any rig. Paint that side as a crease or as one part over the other rather than stretching it (see [motion and armature](../../skills/artifex/reference/contract.md#motion-and-armature)).

```js
const { pose, project } = require('artifex/core/armature.js');
const { shapeMesh, deformer } = require('artifex/core/deform.js');

// A bone in the picture: its start, its direction, its side and its length.
function frame(g) {
  const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], len = Math.hypot(dx, dy);
  return { a: g.a, u: [dx / len, dy / len], n: [-dy / len, dx / len], len, k: (g.scale[0] + g.scale[1]) / 2 };
}

// in a build stage: the outline is drawn around the rest pose's projected bones
s.mesh = shapeMesh(outline, 6);
s.bend = deformer(s.mesh);
const rest = project(pose(root, base, restSegments)).segments;
s.carried = [];
rest.forEach((g, bone) => {
  const f = frame(g), gap = 0.3;
  for (let t = gap; t <= 1 - gap + 1e-9; t += 0.1) {
    const q = [f.a[0] + f.u[0] * t * f.len, f.a[1] + f.u[1] * t * f.len];
    let i = 0;
    s.mesh.points.forEach((p, j) => { if (Math.hypot(p[0] - q[0], p[1] - q[1]) < Math.hypot(s.mesh.points[i][0] - q[0], s.mesh.points[i][1] - q[1])) i = j; });
    const rx = s.mesh.points[i][0] - f.a[0], ry = s.mesh.points[i][1] - f.a[1];
    s.carried.push({ i, bone, t: (rx * f.u[0] + ry * f.u[1]) / f.len, d: (rx * f.n[0] + ry * f.n[1]) / f.k });
  }
});

// in draw: the same chain posed by the playhead
const now = project(pose(root, base, segmentsAt(t))).segments;
const pins = s.carried.map(({ i, bone, t, d }) => {
  const f = frame(now[bone]);
  return [i, [f.a[0] + f.u[0] * t * f.len + f.n[0] * d * f.k, f.a[1] + f.u[1] * t * f.len + f.n[1] * d * f.k]];
});
const bent = s.bend(pins, { rounds: 24 });
```

Keep the view, `focal` and `centre` the same for the rest pose and every frame, so the rest pose's picture matches the outline. On a mesh of about 240 points, with 10 pins and 24 rounds, one bend took about 9 ms in Node.

Run `node --test tests/deform.test.js` for the mesh, rest, whole moves, turns, bends and refusals.
