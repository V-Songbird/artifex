---
type: knowledge
summary: "Reference for artifex/styles/paint.js, a sheet of pixels in memory painted with fills that break up on a tooth, bristle strokes, dabs, washes, hairs, hatching and light: the arguments every mark takes, each mark, the passes over the whole picture, limits and cost; read when a piece needs painted, printed or drawn material that Canvas paths do not give."
related_files: ["skills/artifex/styles/paint.js", "skills/artifex/styles/catalog.md", "skills/artifex/styles/render.md", "tests/paint.test.js"]
---

# Painting in memory: `artifex/styles/paint.js`

A sheet of pixels painted with marks that behave like materials. It uses no canvas, so Node and the browser compute the same pixels, and the same seed and calls give the same picture. Lengths are pixels, y runs down, angles are radians. It holds no palette, subject or look: every colour, shape and light comes from the piece. The result is pixels, so a piece that uses it has no SVG.

`node "<library root>/tools/api.js" paint` lists the exports, and `paint sheet` prints every mark with its options and defaults.

## In a piece

Paint in a `build` stage and show the result in `draw`:

```js
'use strict';
const { show } = require('artifex/core/image.js');
const { spline } = require('artifex/core/geom.js');
const { sheet } = require('artifex/styles/paint.js');
const W = 600, H = 400;
module.exports = {
  name: 'sheet-example', size: { w: W, h: H }, seed: 1, time: null, outputs: ['raster'],
  build: [['picture', (state) => {
    const s = sheet(W, H, { seed: state.seed, ground: '#e8e4da' });
    const form = spline([[150, 120], [330, 80], [450, 190], [360, 310], [180, 290]], 6, { close: true, alpha: 0.5 });
    const area = s.lay(form, '#4a6b7c', { edge: 6, tooth: 4 });
    s.lay(area, '#7d9aa6', { cover: s.volume(area, { light: [-0.6, -0.7, 0.6] }), tooth: { size: 9, name: 'second' } });
    state.picture = s.image();
  }, []]],
  draw(g, state) { show(g, state.picture, 0, 0, W, H); },
};
```

The sheet's own size is the detail it holds: `--scale` above 1 on the still command enlarges those pixels and adds none. For more detail make the sheet larger. A film paints one sheet per drawing it shows, so its cost is that of the sheet times the number of drawings.

## Arguments every mark takes

- **A shape** is an outline `[[x, y], ...]`, a list of outlines (one wound the other way cuts a hole), a function `(x, y) => 0..1`, `'all'`, or a region. `s.region(shape)` makes a region; `s.union(a, b, ...)`, `s.cut(a, b, ...)` and `s.meet(a, b, ...)` combine shapes whichever way they are wound. `lay` returns its region, and passing that on is faster than passing the outline again. `region.at(x, y)` is how much of that place it covers.
- **A colour** is `'#rrggbb'`, `[r, g, b]` from 0 to 1, `{ from: [x, y], to: [x, y], stops: [[0, a], [1, b]] }`, `{ at: [x, y], r, stops }` or a function `(x, y) => [r, g, b]`. `ramp(stops)` gives a function of 0 to 1.
- **`cover`** is how much paint lands, a number or `(x, y) => 0..1`. These return such functions: `s.volume(shape, { light: [x, y, z], depth, soften, wrap })` the light on a swollen form, `s.side(shape, [dx, dy], { from, to })` a fade across it, `s.rim(shape, [dx, dy], width, { wrap })` the edge that faces a direction, and `s.band(shape, { from, to, soft, dir, wrap })` a strip along the outline, inside it or, with `from` below 0, outside; a band also serves as a shape. `s.depth(shape)` has `at(x, y)`, the pixels inside the outline, and `faces(x, y, [dx, dy])`, -1 to 1, how squarely the nearest outline looks that way.
- **`inside` and `outside`** keep a mark in or out of a shape.
- **`mode`** is `multiply`, `screen`, `overlay`, `soft`, `darken`, `lighten` or `add`; without it paint covers.
- **`tooth`** is the surface that breaks thin paint up: a size in pixels or `{ kind, size, stretch, angle, octaves, gain, name }`. `kind` is `cloud` (clumps; more `octaves` and `gain` add small ones), `grain` (single specks), `ridge` (veins), `cell` (flat chips) or `weave` (threads). Two marks with the same tooth and `name` break in the same places; another `name` breaks elsewhere.
- **`name`** ties the random choices of a `stroke`, `wash`, `hatch`, `dots`, `dabs`, `stamp`, `specks` or `wander` to a word of your own instead of to its place in the order. Two marks of one kind with the same `name` break alike.
- **`size`, `length` and the `width` of a fringe** are a number or `[least, most]`.

## Marks

| Call | What it does |
| --- | --- |
| `s.lay(shape, colour, { edge, tooth, hard, cover, alpha, shift, mottle })` | Fills. `edge` is the pixels over which paint thins out across the outline, up to 60, or `(x, y) => pixels`. Without a `tooth` it blurs there; with one it breaks up, softly at `hard` 0 and cut out at 1. `shift` grows or shrinks the shape. `mottle: { size, light, chroma, hue, hard }` varies the colour from place to place. |
| `s.stroke(line, width, colour, { taper, press, tooth, dry, hard, edge, alpha })` | One stroke. `press: (u) => scale` sets its width along it. A `tooth` makes a dry brush that runs out by `dry`, a number or `[start, end]`. `alpha` may be `(u) => 0..1`. |
| `s.hairs(lines, colour, { width, taper, alpha })` | Many fine lines that narrow to a tip. `fringe(ring, s.R, name, { every, length, lean, curl, width, facing, spread, gather })` grows them out of an outline and `tuft([x, y], s.R, name, { n, spread, length, fan, up, droop, width })` from a place. |
| `s.dabs(shape, colour, { gap, size, long, flow, turn, bend, bristle, rough, jitter, keep })` | Overlapping brush dabs laid along `flow`, an angle or `(x, y) => angle`. `jitter: { light, chroma, hue }` varies each whole dab; `keep` is the chance that one is laid. |
| `s.stamp(shape, colour, { size, gap, edge, uneven, dry, tip, angle, turn, solid, cover, jitter })` | A textured tip pressed again and again, each press one whole colour. `tip` is `sponge`, `chalk`, `bristle`, `leaf`, `spray` or `(x, y, k) => above 0 inside`, over -1 to 1. Presses thin out over `edge` pixels, with holes there by `dry`; `solid: false` leaves the inside open too. |
| `s.wash(shape, colour, { density, rim, pool, grain, bleed })` | Transparent colour that stains, so two washes darken; `rim: { width, amount }` is the darker line where it dries and `pool: { size, amount }` how unevenly it settles. |
| `s.hatch(shape, colour, { gap, angle, length, width, cover, cross, wobble })` | Tone from strokes side by side; `cross` lays a second set at that angle where the tone passes one half. |
| `s.dots(shape, colour, { gap, angle, cover, most, jitter })` | Tone from a screen of dots; `jitter` 1 strays them, as stippling does. |
| `s.specks(shape, colours, { per, size, stretch, angle, turn, cluster, cover })` | Scattered flecks, `per` in each 100 x 100 pixels; `cluster: { size, amount }` gathers them. |
| `s.glow([x, y], radius, colour, power, { core, squash, angle, fall })` | Adds light. |
| `s.shade((x, y) => k)` | Multiplies the light of what is there; `k` may be `[r, g, b]`, and above 1 it brightens. |
| `s.relief(height, { light, power, size })` | Light raking over a raised surface. `'paint'` reads the ridges from the marks already there; `(x, y) => height` lights a surface of your own. |

`moved(outlines, { about, at, turn, scale })` places, turns, mirrors (`scale: [-1, 1]`) or resizes outlines before they are painted, so the grain, lines and edges of the marks keep their size.

## Over the whole picture

| Call | What it does |
| --- | --- |
| `s.repaint([{ size, gap }, ...], { flow, detail, soften })` | Paints the picture again in passes of dabs, broad to fine, following its edges or `flow`; each pass takes the options of `dabs`. |
| `s.wander({ size, amount })` | Moves the picture by up to `amount` pixels, so outlines stray. |
| `s.steps(n, { tooth, rough, keep })` | Cuts tone into `n` flat steps. |
| `s.cells(size, colours)` | Square cells of one colour each. |
| `s.blur(sigma)` | Blurs by a number or `(x, y) => sigma`. |
| `s.grade({ bloom, contrast, gamma, black, white, chroma, tint, vignette, grain, edges, crisp })` | The last pass over tone and colour; `crisp` 0 to 1 hardens edges in tone alone. |

`s.pick(x, y)` reads a colour back, `s.tooth(spec)` gives a noise `(x, y) => 0..1`, and `s.R(name, property, i)` a random number of the sheet's seed. A sheet also serves as light or as a layer for another: `s.lay('all', (x, y) => other.pick(x, y), { mode: 'add' })` adds `other` to `s`.

## Behaviour to know

- Marks are laid in the order they are called and each covers what is under it.
- Under a `tooth`, `cover` below 0.1 leaves almost nothing unless `hard` is near 1.
- **Changing one mark and keeping the rest.** Give every `stroke`, `wash`, `hatch`, `dots`, `dabs`, `stamp`, `specks` and `wander` a `name` of its own, such as `s.wash(shape, colour, { name: 'left leaf' })`: then adding or removing one changes only the pixels it covers. Without a `name` these take their random choices from how many unnamed marks came before them, so adding or removing one moves the grain of the later unnamed ones; a new mark laid last leaves the others as they were. Naming a mark that had no name changes its grain once, and that of the unnamed marks after it. A `tooth` and a `mottle` depend only on their own `name`.
- An unknown option of a fill, a mark or `grade` is refused with the list of those it takes.
- A sheet holds at most 2^24 pixels (4096 x 4096). Time grows with the area painted and the number of marks.

For a style pack, a mark function takes the sheet as its first argument, and its proof prints a small sheet with `s.print(g, 0, 0)` ([style packs](../../../docs/apis/style-packs.md)).
