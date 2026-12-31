---
type: knowledge
summary: "Reference for artifex/styles/render.js, a path tracer for 3D scenes: solids, matter, lamps of a real size, bounced light, glass, a lens with a focus, tracing on the processor or the graphics card, and the masks and depths it gives for painting over; read when a piece needs 3D lit as light behaves rather than drawn in milliseconds."
related_files: ["skills/artifex/styles/render.js", "skills/artifex/styles/render-gpu.js", "skills/artifex/styles/catalog.md", "skills/artifex/styles/paint.md", "tests/scene-render.test.js", "tests/scene-card.test.js"]
---

# Building in 3D: `artifex/styles/render.js`

A path tracer: solids, lamps of a real size with soft shadows, light that bounces from one thing to another, gloss, glass, and a lens with a focus. The light is computed in memory, in seconds a picture for a few solids and minutes for a full scene with glass, and shown as pixels, so it has no SVG. Shapes, colours, light and camera all come from the piece.

[`core/raster3d.js`](../../../docs/apis/piece-api.md#filled-solids) draws filled 3D in milliseconds a frame, lit by one sun and a sky, with no bounced light, glass or lens: it suits live pages and long films. This module suits a still, or a short film whose frames may take seconds each.

x runs right, y away from the eye, **z up**; angles are radians; any unit of length will do. `node "<library root>/tools/api.js" styles/render` lists the exports, and `styles/render stage` prints every call with its options and defaults (`render` alone is `core/render.js`).

## In a piece

Trace in a `build` stage, develop the light into a [sheet](paint.md) and show it:

```js
'use strict';
const { show } = require('artifex/core/image.js');
const { sheet } = require('artifex/styles/paint.js');
const { stage, box, lathe, ball } = require('artifex/styles/render.js');
const W = 600, H = 400;
module.exports = {
  name: 'scene-example', size: { w: W, h: H }, seed: 1, time: null, outputs: ['raster'],
  build: [['picture', (state) => {
    const scene = stage({ seed: state.seed, sky: { top: '#b8c4d0', horizon: '#e6e6e6', ground: '#707070', power: 0.4 } });
    scene.add(box([6, 6, 0.1]), { colour: '#9a9a94', rough: 0.8 }, { at: [0, 0, -0.05] });
    scene.add(lathe([[0, 0], [0.5, 0], [0.6, 0.4], [0.3, 1]]), { colour: '#5d7f8c', rough: 0.3, name: 'turned' }, { at: [-0.5, 0, 0] });
    scene.add(ball(0.35), { colour: '#a0705a' }, { at: [0.6, -0.2, 0.35] });
    scene.lamp({ at: [-2, -2.5, 3], radius: 0.5, power: 9, name: 'lamp' });
    const shot = scene.shoot(W, H, { eye: [0, -5, 1.8], target: [0, 0, 0.45], lens: 30, samples: 16, gpu: 300 });
    state.picture = sheet(W, H, { seed: state.seed, ground: shot.develop({ exposure: 1, back: '#c9cdd0' }) }).image();
  }, []]],
  draw(g, state) { show(g, state.picture, 0, 0, W, H); },
};
```

The size given to `shoot` is the detail of the picture; `--scale` on the still command enlarges its pixels and adds none.

## Shapes

All stand round their own origin, except `lathe`, `tube`, `terrain`, `clay` and `blob`, which keep the places you give.

| Call | What it makes |
| --- | --- |
| `box([x, y, z], { round })` | A box, its edges rounded by `round`. |
| `ball(radius or [x, y, z])` | A sphere or an ellipsoid. |
| `hewn([x, y, z], { cuts, deep, round, seed })` | A lump with flat faces. `cuts` is how many, or a list of planes `[nx, ny, nz, d]`. Counted cuts touch the ellipsoid that fills the box, or go up to `deep` of the way in from there, so they take the corners off even at `deep` 0. |
| `lathe([[radius, z], ...])` | An outline turned round z. Corners stay sharp; for a smooth profile pass the places through `spline` of `core/geom.js`. |
| `slab(outline, thick, { round, holes })` | A flat outline with thickness, lying in x, y; `turn: [Math.PI / 2, 0, 0]` stands it up. |
| `cushion(outline, thick, { rise, sharp })` | An outline swollen from its edge; `sharp` 0 is round, 1 a seam. |
| `tube(line, radius, { sides, open, closed })` | A round bar along places; `radius` may be a list or `(u) => r`. |
| `terrain((x, y) => z, [x0, y0, x1, y1], [across, deep])` | The surface of a height. |
| `clay({ melt })` | Parts that melt into one skin, below. |
| `blob((x, y, z) => distance, { span, step })` | Any solid written as a distance; it takes the `sdf...` functions of `core/solid.js`. |
| `join([[shape, place], ...])`, `scatter(shape, places)` | Many shapes as one. |

A place is `{ at: [x, y, z], turn: [x, y, z], scale: k or [x, y, z] }`, given as the third argument of `scene.add(shape, matter, place)`. `scene.group(place)` returns a handle with its own `add`, `group`, `lamp` and `at([x, y, z])`, which says where one of its places is in the scene; all it holds moves, turns and grows with it. A group's `scale` takes one number; `[x, y, z]` is for a part.

`clay` models soft forms:

```js
const c = clay({ melt: 0.08 });
c.ball([0, 0, 1], [0.5, 0.45, 0.6], { colour: '#8c9aa0' }).limb([[0.4, 0, 1.2], [0.7, -0.1, 0.8]], [0.15, 0.09], { colour: '#8c9aa0' });
c.ball([0, -0.42, 1.05], 0.1, { cut: true, melt: 0.04 });
scene.add(c.skin({ step: 0.015 }), { rough: 0.7 });
```

Its parts are `ball(at, radius or [x, y, z])`, `limb(line, radii)`, `block(at, size, { round })`, `disc(at, radius, height, { round })` and `ring(at, radius, thick)`, each with `{ turn, melt, colour, cut }`. `melt` is how far a part flows into those before it, in scene units, and `cut` takes it away. `step` is the size of the smallest detail; halving it takes about eight times the work.

## Matter

`{ colour, rough, gloss, coat, metal, glow, bump, through, clear, name }`

- `colour` is `'#rrggbb'`, `[r, g, b]` or `(place, facing, tint, world) => colour`, with `place` and `facing` in the shape's own measures and `world` its place in the scene. `noiseAt(seed, { size, octaves })(x, y, z)` gives -1 to 1 to vary it by.
- `rough` runs from 0, a mirror, to 1; it is 0.6 unless set, or 0.12 on something `clear`. `gloss`, 0 to 1 and 0.04 unless set, is how much the surface reflects straight on, and `metal: 1` tints that reflection with `colour`. `rough` and `gloss` also take a function with the arguments of `colour`, so one part can be dull in one place and shine in another.
- `coat`, 0 to 1 or `{ amount, rough }`, is a clear varnish over all of that: it lies smooth over the relief and reflects what stands near, while the matter below keeps its own `rough`. Its own is 0.12 unless set.
- `bump: (x, y, z) => height`, in scene units, gives fine relief without more triangles.
- `glow`, a colour or `{ colour, power }`, shines by itself. It lights other things only where a bounced path finds it, which is noisy; a `lamp` is aimed at from everywhere.
- `through`, 0 to 1, lets light pass a thin thing. `clear` bends what is seen through a closed shape: 1.5 is glass, 1.33 water; `colour` tints it and the light that leaves it, so glass of a strong colour throws a shadow of that colour, nearly white glass a pale one, and a part that is not `clear` a dark one. A filled vessel is two shapes, the vessel and what it holds.
- `name` is what `shot.mask(name)` finds.

## Light

- `scene.lamp({ at, radius, colour, power, seen, name })`: `power` is how bright it makes a white surface one unit away, and falls with the square of the distance. The larger `radius` is against the distance, the softer the shadows. `seen: true` shows the lamp itself. A lamp inside a closed shape lights nothing outside it unless the shape has `through`, which passes that share of the light, or `clear`, which passes nearly all of it; `colour` tints both.
- `scene.sun({ from, colour, power, size, name })`: light from far away; `size` in degrees softens its shadows.
- Light crosses what is `clear` in a straight line unless `shoot` has `beams`: `beams: 4e6` follows that many rays from the lamps and suns as they bend, so glass gathers light into bright places and leaves others dark. It counts where the eye sees a place directly; what shows through glass or in a mirror keeps the straight light.
- `stage({ sky })`: light from all round, a number, a colour, `{ top, horizon, ground, power }` or `([x, y, z]) => [r, g, b]` in linear light. At 1 it lights a white thing fully.

`shoot({ ..., apart: true })` traces each light on its own, by its name, with `sky` and `glow` for the rest; `develop({ mix: { lamp: 1.6, sky: [0.3, 0.3, 0.4] } })` then weighs them without tracing again.

## Lens and developing

`scene.shoot(w, h, { eye, target, lens, up, focus, aperture, samples, gpu, bounces, beams, calm, most, apart })`: `lens` is degrees from top to bottom, `up` tilts the frame, `aperture` is the radius of the lens and blurs what is nearer or farther than `focus`, a place or a distance.

`shot.develop({ exposure, shoulder, film, bloom, haze, back, mix })` returns the picture as `(x, y) => [r, g, b]` for the `ground` of a sheet or for `lay`:

- `exposure` scales the light; `shoulder`, 0 to 1, bends the top of the range instead of clipping it; `film`, 0 to 1, answers with a film curve instead, with deeper darks and strong light paling to white.
- `bloom: { over, radius, power }` spreads what is brighter than `over`; `haze: { colour, from, to, amount }` fades with the distance from the eye.
- `back`, a colour, a function or a sheet of the same size, shows where nothing stands. Without it that is black: `sky` lights the scene and is not drawn behind it.

## Painting over it

Every one of these is a function of `(x, y)` that a sheet of [`paint.js`](paint.md) takes as a shape or a `cover`:

| Call | What it gives |
| --- | --- |
| `shot.mask(name)` | Where the parts of that name, or of a list of names, show; without a name, everything but the background. |
| `shot.contour({ width, gap, fold })` | Lines where one thing stands before another or a surface folds. |
| `shot.joints({ reach, power })` | A factor for `s.shade`, darker where things meet. |
| `shot.lit({ exposure, shoulder })` | How brightly each place is lit, whatever its colour: `s.lay(shot.mask('turned'), (x, y) => tones(lit(x, y)))` with `tones = ramp(...)` gives a part colours of its own at every light. |

`shot.project([x, y, z])` says where a place falls in the picture, `[x, y, distance]`. The planes are there too, `w` x `h` row by row: `shot.light` and `shot.colour` with three numbers a pixel, `shot.facing` a unit vector and `shot.depth` the distance from the eye.

## Cost and repeatability

- `samples` is paths a pixel on the processor: 4 to try, 16 to 64 to finish. Noise is then filtered out unless `calm: false`. `bounces` is 3 unless set, and `most` caps the light of one stray path.
- `gpu: 300`, or some hundreds, traces that many paths a pixel on the graphics card of the browser that draws the still or film. Where there is no card, and in Node, `samples` is used instead; `shot.card` says which. `still` stops a drawing after 60 seconds: `--timeout-ms 600000` gives it ten minutes. `node "<library root>/tools/warm-edge.js" start` keeps a browser open between stills.
- **The same seed gives the same bytes on every machine only without `gpu`.** Another kind of graphics card may differ in the last digit, and `replay` compares the picture with the file within its [tolerance](../../../docs/knowledge/output-formats.md), so expect the same picture, not the same bytes, on another machine.
- In a film, give `stage` the same `seed` in every frame: the noise that is left then stays still, where a seed that changes with the frame makes it crawl over smooth surfaces. If a film still flickers, on edges or in glass, raise `samples`. Averaging neighbouring frames was tried on the processor, on one scene with a moving camera: it smeared the moving shadow and left smooth surfaces and edges no steadier than the same time spent on one seed and more samples; only the inside of glass gained.
- `beams` are followed on the processor, also with `gpu`: a million takes a few seconds in a small scene and more in a full one. Too few leave the light that glass gathers grainy.
- A scene holds at most 3 million triangles, and is refused above that. Work grows with the pixels, the samples and the number of lamps.
- Noise that stays marks a place lit only by light that found it by chance, such as a `glow` or a bounce: a `lamp` there, more `sky`, or more paths removes it.
