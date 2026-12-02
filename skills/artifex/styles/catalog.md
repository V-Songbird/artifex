---
type: knowledge
summary: "Says what a named style is in Artifex, a guide of its marks and creative direction plus a module of functions that draw those marks, where installed styles are listed, and what the shared helpers in kit.js do; read when someone asks which styles exist or names one."
related_files: ["skills/artifex/styles/builtin.json", "skills/artifex/styles/kit.js", "skills/artifex/SKILL.md", "tools/styles.js"]
---

# Style catalog

## Contents

- [Use a style](#use-a-style)
- [Shared helpers](#shared-helpers)
- [Variable-width marks](#variable-width-marks)
- [Installed style packs](#installed-style-packs)
- [Reference photos](#reference-photos)

Artifex can draw any subject in a named style. Each style is knowledge in two
files, never a picture to copy:

- **The guide** (`<name>.md`): what makes the style read as itself, how each
  mark is made, and its creative direction, meaning how work in that
  tradition is composed, lit, coloured, moved and timed, with works to study
  and levers to push. Then its palette and pitfalls.
- **The marks** (`<name>.js`): functions that draw the style's marks on any
  path, outline or area a piece gives them. The module draws nothing by
  itself and holds no subject, scene or layout.

The open library ships no named styles of its own (`builtin.json` is empty).
Styles come as [style packs](#installed-style-packs), and
`npm --prefix "<library root>" run styles` lists every one installed.

## Use a style

1. Find your piece's idea first, before you open the style. See
   [Named styles](../SKILL.md#named-styles).
2. Read the style's guide whole: the signature, the marks, the creative
   direction.
3. Direct your piece from the creative direction, for your idea: framing,
   scale, value, motion and timing.
4. Copy the pack's module into your project, require it from the piece, and
   call its functions with your own geometry.
5. Check the marks in 100% crops (`--loupe`) against the guide's signature.

## Shared helpers

Shared helpers live in [`kit.js`](kit.js), which any piece or pack can
require as `artifex/styles/kit.js`. Use its `shadow` for every canvas
shadow: it scales blur and offset by the current transform, which the canvas
does not apply to shadows. Use its `soft(g, x, y, w, h, scale, draw)` for a
lost edge, haze or an out-of-focus plane: it paints the box into a small
buffer and lays it back smoothed, and on an SVG it draws the box sharp.
`grain(g, R, name, w, h, n, light, dark)` lays `n` square specks of 0.8 to
2.4 units over the box from the origin, about half in `light` and half in
`dark`. It takes no alpha: put it in the two colours, or set `globalAlpha`
round the call.

`bristles(R, name, spine, options)` in `kit.js` is a dry mark for any style:
it splits a stroke along a path into hairs, the bristles of a brush or the
grain of a pencil or charcoal. Each hair stays one unbroken run while it
holds ink, then breaks into streaks where the paper's tooth takes none. It
returns the hairs as polylines and draws nothing, so each style lays them in
its own paint. Each hair comes back as `{ side, w, runs }`: `side` its place
across the stroke from -1 to 1, `w` its own line width, and `runs` its
unbroken polylines, each point `[x, y, i]` with `i` its station on the
spine. `width` and `press(t)` set the stroke's width along its
length, `count` the number of hairs, `dryFrom` the share of the stroke after
which they start to run dry, `dry` how much breaks, and `tooth(x, y)` the
paper's field. `dryFrom` defaults to 1, which never runs dry: set it below 1
for a dry stroke, 0 to break from the start. A brush whose width follows its
wobbling edges is better filled lane by lane as ribbons, which fixed-width
polylines do not give.

`upTo(lines, share, label)` in `kit.js` is the walk behind a line mark's
`grow` option: given the polylines a mark really draws, in drawing order, it
returns how far the mark is drawn at `share` (0 to 1) of their summed length
as `{ line, at, points, tip, heading }`. A mark of your own that takes `grow`
cuts by it, so it reveals the whole mark's geometry.

`handStroke(pts, R, name, options)` in `kit.js` is one stroke of a hand along
an open line. It returns `{ points, press }` and draws nothing:
`outline(points, (u) => width * press(u))` fills the stroke, and `bristles`
takes `points` and `press` as they are. Where `wobble` moves each line on
its own, ends included, `handStroke` does this:

- **The ends stay exact.** Strokes that share an end point stay joined. A
  corner inside a line is rounded, and a stroke that ends partway along
  another can miss it, so split the line at each corner or joint.
- **Neighbours drift together.** Each point drifts up to about 1.4 times
  `drift` (default 1.2 units) in x and in y, less near the ends. `shared`
  (0.7) is the share of the drift's variance that every stroke takes from one
  field over the sheet; the rest follows the stroke's own `name`. The field
  changes over `cell` units (90), so the likeness fades as strokes get
  further apart. Keep `drift` well under `cell`, and use the same `R`,
  `drift`, `cell` and `shared` for strokes drawn side by side.
- **A stroke bows away from the wrist.** `wrist` is the angle from the tip to
  the wrist, with y down: π/4 by default, below and to the right. A straight
  stroke across that direction bows by `arc` (0.01) of the distance between
  its ends, one along it not at all, and a closed line never.
- **Small forms stay steady.** Drift and bow shrink in proportion on a stroke
  under `steady` units (120) from corner to corner of its box; `steady` 0
  turns this off. `size` is the size to use instead: give every stroke of a
  form, or of one patch of hatching, the same one.
- **Pressure rocks along a pull.** A stroke starts and ends at `1 - rock`
  (`rock` is 0.35). On a straight pull directly towards the wrist, pressure
  rises to about 1 near the middle and falls back once. On any other stroke
  that one rise and fall, over the whole stroke, is scaled at each point by
  how directly the line runs towards the wrist there. So a straight pull at
  an angle swells less, a curve can swell several times, a pull only near an
  end stays light, and a push stays at `1 - rock`.

`step` (4) is the most length between points along the line before the hand
moves them. The returned points can be further apart: a little at the
defaults, more as `drift` or `arc` grows. The same seed, name, line and
options give the same stroke in any order of calls, and `points` is whole, so
`grow` can cut it. A bad value or an unknown option is refused by name. At
the default `shared`, equal parallel strokes rarely cross when they are more
than about 1.1 times `drift` apart. Staggered ends need more room: a stroke
can bow by up to `4 * arc` times the stagger where its neighbour ends, and
the drift easing in there adds to it.

`stageTimes(stages, seconds, { floor, ceiling, tone })` in `kit.js` shares a
film's drawing time among the stages of a picture. Each stage is
`{ cost, change }` and comes back as a copy, anything else it holds included,
with its `start` and `end` in seconds, the last one ending on `seconds`.
`cost` is what the stage takes to draw, such as its number of marks or the
length drawn. `change` is how much it visibly changes the picture's tones:
the share of the picture it covers times its step in OKLab lightness there,
or the mean lightness difference between a frame before the stage and one
after it. Give each in the same unit for every stage. A stage's weight is its
part of all the cost mixed with its part of all the change; `tone` (0.5) is
how much the change counts. No stage lasts under `floor` seconds (0.5) or
over `ceiling` seconds (half of `seconds`, or two equal parts of it when that
is more), and the other stages share by weight what those limits leave.
Limits that cannot fit the total are refused by name, with the total they
need. A very low `floor` can still be under one frame: `1 / hz` is one
frame's length. [Draw the drawing](../reference/films.md#draw-the-drawing)
says when it helps.

`batchReveal(strokes, options)` in `kit.js` draws a timed progressive reveal
over many strokes without rebuilding completed Canvas paths every frame. Each
entry in `strokes` is `{ points | path, start, end, width?, style?, alpha?,
close?, cap?, join? }`: `points` is indexed once with `preparePath` (or pass
an existing `preparePath` handle as `path`), `start` and `end` (`end >= start`)
set its reveal window, `width` defaults to `1` and `alpha` to `1`. Options are
`chunkSize` (integer ≥ 1, default `128`), `widthStep` (≥ 0, default `0.5`; `0`
disables quantization, while positive values round widths to multiples of
`widthStep` and keep hairlines under `widthStep / 2` exact rather than
collapsing to `0`), `ease` (function `u => u`, default identity), `style`
(`'#000000'`), `lineCap` (`'round'`), `lineJoin` (`'round'`), `miterLimit`
(> 0, default `10`, matching Canvas2D's default; when given, also sets
`g.miterLimit` inside `draw`) and `pad` (≥ 0, default `0`, added to each
stroke's padded AABB). Per-stroke AABBs expand beyond `width / 2` for square
caps (`width * Math.SQRT1_2`) and miter joins on multi-segment or closed
strokes (`miterLimit * width / 2`) so caps and miter spikes are not culled
early. Unknown option keys and invalid values are refused by name. It returns a
frozen handle `{ count, chunks, bounds, start, end, draw(g, time, drawOpt) }`.

`draw(g, time, { viewport = null, path2d = true })` skips chunks and buckets
that have not started or whose padded AABB misses `viewport` (`[x0, y0, x1, y1]`
in the strokes' user coordinates, before canvas transforms). Within each chunk,
strokes are grouped into buckets by `(style, alpha, cap, join, quantizedWidth)`
in first-seen bucket order. Finished buckets (`time >= bucket.maxEnd`) build
one `Path2D` lazily once on a raster canvas context that accepts
`g.stroke(path2d)` when `Path2D` is present and `path2d !== false`, and replay
it with a single `g.stroke(bucket.path2d)`; on `VectorSurface`, recording/proof
surfaces or Node without `Path2D`, each finished bucket falls back
automatically to one batched `beginPath` / `stroke()` with the same subpaths.
Active buckets (`bucket.minStart <= time < bucket.maxEnd`) trace their started
strokes (finished and in-progress via `preparePath().grow()`) into one batched
`beginPath` / `stroke()` in the same bucket order, so already-finished strokes
keep the same paint order and single-stroke alpha union when the chunk
completes. `draw` wraps state in `g.save()` / `g.restore()`, multiplies stroke
alpha by the caller's `g.globalAlpha`, inherits other caller state such as
`setLineDash`, shadows and `globalCompositeOperation`, and returns
`{ strokeCalls, drawnStrokes, culledStrokes, activeStrokes, usedPath2D }`.
Because bucket grouping within a chunk can reorder overlapping strokes of
different styles or widths and paints overlapping same-bucket strokes in one
stroke call, layers that need strict cross-colour overlap order or separate
translucent passes should use separate `batchReveal` handles. Because the
handle holds methods and lazy `Path2D` caches, store plain stroke arrays in
solved state and build `batchReveal` lazily in `draw` when using `solve` cache
or multi-worker `exportFilm`.

`kit.js` also has three optional colour tools, in OKLab lightness, for a
piece that wants to plan its values before its marks; none is needed to use a
style. `valueKey(colour, key)` moves a colour into a value key (`'high'`,
`'mid'`, `'low'` or `'chiaroscuro'`, which leaves the middle values empty),
keeping its hue, alpha and as much chroma as sRGB allows.
`perceptualPalette({ hue, harmony, key, count, chroma, ground, minContrast })`
returns `count` swatches `{ hex, linear, oklch, notan }` stepping dark to light
through the key, their hues spread from `hue` (radians, as `oklch` gives it) by
`harmony`: `'monochrome'`, `'analogous'`, `'complementary'`,
`'split-complementary'`, `'triadic'` or `'tetradic'`. With `ground` and
`minContrast` a swatch short of that WCAG contrast is moved away from the
ground's lightness until it reaches it, or as far as sRGB allows, so check a
demanding target. `notan(samples, { low, high })` sorts hex colours or linear
`[r, g, b]` into dark (OKLab lightness under `low`, default 0.35), light (from
`high` up, default 0.7) and mid, and returns `{ bins, darkShare, midShare,
lightShare, meanLuma, minL, maxL, contrastSpan }`; `low` equal to `high` gives
two values, and `meanLuma` is linear luminance, not OKLab lightness. Sampled
from a drawn frame, it says how the picture's masses divide, for the painter
to judge.

## Variable-width marks

A mark whose width changes along its path reads as one stroke when filled as
one ribbon per run, its edges set half the local width each side: `outline(pts, width)`
from `artifex/core/path.js` ([variable-width strokes](../reference/geometry-fields.md#variable-width-strokes) says why over `ribbon`) builds it.
A stroke split wherever the width
changes leaves seams across the mark, darkens its joints in translucent ink
and mottles widths under 1 px.

## Installed style packs

Style packs are installed in `~/.artifex/styles/` (or under `ARTIFEX_HOME`).
A pack is a guide and a module of mark functions, plus a proof that each
function draws the same twice inside a box; it holds no piece or picture.
`npm --prefix "<library root>" run styles` is the catalog of every installed
style: each style's name, its signature in words, the names of its mark
functions and the paths of its guide and module, with each pack's version and
whether it is trusted; see [style packs](../../../docs/apis/style-packs.md).
For a style not installed, follow [Named styles](../SKILL.md#named-styles):
name its signature, read the nearest guides, calibrate its line, fill and
accent marks on a replica when the user gave a reference, keep only the guide
and the mark module, and check each part on frames of a piece with a
different subject.

## Reference photos

A reference photo shows the real material a style imitates, such as torn
paper or thread. A style's guide may list its photos under **Reference
photos**. Outside [replica mode](../reference/replica.md), take the material
from a photo, never its composition, subject or backdrop.

To compare a piece with a photo at the same pixel scale, add `--reference` to a
time strip with `--loupe`. The photo's centre is shown at 100%, cut to the size
of each 100% crop, as the strip's first cell. Add `@x,y` after the photo's path
to cut around that point in its pixels, and `--reference-scale k` to show each
photo pixel k pixels wide; [how to choose k](../../../docs/knowledge/command-line-tools.md#time-strips)
gives the formula. The caption names the photo pixels the cell shows,
which can be fewer than the cell holds when the photo is smaller or k does not
divide the cell. Only the crop is embedded in the sheet. This command writes
`my-piece-at-loupe-reference.png` beside the piece:

```shell
npm --prefix "<library root>" run seeds -- "./my-piece.cjs" --at 0 --loupe 300,420 --reference "./torn-paper.webp" --png
```
